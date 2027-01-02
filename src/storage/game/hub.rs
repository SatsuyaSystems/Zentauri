//! Game catalog lookups, verified offline clones and recurring Java tasks.
use super::*;

const FILE: &str = "game-commands.json";
const CATALOG_ERROR: &str =
    "Could not read the game catalog. Verify provider access and try again.";

pub(super) async fn catalog(args: &Value) -> Result<Value> {
    let payload = serde_json::to_vec(args).map_err(|_| CATALOG_ERROR)?;
    if payload.len() > 4096 {
        return Err("Choose shorter search terms.".into());
    }
    let mut child = tokio::process::Command::new("python3")
        .args(["-I", "-B", "-c", include_str!("catalog.py")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| CATALOG_ERROR)?;
    let mut input = child.stdin.take().ok_or(CATALOG_ERROR)?;
    input.write_all(&payload).await.map_err(|_| CATALOG_ERROR)?;
    drop(input);
    let response = timeout(Duration::from_secs(15), child.wait_with_output())
        .await
        .map_err(|_| CATALOG_ERROR)?
        .map_err(|_| CATALOG_ERROR)?;
    if !response.status.success() || response.stdout.len() > 131072 {
        return Err(CATALOG_ERROR.into());
    }
    let data: Value = serde_json::from_slice(&response.stdout).map_err(|_| CATALOG_ERROR)?;
    if let Some(message) = data["error"].as_str() {
        return Err(message.into());
    }
    Ok(data)
}

fn distinct(a: &Server, b: &Server) -> bool {
    a.game == b.game
        && a.id != b.id
        && a.key != b.key
        && (!a.bind
            || !b.bind
            || (!Path::new(&a.source).starts_with(&b.source)
                && !Path::new(&b.source).starts_with(&a.source)))
}

pub(super) async fn clone_data(
    root: &Path,
    context: &str,
    server: &Server,
    args: &Value,
) -> Result<Value> {
    let target = &args["destination"];
    let id = target["container"]
        .as_str()
        .filter(|s| engine::full_id(s))
        .ok_or(CHANGED)?;
    let destination = Server::inspect(context, id).await?;
    destination.check(target)?;
    destination.confirm(target)?;
    if !distinct(server, &destination) {
        return Err("Choose a different server of the same game with separate storage.".into());
    }
    server.require_stopped(context, None).await?;
    destination.require_stopped(context, None).await?;
    let dir = archive::game_folder(root)?;
    let copy = archive::capture(&dir, context, &server.key, None, server.mount()).await?;
    let (snapshot, source) = archive::verified(&dir, context, &server.key, &copy.id).await?;
    let previous = maintenance::checkpoint(root, context, &destination, false).await?;
    let current = Server::inspect(context, id).await?;
    current.check(target)?;
    current.confirm(target)?;
    current.require_stopped(context, None).await?;
    restore_world(context, &current, target, &snapshot, source, None).await?;
    Ok(json!({"previous":previous["id"], "source":copy.id}))
}

#[derive(Serialize, Deserialize)]
struct Task {
    context: String,
    server: String,
    key: String,
    id: String,
    announcement: bool,
    text: String,
    minutes: i64,
    next: i64,
    last: Option<i64>,
    error: Option<String>,
}

impl Task {
    fn command(&self) -> Result<String> {
        let text = if self.announcement {
            format!("say {}", self.text)
        } else {
            self.text.clone()
        };
        console::command(&json!({"kind":"command","command":text}))
    }
    fn matches(&self, context: &str, server: &Server) -> bool {
        self.context == context && self.key == server.key && self.server == server.name
    }
}

fn tasks(root: &Path) -> Result<Vec<Task>> {
    let all: Vec<Task> = read_json(root, FILE)?.unwrap_or_default();
    if all.iter().any(|t| {
        !engine::valid_name(&t.context)
            || !engine::valid_name(&t.server)
            || !engine::full_id(&t.key)
            || !(5..=10080).contains(&t.minutes)
            || t.command().is_err()
    }) {
        return Err("Invalid game task data.".into());
    }
    Ok(all)
}

pub(super) fn status(root: &Path, context: &str, server: &Server) -> Result<Value> {
    Ok(json!(
        tasks(root)?
            .into_iter()
            .filter(|t| t.matches(context, server))
            .collect::<Vec<_>>()
    ))
}

pub(super) fn clear(root: &Path, context: &str, server: &Server) -> Result<()> {
    let mut all = tasks(root)?;
    all.retain(|t| t.context != context || t.key != server.key);
    save_json(root, FILE, &all)
}

pub(super) fn commands(root: &Path, context: &str, server: &Server, args: &Value) -> Result<()> {
    if server.game != "java" {
        return Err("Scheduled commands require Minecraft Java.".into());
    }
    let mut all = tasks(root)?;
    if let Some(id) = args.get("remove") {
        let original = all.len();
        all.retain(|t| !t.matches(context, server) || id != &t.id);
        if original == all.len() {
            return Err("Refresh the task list and try again.".into());
        }
    } else {
        if all.iter().filter(|t| t.matches(context, server)).count() >= 12 {
            return Err("Each game supports up to 12 recurring tasks.".into());
        }
        let minutes = args["minutes"]
            .as_i64()
            .filter(|n| (5..=10080).contains(n))
            .ok_or("Select an interval between 5 and 10,080 minutes.")?;
        let text = args["text"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 500)
            .ok_or("Enter a command or message up to 500 bytes.")?;
        let task = Task {
            context: context.into(),
            server: server.name.clone(),
            key: server.key.clone(),
            id: Uuid::new_v4().simple().to_string(),
            announcement: args["announcement"]
                .as_bool()
                .ok_or("Select a task type.")?,
            text: text.into(),
            minutes,
            next: now() + minutes * 60,
            last: None,
            error: None,
        };
        task.command()?;
        all.push(task);
    }
    save_json(root, FILE, &all)
}

pub(super) async fn tick(root: &Path) -> Result<()> {
    let mut all = tasks(root)?;
    let start = now();
    let Some(job) = all
        .iter_mut()
        .filter(|t| t.next <= start)
        .min_by_key(|t| t.next)
    else {
        return Ok(());
    };
    let due = job.next;
    job.next = start + job.minutes * 60;
    job.last = Some(start);
    job.error = Some("Interrupted. Check the game logs.".into());
    let id = job.id.clone();
    // Persist the attempt first. Never replay a command after a controller crash.
    save_json(root, FILE, &all)?;
    let job = all.iter_mut().find(|t| t.id == id).ok_or(CHANGED)?;
    let result: Result<()> = async {
        if start.saturating_sub(due) >= job.minutes * 60 {
            return Err("Missed interval. This run was skipped.".into());
        }
        let server = Server::inspect(&job.context, &job.server).await?;
        if !job.matches(&job.context, &server) {
            return Err(CHANGED.into());
        }
        console::send(&job.context, &server, &job.command()?).await?;
        Ok(())
    }
    .await;
    job.error = result.as_ref().err().cloned();
    save_json(root, FILE, &all)?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn server() -> Server {
        Server {
            id: "a".repeat(64),
            name: "test".into(),
            game: "java",
            target: "/data",
            source: "/mnt/world".into(),
            bind: true,
            writable: true,
            running: false,
            key: "b".repeat(64),
        }
    }
    #[test]
    fn separate_mounts_and_edition_are_required() {
        let a = server();
        let mut b = server();
        assert!(!distinct(&a, &b));
        b.id = "c".repeat(64);
        b.key = "d".repeat(64);
        b.source = "/mnt/world/copy".into();
        assert!(!distinct(&a, &b));
        b.source = "/mnt/other".into();
        assert!(distinct(&a, &b));
        b.game = "bedrock";
        assert!(!distinct(&a, &b));
    }
    #[test]
    fn scheduled_commands_validate_and_remove_by_identity() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let s = server();
        let mut args = json!({"text":"test","minutes":1,"announcement":true});
        assert!(commands(root, "default", &s, &args).is_err());
        args["minutes"] = json!(5);
        commands(root, "default", &s, &args).unwrap();
        let saved = tasks(root).unwrap();
        assert_eq!(saved[0].command().unwrap(), "say test");
        assert!(commands(root, "other", &s, &json!({"remove":saved[0].id})).is_err());
        commands(root, "default", &s, &json!({"remove":saved[0].id})).unwrap();
        assert!(tasks(root).unwrap().is_empty());
    }
}
