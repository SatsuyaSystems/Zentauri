//! Approved local web and game wake rules and administrator game operations.
use super::*;
use std::process::Stdio;
use tokio::{
    io::AsyncWriteExt,
    process::{Child, Command},
};
const AGENT: &str = "/usr/local/lib/zentauri/runtime6.py";
const INVALID: &str = "Check the service, wake hours and ports.";
const FAILED: &str = "Could not read the listener. Check Docker access and refresh.";
static EDIT: AsyncMutex<()> = AsyncMutex::const_new(());
static DAEMON: AsyncMutex<Option<Child>> = AsyncMutex::const_new(None);

pub fn known(op: &str) -> bool {
    matches!(
        op,
        "runtime6.status"
            | "runtime6.save"
            | "runtime6.remove"
            | "runtime6.sample"
            | "runtime6.item"
            | "runtime6.region"
            | "runtime6.player"
            | "runtime6.icon"
    )
}

fn allowed(app: &App) -> bool {
    app.unrestricted()
        && app.root() == std::path::Path::new("/data")
        && env::var("DOCKER_CONFIG").as_deref() == Ok("/data/docker")
        && env::var_os("ZENTAURI_CHANGE_FILE").is_none()
}

fn helper(mode: &str) -> Command {
    let mut cmd = Command::new("python3");
    cmd.args(["-IB", AGENT, mode])
        .stderr(Stdio::null())
        .kill_on_drop(true);
    cmd
}
pub async fn drain() {
    if let Some(mut process) = DAEMON.lock().await.take() {
        let _ = process.kill().await;
    }
}
pub async fn tick(app: &App) {
    if !allowed(app)
        || !app.root().join("runtime6.json").is_file()
        || app.access(|a| a.setup_required()).await
    {
        return;
    }
    let mut daemon = DAEMON.lock().await;
    if daemon
        .as_mut()
        .is_some_and(|p| matches!(p.try_wait(), Ok(None)))
    {
        return;
    }
    if !access::read_json::<Vec<Value>>(app.root(), "runtime6.json")
        .is_ok_and(|r| r.is_some_and(|v| !v.is_empty()))
    {
        return;
    }
    *daemon = helper("monitor")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .spawn()
        .ok();
}
pub async fn action(app: &App, op: &str, a: &Value) -> Result<Value, String> {
    if !known(op) || !allowed(app) {
        return Err("Use the unrestricted local controller.".into());
    }
    if !matches!(op, "runtime6.status" | "runtime6.save" | "runtime6.remove") {
        return storage::game::lab(app.root(), op, a).await;
    }
    let _edit = EDIT.lock().await;
    let _storage = if op == "runtime6.save" {
        Some(storage::game::wake_guard()?)
    } else {
        None
    };
    let input = serde_json::to_vec(a).map_err(|_| INVALID)?;
    if input.len() > 8192 {
        return Err(INVALID.into());
    }
    let mut child = helper(op)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| FAILED)?;
    child
        .stdin
        .take()
        .ok_or(FAILED)?
        .write_all(&input)
        .await
        .map_err(|_| FAILED)?;
    let out = tokio::time::timeout(Duration::from_secs(40), child.wait_with_output())
        .await
        .map_err(|_| FAILED)?
        .map_err(|_| FAILED)?;
    let data: Value = serde_json::from_slice(&out.stdout).map_err(|_| FAILED)?;
    if let Some(msg) = data["error"].as_str() {
        return Err(msg.into());
    }
    tick(app).await;
    Ok(data)
}
