//! Monitoring, release gates, traffic handoff and opt-in homelab controls.
use super::*;
use std::path::Path as FsPath;
use std::process::Stdio;
use tokio::{io::AsyncWriteExt, process::Command};

static EDIT: AsyncMutex<()> = AsyncMutex::const_new(());
static POLICY: Mutex<()> = Mutex::new(());
const PROFILE: &str = "infra6.json";
const RELEASES: &str = "release-policy.json";
const SEEN: &str = "release-seen.json";
const TRIAL: &str = "infra6-trial.json";
const INVALID: &str = "Refresh the targets and check your confirmation.";
const FAILED: &str = "Cannot complete this operation. Check Docker and the selected services.";
const CTX: &str = "default";

fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}
fn available(app: &App) -> bool {
    control::allowed(app) && !app.git_only
}
pub fn known(op: &str) -> bool {
    matches!(
        op,
        "infra6.status"
            | "infra6.telemetry"
            | "infra6.catalog"
            | "infra6.policy"
            | "infra6.trial"
            | "infra6.switch"
            | "infra6.schedule"
            | "infra6.device"
            | "infra6.request"
    )
}
async fn helper(op: &str, args: &Value) -> Result<Value, String> {
    let input = serde_json::to_vec(args).map_err(|_| INVALID)?;
    if input.len() > 32768 {
        return Err(INVALID.into());
    }
    let mut child = Command::new("python3")
        .args(["-IB", "/usr/local/lib/zentauri/infra6.py", op])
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
    let out = tokio::time::timeout(
        Duration::from_secs(if op == "infra6.trial" { 380 } else { 46 }),
        child.wait_with_output(),
    )
    .await
    .map_err(|_| FAILED)?
    .map_err(|_| FAILED)?;
    let result: Value = serde_json::from_slice(&out.stdout).map_err(|_| FAILED)?;
    if let Some(msg) = result["error"].as_str() {
        return Err(msg.into());
    }
    Ok(result)
}

fn window(root: &FsPath, id: &str, start: i64, end: i64) -> rusqlite::Result<Value> {
    use rusqlite::{Connection, OpenFlags, params};
    let file = root.join("timeline.sqlite3");
    if !file.is_file() {
        return Ok(json!({"points":[],"events":[],"start":start,"end":end,"bucket":60}));
    }
    let db = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(2))?;
    let bucket = ((end - start) / 360).max(60);
    let mut q=db.prepare("SELECT min(at),max(cpu),max(ram),max(restarts),max(health='unhealthy'),min(state='running'),max(rx),max(tx) FROM samples WHERE ctx='default' AND id=?1 AND at BETWEEN ?2 AND ?3 GROUP BY (at-?2)/?4 ORDER BY min(at)")?;
    let points=q.query_map(params![id,start,end,bucket],|r|Ok(json!({
 "time":r.get::<_,i64>(0)?,"cpu":r.get::<_,Option<f64>>(1)?,"memory":r.get::<_,Option<i64>>(2)?,
 "restarts":r.get::<_,Option<i64>>(3)?,"unhealthy":r.get::<_,bool>(4)?,"running":r.get::<_,bool>(5)?,
 "rx":r.get::<_,Option<i64>>(6)?,"tx":r.get::<_,Option<i64>>(7)?
 })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut q=db.prepare("SELECT at,kind FROM events WHERE ctx='default' AND id=?1 AND at BETWEEN ?2 AND ?3 ORDER BY at DESC LIMIT 200")?;
    let events = q
        .query_map(params![id, start, end], |r| {
            Ok(json!({"time":r.get::<_,i64>(0)?,"op":r.get::<_,String>(1)?}))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"points":points,"events":events,"bucket":bucket,"start":start,"end":end}))
}

fn load(root: &FsPath, file: &str) -> Result<Value, String> {
    Ok(access::read_json(root, file)?.unwrap_or(Value::Null))
}
fn digest(s: &str) -> bool {
    s.strip_prefix("sha256:").is_some_and(engine::full_id)
}
fn release_policy(root: &FsPath, args: &Value) -> Result<Value, String> {
    let _guard = POLICY.lock().map_err(|_| FAILED)?;
    if args["confirm"] != "POLICY" {
        return Err(INVALID.into());
    }
    let hours = args["hours"]
        .as_u64()
        .filter(|v| *v <= 2160)
        .ok_or(INVALID)?;
    let skip = args["skip"]
        .as_array()
        .filter(|s| s.len() <= 128)
        .ok_or(INVALID)?;
    for val in skip {
        let pattern = val.as_str().ok_or(INVALID)?;
        if !digest(pattern) {
            engine::tag_parts(pattern)?;
        }
    }
    let value = json!({"hours":hours,"skip":skip});
    access::save_json(root, RELEASES, &value)?;
    Ok(value)
}
pub(crate) fn release_active(root: &FsPath) -> Result<bool, String> {
    let p = load(root, RELEASES)?;
    Ok(p["hours"].as_u64().unwrap_or(0) > 0 || p["skip"].as_array().is_some_and(|s| !s.is_empty()))
}
/// Use the first locally observed immutable digest. No digest is treated as a tag date.
pub(crate) fn gate(root: &FsPath, image: &str, remote: &str) -> Result<(), String> {
    let _guard = POLICY.lock().map_err(|_| FAILED)?;
    let p = load(root, RELEASES)?;
    if p.is_null() {
        return Ok(());
    }
    let hours = p["hours"].as_u64().filter(|v| *v <= 2160).ok_or(INVALID)? as i64;
    let skip = p["skip"].as_array().ok_or(INVALID)?;
    if skip.iter().any(|v| v == image || v == remote) {
        return Err("Automatic update held by Update lab exclusion.".into());
    }
    if hours == 0 {
        return Ok(());
    }
    if !digest(remote) {
        return Err("Cannot age an unknown registry digest.".into());
    }
    let mut seen: std::collections::BTreeMap<String, i64> =
        access::read_json(root, SEEN)?.unwrap_or_default();
    let stamp = now();
    if seen.get(remote).is_none_or(|v| *v > stamp) {
        seen.retain(|_, at| *at <= stamp);
        if seen.len() >= 4096
            && let Some(old) = seen
                .iter()
                .min_by_key(|(_, time)| *time)
                .map(|(key, _)| key.clone())
        {
            seen.remove(&old);
        }
        seen.insert(remote.to_owned(), stamp);
        access::save_json(root, SEEN, &seen)?;
    }
    if stamp.saturating_sub(seen[remote]) < hours * 3600 {
        return Err("Automatic update held until the minimum digest age has elapsed.".into());
    }
    Ok(())
}

fn redirect(status: &Value, label: &str, from: &str, to: &str) -> Result<Value, String> {
    let mut replaced = false;
    if status["state"] != "active"
        || from == to
        || !status["targets"]
            .as_array()
            .is_some_and(|t| t.iter().any(|r| r["id"] == to) && t.iter().any(|r| r["id"] == from))
    {
        return Err("Check both running targets and the active HTTPS route.".into());
    }
    let routes = status["routes"]
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .map(|route| {
            let mut target = field(route, "target");
            if route["label"] == label && target == from {
                replaced = true;
                target = to;
            }
            json!({"user":route["user"],"password":"","label":route["label"],"target":target})
        })
        .collect::<Vec<_>>();
    if !replaced {
        return Err("The app route changed. Review it again.".into());
    }
    Ok(
        json!({"revision":status["revision"],"networkRevision":status["networkRevision"],"enabled":true,"port":status["port"],"dns":status["dns"],"dnsPort":status["dnsPort"],"routes":routes}),
    )
}

async fn switch(app: &App, args: &Value) -> Result<Value, String> {
    let trial = load(app.root(), TRIAL)?;
    let now = now();
    if trial["time"]
        .as_i64()
        .is_none_or(|time| time > now || time < now - 1800)
        || trial["proof"] != args["proof"]
        || trial["passed"] != true
    {
        return Err("Run a fresh isolated test for the green project first.".into());
    }
    let label = field(args, "label");
    let from = field(args, "from");
    let to = field(args, "to");
    if label.is_empty() || label != field(args, "confirm") {
        return Err(INVALID.into());
    }
    let verify = json!({"trial":trial,"target":to});
    let status = sites::action(app, "sites.status", &json!({})).await?;
    if status["revision"] != args["revision"]
        || status["networkRevision"] != args["networkRevision"]
    {
        return Err(INVALID.into());
    }
    let planned = redirect(&status, label, from, to)?;
    helper("check", &verify).await?;
    let next = sites::action(app, "sites.save", &planned).await?;
    for _ in 0..3 {
        tokio::time::sleep(Duration::from_secs(3)).await;
        if next["state"] != "active" || helper("check", &verify).await.is_err() {
            let undo = redirect(&next, label, to, from).map_err(
                |_| "Green failed. Check App proxy and restore the previous route manually.",
            )?;
            sites::action(app, "sites.save", &undo)
                .await
                .map_err(|_| "Green failed and the route changed. Verify App proxy immediately.")?;
            return Err("Green failed readiness. The proxy route was restored to blue.".into());
        }
    }
    Ok(json!({"switched":true}))
}

fn fresh(metrics: &Value) -> bool {
    let stamp = now();
    metrics["at"]
        .as_i64()
        .is_some_and(|t| t <= stamp + 5 && t >= stamp - 150)
}

async fn schedule(app: &App, args: &Value) -> Result<Value, String> {
    let current = load(app.root(), PROFILE)?;
    if current["owner"].is_object()
        && current["owner"] == control::action(app, "control.status", &json!({})).await?["active"]
    {
        return Err(
            "Wait for the managed profile to return to Normal or restore it in Host Manager first."
                .into(),
        );
    }
    if args["confirm"] != "SCHEDULE" {
        return Err(INVALID.into());
    }
    if args["disable"] == true {
        access::save_json(app.root(), PROFILE, &Value::Null)?;
        return Ok(json!({"disabled":true}));
    }
    let mode = field(args, "mode");
    if !matches!(mode, "Gaming" | "Night" | "Budget" | "Power Saving") {
        return Err(INVALID.into());
    }
    let auto = args["game"] == true;
    if auto {
        let host = control::action(app, "control.sensors", &json!({})).await?;
        if !fresh(&host) || !host["gaming"].is_boolean() {
            return Err("Configure game detection and refresh the host snapshot first.".into());
        }
    }
    if auto && mode != "Gaming" {
        return Err(INVALID.into());
    }
    let hour = |key: &str| args[key].as_u64().filter(|v| *v < 24).ok_or(INVALID);
    let start = hour("start")?;
    let end = hour("end")?;
    if !auto && start == end {
        return Err(INVALID.into());
    }
    let config = json!({"mode":mode,"ids":args["ids"],"cores":args["cores"],"start":start,"end":end,"game":auto});
    let preview = control::action(app, "control.preview", &config).await?;
    if args["proof"] != preview["proof"] {
        return Err("Service state changed. Preview the schedule again.".into());
    }
    access::save_json(app.root(), PROFILE, &config)?;
    Ok(config)
}

fn in_window(hour: u64, start: u64, end: u64) -> bool {
    if start < end {
        start <= hour && hour < end
    } else {
        hour >= start || hour < end
    }
}
async fn run_schedule(app: &App, config: &mut Value) -> Result<bool, String> {
    if config["failed"] == true {
        return Ok(false);
    }
    let owner = config["owner"].clone();
    let active = control::action(app, "control.status", &json!({})).await?["active"].clone();
    let wanted = if config["game"] == true {
        let host = control::action(app, "control.sensors", &json!({})).await?;
        fresh(&host) && host["gaming"] == true
    } else {
        in_window(
            (now() / 3600 % 24) as u64,
            config["start"].as_u64().ok_or(INVALID)?,
            config["end"].as_u64().ok_or(INVALID)?,
        )
    };
    if owner.is_object() && owner != active {
        config["owner"] = Value::Null;
        config["overridden"] = json!(true);
        return Ok(true);
    }
    if !wanted && config["overridden"] == true {
        config["overridden"] = json!(false);
        config["failed"] = json!(false);
        return Ok(true);
    }
    if config["overridden"] == true
        || (!owner.is_object() && (active["mode"] != "Normal" || !wanted))
        || owner.is_object() && wanted
    {
        return Ok(false);
    }
    let mut job = config.clone();
    if !wanted {
        job["mode"] = json!("Normal")
    }
    let plan = control::action(app, "control.preview", &job).await?;
    job["proof"] = plan["proof"].clone();
    job["confirm"] = job["mode"].clone();
    match control::action(app, "control.apply", &job).await {
        Ok(r) => {
            config["owner"] = if wanted {
                json!({"mode":r["mode"],"changes":r["changes"]})
            } else {
                Value::Null
            };
            config["failed"] = json!(false);
            Ok(true)
        }
        Err(e) => Err(e),
    }
}
pub async fn tick(app: &App) {
    if !available(app) || control::maintenance(app.root()) || !app.root().join(PROFILE).is_file() {
        return;
    }
    let Ok(_lock) = EDIT.try_lock() else { return };
    let Ok(mut config) = load(app.root(), PROFILE) else {
        return;
    };
    if !config.is_object() {
        return;
    }
    let result = run_schedule(app, &mut config).await;
    if matches!(result, Ok(false)) {
        return;
    }
    if result.is_err() {
        config["failed"] = json!(true);
        config["overridden"] = json!(true);
        config["owner"] = Value::Null;
    }
    let success = access::save_json(app.root(), PROFILE, &config).is_ok() && result.is_ok();
    app.log("Homelab", "infra6.scheduled", CTX, "", success, "scheduler")
        .await;
}

async fn device(app: &App, args: &Value) -> Result<Value, String> {
    let host = control::action(app, "control.sensors", &json!({})).await?;
    let path = field(args, "device");
    if !fresh(&host)
        || !host["usb"].as_array().is_some_and(|devices| {
            devices
                .iter()
                .any(|d| d["path"] == path && d["identity"] == args["identity"])
        })
        || !path.starts_with("/dev/bus/usb/")
        || path.len() != 20
        || !path[13..].bytes().enumerate().all(|(i, b)| {
            if i == 3 {
                b == b'/'
            } else {
                b.is_ascii_digit()
            }
        })
    {
        return Err("Refresh the hardware snapshot and select a current USB device.".into());
    }
    let id = field(args, "id");
    let inspect = workloads::action(CTX, "workload.inspect", &json!({"id":id}), app.root()).await?;
    if args["confirm"] != inspect["name"]
        || inspect["spec"]["privileged"] == true
        || args["proof"] != inspect["proof"]
    {
        return Err(INVALID.into());
    }
    let before = field(&inspect["spec"], "devices");
    if before.contains(path) {
        return Err("This device is already assigned.".into());
    }
    let devices = format!("{before}\n{path}:{path}:rw");
    workloads::action(CTX,"workload.edit",&json!({"id":id,"name":args["confirm"],"confirm":args["confirm"],"proof":args["proof"],"spec":{"devices":devices.trim()}}),app.root()).await
}

pub async fn action(app: &Shared, op: &str, a: &Value) -> Result<Value, String> {
    if matches!(op, "infra6.switch" | "infra6.trial" | "infra6.device") {
        // Finish cleanup and rollback even if the initiating browser disconnects.
        let (app, op, args) = (app.clone(), op.to_owned(), a.clone());
        return tokio::spawn(async move { dispatch(&app, &op, &args).await })
            .await
            .map_err(|_| FAILED)?;
    }
    dispatch(app, op, a).await
}

async fn dispatch(app: &App, op: &str, a: &Value) -> Result<Value, String> {
    if !known(op) || !available(app) {
        return Err("Use an unrestricted packaged controller and the local environment.".into());
    }
    let root = app.root();
    if op == "infra6.telemetry" {
        let id = field(a, "id");
        let start = a["start"].as_i64().ok_or(INVALID)?;
        let end = a["end"].as_i64().ok_or(INVALID)?;
        if !engine::full_id(id) || start < now() - 31 * 86400 || end > now() + 300 || start >= end {
            return Err(INVALID.into());
        }
        let mut output = helper(op, a).await?;
        let dir = root.to_owned();
        let cid = id.to_owned();
        output["history"] = tokio::task::spawn_blocking(move || window(&dir, &cid, start, end))
            .await
            .map_err(|_| FAILED)?
            .map_err(|_| FAILED)?;
        return Ok(output);
    }
    if op == "infra6.status" {
        return Ok(
            json!({"policy":load(root,RELEASES)?,"seen":load(root,SEEN)?,"profile":load(root,PROFILE)?,"result":load(root,"host-result.json")?,"trial":load(root,TRIAL)?}),
        );
    }
    if op == "infra6.catalog" {
        return helper(op, a).await;
    }
    let _guard = EDIT
        .try_lock()
        .map_err(|_| "Another release or homelab operation is busy.")?;
    match op {
        "infra6.policy" => release_policy(root, a),
        "infra6.trial" => {
            access::save_json(root, TRIAL, &Value::Null)?;
            let mut report = helper(op, a).await?;
            report["time"] = json!(now());
            access::save_json(root, TRIAL, &report)?;
            Ok(report)
        }
        "infra6.switch" => {
            // An optional handoff may be approved up front, bound to the exact
            // catalog and route revisions. A failed trial supersedes old evidence.
            if let Some(trial) = a.get("rehearse") {
                if trial["proof"] != a["proof"] {
                    return Err(INVALID.into());
                }
                access::save_json(root, TRIAL, &Value::Null)?;
                let mut report = helper("infra6.trial", trial).await?;
                report["time"] = json!(now());
                access::save_json(root, TRIAL, &report)?;
            }
            switch(app, a).await
        }
        "infra6.schedule" => schedule(app, a).await,
        "infra6.device" => device(app, a).await,
        "infra6.request" => {
            let host = control::action(app, "control.sensors", &json!({})).await?;
            let id = field(a, "name");
            let verb = field(a, "verb");
            if !fresh(&host)
                || id.is_empty()
                || id != field(a, "confirm")
                || !matches!(verb, "wake" | "mount" | "unmount")
                || !host["commands"]
                    .as_array()
                    .is_some_and(|cmds| cmds.iter().any(|c| c["name"] == id && c["verb"] == verb))
            {
                return Err(INVALID.into());
            }
            if load(root, "host-command.json")?["at"]
                .as_i64()
                .is_some_and(|t| t > now() - 90)
            {
                return Err("A host request is pending.".into());
            }
            let request = json!({"at":now(),"name":id,"verb":verb,"request":Uuid::new_v4().simple().to_string()});
            access::save_json(root, "host-command.json", &request)?;
            Ok(request)
        }
        _ => Err(INVALID.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn weekly_window_and_release_digest_policy() {
        assert!(
            in_window(1, 21, 5)
                && in_window(23, 21, 5)
                && !in_window(13, 21, 5)
                && in_window(7, 7, 9)
                && !in_window(9, 7, 9)
        );
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let image = "example:1";
        let remote = format!("sha256:{}", "a".repeat(64));
        assert!(gate(root, image, &remote).is_ok());
        release_policy(
            root,
            &json!({"confirm":"POLICY","hours":24,"skip":["example:2"]}),
        )
        .unwrap();
        assert!(gate(root, image, &remote).is_err());
        access::save_json(root, SEEN, &json!({(remote.clone()):now()-48*3600})).unwrap();
        assert!(gate(root, image, &remote).is_ok());
        assert!(gate(root, "example:2", &remote).is_err());
    }
    #[test]
    fn switch_preserves_user_and_other_sites() {
        let state = json!({"revision":"abc","state":"active","targets":[{"id":"a"},{"id":"b"}],"routes":[{"target":"a","label":"web","user":"private"},{"target":"b","label":"other","user":""}]});
        let arg = redirect(&state, "web", "a", "b").unwrap();
        assert_eq!(arg["routes"][0]["user"], "private");
        assert_eq!(arg["routes"][1]["label"], "other");
        assert!(redirect(&state, "web", "b", "a").is_err());
    }
}
