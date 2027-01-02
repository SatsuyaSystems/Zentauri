//! Global-administrator volume and game data operations for Docker Standalone.
pub(crate) mod apps;
mod archive;
pub(crate) mod game;
mod purge;
mod volume;

pub(crate) use game::valid_folder as valid_game_folder;

use crate::{
    access::{read_json, save_json},
    engine,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use tokio::sync::Mutex;

type Result<T> = std::result::Result<T, String>;
const SCHEDULES: &str = "storage.json";
static LOCK: Mutex<()> = Mutex::const_new(());
const BUSY: &str = "Another storage operation is running. Please retry shortly.";

// A confirmed purge can outlive its HTTP connection.
pub(crate) async fn drain() {
    drop(LOCK.lock().await);
}

fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}

#[derive(Serialize, Deserialize)]
struct Schedule {
    context: String,
    name: String,
    created: String,
    hours: i64,
    keep: usize,
    next: i64,
    last: Option<i64>,
    error: Option<String>,
}

fn load(root: &Path) -> Result<Vec<Schedule>> {
    let all: Vec<Schedule> = read_json(root, SCHEDULES)?.unwrap_or_default();
    if all.iter().any(|s| {
        !engine::valid_name(&s.context)
            || !engine::valid_name(&s.name)
            || s.created.is_empty()
            || !(1..=168).contains(&s.hours)
            || !(1..=30).contains(&s.keep)
    }) {
        return Err("Invalid volume schedule data.".into());
    }
    Ok(all)
}

async fn schedule(root: &Path, context: &str, name: &str, args: &Value) -> Result<()> {
    let mut jobs = load(root)?;
    let hours = args["hours"]
        .as_i64()
        .filter(|h| (0..=168).contains(h))
        .ok_or("Select an interval between 1 and 168 hours, or disable the schedule.")?;
    jobs.retain(|s| s.name != name || s.context != context);
    if hours > 0 {
        let keep = args["keep"]
            .as_u64()
            .filter(|k| (1..=30).contains(k))
            .ok_or("Retain 1 to 30 scheduled backups.")? as usize;
        let created = volume::inspect(context, name, None).await?;
        if created.is_empty() {
            return Err("Cannot schedule a volume without a Docker creation timestamp.".into());
        }
        jobs.push(Schedule {
            context: context.into(),
            name: name.into(),
            created,
            hours,
            keep,
            next: now(),
            last: None,
            error: None,
        });
    }
    save_json(root, SCHEDULES, &jobs)
}

pub async fn action(context: &str, op: &str, args: &Value, root: &Path) -> Result<Value> {
    if !engine::valid_name(context) {
        return Err("Select a Docker environment.".into());
    }
    if let Some(operation) = op.strip_prefix("storage.game") {
        return game::action(context, operation, args, root).await;
    }
    if op == "storage.status" {
        let mut schedules = load(root)?;
        schedules.retain(|s| s.context == context);
        let mut archives = if root
            .join("volume-archives")
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            archive::list(&archive::folder(root)?)?
        } else {
            Vec::new()
        };
        archives.retain(|s| s.context == context);
        return Ok(json!({"schedules":schedules,"archives":archives}));
    }
    let name = engine::name(args, "name")?;
    let _guard = LOCK.try_lock().map_err(|_| BUSY)?;
    match op.strip_prefix("storage.").unwrap_or_default() {
        op @ ("list" | "read" | "chunk" | "writePart" | "save" | "metadata" | "extract"
        | "copy" | "move" | "upload" | "mkdir" | "rename" | "remove") => {
            return volume::files(context, name, op, args).await;
        }
        "create" => volume::create(context, name, Some(args)).await?,
        "schedule" => schedule(root, context, name, args).await?,
        "backup" => archive::save(&archive::folder(root)?, context, name, None, None).await?,
        "restore" => {
            let target = engine::name(args, "target")?;
            if args["confirm"] != target {
                return Err("Confirm the new volume name.".into());
            }
            archive::restore(
                &archive::folder(root)?,
                context,
                name,
                engine::name(args, "id")?,
                target,
            )
            .await?;
        }
        "forget" => {
            if args["confirm"] != name {
                return Err("Confirm the archived volume name.".into());
            }
            archive::forget(
                &archive::folder(root)?,
                context,
                name,
                engine::name(args, "id")?,
            )?;
        }
        _ => return Err("Unknown volume operation.".into()),
    }
    Ok(json!({}))
}

/// Run one due snapshot per tick so a slow network share cannot monopolize
/// the scheduler. Record failures and advance the run time even on errors.
pub async fn tick(root: &Path) -> Result<()> {
    if crate::control::maintenance(root) {
        return Ok(());
    }
    let Ok(_guard) = LOCK.try_lock() else {
        return Ok(());
    };
    let mut jobs = load(root)?;
    let start = now();
    let Some(job) = jobs
        .iter_mut()
        .filter(|s| s.next <= start)
        .min_by_key(|s| s.next)
    else {
        return game::tick(root).await;
    };
    let result = archive::save(
        &archive::folder(root)?,
        &job.context,
        &job.name,
        Some(job.keep),
        Some(&job.created),
    )
    .await;
    job.last = Some(start);
    job.error = result.as_ref().err().cloned();
    job.next = start + job.hours * 3600;
    save_json(root, SCHEDULES, &jobs)?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn malformed_schedules_never_invoke_docker() {
        let root = tempfile::tempdir().unwrap();
        let data = json!([{"context":"default","name":"wrong","created":"now","hours":1,"keep":0,"next":0}]);
        save_json(root.path(), SCHEDULES, &data).unwrap();
        assert!(tick(root.path()).await.is_err());
    }
    #[tokio::test]
    async fn status_and_undo_are_scoped_to_the_context() {
        let root = tempfile::tempdir().unwrap();
        let data = json!([{"context":"default","name":"data","created":"now","hours":1,"keep":1,"next":0}]);
        save_json(root.path(), SCHEDULES, &data).unwrap();
        let status = action("another", "storage.status", &json!({}), root.path())
            .await
            .unwrap();
        assert_eq!(status["schedules"], json!([]));
        schedule(root.path(), "another", "data", &json!({"hours":0}))
            .await
            .unwrap();
        assert_eq!(load(root.path()).unwrap().len(), 1);
    }
    #[tokio::test]
    async fn refuse_path_escape_before_invoking_docker() {
        for path in [
            "../secret",
            "dir/../x",
            "/etc/passwd",
            "double//name",
            "./x",
            "a/",
        ] {
            let result = volume::files("default", "fixture", "list", &json!({"path":path})).await;
            assert_eq!(result.unwrap_err(), "Invalid volume path.");
        }
    }
}
