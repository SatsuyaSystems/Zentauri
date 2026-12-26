//! Administrator-only local recovery jobs. No host paths or Docker arguments from the browser.
use super::*;
use std::process::Stdio;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

static RUN: AsyncMutex<()> = AsyncMutex::const_new(());
static STATUS: Mutex<Value> = Mutex::new(Value::Null);

pub fn known(op: &str) -> bool {
    matches!(
        op,
        "recovery.list" | "recovery.plan" | "recovery.apply" | "recovery.job"
    )
}

pub async fn drain() {
    drop(RUN.lock().await);
}

async fn helper(op: &str, args: &Value) -> Result<Value, String> {
    let fail =
        "Recovery service unavailable. Check the packaged controller and local Docker engine.";
    let mut child = Command::new("python3")
        .args(["-IB", "/usr/local/lib/zentauri/recovery.py", op])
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
            if op == "recovery.apply" {
                STATUS.lock().unwrap()["message"] = json!(message);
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
    if r.op == "recovery.job" {
        return Ok(json!({"job": STATUS.lock().unwrap().clone()}));
    }
    if r.op != "recovery.apply" {
        return helper(&r.op, &r.args).await;
    }
    if r.args["confirm"] != true || !r.args["review"].as_str().is_some_and(engine::full_id) {
        return Err("Review and confirm this operation first.".into());
    }
    let guard = RUN
        .try_lock()
        .map_err(|_| "A recovery operation is already running.")?;
    let action = match field(&r.args, "action") {
        "capture" | "restore" | "verify" | "delete" => field(&r.args, "action").to_owned(),
        _ => return Err("Unknown recovery operation.".into()),
    };
    let id = uuid::Uuid::new_v4().simple().to_string();
    let job = json!({"id":id,"running":true,"message":"Checking the approved selection…"});
    *STATUS.lock().unwrap() = job.clone();
    tokio::spawn(async move {
        let _guard = guard;
        let mut deploy = app.deploy.lock().await;
        let mut result = helper(&r.op, &r.args).await;
        if action == "restore"
            && let Err(e) = deploy.reload_after_restore()
        {
            result = Err(e);
        }
        drop(deploy);
        let receipt = format!("recovery.{action}");
        let target = result
            .as_ref()
            .ok()
            .and_then(|v| v["id"].as_str())
            .unwrap_or_default();
        app.log(&actor, &receipt, "default", target, result.is_ok(), &ip)
            .await;
        *STATUS.lock().unwrap() = match result {
            Ok(v) => {
                json!({"id":id,"running":false,"message":v["message"],"point":v["id"],"staged":v["staged"]})
            }
            Err(e) => json!({"id":id,"running":false,"error":true,"message":e}),
        };
    });
    Ok(job)
}
