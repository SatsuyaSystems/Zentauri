//! Only explicitly selected, locally present tags are ever checked. Results
//! are registry comparisons, never authorization to replace any containers.
use crate::{access, engine, policy};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use tokio::{sync::Mutex, task::JoinSet};

type Result<T> = std::result::Result<T, String>;
type Store = BTreeMap<String, Monitor>;
static SCAN: Mutex<()> = Mutex::const_new(());
const FILE: &str = "updates.json";
const MAX: usize = 32;
const MAX_CHECKS: usize = 128;
const BUSY: &str = "Another image check is running. Please retry shortly.";
const INVALID: &str = "Select up to 32 distinct repository tags without pinned digests.";

#[derive(Serialize, Deserialize, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
struct Check {
    time: i64,
    local: Option<String>,
    remote: Option<String>,
    update: bool,
    error: Option<String>,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Monitor {
    revision: String,
    tags: BTreeSet<String>,
    hours: i64,
    notify: bool,
    next: Option<i64>,
    last: Option<i64>,
    checks: BTreeMap<String, Check>,
}

fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}

fn valid_tag(tag: &str) -> bool {
    engine::tag_parts(tag).is_ok() && !tag.starts_with("sha256:")
}

fn load(root: &Path) -> Result<Store> {
    let all: Store = access::read_json(root, FILE)?.unwrap_or_default();
    if all.iter().any(|(ctx, m)| {
        !engine::valid_name(ctx)
            || !(0..=168).contains(&m.hours)
            || (m.hours > 0) != (m.next.is_some() && !m.tags.is_empty())
            || m.tags.len() > MAX
            || m.checks.len() > MAX_CHECKS
            || m.tags.iter().chain(m.checks.keys()).any(|t| !valid_tag(t))
    }) {
        return Err("Invalid image monitor settings. Review updates.json.".into());
    }
    Ok(all)
}

fn selected(args: &Value) -> Result<BTreeSet<String>> {
    let input = args["tags"]
        .as_array()
        .filter(|v| v.len() <= MAX)
        .ok_or(INVALID)?;
    let mut tags = BTreeSet::new();
    for tag in input {
        let name = tag.as_str().filter(|s| valid_tag(s)).ok_or(INVALID)?;
        policy::check_image(name)?;
        if !tags.insert(name.to_owned()) {
            return Err(INVALID.into());
        }
    }
    Ok(tags)
}

async fn check(ctx: &str, tag: &str) -> Check {
    // Do not store CLI diagnostics, raw manifests or registry responses.
    let result = if policy::check_image(tag).is_err() {
        Err("Registry blocked by policy.")
    } else {
        engine::check_image(ctx, tag).await.map_err(|reason| {
            if reason.starts_with("No local registry") {
                "No local registry digest. Check the tag and pull it first."
            } else if reason.starts_with("Docker lists multiple") {
                "Ambiguous local digest."
            } else {
                "Check Buildx, Docker and registry access."
            }
        })
    };
    match result {
        Ok(v) => Check {
            time: now(),
            local: v["local"].as_str().map(str::to_owned),
            remote: v["remote"].as_str().map(str::to_owned),
            update: v["update"] == true,
            error: None,
        },
        Err(e) => Check {
            time: now(),
            local: None,
            remote: None,
            update: false,
            error: Some(e.into()),
        },
    }
}

fn changed(previous: Option<&Check>, value: &Check) -> bool {
    match previous {
        Some(old) => {
            old.error != value.error
                || old.update != value.update
                || (value.update && old.remote != value.remote)
        }
        None => value.update || value.error.is_some(),
    }
}

async fn scan(ctx: &str, tags: &BTreeSet<String>, monitor: &mut Monitor) -> Result<bool> {
    let mut difference = false;
    let mut remaining = tags.iter();
    let mut jobs = JoinSet::new();
    loop {
        while jobs.len() < 4 {
            let Some(name) = remaining.next() else {
                break;
            };
            let context = ctx.to_owned();
            let tag = name.clone();
            jobs.spawn(async move {
                let result = check(&context, &tag).await;
                (tag, result)
            });
        }
        let Some(row) = jobs.join_next().await else {
            break;
        };
        let (tag, value) = row.map_err(|_| "Image check interrupted.")?;
        difference |= changed(monitor.checks.get(&tag), &value);
        monitor.checks.insert(tag, value);
    }
    while monitor.checks.len() > MAX_CHECKS {
        let oldest = monitor
            .checks
            .iter()
            .filter(|(k, _)| !monitor.tags.contains(*k) && !tags.contains(*k))
            .min_by_key(|(_, v)| v.time)
            .map(|(k, _)| k.clone())
            .ok_or("Too many stored checks.")?;
        monitor.checks.remove(&oldest);
    }
    Ok(difference)
}

pub async fn action(context: &str, op: &str, args: &Value, root: &Path) -> Result<Value> {
    if !engine::valid_name(context) {
        return Err("Select a Docker environment.".into());
    }
    if op == "updates.status" {
        return Ok(json!(load(root)?.remove(context).unwrap_or_default()));
    }
    let _guard = SCAN.try_lock().map_err(|_| BUSY)?;
    let mut all = load(root)?;
    let monitor = all.entry(context.to_owned()).or_default();
    match op {
        "updates.save" => {
            if args["revision"] != monitor.revision {
                return Err("Settings have changed. Reload them before saving.".into());
            }
            let hours = args["hours"]
                .as_i64()
                .filter(|h| (0..=168).contains(h))
                .ok_or("Use an interval of 1 to 168 hours or zero to disable.")?;
            let notify = args["notify"]
                .as_bool()
                .ok_or("Choose whether to send notifications.")?;
            let tags = selected(args)?;
            if hours > 0 && tags.is_empty() {
                return Err(INVALID.into());
            }
            monitor.tags = tags;
            monitor.hours = hours;
            monitor.notify = notify && hours > 0;
            monitor.next = (hours > 0).then(now);
            monitor.last = None;
            monitor.revision = uuid::Uuid::new_v4().simple().to_string();
        }
        "updates.scan" => {
            let tags = selected(args)?;
            if tags.is_empty() {
                return Err(INVALID.into());
            }
            scan(context, &tags, monitor).await?;
        }
        _ => return Err("Unknown update center operation.".into()),
    }
    let status = json!(monitor);
    access::save_json(root, FILE, &all)?;
    Ok(status)
}

pub async fn tick(root: &Path) -> Result<()> {
    let Ok(guard) = SCAN.try_lock() else {
        return Ok(());
    };
    let mut all = load(root)?;
    let start = now();
    let Some((ctx, monitor)) = all
        .iter_mut()
        .filter(|(_, m)| m.hours > 0 && m.next.is_some_and(|t| t <= start))
        .min_by_key(|(_, m)| m.next)
    else {
        return Ok(());
    };
    let tags = monitor.tags.clone();
    let difference = scan(ctx, &tags, monitor).await?;
    monitor.last = Some(start);
    monitor.next = Some(start + monitor.hours * 3600);
    let updates = tags.iter().filter(|t| monitor.checks[*t].update).count();
    let errors = tags
        .iter()
        .filter(|t| monitor.checks[*t].error.is_some())
        .count();
    let alert=(difference && monitor.notify).then(||
        format!("Image monitor for {ctx} checked {} tags. {updates} differ from the registry and {errors} could not be checked.",tags.len()));
    access::save_json(root, FILE, &all)?;
    drop(guard);
    if let Some(message) = alert {
        crate::integrations::notify(root, &message).await;
    }
    if errors > 0 {
        return Err("One or more scheduled tag checks failed.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_monitor_explicit_tags() {
        for value in [
            json!(["sha256:abc"]),
            json!(["repo/name"]),
            json!(["image:v1", "image:v1"]),
            json!(["repo@sha256:abcdef"]),
            json!(["-image:bad"]),
            json!([null]),
            json!(vec!["a:v1"; MAX + 1]),
        ] {
            assert!(selected(&json!({"tags":value})).is_err());
        }
    }
    #[test]
    fn notification_follows_state_changes() {
        let mut current = Check {
            time: 1,
            local: Some("a".into()),
            remote: Some("a".into()),
            update: false,
            error: None,
        };
        let newer = Check {
            time: 2,
            local: Some("a".into()),
            remote: Some("b".into()),
            update: true,
            error: None,
        };
        assert!(!changed(None, &current));
        assert!(changed(None, &newer));
        assert!(changed(Some(&current), &newer));
        assert!(changed(Some(&newer), &current));
        assert!(!changed(Some(&newer), &newer));
        current.error = Some("missing".into());
        assert!(changed(None, &current));
    }
    #[tokio::test]
    async fn malformed_file_does_not_authorize_scheduled_scans() {
        let dir = tempfile::tempdir().unwrap();
        let data = json!({"dev":{"revision":"test","hours":1,"next":0,"last":null,"notify":false,"tags":["@bad:latest"],"checks":{}}});
        access::save_json(dir.path(), FILE, &data).unwrap();
        assert!(load(dir.path()).is_err());
    }
}
