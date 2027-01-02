//! Local, browser-only diagnostics. Only the daemon can supply mount sources.
use super::*;
use std::process::Stdio;
use tokio::process::Command;

static READING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
pub fn known(op: &str) -> bool {
    matches!(
        op,
        "inspector.overview"
            | "inspector.measure"
            | "inspector.history"
            | "inspector.diagnose"
            | "inspector.schedule"
    )
}

fn available(app: &App) -> bool {
    app.unrestricted()
        && app.root() == std::path::Path::new("/data")
        && env::var("DOCKER_CONFIG").as_deref() == Ok("/data/docker")
}

const FAILED: &str = "Could not read the Docker measurements. Check the local engine and retry.";
pub async fn action(app: &App, op: &str, args: &Value) -> Result<Value, String> {
    if !available(app) {
        return Err("Use the unrestricted local Compose controller.".into());
    }
    let root = app.root().to_owned();
    let now = jiff::Timestamp::now().as_second();
    if op == "inspector.schedule" {
        let enabled = args["enabled"]
            .as_bool()
            .ok_or("Choose a sampling preference.")?;
        return crate::timeline::sampling(&root, Some(enabled))
            .map(|_| json!({"enabled":enabled}))
            .map_err(|_| FAILED.into());
    }
    let id = field(args, "id");
    if matches!(op, "inspector.history" | "inspector.diagnose") && !engine::full_id(id) {
        return Err("Select a container by full ID.".into());
    }
    if op == "inspector.history" {
        let id = id.to_owned();
        let days = args["days"].as_i64().unwrap_or(1);
        return tokio::task::spawn_blocking(move || {
            crate::timeline::comparison(&root, &id, days, now)
        })
        .await
        .map_err(|_| FAILED)?
        .map_err(|_| FAILED.into());
    }
    let inventory = op == "inspector.overview" && args["inventory"] == true;
    let _guard = if inventory || op == "inspector.diagnose" {
        None
    } else {
        Some(READING.lock().await)
    };
    let mut cmd = Command::new("python3");
    cmd.args([
        "-IB",
        "/usr/local/lib/zentauri/inspector.py",
        if inventory { "inventory" } else { op },
    ]);
    if op == "inspector.diagnose" {
        cmd.arg(id);
    }
    let child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| FAILED)?;
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(125),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| FAILED)?
    .map_err(|_| FAILED)?;
    if !result.status.success() {
        return Err(FAILED.into());
    }
    let mut data: Value = serde_json::from_slice(&result.stdout).map_err(|_| FAILED)?;
    if !inventory && op != "inspector.diagnose" {
        data["scheduled"] =
            json!(crate::timeline::disk_sample(&root, &data, now).map_err(|_| FAILED)?);
    }
    Ok(data)
}

pub async fn tick(app: &App) {
    if !available(app) {
        return;
    }
    let now = jiff::Timestamp::now().as_second();
    if let Ok((true, last)) = crate::timeline::sampling(app.root(), None)
        && now - last >= 6 * 3600
        && action(app, "inspector.overview", &Value::Null)
            .await
            .is_err()
    {
        app.log(
            "Insights",
            "inspector.overview",
            "default",
            "",
            false,
            "scheduler",
        )
        .await;
    }
}
