//! Browser-only Docker sessions. Attach and Exec deliberately have separate
//! input protocols: a PTY can forward terminal control keys, PID 1 cannot.
use crate::{App, Shared, denied, engine, fail, field};
use axum::{
    Json,
    extract::{
        ConnectInfo, Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use nix::{
    fcntl::{FcntlArg, FdFlag, OFlag, fcntl},
    pty::{Winsize, openpty},
    sys::termios::{SetArg, cfmakeraw, tcgetattr, tcsetattr},
    unistd,
};
use serde::{Deserialize, Serialize};
use std::{
    io,
    net::SocketAddr,
    os::fd::{AsRawFd, OwnedFd},
    time::Duration,
};
use tokio::{
    io::{Interest, unix::AsyncFd},
    process::Command,
    sync::Semaphore,
    time::{interval, timeout},
};

mod attach;

const IDLE: Duration = Duration::from_secs(900);
const LIFETIME: Duration = Duration::from_secs(3600);
const IDENTITY_CHECK: Duration = Duration::from_secs(3);
const CONNECT: Duration = Duration::from_secs(15);
const BUFFER: usize = 8192;

#[derive(Default, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    #[default]
    Exec,
    Attach,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Params {
    context: String,
    id: String,
    #[serde(default)]
    mode: Mode,
    // Preserve the original four presets for existing browser clients.
    shell: Option<String>,
    cols: Option<u16>,
    rows: Option<u16>,
}

impl Params {
    fn valid(&self) -> bool {
        engine::full_id(&self.id)
            && engine::valid_name(&self.context)
            && self.shell.as_deref().is_none_or(|s| {
                self.mode == Mode::Exec
                    && matches!(s, "/bin/sh" | "/bin/bash" | "/bin/ash" | "/bin/zsh")
            })
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    #[serde(skip_serializing)]
    id: String,
    #[serde(skip_serializing)]
    started: String,
    state: String,
    open_stdin: bool,
    stdin_once: bool,
    tty: bool,
    user: String,
    program: String,
}

impl Target {
    fn writable(&self) -> bool {
        self.state == "running" && self.open_stdin && !self.stdin_once
    }
}

// Ask Docker for a minimal projection, never return argv, environment or labels.
const INSPECT: &str = concat!(
    r#"{"id":{{json .Id}},"state":{{json .State.Status}},"started":{{json .State.StartedAt}},"#,
    r#""openStdin":{{json .Config.OpenStdin}},"stdinOnce":{{json .Config.StdinOnce}},"#,
    r#""tty":{{json .Config.Tty}},"user":{{json .Config.User}},"program":{{json .Path}}}"#,
);

async fn inspect(p: &Params) -> Option<Target> {
    if !p.valid() || engine::mutable_ids(&p.context, &[&p.id]).await.ok()? != [p.id.as_str()] {
        return None;
    }
    let raw = engine::read(
        &p.context,
        &["container", "inspect", "--format", INSPECT, &p.id],
    )
    .await
    .ok()?;
    let mut target: Target = serde_json::from_str(&raw).ok()?;
    if target.id != p.id || target.started.is_empty() {
        return None;
    }
    target.program = target
        .program
        .rsplit('/')
        .next()
        .filter(|s| engine::valid_name(s))
        .unwrap_or("Main process")
        .to_owned();
    if !valid_user(&target.user) {
        target.user = "Container default".into();
    }
    Some(target)
}

async fn identity(app: &App, headers: &HeaderMap, mode: Mode) -> Option<String> {
    if !app.interactive(mode == Mode::Attach)
        || headers.contains_key("authorization")
        || crate::token(headers).is_empty()
        || !crate::trusted(headers)
    {
        return None;
    }
    let user = app.user(headers).await?;
    (user["admin"] == true).then(|| field(&user, "name").to_owned())
}

pub async fn status(
    State(app): State<Shared>,
    Query(p): Query<Params>,
    headers: HeaderMap,
) -> Response {
    if identity(&app, &headers, p.mode).await.is_none() {
        return denied();
    }
    match inspect(&p).await {
        Some(target) => Json(target).into_response(),
        None => denied(),
    }
}

struct Session {
    app: Shared,
    headers: HeaderMap,
    actor: String,
    ip: String,
    params: Params,
    target: Target,
}
impl Session {
    async fn authorized(&self) -> bool {
        identity(&self.app, &self.headers, self.params.mode)
            .await
            .as_deref()
            == Some(self.actor.as_str())
    }
    async fn log(&self, op: &str, success: bool) {
        self.app
            .log(
                &self.actor,
                op,
                &self.params.context,
                &self.params.id,
                success,
                &self.ip,
            )
            .await;
    }
}

async fn send(socket: &mut WebSocket, message: Message) -> io::Result<()> {
    timeout(Duration::from_secs(5), socket.send(message))
        .await?
        .map_err(io::Error::other)
}

async fn notice(socket: &mut WebSocket, s: &'static str) -> io::Result<()> {
    send(socket, Message::Text(s.into())).await
}

pub async fn open(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(p): Query<Params>,
    mut headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    static SLOTS: Semaphore = Semaphore::const_new(6);
    // Browser sockets cannot send X-Zentauri. Require an exact same-origin
    // Origin, a session cookie and the known subprotocol instead.
    headers.insert("x-zentauri", axum::http::HeaderValue::from_static("1"));
    if headers.get_all("origin").iter().count() != 1
        || headers
            .get("sec-websocket-protocol")
            .and_then(|h| h.to_str().ok())
            != Some("zentauri.pty")
        || !p.valid()
    {
        return denied();
    }
    let Some(actor) = identity(&app, &headers, p.mode).await else {
        return denied();
    };
    let Ok(slot) = SLOTS.try_acquire() else {
        return fail(StatusCode::TOO_MANY_REQUESTS, "Terminal capacity reached.");
    };
    let Some(target) = inspect(&p).await else {
        return denied();
    };
    if target.state != "running" {
        return fail(StatusCode::CONFLICT, "This container is not running.");
    }
    let session = Session {
        app,
        headers,
        actor,
        ip: addr.ip().to_string(),
        params: p,
        target,
    };
    ws.protocols(["zentauri.pty"])
        .max_message_size(65536)
        .max_frame_size(65536)
        .on_upgrade(move |mut socket| async move {
            let _slot = slot;
            let (start, end) = match session.params.mode {
                Mode::Exec => ("container.console", "container.console.end"),
                Mode::Attach => ("container.attach", "container.attach.end"),
            };
            session.log(start, true).await;
            let result = timeout(LIFETIME, async {
                if !session.authorized().await {
                    return Ok(());
                }
                match session.params.mode {
                    Mode::Exec => exec(&mut socket, &session).await,
                    Mode::Attach => attach::serve(&mut socket, &session).await,
                }
            })
            .await;
            let ok = !matches!(result, Ok(Err(_)));
            session.log(end, ok).await;
            if !ok {
                let _ = notice(&mut socket, "error").await;
            }
            let _ = send(&mut socket, Message::Close(None)).await;
        })
        .into_response()
}

fn size(cols: u16, rows: u16) -> Winsize {
    Winsize {
        ws_row: rows.clamp(2, 200),
        ws_col: cols.clamp(10, 400),
        ws_xpixel: 0,
        ws_ypixel: 0,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Exec {
    command: Vec<String>,
    #[serde(default)]
    user: String,
}

fn valid_user(raw: &str) -> bool {
    raw.is_empty()
        || (raw.len() <= 255
            && raw.split(':').count() <= 2
            && raw.split(':').all(|s| {
                !s.is_empty()
                    && !s.starts_with('-')
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
            }))
}

impl Exec {
    fn valid(&self) -> bool {
        valid_user(&self.user)
            && self.command.len() <= 64
            && self
                .command
                .first()
                .is_some_and(|s| !s.trim().is_empty() && !s.starts_with('-'))
            && self
                .command
                .iter()
                .all(|s| s.len() <= 4096 && !s.chars().any(char::is_control))
    }
}

fn pty(p: &Params, request: Exec) -> io::Result<(AsyncFd<OwnedFd>, tokio::process::Child)> {
    let pair = openpty(
        Some(&size(p.cols.unwrap_or(80), p.rows.unwrap_or(24))),
        None,
    )?;
    for fd in [&pair.master, &pair.slave] {
        fcntl(fd, FcntlArg::F_SETFD(FdFlag::FD_CLOEXEC))?;
    }
    // Do not echo, translate or buffer keystrokes while docker exec initializes its TTY.
    let mut raw = tcgetattr(&pair.slave)?;
    cfmakeraw(&mut raw);
    tcsetattr(&pair.slave, SetArg::TCSANOW, &raw)?;
    fcntl(&pair.master, FcntlArg::F_SETFL(OFlag::O_NONBLOCK))?;
    // SAFETY: sole owner of this nonblocking descriptor; closed only by AsyncFd.
    let master = unsafe { AsyncFd::register(pair.master) }.map_err(io::Error::from)?;
    let mut cmd = Command::new("docker");
    cmd.args([
        "--context",
        &p.context,
        "exec",
        "-it",
        "-e",
        "TERM=xterm-256color",
    ]);
    if !request.user.is_empty() {
        cmd.arg("--user").arg(request.user);
    }
    // No host shell. End CLI options before the immutable container ID.
    let child = cmd
        .arg("--")
        .arg(&p.id)
        .args(request.command)
        .stdin(pair.slave.try_clone()?)
        .stdout(pair.slave.try_clone()?)
        .stderr(pair.slave)
        .env("TERM", "xterm-256color")
        .kill_on_drop(true)
        .spawn()?;
    Ok((master, child))
}

async fn exec(socket: &mut WebSocket, session: &Session) -> io::Result<()> {
    let p = &session.params;
    let request = if let Some(shell) = &p.shell {
        Exec {
            command: vec![shell.clone()],
            user: String::new(),
        }
    } else {
        // Keep the command and user out of request URLs and proxy access logs.
        let Some(Ok(Message::Text(text))) = timeout(CONNECT, socket.recv()).await? else {
            return Ok(());
        };
        let Ok(request) = serde_json::from_str::<Exec>(&text) else {
            return notice(socket, "invalid").await;
        };
        if !request.valid() {
            return notice(socket, "invalid").await;
        }
        request
    };
    if !session.authorized().await {
        return Ok(());
    }
    let (master, mut child) = pty(p, request)?;
    let mut buffer = [0; BUFFER];
    let mut auth = interval(IDENTITY_CHECK);
    // The session was just authorized. Avoid stalling the first input on a second lookup.
    auth.reset();
    let idle = tokio::time::sleep(IDLE);
    tokio::pin!(idle);
    loop {
        tokio::select! {
            _=&mut idle=>return notice(socket,"idle").await,
            _=auth.tick()=>if !session.authorized().await{return notice(socket,"expired").await},
            read=master.async_io(Interest::READABLE,|fd|unistd::read(fd,&mut buffer).map_err(Into::into))=>{
                let Ok(n @ 1..)=read else {break};
                send(socket,Message::Binary(buffer[..n].to_vec().into())).await?;
            }
            msg=socket.recv()=>match msg{
                Some(Ok(Message::Binary(bytes)))=>{
                    idle.as_mut().reset(tokio::time::Instant::now()+IDLE);
                    let mut pos=0;
                    while pos<bytes.len(){
                        let n=timeout(Duration::from_secs(5),master.async_io(Interest::WRITABLE,|fd|unistd::write(fd,&bytes[pos..]).map_err(Into::into))).await??;
                        if n==0{return Ok(())}
                        pos+=n;
                    }
                }
                Some(Ok(Message::Text(text)))=>{
                    if let Ok([cols,rows])=serde_json::from_str::<[u16;2]>(&text) {
                        let dims=size(cols,rows);
                        // SAFETY: master is live and TIOCSWINSZ reads one initialized winsize.
                        unsafe { nix::libc::ioctl(master.as_raw_fd(),nix::libc::TIOCSWINSZ,&dims); }
                        if let Some(pid)=child.id(){
                            // SAFETY: this is our unreaped child. Docker forwards SIGWINCH to exec.
                            unsafe{nix::libc::kill(pid as i32,nix::libc::SIGWINCH);}
                        }
                    }
                }
                Some(Ok(Message::Ping(_)|Message::Pong(_)))=>(),
                _=>return Ok(())
            }
        }
    }
    drop(master);
    if let Ok(Ok(status)) = timeout(Duration::from_millis(750), child.wait()).await
        && !status.success()
    {
        notice(socket, "command-failed").await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exec_parameters() {
        let mut req = Exec {
            user: "1000:staff".into(),
            command: vec!["/bin/sh".into(), "-l".into()],
        };
        assert!(req.valid());
        for user in [
            "-t",
            "root:",
            "a:b:c",
            "foo\n",
            "--privileged",
            "--help",
            "user name",
        ] {
            assert!(!valid_user(user));
        }
        for cmd in ["", "--privileged", "bad\nline", "x\0y"] {
            req.command[0] = cmd.into();
            assert!(!req.valid());
        }
    }
}
