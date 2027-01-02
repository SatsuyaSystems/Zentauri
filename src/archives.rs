//! Administrator-only local archive jobs. Never write submitted credentials to job state or audit.
use super::*;
use std::process::Stdio;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

static RUN: AsyncMutex<()> = AsyncMutex::const_new(());
static STATUS: Mutex<Value> = Mutex::new(Value::Null);
// Approval is deliberately lost on controller restart or failover.
static LAB: Mutex<Value> = Mutex::new(Value::Null);

pub fn known(op: &str) -> bool {
    matches!(
        op,
        "archives.list"
            | "archives.files"
            | "archives.job"
            | "archives.run"
            | "archives.retention"
            | "archives.lab"
            | "archives.schedule"
            | "archives.cancel"
    )
}

pub async fn drain() {
    drop(RUN.lock().await);
}

async fn helper(op: &str, args: &Value) -> Result<Value, String> {
    let fail = "Archive service unavailable. Check the packaged controller and backup destination.";
    let path = if matches!(op, "trial" | "verify" | "ready") {
        "/usr/local/lib/zentauri/upgrade_lab.py"
    } else {
        "/usr/local/lib/zentauri/archives.py"
    };
    let mut child = Command::new("python3")
        .args(["-IB", path, op])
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
        .write_all(args.to_string().as_bytes())
        .await
        .map_err(|_| fail)?;
    let mut lines = BufReader::new(child.stdout.take().ok_or(fail)?).lines();
    let mut result = Value::Null;
    while let Some(line) = lines.next_line().await.map_err(|_| fail)? {
        let v: Value = serde_json::from_str(&line).map_err(|_| fail)?;
        if let Some(message) = v["progress"].as_str() {
            if op == "archives.run" {
                STATUS.lock().unwrap()["message"] = json!(message);
            } else if op == "trial" {
                LAB.lock().unwrap()["message"] = json!(message);
            }
        } else {
            result = v;
        }
    }
    if !child.wait().await.map_err(|_| fail)?.success() || !result.is_object() {
        return Err(fail.into());
    }
    if let Some(err) = result["error"].as_str() {
        return Err(err.into());
    }
    Ok(result)
}

pub async fn run(app: Shared, r: Request, actor: String, ip: String) -> Result<Value, String> {
    if r.context != "default" || app.root() != std::path::Path::new("/data") || !app.unrestricted()
    {
        return Err(
            "Use the unrestricted local Compose controller and the default environment.".into(),
        );
    }
    if r.op == "archives.job" {
        return Ok(json!({"job": STATUS.lock().unwrap().clone()}));
    }
    if r.op == "archives.lab" {
        return Ok(json!({"trial":LAB.lock().unwrap().clone()}));
    }
    if !known(&r.op) || !r.args.is_object() || r.args.to_string().len() > 32768 {
        return Err("Invalid archive request.".into());
    }
    // A long archive job must not prevent cancellation of a pending window.
    if matches!(r.op.as_str(), "archives.schedule" | "archives.cancel") {
        let next = approve(&r.op, &r.args)?;
        app.log(&actor, &r.op, "default", field(&next, "id"), true, &ip)
            .await;
        if r.op == "archives.schedule" && r.args["start"] == 0 {
            tokio::spawn(async move {
                tick(&app).await;
            });
        }
        return Ok(next);
    }
    let guard = RUN
        .try_lock()
        .map_err(|_| "An archive operation is already running.")?;
    if r.op != "archives.run" {
        return helper(&r.op, &r.args).await;
    }
    if r.args["confirm"] != true {
        return Err("Confirm this operation first.".into());
    }
    let action = match field(&r.args, "action") {
        "init" | "capture" | "extract" | "stage" | "test" | "trial" | "replay" | "retain"
        | "replicate" => field(&r.args, "action").to_owned(),
        _ => return Err("Unknown archive operation.".into()),
    };
    let id = uuid::Uuid::new_v4().simple().to_string();
    if action == "trial" {
        let current =
            json!({"phase":"testing","ticket":id,"message":"Checking container and local image…"});
        {
            let mut state = LAB.lock().unwrap();
            if state["phase"] == "scheduled" {
                return Err("Cancel the scheduled update first.".into());
            }
            *state = current.clone();
        }
        tokio::spawn(async move {
            let _guard = guard;
            let result = helper("trial", &r.args).await;
            let passed = result.as_ref().is_ok_and(|v| v["passed"] == true);
            let mut state = result.unwrap_or_else(|e| json!({"message":e}));
            state["phase"] = json!(if passed { "ready" } else { "failed" });
            state["ticket"] = json!(id);
            state["tested"] = json!(now());
            *LAB.lock().unwrap() = state;
            app.log(&actor, "archives.trial", "default", "", passed, &ip)
                .await;
        });
        return Ok(current);
    }
    let job =
        json!({"id":id,"action":action,"running":true,"message":"Opening the archive repository…"});
    *STATUS.lock().unwrap() = job.clone();
    tokio::spawn(async move {
        let _guard = guard;
        let result = if action == "capture" {
            // Serialize snapshots with managed deployments and local recovery.
            let _deploy = app.deploy.lock().await;
            helper(&r.op, &r.args).await
        } else {
            helper(&r.op, &r.args).await
        };
        let receipt = format!("archives.{action}");
        app.log(&actor, &receipt, "default", "", result.is_ok(), &ip)
            .await;
        *STATUS.lock().unwrap() = match result {
            Ok(v) => {
                json!({"id":id,"action":action,"running":false,"message":v["message"],"snapshot":v["id"],"path":v["path"],"added":v["added"],"total":v["total"]})
            }
            Err(err) => json!({"id":id,"action":action,"running":false,"error":true,"message":err}),
        };
    });
    Ok(job)
}
fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}

fn approve(op: &str, args: &Value) -> Result<Value, String> {
    let mut lab = LAB.lock().unwrap();
    if !args["ticket"].is_string() || lab["ticket"] != args["ticket"] {
        return Err("The test result changed. Review the current result.".into());
    }
    if op == "archives.cancel" && lab["phase"] == "scheduled" {
        lab["phase"] = json!("ready");
        lab["message"] = json!("Maintenance canceled. The test result is still available.");
        return Ok(lab.clone());
    }
    let t = now();
    let start = match args["start"].as_i64() {
        Some(0) => t,
        Some(n) => n,
        None => -1,
    };
    let duration = args["minutes"].as_i64().unwrap_or_default();
    if op != "archives.schedule"
        || lab["phase"] != "ready"
        || lab["passed"] != true
        || args["confirm"] != lab["name"]
        || start < t
        || start > lab["tested"].as_i64().unwrap_or_default() + 7 * 86400
        || !(5..=240).contains(&duration)
    {
        return Err("Confirm the tested name and a 5–240 minute window within seven days of the successful test.".into());
    }
    lab["phase"] = json!("scheduled");
    lab["start"] = json!(start);
    lab["until"] = json!(start + duration * 60);
    lab["message"] = json!(
        "Approved for the maintenance window. Restarting the controller cancels this approval."
    );
    Ok(lab.clone())
}

async fn install(app: &App, trial: &Value) -> Result<String, String> {
    helper("verify", trial).await?;
    if now() >= trial["until"].as_i64().unwrap_or_default() {
        return Err("The maintenance window expired.".into());
    }
    let result=workloads::action("default","workload.update",&json!({
     "ids":[trial["id"]],"pull":false,"backupVolumes":true,"confirm":"UPDATE","expectedImage":trial["image"]
 }),app.root()).await?;
    let next = field(&result["changed"][0], "id");
    if !engine::full_id(next) {
        return Err("Check the replacement and its rollback point.".into());
    }
    let mut check = trial.clone();
    check["replacement"] = json!(next);
    if helper("ready", &check).await.is_ok_and(|v| v["ok"] == true) {
        return Ok(
            "Updated and verified. The previous container is available for rollback.".into(),
        );
    }
    workloads::action("default","workload.rollback",&json!({
     "ids":[next],"pull":false,"confirm":"ROLLBACK","expectedImage":trial["previous"]
 }),app.root()).await.map_err(|_|"Application check and automatic rollback failed. Review the current container and recovery points.")?;
    Err("The application check failed. The previous container was restored. Review any data changes.".into())
}

pub async fn tick(app: &App) {
    if crate::control::maintenance(app.root())
        || !app.unrestricted()
        || app.root() != std::path::Path::new("/data")
    {
        return;
    }
    let Ok(_guard) = RUN.try_lock() else { return };
    let trial = {
        let mut lab = LAB.lock().unwrap();
        if lab["phase"] != "scheduled" || now() < lab["start"].as_i64().unwrap_or_default() {
            return;
        }
        lab["phase"] = json!("running");
        lab["message"] = json!("Revalidating the test and updating the live container…");
        lab.clone()
    };
    let result = install(app, &trial).await;
    let ok = result.is_ok();
    {
        let mut lab = LAB.lock().unwrap();
        lab["phase"] = json!(if ok { "complete" } else { "failed" });
        lab["message"] = json!(result.unwrap_or_else(|e| e));
    }
    app.log(
        "Update lab",
        "archives.install",
        "default",
        field(&trial, "id"),
        ok,
        "scheduler",
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maintenance_requires_fresh_success_and_explicit_approval() {
        let start = now();
        *LAB.lock().unwrap() = json!({
            "name":"demo", "ticket":"ok", "tested":start, "phase":"ready", "passed":true
        });
        let request = json!({"ticket":"ok", "confirm":"demo", "minutes":15, "start":start+1800});
        for (field, invalid) in [
            ("ticket", json!("old")),
            ("confirm", json!("other")),
            ("minutes", json!(4)),
            ("minutes", json!(241)),
            ("start", json!(start - 1)),
            ("start", json!(start + 7 * 86400 + 1)),
        ] {
            let mut denied = request.clone();
            denied[field] = invalid;
            assert!(approve("archives.schedule", &denied).is_err());
        }
        let window = approve("archives.schedule", &request).unwrap();
        assert_eq!(window["phase"], "scheduled");
        assert_eq!(window["until"], start + 2700);
        assert!(approve("archives.schedule", &request).is_err());
        let cancel = approve("archives.cancel", &request).unwrap();
        assert_eq!(cancel["phase"], "ready");
        LAB.lock().unwrap()["passed"] = json!(false);
        assert!(approve("archives.schedule", &request).is_err());
        *LAB.lock().unwrap() = Value::Null;
    }
}
