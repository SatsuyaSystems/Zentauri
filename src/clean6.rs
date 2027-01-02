//! Explicit repository allowlist, conservative version retention and immutable deletion targets.
use super::*;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

const FILE: &str = "retention6.json";
const CTX: &str = "default";
static WRITE: AsyncMutex<()> = AsyncMutex::const_new(());
const STALE: &str = "Storage or policy changed. Refresh and review the current candidates.";
#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Policy {
    engine: String,
    revision: String,
    enabled: bool,
    repositories: BTreeSet<String>,
    pinned: BTreeSet<String>,
    keep: u16,
    days: u16,
    threshold: u16,
    last: i64,
    low: bool,
    result: String,
    unused: BTreeMap<String, i64>,
}
pub fn known(op: &str) -> bool {
    matches!(op, "clean6.status" | "clean6.save" | "clean6.apply")
}
fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}
fn config(root: &Path) -> Result<Policy, String> {
    Ok(access::read_json(root, FILE)?.unwrap_or_else(|| Policy {
        keep: 2,
        days: 7,
        threshold: 10,
        ..Default::default()
    }))
}
pub(crate) fn pins(root: &Path, ctx: &str) -> Result<BTreeSet<String>, String> {
    if ctx != CTX {
        return Ok(BTreeSet::new());
    }
    Ok(config(root)?.pinned)
}
fn split_tag(tag: &str) -> Option<(&str, Vec<u64>)> {
    let (repo, version) = tag.rsplit_once(':')?;
    if repo.contains('@') || repo == "sha256" || repo.is_empty() {
        return None;
    }
    let parts = version
        .strip_prefix('v')
        .unwrap_or(version)
        .split('.')
        .map(|s| {
            if s.is_empty() || !s.bytes().all(|c| c.is_ascii_digit()) {
                None
            } else {
                s.parse::<u64>().ok()
            }
        })
        .collect::<Option<Vec<_>>>()?;
    (1..=4).contains(&parts.len()).then_some((repo, parts))
}
fn storage(root: &Path) -> Result<Value, String> {
    let fs = nix::sys::statvfs::statvfs(root).map_err(|_| "Cannot measure data filesystem.")?;
    let total = fs.blocks().saturating_mul(fs.fragment_size());
    let free = fs.blocks_available().saturating_mul(fs.fragment_size());
    Ok(json!({"total":total,"free":free}))
}
async fn identity() -> Result<String, String> {
    let id = engine::read(CTX, &["info", "--format", "{{.ID}}"])
        .await?
        .trim()
        .to_owned();
    if id.is_empty() || id == "<no value>" {
        return Err(STALE.into());
    }
    Ok(id)
}
fn id_ok(id: &str) -> bool {
    id.strip_prefix("sha256:").is_some_and(engine::full_id)
}
fn rank(tags: &BTreeSet<String>, tag: &str) -> Option<usize> {
    let (repo, v) = split_tag(tag)?;
    Some(
        tags.iter()
            .filter_map(|s| split_tag(s))
            .filter(|(r, version)| *r == repo && version > &v)
            .map(|(_, version)| version)
            .collect::<BTreeSet<_>>()
            .len(),
    )
}
async fn inventory(p: &mut Policy, measure: bool) -> Result<Vec<Value>, String> {
    let at = now();
    let tags = engine::rows(
        CTX,
        &["image", "ls", "--no-trunc", "--format", "{{json .}}"],
    )
    .await?
    .into_iter()
    .map(|r| format!("{}:{}", field(&r, "Repository"), field(&r, "Tag")))
    .collect::<BTreeSet<_>>();
    let mut candidates = local::unused(CTX).await?;
    let mut since = BTreeMap::new();
    let mut sizes = BTreeMap::new();
    if measure
        && let Ok(raw) = engine::read(CTX, &["system", "df", "-v", "--format", "{{json .}}"]).await
        && let Ok(df) = serde_json::from_str::<Value>(&raw)
        && let Some(images) = df["Images"].as_array()
    {
        for row in images {
            let id = field(row, "ID").trim_start_matches("sha256:");
            if id.len() >= 12 {
                sizes.insert(id[..12].to_owned(), engine::bytes(field(row, "UniqueSize")));
            }
        }
    }
    for item in &mut candidates {
        let id = field(item, "id").to_owned();
        if !id_ok(&id) {
            return Err(STALE.into());
        }
        let names = item["names"].as_array().ok_or(STALE)?;
        let tag = names.first().and_then(Value::as_str).unwrap_or_default();
        let repo = split_tag(tag).map(|(repo, _)| repo.to_owned());
        let older = rank(&tags, tag);
        let first = if p.last > at || at - p.last > 7200 {
            at
        } else {
            p.unused.get(&id).copied().unwrap_or(at)
        };
        let eligible = p.enabled
            && names.len() == 1
            && !p.pinned.contains(&id)
            && repo.as_ref().is_some_and(|r| p.repositories.contains(r))
            && older.is_some_and(|n| n >= p.keep.max(1) as usize);
        if eligible {
            since.insert(id.clone(), first);
        }
        item["repository"] = json!(repo);
        item["newer"] = json!(older);
        item["unique"] = json!(sizes.get(&id[7..19]));
        item["pinned"] = json!(p.pinned.contains(&id));
        item["eligible"] = json!(eligible);
        item["due"] = if eligible {
            json!(first + i64::from(p.days.max(1)) * 86400)
        } else {
            Value::Null
        };
    }
    p.unused = since;
    Ok(candidates)
}
async fn discard(items: &[Value], ids: &[String]) -> Result<usize, String> {
    for id in ids {
        if !id_ok(id)
            || !items.iter().any(|r| {
                r["id"] == *id
                    && r["pinned"] == false
                    && r["names"].as_array().is_some_and(|a| a.len() == 1)
            })
        {
            return Err(STALE.into());
        }
    }
    for id in ids {
        let current = engine::rows(
            CTX,
            &[
                "image",
                "inspect",
                "--format",
                r#"{"id":{{json .Id}},"tags":{{json .RepoTags}}}"#,
                id,
            ],
        )
        .await?;
        let item = items.iter().find(|r| r["id"] == *id).ok_or(STALE)?;
        let row = current.first().ok_or(STALE)?;
        if row["id"] != *id
            || row["tags"] != item["names"]
                && !(item["dangling"] == true && row["tags"].as_array().is_none_or(Vec::is_empty))
        {
            return Err(STALE.into());
        }
        engine::run(Some(CTX), &["image", "rm", "--no-prune", id], None, 60).await?;
    }
    Ok(ids.len())
}
pub async fn action(app: &App, op: &str, a: &Value) -> Result<Value, String> {
    if !control::allowed(app) {
        return Err("Use the unrestricted local controller.".into());
    }
    let _guard = WRITE.lock().await;
    let mut p = config(app.root())?;
    let engine = identity().await?;
    if !p.engine.is_empty() && p.engine != engine {
        return Err(
            "Engine identity changed. Inspect the retention policy before using this host.".into(),
        );
    }
    if op == "clean6.status" {
        let items = inventory(&mut p, true).await?;
        return Ok(json!({"policy":p,"items":items,"disk":storage(app.root())?}));
    }
    if a["revision"] != p.revision {
        return Err(STALE.into());
    }
    if op == "clean6.save" {
        let n: Policy = serde_json::from_value(a["policy"].clone()).map_err(|_| STALE)?;
        if n.keep == 0
            || n.keep > 100
            || !(1..=3650).contains(&n.days)
            || n.threshold > 4096
            || n.repositories.len() > 128
            || n.pinned.len() > 4096
            || n.pinned.iter().any(|id| !id_ok(id))
            || n.repositories
                .iter()
                .any(|s| s.is_empty() || s.contains('@') || engine::image_ref(s).is_err())
            || n.enabled && (n.repositories.is_empty() || a["confirm"] != "ENABLE")
        {
            return Err("Check retention, exact repositories, and confirmation.".into());
        }
        p = Policy {
            engine,
            revision: Uuid::new_v4().simple().to_string(),
            keep: n.keep,
            days: n.days,
            threshold: n.threshold,
            pinned: n.pinned,
            repositories: n.repositories,
            enabled: n.enabled,
            ..Default::default()
        };
        access::save_json(app.root(), FILE, &p)?;
        return Ok(json!({"saved":true}));
    }
    if op == "clean6.apply" && a["confirm"] == "REMOVE" {
        let reviewed: Vec<Value> = serde_json::from_value(a["items"].clone()).map_err(|_| STALE)?;
        if reviewed.is_empty() || reviewed.len() > 50 {
            return Err(STALE.into());
        }
        let items = inventory(&mut p, false).await?;
        let ids = reviewed
            .iter()
            .map(|r| field(r, "id").to_owned())
            .collect::<Vec<_>>();
        if !reviewed.iter().all(|r| {
            items
                .iter()
                .any(|i| i["id"] == r["id"] && i["names"] == r["names"])
        }) {
            return Err(STALE.into());
        }
        return Ok(json!({"removed":discard(&items,&ids).await?}));
    }
    Err(STALE.into())
}
pub async fn tick(app: &App) {
    if !control::allowed(app) || !app.root().join(FILE).exists() {
        return;
    }
    let Ok(_guard) = WRITE.try_lock() else { return };
    let Ok(mut p) = config(app.root()) else {
        return;
    };
    if now() - p.last < 3600 {
        return;
    }
    let Ok(disk) = storage(app.root()) else {
        return;
    };
    let low = disk["free"].as_u64().unwrap_or(u64::MAX) < u64::from(p.threshold) * 1073741824;
    if low && !p.low {
        app.log(
            "Storage",
            "clean6.lowSpace",
            "default",
            "data",
            false,
            "scheduler",
        )
        .await
    }
    p.low = low;
    let mut ok = true;
    if p.enabled {
        let result = async {
            if identity().await? != p.engine {
                return Err(STALE.to_string());
            }
            let items = inventory(&mut p, false).await?;
            let ids = items
                .iter()
                .filter(|r| r["due"].as_i64().is_some_and(|t| t <= now()))
                .take(10)
                .map(|r| field(r, "id").to_owned())
                .collect::<Vec<_>>();
            if control::maintenance(app.root()) {
                return Err(STALE.into());
            }
            discard(&items, &ids).await
        }
        .await;
        ok = result.is_ok();
        p.result = match result {
            Ok(n) => format!("Removed {n} old versions"),
            Err(_) => "Check incomplete. Review image tags, usage and engine status.".to_string(),
        };
        app.log("Storage", "clean6.scheduled", CTX, "", ok, "scheduler")
            .await;
    }
    if ok {
        p.last = now()
    } else {
        p.unused.clear();
        p.last = now()
    }
    if access::save_json(app.root(), FILE, &p).is_err() {
        eprintln!("Could not save version retention state.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retains_current_versions_per_exact_repository() {
        let tags = [
            "lab:1.9",
            "lab:1.10",
            "lab:v2.0",
            "lab:latest",
            "other:3.0",
            "lab:1.10-beta",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        assert_eq!(rank(&tags, "lab:1.9"), Some(2));
        assert_eq!(rank(&tags, "lab:latest"), None);
        assert_eq!(rank(&tags, "lab:2.0"), Some(0));
        assert_eq!(
            split_tag("localhost:5000/lab:1.2").unwrap().0,
            "localhost:5000/lab"
        );
    }
}
