//! Controller update is a global browser-only operation. No private keys cross the API.
use super::*;
use std::process::Stdio;
use tokio::{io::AsyncWriteExt, process::Command};

pub fn known(op: &str) -> bool {
    matches!(
        op,
        "controller.status" | "controller.check" | "controller.install"
    )
}

pub async fn action(app: &App, op: &str, args: &Value) -> Result<Value, String> {
    if !app.unrestricted()
        || app.root() != std::path::Path::new("/data")
        || env::var("DOCKER_CONFIG").as_deref() != Ok("/data/docker")
    {
        return Err("Use the unrestricted Compose controller for updates.".into());
    }
    let body = serde_json::to_vec(args).map_err(|_| "Invalid request.")?;
    if body.len() > 4096 {
        return Err("Invalid update request.".into());
    }
    let fail = "Controller update failed. Check the controller and Docker configuration.";
    let mut child = Command::new("python3")
        .env("ZENTAURI_VERSION", env!("CARGO_PKG_VERSION"))
        .args(["-IB", "/usr/local/lib/zentauri/controller_update.py", op])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| fail)?;
    child
        .stdin
        .take()
        .ok_or(fail)?
        .write_all(&body)
        .await
        .map_err(|_| fail)?;
    let result = tokio::time::timeout(std::time::Duration::from_secs(60), child.wait_with_output())
        .await
        .map_err(|_| "Controller update timed out. Refresh the Update Center.")?
        .map_err(|_| fail)?;
    if !result.status.success() {
        return Err(fail.into());
    }
    let data: Value = serde_json::from_slice(&result.stdout).map_err(|_| fail)?;
    if let Some(message) = data["error"].as_str() {
        return Err(message.to_owned());
    }
    Ok(data)
}
