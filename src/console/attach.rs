//! Docker attach uses an upgraded HTTP connection, never a PTY or a local
//! shell. The read connection never requests stdin. Only a separate, explicitly
//! confirmed connection can send a printable line to the main process.
use super::{
    BUFFER, CONNECT, IDENTITY_CHECK, IDLE, Message, Session, WebSocket, inspect, notice, send,
};
use std::{io, process::Stdio};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::mpsc,
    time::{Duration, Instant, interval, sleep, timeout},
};

struct Pipe {
    _transport: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

fn invalid() -> io::Error {
    io::Error::other("Invalid Docker attach response")
}

async fn connect(session: &Session, input: bool) -> io::Result<Pipe> {
    if input && !session.target.writable() {
        return Err(invalid());
    }
    let p = &session.params;
    let flags = if input {
        "stdin=1&stdout=0&stderr=0"
    } else {
        "stdin=0&stdout=1&stderr=1"
    };
    let head = format!(
        "POST /v1.47/containers/{}/attach?stream=1&logs=0&{flags} HTTP/1.1\r\nHost: docker\r\nConnection: Upgrade\r\nUpgrade: tcp\r\nContent-Length: 0\r\n\r\n",
        p.id
    );
    // Docker CLI handles context-specific transport and authentication. Dropping
    // this pipe ends only the local transport. No signal is proxied to PID 1.
    let mut child = Command::new("docker")
        .args(["--context", &p.context, "system", "dial-stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let mut pipe = Pipe {
        input: child.stdin.take().ok_or_else(invalid)?,
        output: BufReader::new(child.stdout.take().ok_or_else(invalid)?),
        _transport: child,
    };
    pipe.input.write_all(head.as_bytes()).await?;
    let mut headers = Vec::new();
    let mut limited = (&mut pipe.output).take(16 * 1024);
    while !headers.ends_with(b"\r\n\r\n") {
        if limited.read_until(b'\n', &mut headers).await? == 0 {
            return Err(invalid());
        }
    }
    if !headers.starts_with(b"HTTP/1.1 101 ") {
        return Err(invalid());
    }
    Ok(pipe)
}

// TTY output is raw. Non-TTY Docker streams prefix each frame with a channel
// and big-endian size. Forward bounded pieces, even for arbitrarily long lines.
async fn relay<R: AsyncRead + Unpin>(
    mut reader: R,
    tty: bool,
    tx: mpsc::Sender<Vec<u8>>,
) -> io::Result<()> {
    let mut buf = [0; BUFFER + 1];
    let mut remaining = 0;
    loop {
        if !tty && remaining == 0 {
            let mut head = [0; 8];
            if reader.read(&mut head[..1]).await? == 0 {
                return Ok(());
            }
            reader.read_exact(&mut head[1..]).await?;
            if !matches!(head[0], 1 | 2) || head[1..4] != [0; 3] {
                return Err(invalid());
            }
            buf[0] = head[0];
            remaining = u32::from_be_bytes([head[4], head[5], head[6], head[7]]) as usize;
            if remaining == 0 {
                continue;
            }
        }
        let count = if tty { BUFFER } else { remaining.min(BUFFER) };
        let n = reader.read(&mut buf[1..=count]).await?;
        if n == 0 {
            return if remaining == 0 {
                Ok(())
            } else {
                Err(invalid())
            };
        }
        if !tty {
            remaining -= n;
        }
        if tx.send(buf[..=n].to_vec()).await.is_err() {
            return Ok(());
        }
    }
}

fn line(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 4096
        && !raw
            .chars()
            .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

pub(super) async fn serve(socket: &mut WebSocket, session: &Session) -> io::Result<()> {
    let mut watch = timeout(CONNECT, connect(session, false)).await??;
    let mut input: Option<Pipe> = None;
    let (tx, mut rx) = mpsc::channel(8);
    // Poll in this task, with no background reader surviving timeout or logout.
    // read_exact calls in relay are never cancelled by a control message.
    let output = relay(&mut watch.output, session.target.tty, tx);
    tokio::pin!(output);
    let mut finished = false;
    let mut auth = interval(IDENTITY_CHECK);
    let idle = sleep(IDLE);
    tokio::pin!(idle);
    notice(socket, "readonly").await?;
    loop {
        tokio::select! {
            _=&mut idle=>return notice(socket,"idle").await,
            _=auth.tick()=>if !session.authorized().await{return notice(socket,"expired").await},
            result=&mut output,if !finished=>{result?;finished=true;}
            data=rx.recv()=>{
                let Some(data)=data else{return Ok(())};
                send(socket,Message::Binary(data.into())).await?;
            }
            msg=socket.recv()=>match msg{
                Some(Ok(Message::Text(text)))=>{
                    if text=="disable"{
                        input=None;
                        notice(socket,"readonly").await?;
                    }else if text.strip_prefix("enable:")==Some(session.params.id.as_str()) && input.is_none() && session.target.writable(){
                        let current=timeout(CONNECT,inspect(&session.params)).await?;
                        if !current.is_some_and(|c|c.writable() && c.started==session.target.started) || !session.authorized().await{
                            return notice(socket,"expired").await
                        }
                        input=Some(timeout(CONNECT,connect(session,true)).await??);
                        session.log("container.attach.input",true).await;
                        notice(socket,"writable").await?;
                    }else if let Some(raw)=text.strip_prefix("line:")
                        && let Some(input)=input.as_mut()
                        && line(raw){
                        if !session.authorized().await{return notice(socket,"expired").await}
                        // Never forward terminal escape sequences, Ctrl+C, Ctrl+D
                        // or a pasted script. Send exactly one explicit line.
                        let data=format!("{raw}\n");
                        timeout(Duration::from_secs(3),input.input.write_all(data.as_bytes())).await??;
                        notice(socket,"sent").await?;
                    }else{
                        notice(socket,"blocked").await?;
                        continue
                    }
                    idle.as_mut().reset(Instant::now()+IDLE);
                }
                Some(Ok(Message::Binary(_)))=>notice(socket,"blocked").await?,
                Some(Ok(Message::Ping(_)|Message::Pong(_)))=>(),
                _=>return Ok(())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_single_printable_lines() {
        for value in [
            "",
            "\x03",
            "a\x04",
            "quit\nstart",
            "\r",
            "\x1b[3m",
            "a\u{2028}b",
            &"a".repeat(4097),
        ] {
            assert!(!line(value));
        }
        assert!(line("status --name Über"));
    }

    #[tokio::test]
    async fn tty_and_multiplexed_output() {
        let (tx, mut rx) = mpsc::channel(4);
        relay(&b"abc"[..], true, tx).await.unwrap();
        assert_eq!(rx.recv().await.unwrap(), b"\x00abc");
        let (tx, mut rx) = mpsc::channel(4);
        let mut data = vec![2, 0, 0, 0, 0, 0, 0, 1, b'e', 1, 0, 0, 0, 0, 0, 0x20, 1];
        data.extend_from_slice(&[42; BUFFER + 1]);
        relay(&data[..], false, tx).await.unwrap();
        assert_eq!(rx.recv().await.unwrap(), b"\x02e");
        assert_eq!(rx.recv().await.unwrap().len(), BUFFER + 1);
        assert_eq!(rx.recv().await.unwrap(), [1, 42]);
    }

    #[tokio::test]
    async fn rejects_invalid_or_incomplete_headers() {
        for data in [&b"\x03\0\0\0\0\0\0\0"[..], &b"\x01\0"[..]] {
            let (tx, _) = mpsc::channel(4);
            assert!(relay(data, false, tx).await.is_err());
        }
    }
}
