//! Persistent, opt-in game maintenance. Each tick performs one step and never
//! sleeps with the storage lock held. A reminder is tied to one running process.
use super::*;

const FILE: &str = "game-maintenance.json";
const MISSED: &str = "Restart window missed. The server was left unchanged.";
const STOPPED: &str = "Server is stopped, paused or restarting. This restart was skipped.";

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Job {
    context: String,
    server: String,
    key: String,
    hours: i64,
    notice: i64,
    before_deploy: bool,
    backup: bool,
    next: i64,
    announced: Option<String>,
    #[serde(default)]
    remaining: i64,
    last: Option<i64>,
    error: Option<String>,
}

fn valid_interval(hours: i64, notice: i64) -> bool {
    (0..=168).contains(&hours) && (notice == 0 || hours > 0 && (1..=30).contains(&notice))
}

fn jobs(root: &Path) -> Result<Vec<Job>> {
    let list: Vec<Job> = read_json(root, FILE)?.unwrap_or_default();
    if list.iter().any(|j| {
        !engine::valid_name(&j.context)
            || !engine::valid_name(&j.server)
            || !engine::full_id(&j.key)
            || !valid_interval(j.hours, j.notice)
            || j.next < 0
    }) {
        return Err("Invalid game maintenance data.".into());
    }
    Ok(list)
}

pub(super) fn status(root: &Path, context: &str, server: &Server) -> Result<Option<Job>> {
    Ok(jobs(root)?
        .into_iter()
        .find(|j| j.context == context && j.key == server.key && j.server == server.name))
}

pub(super) fn configure(root: &Path, context: &str, server: &Server, args: &Value) -> Result<()> {
    let hours = args["hours"].as_i64().ok_or("Select a restart interval.")?;
    let notice = args["notice"].as_i64().ok_or("Select a notice period.")?;
    let before_deploy = args["beforeDeploy"]
        .as_bool()
        .ok_or("Select a deployment backup preference.")?;
    let backup = args["backup"]
        .as_bool()
        .ok_or("Select a restart backup preference.")?;
    if !valid_interval(hours, notice) || notice > 0 && server.game != "java" {
        return Err(
            "Choose 1–168 hours or disable restarts. Java notices support 1–30 minutes.".into(),
        );
    }
    let mut list = jobs(root)?;
    list.retain(|j| j.context != context || j.key != server.key && j.server != server.name);
    if hours > 0 || before_deploy {
        list.push(Job {
            context: context.into(),
            server: server.name.clone(),
            key: server.key.clone(),
            hours,
            notice,
            before_deploy,
            backup,
            next: now() + hours * 3600,
            announced: None,
            remaining: 0,
            last: None,
            error: None,
        });
    }
    save_json(root, FILE, &list)
}

pub(super) async fn checkpoint(
    root: &Path,
    context: &str,
    server: &Server,
    automatic: bool,
) -> Result<Value> {
    let keep = if automatic {
        Some(
            schedules(root)?
                .iter()
                .find(|s| s.context == context && s.key == server.key)
                .map_or(5, |s| s.keep),
        )
    } else {
        None
    };
    if server.game == "java" && server.running {
        let response = console::send(context, server, "save-all flush").await?;
        if response.is_empty()
            || response.to_ascii_lowercase().contains("failed")
            || response.starts_with("Unknown")
        {
            return Err("The Java server did not confirm a world save. Check RCON or stop the server first.".into());
        }
    }
    let dir = archive::game_folder(root)?;
    let snapshot = archive::capture(&dir, context, &server.key, keep, server.mount()).await?;
    archive::verified(&dir, context, &server.key, &snapshot.id).await?;
    Ok(json!(snapshot))
}

/// Called by the managed Compose apply path after review, including image polls.
/// Keep unrelated projects independent of the global storage lock.
pub(crate) async fn before_deploy(
    root: &Path,
    context: &str,
    members: &[(&str, &str)],
) -> Result<bool> {
    if members.is_empty() {
        return Ok(false);
    }
    let matches = |j: &Job| {
        j.context == context && j.before_deploy && members.iter().any(|(_, name)| *name == j.server)
    };
    if !jobs(root)?.iter().any(matches) {
        return Ok(false);
    }
    let _guard = LOCK.try_lock().map_err(|_| BUSY)?;
    let mut backed_up = false;
    for job in jobs(root)?.iter().filter(|j| matches(j)) {
        let id = members
            .iter()
            .find(|(_, name)| *name == job.server)
            .ok_or(CHANGED)?
            .0;
        let server = Server::inspect(context, id).await?;
        if server.id != id || job.key != server.key || job.server != server.name {
            return Err(CHANGED.into());
        }
        crate::progress::phase("Backing up game data before deployment");
        checkpoint(root, context, &server, true).await?;
        backed_up = true;
    }
    Ok(backed_up)
}

impl Job {
    fn due(&self) -> i64 {
        if self.announced.is_none() {
            self.next - self.notice * 60
        } else {
            self.next - self.remaining * 60
        }
    }

    async fn process(&self) -> Result<(Server, String)> {
        let server = Server::inspect(&self.context, &self.server).await?;
        if self.server != server.name || self.key != server.key {
            return Err(CHANGED.into());
        }
        let state = engine::read(
            &self.context,
            &[
                "container",
                "inspect",
                "--format",
                "{{.State.Status}} {{.State.StartedAt}}",
                &server.id,
            ],
        )
        .await
        .map_err(|_| CHANGED)?;
        let started = state.trim().strip_prefix("running ").ok_or(STOPPED)?;
        let process = format!("{}:{}", server.id, started);
        if self.announced.as_ref().is_some_and(|id| id != &process) {
            return Err(
                "The server has already restarted since the notice. This restart was skipped."
                    .into(),
            );
        }
        Ok((server, process))
    }

    async fn step(&mut self, root: &Path) -> Result<()> {
        if now() > self.next.saturating_add(600) {
            return Err(MISSED.into());
        }
        let (server, process) = self.process().await?;
        crate::resilience::verify(&self.context, &json!({"ids":[server.id]})).await?;
        if self.notice > 0 && (self.announced.is_none() || now() < self.next) {
            let minutes = if self.announced.is_none() {
                self.notice
            } else {
                ((self.next - now() + 59) / 60).max(1)
            };
            let cmd = format!(
                "say [Zentauri] Scheduled server restart in {} minute(s). Please save your progress.",
                minutes
            );
            let output = console::send(&self.context, &server, &cmd).await?;
            if output.starts_with("Unknown") {
                return Err("The server rejected the restart notice.".into());
            }
            if self.announced.is_none() {
                self.next = now() + self.notice * 60;
            }
            self.remaining = minutes - 1;
            self.announced = Some(process);
            return Ok(());
        }
        if self.backup {
            checkpoint(root, &self.context, &server, true).await?;
        }
        if self.process().await?.1 != process {
            return Err(CHANGED.into());
        }
        engine::run(
            Some(&self.context),
            &["container", "restart", "--timeout", "120", &server.id],
            None,
            150,
        )
        .await
        .map_err(|_| "Docker could not complete the scheduled restart. Check the server logs.")?;
        Ok(())
    }
}

pub(crate) async fn tick_maintenance(root: &Path) -> Result<()> {
    if crate::control::maintenance(root) {
        return Ok(());
    }
    let Ok(_guard) = LOCK.try_lock() else {
        return Ok(());
    };
    let task_result = hub::tick(root).await;
    let _ = alerts::tick(root).await;
    let mut list = jobs(root)?;
    let start = now();
    let Some(job) = list
        .iter_mut()
        .filter(|j| j.hours > 0 && j.due() <= start)
        .min_by_key(|j| j.due())
    else {
        return task_result;
    };
    let announce = job.notice > 0 && (job.announced.is_none() || now() < job.next);
    let result = job.step(root).await;
    alerts::event(
        root,
        &job.context,
        &job.key,
        &job.server,
        if result.is_err() {
            "Scheduled restart failed or skipped"
        } else if announce {
            "Scheduled restart announced"
        } else {
            "Scheduled restart completed"
        },
    );
    if !announce || result.is_err() {
        job.last = Some(start);
        job.announced = None;
        job.next = now() + job.hours * 3600;
    }
    job.error = result.as_ref().err().cloned();
    save_json(root, FILE, &list)?;
    result.and(task_result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maintenance_window_and_scope() {
        let root = tempfile::tempdir().unwrap();
        let server = Server {
            id: "1".repeat(64),
            key: "2".repeat(64),
            name: "world-1".into(),
            game: "java",
            target: "/data",
            source: "world".into(),
            bind: false,
            writable: true,
            running: false,
        };
        let mut args = json!({"hours":24,"notice":5,"beforeDeploy":true,"backup":true});
        configure(root.path(), "default", &server, &args).unwrap();
        assert!(status(root.path(), "elsewhere", &server).unwrap().is_none());
        let mut job = status(root.path(), "default", &server).unwrap().unwrap();
        assert_eq!(job.due(), job.next - 300);
        job.announced = Some(server.id.clone());
        assert_eq!(job.due(), job.next);
        job.remaining = 4;
        assert_eq!(job.due(), job.next - 240);
        args["hours"] = json!(0);
        assert!(configure(root.path(), "default", &server, &args).is_err());
        args["notice"] = json!(0);
        args["beforeDeploy"] = json!(false);
        configure(root.path(), "default", &server, &args).unwrap();
        assert!(jobs(root.path()).unwrap().is_empty());
    }
}
