//! Opt-in local storage and recovery. No Docker mutation arguments come from scheduled requests.
use super::*;
use std::path::Path;
use std::process::Stdio;
use tokio::{io::AsyncWriteExt, process::Command};

static RUN: AsyncMutex<()> = AsyncMutex::const_new(());
const FAIL: &str =
    "Recovery service unavailable. Check the packaged controller and local Docker engine.";
const UNSUPPORTED: &str = "Select a deployed editor stack with standard App Store bind mounts, no overrides or automatic updates.";

pub fn known(op: &str) -> bool {
    matches!(
        op,
        "resilience.guard"
            | "resilience.measure"
            | "resilience.move"
            | "resilience.preview"
            | "resilience.health"
            | "resilience.retire"
            | "resilience.status"
            | "resilience.policy"
            | "resilience.resume"
            | "resilience.drill"
            | "resilience.schedule"
    )
}

pub async fn drain() {
    drop(RUN.lock().await);
}

pub(crate) fn enabled(context: &str) -> bool {
    context == "default"
        && std::env::var("DOCKER_CONFIG").as_deref() == Ok("/data/docker")
        && Path::new("/data/drive-guards.json")
            .symlink_metadata()
            .err()
            .is_none_or(|e| e.kind() != std::io::ErrorKind::NotFound)
}

pub(crate) async fn verify(context: &str, args: &Value) -> Result<(), String> {
    if enabled(context) {
        helper("verify", args).await?;
    }
    Ok(())
}

async fn helper(op: &str, args: &Value) -> Result<Value, String> {
    let mut child = Command::new("python3")
        .args(["-IB", "/usr/local/lib/zentauri/resilience.py", op])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| FAIL)?;
    child
        .stdin
        .take()
        .ok_or(FAIL)?
        .write_all(args.to_string().as_bytes())
        .await
        .map_err(|_| FAIL)?;
    let result = child.wait_with_output().await.map_err(|_| FAIL)?;
    if !result.status.success() || result.stdout.len() > 8 * 1024 * 1024 {
        return Err(FAIL.into());
    }
    let data: Value = serde_json::from_slice(&result.stdout).map_err(|_| FAIL)?;
    if let Some(message) = data["error"].as_str() {
        return Err(message.into());
    }
    Ok(data)
}

fn moved_yaml(yaml: &str, src: &str, dest: &str) -> Result<String, String> {
    if !dest.starts_with('/')
        || dest.len() > 240
        || dest.ends_with('/')
        || dest
            .split('/')
            .skip(1)
            .any(|s| matches!(s, "" | ".." | "."))
        || !dest
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/._-".contains(&b))
    {
        return Err("Choose an existing empty directory using a simple absolute path.".into());
    }
    // App Store editor sources use Compose JSON. Restrict changes to exact
    // service bind mounts. Never rewrite a command, secret, label or variable.
    let mut model: Value = serde_json::from_str(yaml).map_err(|_| UNSUPPORTED)?;
    let mut count = 0;
    for service in model["services"]
        .as_object_mut()
        .ok_or(UNSUPPORTED)?
        .values_mut()
    {
        if service.get("volumes").is_none() {
            continue;
        }
        for mount in service["volumes"].as_array_mut().ok_or(UNSUPPORTED)? {
            if mount["type"] != "bind" || mount["bind"]["create_host_path"] != false {
                return Err(UNSUPPORTED.into());
            }
            let suffix = mount["source"]
                .as_str()
                .and_then(|path| path.strip_prefix(src))
                .ok_or(UNSUPPORTED)?;
            if !matches!(
                suffix,
                "/data" | "/config" | "/database" | "/cache" | "/media" | "/queue" | "/models"
            ) {
                return Err(UNSUPPORTED.into());
            }
            count += 1;
            mount["source"] = json!(format!("{dest}{suffix}"));
        }
    }
    if count == 0 {
        return Err(UNSUPPORTED.into());
    }
    serde_json::to_string_pretty(&model).map_err(|_| UNSUPPORTED.into())
}

async fn relocate(app: &App, args: &Value, apply: bool) -> Result<Value, String> {
    let mut deploy = app.deploy.lock().await;
    let mut req = deploy
        .action_as("default", "deploy.details", args, "Recovery", true)
        .await?;
    if req["source"] != "editor"
        || req["imported"] == true
        || req["status"] != "deployed"
        || req["webhookEnabled"] == true
        || req["overrides"].as_array().is_some_and(|v| !v.is_empty())
        || req["interval"].as_u64().unwrap_or_default() > 0
        || req["safeUpdate"] == true
    {
        return Err(UNSUPPORTED.into());
    }
    let src = format!("/srv/zentauri/apps/{}", field(args, "name"));
    let dest = field(args, "destination");
    req["yaml"] = json!(moved_yaml(field(&req, "yaml"), &src, dest)?);
    req["action"] = json!("save");
    req["expectedRevision"] = req["currentRevision"].clone();
    let plan = deploy
        .action_as("default", "deploy.preview", &req, "Recovery", true)
        .await?;
    if !plan["review"].is_string() || plan["orphans"].as_u64().unwrap_or_default() > 0 {
        return Err(UNSUPPORTED.into());
    }
    if !apply {
        return Ok(
            json!({"review":plan["review"],"source":src,"destination":dest,"revision":req["expectedRevision"]}),
        );
    }
    if args["review"] != plan["review"] || args["revision"] != req["expectedRevision"] {
        return Err("Project changed. Review the move again.".into());
    }
    req["review"] = plan["review"].clone();
    let result = helper("move", args).await?;
    deploy.action_as("default","deploy.save",&req,"Recovery",true).await
        .map_err(|_|"Copy verified, but deployment did not finish. Check the stack and retained source before retrying.")?;
    drop(deploy);
    let status = helper("health", args).await?;
    Ok(json!({"copied":result,"healthy":status["healthy"]}))
}

async fn repair(request: &Value) -> Result<(), String> {
    let id = field(request, "id");
    let op = match field(request, "action") {
        "restart" => "container.restart",
        "stop" => "container.stop",
        "start" => "container.start",
        _ => return Err(FAIL.into()),
    };
    workloads::ensure_mutable("default", &[id.to_owned()])?;
    engine::action("default", op, &json!({"id":id})).await?;
    Ok(())
}

pub async fn action(app: &App, op: &str, args: &Value) -> Result<Value, String> {
    if !app.unrestricted()
        || app.root() != Path::new("/data")
        || std::env::var("DOCKER_CONFIG").as_deref() != Ok("/data/docker")
        || std::env::var_os("ZENTAURI_CHANGE_FILE").is_some()
        || !known(op)
    {
        return Err(FAIL.into());
    }
    let _guard = RUN
        .try_lock()
        .map_err(|_| "Another Recovery check is active. Try again shortly.")?;
    match op {
        "resilience.move" | "resilience.preview" => {
            relocate(app, args, op == "resilience.move").await
        }
        "resilience.resume" => {
            let mut item = helper("resume", args).await?;
            let result = if item["action"] == "rearm" {
                Ok(())
            } else {
                repair(&item).await
            };
            item["ok"] = json!(result.is_ok());
            helper("result", &item).await?;
            result.map(|_| json!({}))
        }
        _ => helper(&op[11..], args).await,
    }
}

pub async fn tick(app: &App) {
    if !app.unrestricted()
        || app.root() != Path::new("/data")
        || std::env::var("DOCKER_CONFIG").as_deref() != Ok("/data/docker")
        || std::env::var_os("ZENTAURI_CHANGE_FILE").is_some()
        || crate::control::maintenance(app.root())
        || !app.root().join("resilience.json").exists()
    {
        return;
    }
    let Ok(_guard) = RUN.try_lock() else { return };
    let Ok(status) = helper("tick", &json!({})).await else {
        return;
    };
    for request in status["repairs"].as_array().into_iter().flatten() {
        if crate::control::maintenance(app.root()) {
            break;
        }
        let mut item = request.clone();
        let ok = repair(request).await.is_ok();
        item["ok"] = json!(ok);
        let _ = helper("result", &item).await;
        app.log(
            "Recovery",
            &format!("resilience.{}", field(request, "action")),
            "default",
            field(request, "id"),
            ok,
            "scheduler",
        )
        .await;
    }
    if status["drill"] == true {
        let ok = helper("scheduled", &json!({}))
            .await
            .is_ok_and(|v| v["passed"] == true);
        app.log(
            "Recovery",
            "resilience.drill",
            "default",
            "",
            ok,
            "scheduler",
        )
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_replace_supported_mount_lines() {
        let src = "/srv/zentauri/apps/db";
        let target = "/mnt/drive/db";
        let yaml = json!({"services":{"db":{"command":src,"volumes":[{"type":"bind",
            "source":format!("{src}/data"),"bind":{"create_host_path":false}}]}}})
        .to_string();
        let changed: Value =
            serde_json::from_str(&moved_yaml(&yaml, src, target).unwrap()).unwrap();
        assert_eq!(
            changed["services"]["db"]["volumes"][0]["source"],
            "/mnt/drive/db/data"
        );
        assert_eq!(changed["services"]["db"]["command"], src);
        assert!(moved_yaml("SECRET=/srv/zentauri/apps/db/data", src, target).is_err());
        assert!(moved_yaml(&yaml, src, "/mnt/../../etc").is_err());
        assert!(moved_yaml(&yaml.replace("/data", "/other"), src, target).is_err());
        assert!(!known("resilience.result"));
        assert!(!enabled("another"));
    }
}
