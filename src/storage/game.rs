//! Game file operations are scoped to one current container and one known data
//! mount. No file or archive request can specify its own Docker mount source.
use super::{BUSY, LOCK, Result, archive, now, volume, volume::Mount};
use crate::{
    access::{read_json, save_json},
    engine,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::timeout,
};
use uuid::Uuid;

// Do not arm a new listener while another operation requires offline storage.
pub(crate) fn wake_guard() -> Result<tokio::sync::MutexGuard<'static, ()>> {
    LOCK.try_lock().map_err(|_| BUSY.into())
}

mod alerts;
mod console;
mod hub;
mod lab;
pub(crate) use lab::lab;
mod maintenance;
mod purge;
pub(crate) use maintenance::{before_deploy, tick_maintenance};
pub(crate) use purge::remove_server;

const SCHEDULES: &str = "game-schedules.json";
const CHANGED: &str = "The game server or its storage changed. Refresh the server and try again.";
const UNSUPPORTED: &str =
    "Select a supported game server with one dedicated game folder or local Docker volume.";
const STOP: &str =
    "Stop the game server and any other containers using this storage before making changes.";
const RESTORE: &str = "Restore incomplete. Keep the server stopped and inspect the folder. The pre-restore backup was retained.";
const INSPECT: &str = concat!(
    r#"{"id":{{json .Id}},"name":{{json .Name}},"image":{{json .Config.Image}},"#,
    r#""state":{{json .State.Status}},"mounts":{{json .Mounts}},"configured":{{json (index .HostConfig "Mounts")}},"#,
    r#""protected":{{if .Config.Labels}}{{json (index .Config.Labels "io.zentauri.protected")}}{{else}}""{{end}}}"#,
);

// Keep this in sync with web/gameServers.ts. Tags and digest pins may change
// during upgrades. A registry prefix other than Docker Hub is significant.
fn game(image: &str) -> Option<(&'static str, &'static str)> {
    let full = image.split([':', '@']).next()?;
    let repo = ["docker.io/", "index.docker.io/", "registry-1.docker.io/"]
        .into_iter()
        .find_map(|prefix| full.strip_prefix(prefix))
        .unwrap_or(full);
    if repo != full && repo.starts_with("ghcr.io/") {
        return None;
    }
    Some(match repo {
        "itzg/minecraft-server" => ("java", "/data"),
        "itzg/minecraft-bedrock-server" => ("bedrock", "/data"),
        "didstopia/rust-server" => ("rust", "/steamcmd/rust"),
        "indifferentbroccoli/projectzomboid-server-docker" => {
            ("zomboid", "/project-zomboid-config")
        }
        "joedwards32/cs2" => ("cs2", "/home/steam/cs2-dedicated"),
        "indifferentbroccoli/vrising-server-docker" => ("vrising", "/data/server-files"),
        "silentmecha/7dtd" => ("sevendays", "/home/steam/.local/share/7DaysToDie"),
        "jamesits/dst-server" => ("dst", "/data"),
        "hermsi/ark-server" => ("ark", "/app"),
        "indifferentbroccoli/enshrouded-server-docker" => ("enshrouded", "/home/steam/enshrouded"),
        "factoriotools/factorio" => ("factorio", "/factorio"),
        "ghcr.io/community-valheim-tools/valheim-server" | "ghcr.io/lloesche/valheim-server" => {
            ("valheim", "/config")
        }
        "robtme/satisfactory-server" | "wolveix/satisfactory-server" => ("satisfactory", "/config"),
        "thijsvanloef/palworld-server-docker" => ("palworld", "/palworld"),
        "passivelemon/terraria-docker" => ("terraria", "/opt/terraria/config"),
        _ => return None,
    })
}

pub(crate) fn valid_folder(path: &str) -> bool {
    if path.len() > 512 || !path.starts_with('/') {
        return false;
    }
    let parts: Vec<_> = path[1..].split('/').collect();
    if parts.len() < 2
        || parts.iter().any(|p| {
            p.is_empty()
                || p.len() > 255
                || p.starts_with('.')
                || p.trim() != *p
                || !p.chars().all(|c| c.is_alphanumeric() || "_. -".contains(c))
        })
    {
        return false;
    }
    match (parts[0], parts[1]) {
        (
            "bin" | "boot" | "dev" | "etc" | "lib" | "lib64" | "proc" | "root" | "run" | "sbin"
            | "sys" | "usr",
            _,
        )
        | ("var", "run" | "log" | "spool")
        | ("srv", "zentauri-private" | "zentauri-backups") => false,
        ("home" | "media" | "var", _) if parts.len() < 3 => false,
        ("var", "lib") => !matches!(parts[2], "docker" | "containerd" | "kubelet" | "zentauri"),
        ("srv", "zentauri") => parts.len() == 4 && parts[2] == "games",
        _ => true,
    }
}

/// Only initialize the freshly created, reviewed local bind. A helper checks
/// its identity again inside Docker before changing ownership of the empty root.
pub(crate) async fn prepare_folder(
    root: &Path,
    context: &str,
    name: &str,
    args: &Value,
) -> Result<()> {
    #[cfg(unix)]
    {
        use std::{
            fs,
            os::unix::fs::{DirBuilderExt, MetadataExt},
        };
        if root != Path::new("/data")
            || context != "default"
            || args["createOnly"] != true
            || !engine::valid_name(name)
        {
            return Ok(());
        }
        let path = format!("/srv/zentauri/games/{name}");
        if args["gameFolder"] != path || !valid_folder(&path) {
            return Ok(());
        }
        let yaml = args["yaml"].as_str().unwrap_or_default();
        let candidate = [
            "joedwards32/cs2",
            "indifferentbroccoli/vrising-server-docker",
            "silentmecha/7dtd",
        ]
        .iter()
        .any(|repo| yaml.starts_with(&format!("services:\n  server:\n    image: {repo}:latest\n")));
        if !candidate || !yaml.contains(&format!("        source: \"{path}\"\n")) {
            return Ok(());
        }
        let dir = root.join("games");
        let err = "Unable to prepare a new game directory. Check permissions and confirm the folder is unused.";
        if let Err(e) = fs::DirBuilder::new().mode(0o700).create(&dir)
            && e.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(err.into());
        }
        if !dir.symlink_metadata().is_ok_and(|m| m.is_dir()) {
            return Err(err.into());
        }
        let target = dir.join(name);
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&target)
            .map_err(|_| err)?;
        let meta = target.symlink_metadata().map_err(|_| err)?;
        if !meta.is_dir() {
            return Err(err.into());
        }
        volume::mounted_files(
            context,
            Mount::GameBind(&path),
            "GameOwner",
            &json!({"path":"root","dev":meta.dev(),"ino":meta.ino()}),
        )
        .await?;
    }
    Ok(())
}

struct Server {
    id: String,
    name: String,
    game: &'static str,
    target: &'static str,
    source: String,
    bind: bool,
    writable: bool,
    running: bool,
    key: String,
}

impl Server {
    fn parse(item: &Value) -> Result<Self> {
        let id = item["id"]
            .as_str()
            .filter(|s| engine::full_id(s))
            .ok_or(CHANGED)?;
        let name = item["name"]
            .as_str()
            .ok_or(CHANGED)?
            .trim_start_matches('/');
        if !engine::valid_name(name)
            || crate::workloads::reserved_container(name)
            || !matches!(item["protected"].as_str(), None | Some("" | "false"))
        {
            return Err("Protected game servers cannot be managed here.".into());
        }
        let running = match item["state"].as_str() {
            Some("running" | "restarting" | "paused") => true,
            Some("created" | "exited") => false,
            _ => return Err(CHANGED.into()),
        };
        let (game, target) = game(item["image"].as_str().ok_or(UNSUPPORTED)?).ok_or(UNSUPPORTED)?;
        let mut mounts = item["mounts"]
            .as_array()
            .ok_or(UNSUPPORTED)?
            .iter()
            .filter(|m| {
                m["Destination"]
                    .as_str()
                    .is_some_and(|p| Path::new(p).starts_with(target))
            });
        let mount = mounts.next().ok_or(UNSUPPORTED)?;
        // A nested mount or Docker volume subpath would expose files that
        // are not visible at the game's actual data root.
        if mount["Destination"] != target
            || mounts.next().is_some()
            || item["configured"].as_array().is_some_and(|configured| {
                configured.iter().any(|m| {
                    m["Target"] == target
                        && m["VolumeOptions"]["Subpath"]
                            .as_str()
                            .is_some_and(|path| !path.is_empty())
                })
            })
        {
            return Err(UNSUPPORTED.into());
        }
        let (bind, source) = match mount["Type"].as_str() {
            Some("bind") => (true, mount["Source"].as_str().filter(|s| valid_folder(s))),
            Some("volume") if mount["Driver"] == "local" => (
                false,
                mount["Name"].as_str().filter(|s| engine::valid_name(s)),
            ),
            _ => return Err(UNSUPPORTED.into()),
        };
        Ok(Self {
            id: id.into(),
            name: name.into(),
            game,
            target,
            source: source.ok_or(UNSUPPORTED)?.into(),
            bind,
            writable: mount["RW"].as_bool().ok_or(UNSUPPORTED)?,
            running,
            key: String::new(),
        })
    }

    fn mount(&self) -> Mount<'_> {
        if self.bind {
            Mount::GameBind(&self.source)
        } else {
            Mount::GameVolume(&self.source)
        }
    }

    fn storage_key(&self, context: &str, created: &str) -> String {
        // Keep backups through container recreation, never switch a schedule
        // to an unrelated server reusing a container or volume name.
        let input = [context, self.game, self.target, &self.source, created].join("\0");
        format!("{:x}", Sha256::digest(input))
    }

    async fn inspect(context: &str, selector: &str) -> Result<Self> {
        let raw = engine::read(
            context,
            &["container", "inspect", "--format", INSPECT, selector],
        )
        .await
        .map_err(|_| CHANGED)?;
        let mut server = Server::parse(&serde_json::from_str(&raw).map_err(|_| CHANGED)?)?;
        crate::workloads::ensure_mutable(context, std::slice::from_ref(&server.id))?;
        let created = if server.bind {
            String::new()
        } else {
            volume::inspect_game(context, &server.source).await?
        };
        server.key = server.storage_key(context, &created);
        Ok(server)
    }

    fn check(&self, args: &Value) -> Result<()> {
        if args["container"] != self.id || args["key"] != self.key {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    fn confirm(&self, args: &Value) -> Result<()> {
        if args["confirm"] != self.name {
            return Err("Type the current game server container name to confirm.".into());
        }
        Ok(())
    }

    async fn require_stopped(&self, context: &str, restore: Option<&str>) -> Result<()> {
        if !self.writable {
            return Err("The game's storage mount is read-only.".into());
        }
        if self.running {
            return Err(STOP.into());
        }
        if context == "default" && std::env::var("DOCKER_CONFIG").as_deref() == Ok("/data/docker") {
            let rules = read_json::<Vec<Value>>(Path::new("/data"), "runtime6.json")?;
            if rules.unwrap_or_default().iter().any(|rule| {
                rule["id"] == self.id
                    || rule["dependencies"]
                        .as_array()
                        .is_some_and(|ids| ids.iter().any(|id| id == &self.id))
            }) {
                return Err(
                    "Remove wake rules for this server before changing offline data.".into(),
                );
            }
        }
        // A short-lived probe may disappear between ps and inspect. Retry
        // the complete inventory, never accept a partially inspected batch.
        'inventory: for attempt in 0..3 {
            // Another running service may share this world's files. Ask Docker
            // for full mount names, never rely on the truncated ps display.
            let ids = engine::read(context, &["ps", "--no-trunc", "--quiet"])
                .await
                .map_err(|_| STOP)?;
            let ids: Vec<_> = ids.lines().collect();
            if ids.iter().any(|id| !engine::full_id(id) || *id == self.id) {
                return Err(STOP.into());
            }
            let hostname = std::env::var("HOSTNAME").unwrap_or_default();
            let mut helpers = 0;
            for chunk in ids.chunks(100) {
                let mut query = vec![
                    "container",
                    "inspect",
                    "--format",
                    concat!(
                        r#"{"id":{{json .Id}},"mounts":{{json .Mounts}},"#,
                        r#""marker":{{if .Config.Labels}}{{json (index .Config.Labels "io.zentauri.game-restore")}}{{else}}""{{end}}}"#,
                    ),
                ];
                query.extend_from_slice(chunk);
                let rows = match engine::rows(context, &query).await {
                    Ok(rows) if rows.len() == chunk.len() => rows,
                    _ if attempt < 2 => {
                        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                        continue 'inventory;
                    }
                    _ => return Err(STOP.into()),
                };
                for row in rows {
                    if restore.is_some_and(|marker| row["marker"] == marker) {
                        helpers += 1;
                        continue;
                    }
                    let controller = hostname.len() >= 12
                        && row["id"]
                            .as_str()
                            .is_some_and(|id| id.starts_with(&hostname));
                    if row["mounts"]
                        .as_array()
                        .is_some_and(|mounts| mounts.iter().any(|m| self.overlaps(m, controller)))
                    {
                        return Err(STOP.into());
                    }
                }
            }
            if restore.is_some() && helpers != 1 {
                return Err(RESTORE.into());
            }
            return Ok(());
        }
        Err(STOP.into())
    }

    fn overlaps(&self, mount: &Value, controller: bool) -> bool {
        if !self.bind {
            return mount["Name"] == self.source;
        }
        let Some(source) = mount["Source"].as_str().filter(|s| !s.is_empty()) else {
            return false;
        };
        // The default Zentauri service itself mounts the parent of games/.
        if controller && source == "/srv/zentauri" && mount["Destination"] == "/data" {
            return false;
        }
        Path::new(source).starts_with(&self.source)
            || (mount["RW"] == true && Path::new(&self.source).starts_with(source))
    }

    fn status(&self, context: &str, root: &Path) -> Result<Value> {
        let mut archives = archive::list(&archive::game_folder(root)?)?;
        archives.retain(|a| a.context == context && a.name == self.key);
        let schedule = schedules(root)?
            .into_iter()
            .find(|job| job.context == context && job.key == self.key);
        let kind = if self.bind { "bind" } else { "volume" };
        Ok(json!({
            "name": self.name, "key": self.key, "kind": kind, "source": self.source,
            "target": self.target, "running": self.running, "writable": self.writable,
            "archives": archives, "schedule": schedule,
            "maintenance":maintenance::status(root, context, self)?,
            "alerts":alerts::status(root,context,self)?,
            "commands":hub::status(root, context, self)?,
        }))
    }
}

// Docker can take minutes to receive and unpack the data. Keep the helper
// blocked before the first rename until Docker confirms the world is still
// offline and has no other writers. EOF and timeouts never grant permission.
async fn restore_world(
    context: &str,
    server: &Server,
    args: &Value,
    snapshot: &archive::Snapshot,
    mut source: tokio::fs::File,
    selection: Option<&Value>,
) -> Result<()> {
    let marker = Uuid::new_v4().simple().to_string();
    let mut cmd = volume::game_restore_command(context, server.mount(), &marker, snapshot)?;
    if let Some(region) = selection {
        cmd.arg(format!("region:{region}"));
    }
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| RESTORE)?;
    let mut input = child.stdin.take().ok_or(RESTORE)?;
    let mut output = child.stdout.take().ok_or(RESTORE)?;
    timeout(Duration::from_secs(600), async {
        // Never allow bytes appended to a changing archive to become the
        // helper's commit decision.
        let sent = tokio::io::copy(&mut (&mut source).take(snapshot.size), &mut input)
            .await
            .map_err(|_| RESTORE)?;
        if sent != snapshot.size {
            return Err(RESTORE.to_owned());
        }
        input.flush().await.map_err(|_| RESTORE)?;
        let mut ready = [0; 6];
        output.read_exact(&mut ready).await.map_err(|_| RESTORE)?;
        if &ready != b"ready\n" {
            return Err(RESTORE.to_owned());
        }
        let decision = timeout(Duration::from_secs(25), async {
            if source.metadata().await.map_err(|_| RESTORE)?.len() != snapshot.size {
                return Err(RESTORE.to_owned());
            }
            let current = Server::inspect(context, &server.id).await?;
            current.check(args)?;
            current.confirm(args)?;
            current.require_stopped(context, Some(&marker)).await
        })
        .await
        .unwrap_or_else(|_| Err(STOP.into()));
        input
            .write_all(if decision.is_ok() { b"1" } else { b"0" })
            .await
            .map_err(|_| RESTORE)?;
        drop(input);
        let status = child.wait().await.map_err(|_| RESTORE)?;
        decision?;
        if !status.success() {
            return Err(RESTORE.into());
        }
        Ok(())
    })
    .await
    .map_err(|_| RESTORE)?
}

/// Immutable, supported game only. No raw Docker response crosses the player portal.
pub(crate) async fn player_target(context: &str, id: &str) -> Result<Value> {
    if !engine::full_id(id) {
        return Err(CHANGED.into());
    }
    let s = Server::inspect(context, id).await?;
    if s.id != id {
        return Err(CHANGED.into());
    }
    let raw=engine::read(context,&["container","inspect","--format",
        r#"{"state":{{json .State.Status}},"health":{{with index .State "Health"}}{{json .Status}}{{else}}null{{end}}}"#,id]).await.map_err(|_|CHANGED)?;
    let status: Value = serde_json::from_str(&raw).map_err(|_| CHANGED)?;
    Ok(
        json!({"name":s.name,"key":s.key,"game":s.game,"state":status["state"],"health":status["health"]}),
    )
}

pub(crate) async fn player_files(
    context: &str,
    id: &str,
    key: &str,
    request: &Value,
) -> Result<Value> {
    let s = Server::inspect(context, id).await?;
    if s.id != id || s.game != "java" || s.key != key {
        return Err(CHANGED.into());
    }
    volume::mounted_files(context,s.mount(),"Players",&json!({"path":"stats","world":request["world"],"region":request["region"],"report":request["action"]})).await
}

pub(super) async fn action(context: &str, op: &str, args: &Value, root: &Path) -> Result<Value> {
    if op == "Catalog" {
        return hub::catalog(args).await;
    }
    let id = args["container"]
        .as_str()
        .filter(|s| engine::full_id(s))
        .ok_or(CHANGED)?;
    if op == "Status" {
        let server = Server::inspect(context, id).await?;
        if server.id != id {
            return Err(CHANGED.into());
        }
        return server.status(context, root);
    }
    // Read-only polling must not keep the global storage lock held or
    // interrupt file operations and backup jobs started by the operator.
    if op == "Console" && matches!(args["kind"].as_str(), Some("logs" | "list")) {
        let server = Server::inspect(context, id).await?;
        server.check(args)?;
        return console::action(context, &server, args).await;
    }
    let _guard = LOCK.try_lock().map_err(|_| BUSY)?;
    let server = Server::inspect(context, id).await?;
    server.check(args)?;
    if !matches!(
        op,
        "List"
            | "Read"
            | "Chunk"
            | "Verify"
            | "Download"
            | "WorldList"
            | "Players"
            | "Alerts"
            | "Schedule"
            | "Forget"
            | "Commands"
            | "Maintenance"
    ) {
        crate::resilience::verify(context, &json!({"ids":[server.id]})).await?;
        if op == "Clone" {
            crate::resilience::verify(context, &json!({"ids":[args["destination"]["container"]]}))
                .await?;
        }
    }
    let key = &server.key;
    let archive_id = || engine::name(args, "id");
    match op {
        "Alerts" => alerts::set(root, context, &server, args)?,
        "WorldList" if server.game == "java" => {
            return volume::mounted_files(
                context,
                server.mount(),
                "WorldList",
                &json!({"path":"worlds"}),
            )
            .await;
        }
        "Console" => return console::action(context, &server, args).await,
        "Clone" => return hub::clone_data(root, context, &server, args).await,
        "Commands" => hub::commands(root, context, &server, args)?,
        "Players" if server.game == "java" => {
            return volume::mounted_files(
                context,
                server.mount(),
                "Players",
                &json!({"path":"stats","world":args["world"]}),
            )
            .await;
        }
        "Maintenance" => maintenance::configure(root, context, &server, args)?,
        "Checkpoint" => return maintenance::checkpoint(root, context, &server, false).await,
        "WorldExport" | "WorldImport" => {
            if !matches!(server.game, "java" | "bedrock") {
                return Err("Select a Minecraft server for world transfers.".into());
            }
            server.require_stopped(context, None).await?;
            let mut request = args.clone();
            request["edition"] = json!(server.game);
            return volume::mounted_files(context, server.mount(), op, &request).await;
        }
        "Backup" => {
            let snapshot = archive::capture(
                &archive::game_folder(root)?,
                context,
                key,
                None,
                server.mount(),
            )
            .await?;
            return Ok(json!(snapshot));
        }
        "Schedule" => schedule(context, &server, root, args)?,
        "Verify" => {
            let (snapshot, _) =
                archive::verified(&archive::game_folder(root)?, context, key, archive_id()?)
                    .await?;
            return Ok(json!(snapshot));
        }
        "Download" => {
            let offset = args["offset"].as_u64().ok_or("Invalid download offset.")?;
            let data = archive::download(
                &archive::game_folder(root)?,
                context,
                key,
                archive_id()?,
                offset,
            )
            .await?;
            return Ok(json!({"data":data}));
        }
        "Forget" => {
            server.confirm(args)?;
            archive::forget(&archive::game_folder(root)?, context, key, archive_id()?)?;
        }
        "Restore" => {
            server.confirm(args)?;
            server.require_stopped(context, None).await?;
            let dir = archive::game_folder(root)?;
            let (snapshot, source) = archive::verified(&dir, context, key, archive_id()?).await?;
            // Keep a separate, non-expiring snapshot even after a successful
            // restore. The existing tree stays intact while the helper unpacks.
            let previous = archive::capture(&dir, context, key, None, server.mount()).await?;
            let current = Server::inspect(context, id).await?;
            current.check(args)?;
            current.confirm(args)?;
            current.require_stopped(context, None).await?;
            crate::resilience::verify(context, &json!({"ids":[current.id]})).await?;
            restore_world(context, &current, args, &snapshot, source, None).await?;
            return Ok(json!({"previous":previous}));
        }
        _ => {
            let file_op = match op {
                "List" => "list",
                "Read" => "read",
                "Chunk" => "chunk",
                "WritePart" => "writePart",
                "Upload" => "upload",
                "Mkdir" => "mkdir",
                "Save" => "save",
                "Metadata" => "metadata",
                "Extract" => "extract",
                "Rename" => "rename",
                "Copy" => "copy",
                "Move" => "move",
                "Remove" => "remove",
                _ => return Err("Unknown game storage operation.".into()),
            };
            if !matches!(file_op, "list" | "read" | "chunk") {
                server.require_stopped(context, None).await?;
            }
            return volume::mounted_files(context, server.mount(), file_op, args).await;
        }
    }
    Ok(json!({}))
}

#[derive(Serialize, Deserialize)]
struct Schedule {
    context: String,
    server: String,
    key: String,
    hours: i64,
    keep: usize,
    next: i64,
    last: Option<i64>,
    error: Option<String>,
}

fn schedules(root: &Path) -> Result<Vec<Schedule>> {
    let jobs: Vec<Schedule> = read_json(root, SCHEDULES)?.unwrap_or_default();
    if jobs.iter().any(|j| {
        !engine::valid_name(&j.context)
            || !engine::valid_name(&j.server)
            || !engine::full_id(&j.key)
            || !(1..=168).contains(&j.hours)
            || !(1..=30).contains(&j.keep)
    }) {
        return Err("Invalid game backup schedule data.".into());
    }
    Ok(jobs)
}

fn schedule(context: &str, server: &Server, root: &Path, args: &Value) -> Result<()> {
    let hours = args["hours"]
        .as_i64()
        .filter(|h| (0..=168).contains(h))
        .ok_or("Select an interval between 1 and 168 hours, or disable the schedule.")?;
    let mut jobs = schedules(root)?;
    jobs.retain(|s| s.context != context || s.key != server.key);
    if hours > 0 {
        let keep = args["keep"]
            .as_u64()
            .filter(|k| (1..=30).contains(k))
            .ok_or("Retain 1 to 30 scheduled backups.")? as usize;
        jobs.push(Schedule {
            context: context.into(),
            server: server.name.clone(),
            key: server.key.clone(),
            hours,
            keep,
            next: now(),
            last: None,
            error: None,
        });
    }
    save_json(root, SCHEDULES, &jobs)
}

/// Called under the shared storage lock, at most one due archive per tick.
pub(super) async fn tick(root: &Path) -> Result<()> {
    if crate::control::maintenance(root) {
        return Ok(());
    }
    let mut jobs = schedules(root)?;
    let start = now();
    let Some(job) = jobs
        .iter_mut()
        .filter(|j| j.next <= start)
        .min_by_key(|j| j.next)
    else {
        return Ok(());
    };
    let result: Result<()> = async {
        let server = Server::inspect(&job.context, &job.server).await?;
        if server.name != job.server || server.key != job.key {
            return Err(CHANGED.into());
        }
        archive::capture(
            &archive::game_folder(root)?,
            &job.context,
            &job.key,
            Some(job.keep),
            server.mount(),
        )
        .await?;
        Ok(())
    }
    .await;
    alerts::event(
        root,
        &job.context,
        &job.key,
        &job.server,
        if result.is_ok() {
            "Scheduled game backup completed"
        } else {
            "Scheduled game backup failed"
        },
    );
    job.last = Some(start);
    job.error = result.as_ref().err().cloned();
    job.next = start + job.hours * 3600;
    save_json(root, SCHEDULES, &jobs)?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Value {
        json!({
            "id": "a".repeat(64), "name": "/world", "image": "itzg/minecraft-server:latest",
            "state": "exited", "protected": "",
            "mounts": [{"Source":"/srv/zentauri/games/world","Destination":"/data","Type":"bind","RW":true}]
        })
    }

    #[test]
    fn catalog_is_repository_and_destination_specific() {
        for (image, target) in [
            ("docker.io/itzg/minecraft-server:java21", "/data"),
            ("itzg/minecraft-bedrock-server@sha256:0123", "/data"),
            ("factoriotools/factorio:stable", "/factorio"),
            ("ghcr.io/community-valheim-tools/valheim-server", "/config"),
            ("ghcr.io/lloesche/valheim-server:stable", "/config"),
            ("robtme/satisfactory-server", "/config"),
            ("wolveix/satisfactory-server", "/config"),
            ("thijsvanloef/palworld-server-docker", "/palworld"),
            (
                "passivelemon/terraria-docker:terraria-latest",
                "/opt/terraria/config",
            ),
        ] {
            let mut item = fixture();
            item["image"] = json!(image);
            item["mounts"][0]["Destination"] = json!(target);
            assert_eq!(Server::parse(&item).unwrap().target, target);
            item["mounts"][0]["Destination"] = json!("/other");
            assert!(Server::parse(&item).is_err());
        }
        for image in [
            "untrusted.test/itzg/minecraft-server",
            "docker.io/ghcr.io/community-valheim-tools/valheim-server",
            "itzg/minecraft-server-extra",
            "itzg/minecraft-server.example",
            "python",
        ] {
            assert!(game(image).is_none());
        }
    }

    #[test]
    fn folder_rules_cover_both_compose_and_existing_containers() {
        for path in [
            "/srv/zentauri/games/server-one",
            "/mnt/SSD/My World",
            "/var/games/world",
            "/home/alex/Games",
            "/srv/zentauri-games/World",
            "/tmp/étoile",
        ] {
            assert!(valid_folder(path), "{path}");
        }
        for path in [
            "/srv/zentauri",
            "/srv/zentauri/games",
            "/srv/zentauri/game-archives",
            "/srv/zentauri/games/a/b",
            "/srv/zentauri/games/../access.json",
            "/srv/zentauri-private/keys",
            "/srv/zentauri-backups/one",
            "relative/path",
            "/home/admin",
            "/home/user/.ssh",
            "/var/lib/docker/volumes/world",
            "/var/log/auth",
            "/proc/1/root",
            "/etc/passwd",
            "/tmp/path,readonly",
            "/tmp//name",
            "/tmp/name/",
        ] {
            assert!(!valid_folder(path), "{path}");
        }
    }

    #[test]
    fn reject_ambiguous_protected_or_partial_mounts() {
        let mut item = fixture();
        item["protected"] = json!("true");
        assert!(Server::parse(&item).is_err());
        item = fixture();
        item["mounts"]
            .as_array_mut()
            .unwrap()
            .push(json!({"Destination":"/data/sub"}));
        assert!(Server::parse(&item).is_err());
        item = fixture();
        item["mounts"][0] = json!({
            "Type":"volume","Name":"saved","Driver":"local","Destination":"/data","RW":false
        });
        let server = Server::parse(&item).unwrap();
        assert!(!server.writable && !server.bind);
        assert_ne!(
            server.storage_key("local", "old"),
            server.storage_key("local", "new")
        );
        item["configured"] = json!([{"Target":"/data","VolumeOptions":{"Subpath":"player"}}]);
        assert!(Server::parse(&item).is_err());
    }

    #[test]
    fn active_shared_paths_block_changes_except_the_controller_parent() {
        let server = Server::parse(&fixture()).unwrap();
        let controller = json!({"Source":"/srv/zentauri","Destination":"/data","RW":true});
        assert!(!server.overlaps(&controller, true));
        assert!(server.overlaps(&controller, false));
        for path in [
            "/srv/zentauri/games",
            "/srv/zentauri/games/world",
            "/srv/zentauri/games/world/test",
        ] {
            assert!(server.overlaps(&json!({"Source":path,"RW":true}), false));
        }
        assert!(!server.overlaps(
            &json!({"Source":"/srv/zentauri/games/world-2","RW":true}),
            false
        ));
    }

    #[test]
    fn schedules_persist_with_storage_identity_and_context() {
        let root = tempfile::tempdir().unwrap();
        let mut server = Server::parse(&fixture()).unwrap();
        server.key = server.storage_key("default", "");
        let mut replacement = fixture();
        replacement["id"] = json!("b".repeat(64));
        replacement["image"] = json!("docker.io/itzg/minecraft-server:java21");
        let replacement = Server::parse(&replacement).unwrap();
        assert_eq!(server.key, replacement.storage_key("default", ""));
        assert_ne!(server.key, replacement.storage_key("other", ""));
        let save = |args| schedule("default", &server, root.path(), &args);
        assert!(save(json!({"hours":1,"keep":0})).is_err());
        save(json!({"hours":1,"keep":3})).unwrap();
        assert_eq!(
            server.status("default", root.path()).unwrap()["schedule"]["keep"],
            3
        );
        assert!(server.status("other", root.path()).unwrap()["schedule"].is_null());
        save(json!({"hours":0})).unwrap();
        assert!(schedules(root.path()).unwrap().is_empty());
    }
}
