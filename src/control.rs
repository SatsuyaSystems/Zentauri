//! Local network observations, port planning and reversible host operations.
use super::*;
use std::process::Stdio;
use tokio::{io::AsyncWriteExt, process::Command};
static EDIT: AsyncMutex<()> = AsyncMutex::const_new(());
const INVALID: &str = "Check the profile, targets and confirmation.";
const FAILED: &str = "Operation failed. Refresh the inventory and check Docker permissions.";
pub static SCHEDULE: tokio::sync::Notify = tokio::sync::Notify::const_new();
pub(crate) fn maintenance(root: &std::path::Path) -> bool {
    root.join("maintenance-profile.json")
        .try_exists()
        .unwrap_or(true)
}
pub fn known(op: &str) -> bool {
    matches!(
        op,
        "control.status"
            | "control.network"
            | "control.probe"
            | "control.reserve"
            | "control.release"
            | "control.preview"
            | "control.apply"
            | "control.sensors"
    )
}
pub(crate) fn allowed(app: &App) -> bool {
    app.unrestricted()
        && app.root() == std::path::Path::new("/data")
        && env::var("DOCKER_CONFIG").as_deref() == Ok("/data/docker")
        && env::var_os("ZENTAURI_CHANGE_FILE").is_none()
}
async fn helper(op: &str, args: &Value) -> Result<Value, String> {
    let input = serde_json::to_vec(args).map_err(|_| INVALID)?;
    if input.len() > (65536) {
        return Err(INVALID.into());
    }
    let mut child = Command::new("python3")
        .args(["-IB", "/usr/local/lib/zentauri/control.py", op])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| FAILED)?;
    child
        .stdin
        .take()
        .ok_or(FAILED)?
        .write_all(&input)
        .await
        .map_err(|_| FAILED)?;
    let seconds = if op == "control.apply" { 300 } else { 45 };
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(seconds),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| FAILED)?
    .map_err(|_| FAILED)?;
    let data: Value = serde_json::from_slice(&out.stdout).map_err(|_| FAILED)?;
    if let Some(msg) = data["error"].as_str() {
        return Err(msg.into());
    }
    Ok(data)
}

pub async fn action(app: &App, op: &str, a: &Value) -> Result<Value, String> {
    if !known(op) || !allowed(app) {
        return Err("Use an unrestricted packaged controller and the local environment.".into());
    }
    if op == "control.apply" {
        let _lock = EDIT
            .try_lock()
            .map_err(|_| "Another profile is being applied.")?;
        let preview = helper("control.preview", a).await?;
        if !preview["starts"].as_array().is_none_or(Vec::is_empty) {
            resilience::verify("default", &json!({"ids":preview["starts"]})).await?
        }
        let result = helper(op, a).await?;
        if result["mode"] == "Night" {
            SCHEDULE.notify_one();
        }
        return Ok(result);
    }
    helper(op, a).await
}
