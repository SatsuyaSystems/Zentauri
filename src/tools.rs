//! Opt-in local operations. Only immutable IDs and typed actions cross the scheduler.
use super::*;
#[path = "players.rs"]
mod players;
pub(crate) use players::forget_game;
pub use players::play;
#[path = "flows.rs"]
mod flows;
use std::process::Stdio;
use tokio::{io::AsyncWriteExt, process::Command};

static EDIT: AsyncMutex<()> = AsyncMutex::const_new(());
static COPY: AsyncMutex<()> = AsyncMutex::const_new(());
const FILE: &str = "workflows.json";
const INVALID: &str = "Check the rule, target and confirmation.";
const FAILED: &str = "Local observation failed. Check the target and Docker permissions.";
const CTX: &str = "default";

pub fn known(op: &str) -> bool {
    matches!(
        op,
        "tools.weather"
            | "tools.doctor"
            | "tools.files"
            | "tools.ports"
            | "tools.dependencies"
            | "tools.forecast"
            | "tools.migrate"
            | "tools.status"
            | "tools.save"
            | "tools.remove"
            | "tools.playAdmin"
            | "tools.flowList"
            | "tools.flowSave"
            | "tools.flowRemove"
            | "tools.flowSimulate"
            | "tools.check"
            | "tools.crash"
    )
}
fn allowed(app: &App) -> bool {
    app.unrestricted()
        && app.root() == std::path::Path::new("/data")
        && env::var("DOCKER_CONFIG").as_deref() == Ok("/data/docker")
        && env::var_os("ZENTAURI_CHANGE_FILE").is_none()
}
fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}

async fn helper(op: &str, args: &Value) -> Result<Value, String> {
    let input = serde_json::to_vec(args).map_err(|_| INVALID)?;
    if input.len() > (if op == "tools.files" { 800000 } else { 65536 }) {
        return Err(INVALID.into());
    }
    let mut child = Command::new("python3")
        .args(["-IB", "/usr/local/lib/zentauri/operations.py", op])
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
    let seconds = if op == "tools.migrate" { 1900 } else { 45 };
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

async fn migrate(app: &App, a: &Value) -> Result<Value, String> {
    let _lock = COPY
        .try_lock()
        .map_err(|_| "Another storage migration is running.")?;
    let id = field(a, "id");
    if !engine::full_id(id) || !matches!(field(a, "kind"), "volume" | "bind") {
        return Err(INVALID.into());
    }
    let before = workloads::action(CTX, "workload.inspect", &json!({"id":id}), app.root()).await?;
    if before["running"] != false
        || before["name"] != a["confirm"]
        || before["proof"] != a["proof"]
        || before["spec"]["privileged"] == true
    {
        return Err("Stop the standalone container and reload its current settings. Privileged containers cannot be migrated.".into());
    }
    let spec = field(&before["spec"], "mounts");
    let mut mounts = Vec::new();
    let mut source = None;
    for line in spec.lines() {
        let parts: Vec<_> = line.split(':').collect();
        if parts.len() != 3 {
            return Err("Unsupported mount. Review mounts in Edit container.".into());
        }
        if parts[1] == field(a, "target") {
            source = Some(parts[0]);
            mounts.push(format!(
                "{}:{}:{}",
                field(a, "destination"),
                parts[1],
                parts[2]
            ));
        } else {
            mounts.push(line.to_owned())
        }
    }
    let old = source.ok_or(INVALID)?;
    crate::resilience::verify("default", &json!({"ids":[id],"paths":[a["destination"]]})).await?;
    let result = helper("tools.migrate", a).await?;
    if result["old"] != old || result["new"] != a["destination"] {
        return Err("Mount changed. Original data retained.".into());
    }
    let current = workloads::action(CTX, "workload.inspect", &json!({"id":id}), app.root()).await?;
    if current["proof"] != a["proof"] || current["running"] != false {
        return Err("Copy verified but container changed. Review both locations.".into());
    }
    let updated=workloads::action(CTX,"workload.edit",&json!({"id":id,"name":before["name"],"confirm":before["name"],"proof":before["proof"],"pull":false,"spec":{"mounts":mounts.join("\n")}}),app.root()).await
        .map_err(|e|format!("Copy verified. Could not switch mounts. Review both locations. {e}"))?;
    Ok(json!({"copy":result,"changed":updated}))
}

fn load(app: &App) -> Result<Vec<Value>, String> {
    Ok(access::read_json(app.root(), FILE)?.unwrap_or_default())
}
fn number(a: &Value, key: &str, min: i64, max: i64, default: i64) -> Result<i64, String> {
    let n = a
        .get(key)
        .map(|v| v.as_i64().unwrap_or(-1))
        .unwrap_or(default);
    if (min..=max).contains(&n) {
        Ok(n)
    } else {
        Err(INVALID.into())
    }
}
fn definition(a: &Value) -> Result<Value, String> {
    let (trigger, action, id, name) = (
        field(a, "trigger"),
        field(a, "action"),
        field(a, "id"),
        field(a, "name"),
    );
    let path = a["path"].as_str().unwrap_or("/");
    if path.len() > 256
        || !path.starts_with('/')
        || path.starts_with("//")
        || path.contains(['?', '#', '\\'])
        || !path.bytes().all(|c| c.is_ascii_graphic())
    {
        return Err("Use an HTTP path without a query string.".into());
    }
    if trigger == "disk" {
        if !matches!(action, "notify" | "cleanup") || name != "storage" {
            return Err(INVALID.into());
        }
    } else if !engine::full_id(id)
        || !engine::valid_name(name)
        || !matches!(
            trigger,
            "http" | "tcp" | "ping" | "health" | "restart" | "idle" | "weekly"
        )
        || !matches!(
            action,
            "notify" | "restart" | "rollback" | "backupStop" | "update" | "checkpoint" | "stop"
        )
        || (action == "backupStop" && trigger != "idle")
        || (trigger == "idle" && !matches!(action, "notify" | "checkpoint" | "backupStop"))
    {
        return Err(INVALID.into());
    }
    let limit = number(a, "limit", 1, if trigger == "disk" { 99 } else { 1440 }, 3)?;
    Ok(
        json!({"key":uuid::Uuid::new_v4().simple().to_string(),"trigger":trigger,"action":action,"name":name,
        "id":if trigger=="disk"{""}else{id},"limit":limit,"port":number(a,"port",1,65535,80)?,"path":path,
        "hour":number(a,"hour",0,23,3)?,"weekday":number(a,"weekday",0,6,0)?,
        "period":number(a,"period",1,60,1)?,"notify":a["notify"]==true,"created":now(),"next":now(),
        "state":"Waiting","points":[],"latched":false}),
    )
}

async fn game(app: &App, id: &str, op: &str) -> Result<Value, String> {
    let status = storage::action(
        CTX,
        "storage.gameStatus",
        &json!({"container":id}),
        app.root(),
    )
    .await?;
    storage::action(
        CTX,
        op,
        &json!({"container":id,"key":status["key"],"kind":"list"}),
        app.root(),
    )
    .await
}
async fn sample(app: &App, r: &Value) -> Result<Value, String> {
    if r["trigger"] == "idle" {
        let zero = players::count(app, field(r, "id")).await? == 0;
        return Ok(json!({"ok":!zero,"message":if zero{"No players"}else{"Active or unknown"}}));
    }
    helper("probe", r).await
}

async fn perform(app: &App, r: &mut Value) -> Result<(), String> {
    let id = field(r, "id").to_owned();
    let action = field(r, "action").to_owned();
    let root = app.root();
    if !id.is_empty() {
        workloads::ensure_mutable(CTX, std::slice::from_ref(&id))?;
    }
    match action.as_str() {
        "notify" => (),
        "stop" | "restart" => {
            engine::action(CTX, &format!("container.{action}"), &json!({"id":id})).await?;
        }
        "checkpoint" | "backupStop" => {
            game(app, &id, "storage.gameCheckpoint").await?;
            if action == "backupStop" && sample(app, r).await?["ok"] == false {
                engine::action(CTX, "container.stop", &json!({"id":id})).await?;
            }
        }
        "update" | "rollback" => {
            let out=workloads::action(CTX,&format!("workload.{action}"),&json!({"ids":[id],"pull":true,"backupVolumes":true,"confirm":action.to_uppercase()}),root).await?;
            let next = field(&out["changed"][0], "id");
            if !engine::full_id(next) {
                return Err(INVALID.into());
            }
            r["id"] = json!(next);
            r["points"] = json!([]);
        }
        "cleanup" => {
            local::action(CTX,"local.cleanupCache",&json!({"rule":{"kind":"cache","days":7,"exclude":"","keepGib":10},"confirm":"CACHE"}),root).await?;
        }
        _ => return Err(INVALID.into()),
    }
    Ok(())
}

fn evaluate(r: &mut Value, s: &Value, t: i64) -> bool {
    let mut bad = s["ok"] == false;
    let limit = r["limit"].as_i64().unwrap_or(3);
    let mut points = r["points"].as_array().cloned().unwrap_or_default();
    if r["trigger"] == "restart" {
        let count = s["counter"].as_i64().unwrap_or(0);
        bad = points
            .iter()
            .filter(|p| p["at"].as_i64().unwrap_or(0) >= t - 600)
            .any(|p| count - p["counter"].as_i64().unwrap_or(count) >= limit);
    }
    points.push(json!({"at":t,"ok":!bad,"ms":s["ms"],"counter":s["counter"]}));
    if points.len() > 180 {
        points.drain(0..points.len() - 180);
    }
    let failures = points.iter().rev().take_while(|p| p["ok"] == false).count() as i64;
    let trigger = match field(r, "trigger") {
        "weekly" => {
            (t / 86400 + 4) % 7 == r["weekday"].as_i64().unwrap_or(-1)
                && t / 3600 % 24 == r["hour"].as_i64().unwrap_or(-1)
        }
        "idle" => {
            if !bad || t - r["last"].as_i64().unwrap_or(0) > 180 {
                r["emptySince"] = Value::Null
            }
            if bad && r["emptySince"].is_null() {
                r["emptySince"] = json!(t)
            }
            bad && t - r["emptySince"].as_i64().unwrap_or(t) >= limit * 60
        }
        "restart" | "disk" => bad,
        _ => bad && failures >= limit,
    };
    r["points"] = json!(points);
    r["state"] = s["message"].clone();
    r["last"] = json!(t);
    r["up"] = json!(!bad);
    let fire = trigger && r["latched"] != true;
    r["latched"] = json!(trigger);
    fire
}

pub async fn action(app: &App, op: &str, a: &Value) -> Result<Value, String> {
    if !allowed(app) {
        return Err("Use the unrestricted local Compose controller.".into());
    }
    if op == "tools.playAdmin" {
        return players::admin(app, a).await;
    }
    if op.starts_with("tools.flow") {
        return flows::action(app, op, a).await;
    }
    if op == "tools.migrate" {
        return migrate(app, a).await;
    }
    if matches!(
        op,
        "tools.weather"
            | "tools.doctor"
            | "tools.files"
            | "tools.ports"
            | "tools.dependencies"
            | "tools.crash"
            | "tools.forecast"
    ) {
        return helper(op, a).await;
    }
    let _lock = EDIT
        .try_lock()
        .map_err(|_| "A scheduled check is in progress. Try again shortly.")?;
    let mut rules = load(app)?;
    if op == "tools.status" {
        return Ok(json!(rules));
    }
    if op == "tools.remove" {
        let n = rules.len();
        rules.retain(|r| r["key"] != a["key"]);
        if rules.len() == n {
            return Err(INVALID.into());
        }
    } else {
        let rule = definition(a)?;
        let result = sample(app, &rule).await?;
        if op == "tools.check" {
            return Ok(result);
        }
        if op != "tools.save" || a["confirm"] != rule["name"] || rules.len() >= 24 {
            return Err(INVALID.into());
        }
        rules.push(rule)
    }
    access::save_json(app.root(), FILE, &rules)?;
    Ok(json!(rules))
}

pub async fn tick(app: &App) {
    if !allowed(app) || crate::control::maintenance(app.root()) {
        return;
    }
    players::tick(app).await;
    flows::tick(app).await;
    let t = now();
    use std::sync::atomic::{AtomicI64, Ordering};
    static LAST_HOUR: AtomicI64 = AtomicI64::new(-1);
    if LAST_HOUR.load(Ordering::Relaxed) != t / 3600
        && helper("tools.forecast", &Value::Null).await.is_ok()
    {
        LAST_HOUR.store(t / 3600, Ordering::Relaxed);
    }
    let Ok(_lock) = EDIT.try_lock() else { return };
    let Ok(mut rules) = load(app) else { return };
    for i in 0..rules.len() {
        if rules[i]["next"].as_i64().unwrap_or(i64::MAX) > t {
            continue;
        }
        let result = sample(app, &rules[i]).await;
        let r = &mut rules[i];
        r["next"] = json!(now() + r["period"].as_i64().unwrap_or(1) * 60);
        let fire = if let Ok(s) = result {
            evaluate(r, &s, t)
        } else {
            r["state"] = json!("Unavailable · check target");
            r["emptySince"] = Value::Null;
            false
        };
        if fire {
            r["result"] = json!("Interrupted · review target");
            r["fired"] = json!(t)
        }
        if access::save_json(app.root(), FILE, &rules).is_err() {
            break;
        }
        if !fire {
            continue;
        }
        let r = &mut rules[i];
        let mut ok = perform(app, r).await.is_ok();
        r["result"] = json!(if ok {
            "Completed"
        } else {
            "Failed · check target, policies and backups"
        });
        if (r["notify"] == true || r["action"] == "notify")
            && integrations::send_alert(
                app.root(),
                &format!(
                    "Zentauri · {} · {} · {} · {}",
                    field(r, "name"),
                    field(r, "state"),
                    field(r, "action"),
                    field(r, "result")
                ),
            )
            .await
            .is_err()
        {
            r["result"] = json!(if field(r, "action") == "notify" {
                "Notification failed · check channels"
            } else if ok {
                "Completed · notification failed"
            } else {
                "Action and notification failed"
            });
            ok = false;
        }
        app.log(
            "Automation",
            "tools.trigger",
            CTX,
            field(r, "name"),
            ok,
            "scheduler",
        )
        .await;
        if access::save_json(app.root(), FILE, &rules).is_err() {
            break;
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_arbitrary_commands_or_endpoints() {
        let mut a = json!({"name":"api","id":"a".repeat(64),"trigger":"http","action":"notify"});
        assert!(definition(&a).is_ok());
        a["path"] = json!("//other");
        assert!(definition(&a).is_err());
        a["path"] = json!("/");
        a["action"] = json!("shell");
        assert!(definition(&a).is_err());
    }
    #[test]
    fn weekly_utc_and_idle_checks_require_continuity() {
        let sample = json!({"ok":true});
        let mut weekly = json!({"trigger":"weekly","weekday":0,"hour":3});
        let sunday = 3 * 86400 + 3 * 3600;
        assert!(evaluate(&mut weekly, &sample, sunday));
        assert!(!evaluate(&mut weekly, &sample, sunday + 60));
        assert!(!evaluate(&mut weekly, &sample, sunday + 3600));
        assert!(evaluate(&mut weekly, &sample, sunday + 7 * 86400));

        let mut idle = json!({"trigger":"idle","limit":2});
        let empty = json!({"ok":false});
        assert!(!evaluate(&mut idle, &empty, 1000));
        assert!(!evaluate(&mut idle, &empty, 1300));
        assert!(!evaluate(&mut idle, &empty, 1360));
        assert!(evaluate(&mut idle, &empty, 1420));
        assert!(!evaluate(&mut idle, &sample, 1480));
        assert_eq!(idle["emptySince"], Value::Null);
    }

    #[test]
    fn restart_window_only_counts_recent_increments() {
        let mut r = json!({"trigger":"restart","limit":3});
        for (t, n, fire) in [
            (0, 1, false),
            (601, 4, false),
            (661, 6, false),
            (721, 7, true),
            (781, 8, false),
            (1500, 8, false),
        ] {
            assert_eq!(evaluate(&mut r, &json!({"ok":true,"counter":n}), t), fire);
        }
    }

    #[test]
    fn failure_edges_rearm_only_after_recovery() {
        let mut rule = json!({"limit":2,"trigger":"tcp"});
        let failed = json!({"ok":false});
        assert!(!evaluate(&mut rule, &failed, 100));
        assert!(evaluate(&mut rule, &failed, 160));
        assert!(!evaluate(&mut rule, &failed, 220));
        assert!(!evaluate(&mut rule, &json!({"ok":true}), 280));
        assert!(!evaluate(&mut rule, &failed, 340));
        assert!(evaluate(&mut rule, &failed, 400));
    }
}
