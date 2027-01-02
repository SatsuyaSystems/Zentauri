//! Bounded cleanup, private opt-in schedules and a fresh usage check before removal.
use super::*;
use crate::access::{read_json, save_json};
use serde::{Deserialize, Serialize};
use std::path::Path;
use tokio::sync::Mutex;

static LOCK: Mutex<()> = Mutex::const_new(());
const FILE: &str = "image-cleanup.json";
const CHANGED: &str = "Image usage changed. Review a new preview.";
const BUSY: &str = "A cleanup is running. Please retry after it completes.";
fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Rule {
    kind: String,
    days: u16,
    keep_gib: u32,
    exclude: String,
}
impl Rule {
    fn check(&self) -> Result<()> {
        if !matches!(self.kind.as_str(), "unused" | "dangling" | "cache")
            || self.days > 3650
            || self.keep_gib > 65536
            || self.exclude.len() > 2048
            || self
                .exclude
                .lines()
                .any(|s| !s.trim().is_empty() && engine::image_ref(s.trim()).is_err())
        {
            return Err("Check cleanup type, age, cache limit and excluded prefixes.".into());
        }
        Ok(())
    }
    fn matches(&self, item: &Value, at: i64, automatic: bool) -> bool {
        let Some(names) = item["names"].as_array() else {
            return false;
        };
        if self.kind == "cache"
            || names.is_empty()
            || (self.kind == "dangling" && item["dangling"] != true)
        {
            return false;
        }
        if automatic && (names.len() != 1 || item["automatic"] != true) {
            return false;
        }
        if self.days > 0
            && item["created"]
                .as_i64()
                .is_none_or(|created| created <= 0 || created > at - i64::from(self.days) * 86400)
        {
            return false;
        }
        !self
            .exclude
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .any(|s| {
                field(item, "id").starts_with(s)
                    || names
                        .iter()
                        .any(|name| name.as_str().is_some_and(|v| v.starts_with(s)))
            })
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Schedule {
    context: String,
    engine: String,
    rule: Rule,
    hours: u16,
    next: i64,
    result: String,
}
fn schedules(root: &Path) -> Result<Vec<Schedule>> {
    let list: Vec<Schedule> = read_json(root, FILE)?.unwrap_or_default();
    let mut contexts = HashSet::new();
    for job in &list {
        job.rule.check()?;
        if !engine::valid_name(&job.context)
            || !contexts.insert(&job.context)
            || job.engine.is_empty()
            || !(1..=168).contains(&job.hours)
            || job.rule.days < 1
            || job.next <= 0
        {
            return Err("Invalid image cleanup schedule.".into());
        }
    }
    Ok(list)
}

async fn engine_id(ctx: &str) -> Result<String> {
    let id = read(ctx, &["info", "--format", "{{.ID}}"])
        .await?
        .trim()
        .to_owned();
    if id.is_empty() || id == "<no value>" {
        return Err("Cannot verify Docker engine identity.".into());
    }
    Ok(id)
}

async fn disk(ctx: &str) -> Value {
    let Ok(data) = rows(ctx, &["system", "df", "--format", "{{json .}}"]).await else {
        return Value::Null;
    };
    let mut result = json!({});
    for row in data {
        let key = match field(&row, "Type") {
            "Images" => "images",
            "Build Cache" => "cache",
            _ => continue,
        };
        result[key] = json!({"size":row["Size"],"reclaimable":row["Reclaimable"]});
    }
    result
}

async fn prune_cache(ctx: &str, rule: &Rule) -> Result<String> {
    if rule.days < 1 {
        return Err("Keep at least one day of build cache.".into());
    }
    let age = format!("until={}h", u32::from(rule.days) * 24);
    let keep = format!("{}GB", rule.keep_gib);
    let mut args = vec!["builder", "prune", "--force", "--filter", &age];
    if rule.keep_gib > 0 {
        args.extend(["--keep-storage", &keep]);
    }
    let (out, _) = run(Some(ctx), &args, None, 300).await?;
    Ok(out
        .lines()
        .rev()
        .find(|line| line.starts_with("Total"))
        .unwrap_or("Build cache cleaned.")
        .chars()
        .take(128)
        .collect())
}

async fn remove(ctx: &str, items: &[Value], automatic: bool) -> Result<usize> {
    let mut count = 0;
    for item in items {
        let id = field(item, "id");
        for tag in item["names"].as_array().ok_or(CHANGED)? {
            let tag = engine::image_ref(tag.as_str().ok_or(CHANGED)?)?;
            if read(ctx, &["image", "inspect", "--format", "{{.Id}}", tag])
                .await?
                .trim()
                != id
            {
                return Err(CHANGED.into());
            }
            // Never use force. Automatic cleanup targets immutable IDs only.
            run(
                Some(ctx),
                &[
                    "image",
                    "rm",
                    "--no-prune",
                    if automatic { id } else { tag },
                ],
                None,
                90,
            )
            .await?;
        }
        count += 1;
    }
    Ok(count)
}

pub(super) async fn action(ctx: &str, op: &str, a: &Value, root: &Path) -> Result<Value> {
    let _guard = LOCK.try_lock().map_err(|_| BUSY)?;
    let mut jobs = schedules(root)?;
    if op == "local.cleanupStatus" {
        return Ok(json!({"schedule":jobs.iter().find(|j|j.context==ctx), "disk":disk(ctx).await}));
    }
    if op == "local.cleanup" {
        let items = a["images"]
            .as_array()
            .filter(|v| !v.is_empty() && v.len() <= 100 && a["confirm"] == "REMOVE")
            .ok_or("Select up to 100 images and confirm removal.")?;
        let pins = crate::clean6::pins(root, ctx)?;
        if items.iter().any(|i| pins.contains(field(i, "id"))) {
            return Err("Unpin this image in Storage cleaner first.".into());
        }
        let available = unused(ctx).await?;
        if !items.iter().all(|i| available.contains(i)) {
            return Err(CHANGED.into());
        }
        let before = disk(ctx).await;
        let removed = remove(ctx, items, false).await?;
        return Ok(json!({"removed":removed,"before":before,"after":disk(ctx).await}));
    }
    let rule: Rule =
        serde_json::from_value(a["rule"].clone()).map_err(|_| "Invalid cleanup rule.")?;
    rule.check()?;
    if op == "local.cleanupCache" {
        if a["confirm"] != "CACHE" || rule.kind != "cache" {
            return Err("Confirm cache cleanup.".into());
        }
        let before = disk(ctx).await;
        let text = prune_cache(ctx, &rule).await?;
        return Ok(json!({"text":text,"before":before,"after":disk(ctx).await}));
    }
    let hours = a["hours"]
        .as_u64()
        .filter(|h| *h <= 168)
        .ok_or("Use a schedule of 1–168 hours or zero to disable.")?;
    jobs.retain(|job| job.context != ctx);
    if hours > 0 {
        if !engine::valid_name(ctx) || a["confirm"] != "SCHEDULE" || rule.days == 0 {
            return Err("Confirm automatic cleanup and keep at least one day.".into());
        }
        jobs.push(Schedule {
            context: ctx.into(),
            engine: engine_id(ctx).await?,
            hours: hours as u16,
            rule,
            next: now() + hours as i64 * 3600,
            result: String::new(),
        });
    }
    save_json(root, FILE, &jobs)?;
    Ok(json!({}))
}

fn within_budget(size: &str, budget: u32) -> bool {
    budget > 0 && crate::engine::bytes(size) <= u64::from(budget) * 1_000_000_000
}

#[cfg(test)]
#[test]
fn compares_decimal_cache_budgets() {
    assert!(within_budget("9.997GB", 10));
    assert!(within_budget("10GB", 10));
    assert!(!within_budget("10.2GB", 10));
    assert!(!within_budget("10GiB", 10));
    assert!(!within_budget("0B", 0));
}

async fn scheduled(root: &Path, job: &Schedule) -> Result<String> {
    let ctx = &job.context;
    if engine_id(ctx).await? != job.engine {
        return Err("Docker engine changed. Recreate this schedule.".into());
    }
    if job.rule.kind == "cache" {
        if job.rule.keep_gib > 0 {
            let usage = disk(ctx).await;
            let size = usage["cache"]["size"]
                .as_str()
                .ok_or("Could not verify build cache usage. Skipped cleanup.")?;
            if within_budget(size, job.rule.keep_gib) {
                return Ok(format!("Skipped · {size} is within the cache budget."));
            }
        }
        return prune_cache(ctx, &job.rule).await;
    }
    let at = now();
    let pins = crate::clean6::pins(root, ctx)?;
    let items = unused(ctx)
        .await?
        .into_iter()
        .filter(|item| !pins.contains(field(item, "id")) && job.rule.matches(item, at, true))
        .take(20)
        .collect::<Vec<_>>();
    let n = remove(ctx, &items, true).await?;
    Ok(format!("Removed {n} images."))
}
pub async fn tick(root: &Path) -> Result<()> {
    let Ok(_guard) = LOCK.try_lock() else {
        return Ok(());
    };
    let mut jobs = schedules(root)?;
    let at = now();
    let Some(index) = jobs
        .iter()
        .enumerate()
        .filter(|(_, job)| job.next <= at)
        .min_by_key(|(_, job)| job.next)
        .map(|(i, _)| i)
    else {
        return Ok(());
    };
    jobs[index].next = at + i64::from(jobs[index].hours) * 3600;
    jobs[index].result = "Started. Check image inventory before retrying.".into();
    save_json(root, FILE, &jobs)?;
    let result = scheduled(root, &jobs[index]).await;
    jobs[index].result = result.clone().unwrap_or_else(|_| {
        "Cleanup failed. Refresh the preview and check the environment.".into()
    });
    save_json(root, FILE, &jobs)?;
    result.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn auto_cleanup_is_an_explicit_opt_in() {
        let mut rule = Rule {
            kind: "dangling".into(),
            days: 1,
            exclude: "keep/".into(),
            keep_gib: 0,
        };
        let mut row = json!({"names":["demo:v1"],"created":1,"dangling":true});
        assert!(!rule.matches(&row, 100000, true));
        row["automatic"] = json!(true);
        assert!(rule.matches(&row, 100000, true));
        assert!(!rule.matches(&row, 1000, true));
        row["dangling"] = json!(false);
        assert!(!rule.matches(&row, 100000, true));
        rule.kind = "unused".into();
        assert!(rule.matches(&row, 100000, true));
        row["names"] = json!(["demo:v1", "other:v2"]);
        assert!(!rule.matches(&row, 100000, true));
        row["names"] = json!(["keep/example:v1"]);
        assert!(!rule.matches(&row, 100000, true));
        rule.kind = "cache".into();
        assert!(!rule.matches(&row, 100000, true));
    }
}
