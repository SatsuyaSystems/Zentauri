//! Privileged local database operations and portable offline recovery.
use super::*;
use std::process::Stdio;
use tokio::{io::AsyncWriteExt, process::Command};

static EDIT: AsyncMutex<()> = AsyncMutex::const_new(());
static SNAP: AsyncMutex<()> = AsyncMutex::const_new(());
static JOB: Mutex<Value> = Mutex::new(Value::Null);
const POLICY: &str = "data6-policy.json";
const FAILED: &str = "Data operation failed. Check the image tools, permissions and disk capacity.";
const BUSY: &str = "A data operation is in progress.";
pub fn known(op: &str) -> bool {
    matches!(
        op,
        "data6.list"
            | "data6.query"
            | "data6.manage"
            | "data6.tableBackup"
            | "data6.migrations"
            | "data6.policy"
            | "data6.preview"
            | "data6.transfer"
            | "data6.job"
            | "data6.diff"
            | "data6.browse"
            | "data6.extract"
    )
}
fn allowed(app: &App) -> bool {
    app.unrestricted()
        && app.root() == std::path::Path::new("/data")
        && env::var("DOCKER_CONFIG").as_deref() == Ok("/data/docker")
        && env::var_os("ZENTAURI_CHANGE_FILE").is_none()
}
pub async fn drain() {
    drop(EDIT.lock().await);
    drop(SNAP.lock().await);
}
async fn helper(op: &str, args: &Value) -> Result<Value, String> {
    let input = serde_json::to_vec(args).map_err(|_| FAILED)?;
    if input.len() > 524288 {
        return Err("Reduce the request to 512 KiB or less.".into());
    }
    let mut child = Command::new("python3")
        .args(["-IB", "/usr/local/lib/zentauri/data6.py", op])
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
    let secs = match op {
        "data6.transfer" => 7200,
        "data6.manage" | "data6.tableBackup" | "data6.preview" | "data6.diff" | "data6.extract"
        | "data6.browse" => 600,
        _ => 60,
    };
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(secs),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| FAILED)?
    .map_err(|_| FAILED)?;
    if !out.status.success() || out.stdout.len() > 4194304 {
        return Err(FAILED.into());
    }
    let data: Value = serde_json::from_slice(&out.stdout).map_err(|_| FAILED)?;
    if let Some(msg) = data["error"].as_str() {
        return Err(msg.into());
    }
    Ok(data)
}
fn enabled(app: &App) -> Result<bool, String> {
    Ok(access::read_json::<Value>(app.root(), POLICY)?.is_some_and(|p| p["enabled"] == true))
}
fn mutating(op: &str) -> bool {
    matches!(
        op,
        "deploy.save"
            | "deploy.remove"
            | "deploy.sync"
            | "deploy.rollback"
            | "deploy.rename"
            | "deploy.detach"
            | "deploy.move"
            | "workload.edit"
            | "workload.rename"
            | "workload.update"
            | "workload.rollback"
            | "workload.live"
            | "workload.discard"
            | "container.remove"
            | "storage.appPurge"
            | "storage.gamePurge"
            | "network.remove"
            | "volume.remove"
    )
}
pub async fn protect(app: &App, op: &str, context: &str, _args: &Value) -> Result<(), String> {
    if context == "default" && mutating(op) && allowed(app) && enabled(app)? {
        let _guard = SNAP.lock().await;
        helper("checkpoint", &json!({"event":op}))
            .await
            .map_err(|_| {
                "Pre-change configuration backup failed. No change was submitted. Check local storage."
            })?;
    }
    Ok(())
}

pub async fn tick(_app: &App) {
    // No scheduling is necessary. Protection is synchronous with the triggering action.
}
pub async fn action(app: &App, op: &str, a: &Value) -> Result<Value, String> {
    if !known(op) || !allowed(app) {
        return Err("Use the unrestricted local packaged controller.".into());
    }
    if op == "data6.job" {
        return Ok(JOB.lock().unwrap().clone());
    }
    if op == "data6.policy" {
        let _lock = SNAP.lock().await;
        let enabled = a["enabled"].as_bool().ok_or(FAILED)?;
        if a["confirm"] != "POLICY" {
            return Err("Confirm the backup policy change.".into());
        }
        access::save_json(app.root(), POLICY, &json!({"enabled":enabled}))?;
        return Ok(json!({"enabled":enabled}));
    }
    if op == "data6.migrations" {
        let mut list = helper(op, a).await?;
        list["enabled"] = json!(enabled(app)?);
        return Ok(list);
    }
    let lock = EDIT.try_lock().map_err(|_| BUSY)?;
    if op == "data6.transfer" {
        let id = Uuid::new_v4().simple().to_string();
        let request = a.clone();
        let state = json!({"id":id,"running":true});
        *JOB.lock().unwrap() = state.clone();
        tokio::spawn(async move {
            let _guard = lock;
            let done = helper("data6.transfer", &request).await;
            *JOB.lock().unwrap() = match done {
                Ok(data) => json!({"id":id,"running":false,"result":data}),
                Err(error) => json!({"id":id,"running":false,"error":error}),
            }
        });
        return Ok(state);
    }
    helper(op, a).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protected_changes_are_explicit() {
        assert!(mutating("deploy.save"));
        assert!(mutating("workload.edit"));
        assert!(!mutating("deploy.preview"));
        assert!(!known("data6.exec"));
        assert!(!known("checkpoint"));
    }
}
