//! Local-only app routes. The home companion has no access to Docker.
use super::{App, Arc, Value};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};

pub(super) fn known(op: &str) -> bool {
    matches!(op, "sites.status" | "sites.save")
}

fn available(app: &App) -> bool {
    app.unrestricted()
        && !app.git_only
        && app.root() == Path::new("/data")
        && std::env::var("ZENTAURI_MANAGE_HOME").as_deref() == Ok("1")
}

pub(super) async fn action(app: &App, op: &str, args: &Value) -> Result<Value, String> {
    if !known(op) || !available(app) {
        return Err("Use the unrestricted Compose controller with managed network access.".into());
    }
    bridge(op, args).await
}

// The marker is created by the companion on opt-in. If the controller stops
// refreshing the lease, the companion closes its app and DNS listeners.
pub(super) async fn monitor(app: Arc<App>) {
    if !available(&app) {
        return;
    }
    loop {
        if Path::new("/run/zentauri-home/sites.enabled").is_file() {
            let _ = bridge("sites.sync", &serde_json::json!({})).await;
        }
        tokio::time::sleep(Duration::from_secs(10)).await;
    }
}

async fn bridge(op: &str, args: &Value) -> Result<Value, String> {
    let body = serde_json::to_vec(args).map_err(|_| "Invalid app proxy settings.")?;
    if body.len() > 16384 || !args.is_object() {
        return Err("Invalid app proxy settings.".into());
    }
    let fail = "App proxy unavailable. Check network access and the local Docker engine.";
    let mut child = Command::new("python3")
        .args(["-B", "/app/sites_bridge.py", op])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| fail)?;
    let result = tokio::time::timeout(Duration::from_secs(25), async {
        child
            .stdin
            .take()
            .ok_or(fail)?
            .write_all(&body)
            .await
            .map_err(|_| fail)?;
        child.wait_with_output().await.map_err(|_| fail)
    })
    .await
    .map_err(|_| "App proxy timed out. Refresh the status.")??;
    if !result.status.success() {
        return Err(fail.into());
    }
    let data: Value = serde_json::from_slice(&result.stdout).map_err(|_| fail)?;
    if let Some(message) = data["error"].as_str() {
        return Err(message.to_owned());
    }
    Ok(data)
}
