//! Administrator-only operations that require an interactive session.
use crate::{App, Shared, access, engine, field, vault, workloads};
use axum::{
    body::Body,
    extract::{ConnectInfo, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::Mutex;
use zeroize::Zeroizing;
type Result<T> = std::result::Result<T, String>;
const MAGIC: &[u8] = b"ZENTAURI-PORTABLE-1\0";
const LOCAL: &str = "local-backup.json";
const AUTO: &str = "update-rules.json";
const BUSY: &str = "Another backup or update is in progress. Try again shortly.";
static LOCK: Mutex<()> = Mutex::const_new(());
static RUN: Mutex<()> = Mutex::const_new(());
fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}
#[derive(Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Schedule {
    hours: i64,
    keep: usize,
    last: i64,
    next: i64,
    failed: bool,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Rule {
    context: String,
    id: String,
    name: String,
    image: String,
    hours: i64,
    last: i64,
    next: i64,
    backup: bool,
    status: String,
}
fn rules(root: &Path) -> Result<Vec<Rule>> {
    Ok(access::read_json(root, AUTO)?.unwrap_or_default())
}
fn plan(root: &Path) -> Result<Schedule> {
    Ok(access::read_json(root, LOCAL)?.unwrap_or(Schedule {
        keep: 7,
        ..Default::default()
    }))
}
fn derive(pass: &str, salt: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    if pass.contains('\0') || !(12..=256).contains(&pass.len()) {
        return Err("Use a passphrase of 12 to 256 bytes.".into());
    }
    let mut key = Zeroizing::new([0u8; 32]);
    argon2::Argon2::new(
        argon2::Algorithm::Argon2id,
        argon2::Version::V0x13,
        argon2::Params::new(65536, 3, 1, Some(32)).map_err(|_| "Invalid backup parameters.")?,
    )
    .hash_password_into(pass.as_bytes(), salt, &mut *key)
    .map_err(|_| "Could not process this passphrase.")?;
    Ok(key)
}
fn portable(bytes: &[u8], pass: &str) -> Result<Vec<u8>> {
    let mut salt = [0u8; 16];
    OsRng.fill_bytes(&mut salt);
    let cipher = vault::encrypt(&*derive(pass, &salt)?, bytes)?;
    Ok([MAGIC, &salt, &cipher].concat())
}
fn unpack(bytes: &[u8], pass: &str) -> Result<Vec<u8>> {
    let body = bytes
        .strip_prefix(MAGIC)
        .filter(|v| v.len() > 16)
        .ok_or("Select a password-protected .ztb file.")?;
    vault::decrypt(&*derive(pass, &body[..16])?, &body[16..])
}
// A raw body is bounded here after authentication, not by the normal JSON route.
pub async fn unlock(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    if !crate::trusted(&headers)
        || headers.contains_key(header::AUTHORIZATION)
        || crate::token(&headers).is_empty()
        || app.maintenance
    {
        return crate::denied();
    }
    let Some(user) = app.user(&headers).await.filter(|v| v["admin"] == true) else {
        return crate::denied();
    };
    let Ok(_lock) = LOCK.try_lock() else {
        return crate::fail(StatusCode::CONFLICT, BUSY);
    };
    let result = async {
        let raw = tokio::time::timeout(
            Duration::from_secs(60),
            axum::body::to_bytes(body, 40 * 1024 * 1024),
        )
        .await
        .map_err(|_| "Upload timed out.")?
        .map_err(|_| "Maximum backup size is 40 MiB.")?;
        tokio::task::spawn_blocking(move || {
            let n = raw
                .iter()
                .take(257)
                .position(|b| *b == 0)
                .ok_or("Missing password.")?;
            let pass = std::str::from_utf8(&raw[..n]).map_err(|_| "Invalid password.")?;
            unpack(&raw[n + 1..], pass)
        })
        .await
        .map_err(|_| "Could not unlock this backup.")?
    }
    .await;
    app.log(
        field(&user, "name"),
        "studio.unlock",
        "",
        "",
        result.is_ok(),
        &addr.ip().to_string(),
    )
    .await;
    match result {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, "application/gzip"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=zentauri-config.tar.gz",
                ),
            ],
            bytes,
        )
            .into_response(),
        Err(e) => crate::fail(StatusCode::BAD_REQUEST, &e),
    }
}
fn archive_id(s: &str) -> bool {
    let Some(s) = s
        .strip_prefix("config-")
        .and_then(|v| v.strip_suffix(".ztv"))
    else {
        return false;
    };
    s.len() == 43
        && s.as_bytes()[10] == b'-'
        && s.as_bytes()[..10].iter().all(u8::is_ascii_digit)
        && s.as_bytes()[11..].iter().all(u8::is_ascii_hexdigit)
}
fn archives(root: &Path) -> Result<Vec<Value>> {
    let dir = root.join("local-backups");
    if !dir.exists() {
        return Ok(vec![]);
    }
    if dir.is_symlink() || !dir.is_dir() {
        return Err("Invalid backup directory.".into());
    }
    let mut files = vec![];
    for item in fs::read_dir(dir)
        .map_err(|_| "Cannot read local backups.")?
        .flatten()
    {
        let name = item.file_name().to_string_lossy().to_string();
        if !archive_id(&name) || !item.file_type().is_ok_and(|f| f.is_file()) {
            continue;
        }
        if let Ok(meta) = item.metadata() {
            files.push(
                json!({"id":name,"size":meta.len(),"time":name[7..17].parse::<i64>().unwrap_or(0)}),
            )
        }
    }
    files.sort_by(|a, b| field(b, "id").cmp(field(a, "id")));
    Ok(files)
}
async fn archive(root: &Path, s: &mut Schedule) -> Result<()> {
    if !vault::enabled() {
        return Err("Set ZENTAURI_KEY_FILE before keeping encrypted local snapshots.".into());
    }
    let bytes = Zeroizing::new(crate::config_backup::capture_local(root).await?);
    let dir = root.join("local-backups");
    use std::os::unix::fs::DirBuilderExt;
    if !dir.exists() {
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(|_| "Cannot create local backup directory.")?;
    }
    if dir.is_symlink() || !dir.is_dir() {
        return Err("Invalid local backup directory.".into());
    }
    let filename = format!("config-{}-{}.ztv", now(), uuid::Uuid::new_v4().simple());
    let mut temp = tempfile::NamedTempFile::new_in(&dir).map_err(|_| "Cannot stage backup.")?;
    let sealed = vault::seal(&bytes)?;
    temp.write_all(&sealed)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|_| "Cannot write backup.")?;
    temp.persist_noclobber(dir.join(&filename))
        .map_err(|_| "Cannot publish backup.")?;
    let others = archives(root)?
        .into_iter()
        .filter(|v| field(v, "id") != filename);
    for item in others.skip(s.keep.clamp(1, 90) - 1) {
        fs::remove_file(dir.join(field(&item, "id")))
            .map_err(|_| "Backup saved but retention failed.")?;
    }
    s.last = now();
    s.failed = false;
    Ok(())
}
fn host_root(root: &Path) -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("ZENTAURI_BROWSE_ROOT")?);
    let actual = dir.canonicalize().ok()?;
    let data = root.canonicalize().ok()?;
    if dir != actual
        || !dir.is_dir()
        || dir == Path::new("/")
        || dir.starts_with(&data)
        || data.starts_with(&dir)
        || ["/etc", "/proc", "/sys", "/root", "/dev", "/run", "/var/run"]
            .iter()
            .any(|d| dir.starts_with(d))
        || [
            "ZENTAURI_KEY_FILE",
            "ZENTAURI_BACKUP_FILE",
            "ZENTAURI_GIT_CREDENTIALS_FILE",
        ]
        .iter()
        .filter_map(std::env::var_os)
        .any(|p| Path::new(&p).starts_with(&dir))
    {
        return None;
    }
    Some(dir)
}
async fn host_files(root: &Path, args: &Value) -> Result<Value> {
    use std::process::Stdio;
    use tokio::{io::AsyncWriteExt, process::Command};
    let dir=host_root(root).ok_or("Ask the server operator to mount one read-only project directory and set ZENTAURI_BROWSE_ROOT.")?;
    let task = match field(args, "task") {
        "list" => "list",
        "read" => "read",
        "chunk" => "chunk",
        _ => return Err("This project directory is read-only.".into()),
    };
    let mut child = Command::new("python3")
        .args([
            "-I",
            "-S",
            "-B",
            "-c",
            include_str!("storage/helper.py"),
            task,
            "host",
        ])
        .env_clear()
        .env("ZENTAURI_READ_ROOT", dir)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "File helper unavailable.")?;
    let payload = serde_json::to_vec(args).unwrap();
    let out = tokio::time::timeout(Duration::from_secs(30), async move {
        child.stdin.take().unwrap().write_all(&payload).await?;
        child.wait_with_output().await
    })
    .await
    .map_err(|_| "Read timed out.")?
    .map_err(|_| "Read failed.")?;
    let data: Value =
        serde_json::from_slice(&out.stdout).map_err(|_| "Could not read the selected folder.")?;
    if let Some(msg) = data["error"].as_str() {
        return Err(msg.into());
    }
    Ok(data)
}
pub fn known(op: &str) -> bool {
    matches!(
        op,
        "studio.history"
            | "studio.status"
            | "studio.filter"
            | "studio.host"
            | "studio.export"
            | "studio.schedule"
            | "studio.backup"
            | "studio.automate"
            | "studio.checkNow"
    )
}
pub async fn action(app: &App, ctx: &str, op: &str, args: &Value) -> Result<Value> {
    let root = app.root();
    if !engine::valid_name(ctx) {
        return Err("Choose a Docker context.".into());
    }
    match op {
        "studio.status" => {
            return Ok(
                json!({"encrypted":vault::enabled(),"hostFiles":host_root(root).is_some(),"schedule":plan(root)?,"archives":archives(root)?,"rules":rules(root)?.into_iter().filter(|r|r.context==ctx).collect::<Vec<_>>()}),
            );
        }
        "studio.filter" => {
            let label = field(args, "label");
            if label.len() > 256
                || label.is_empty()
                || label.chars().any(|c| c.is_control())
                || label.starts_with('=')
            {
                return Err("Provide a label name or key=value.".into());
            }
            let matches = engine::read(
                ctx,
                &[
                    "ps",
                    "-aq",
                    "--no-trunc",
                    "--filter",
                    &format!("label={label}"),
                ],
            )
            .await?;
            return Ok(
                json!({"ids":matches.lines().filter(|v|engine::full_id(v)).collect::<Vec<_>>()}),
            );
        }
        "studio.history" => {
            let id = field(args, "id").to_owned();
            if !engine::full_id(&id) {
                return Err("Choose a full Docker ID.".into());
            }
            let dir = root.to_owned();
            let days = args["days"].as_i64().unwrap_or(1);
            let context = ctx.to_owned();
            return tokio::task::spawn_blocking(move || {
                crate::timeline::history(&dir, &context, &id, days, now())
            })
            .await
            .map_err(|_| "History task failed.")?
            .map_err(|_| "Container history is unavailable.".into());
        }
        "studio.host" if app.unrestricted() && ctx == "default" => {
            return host_files(root, args).await;
        }
        "studio.automate" | "studio.checkNow" if app.unrestricted() => {
            return automate(app, ctx, op, args).await;
        }
        "studio.backup" | "studio.export" | "studio.schedule" => {}
        _ => return Err("This operation is disabled by server policy.".into()),
    }
    let _guard = LOCK.try_lock().map_err(|_| BUSY)?;
    let mut s = plan(root)?;
    if op == "studio.export" {
        let id = field(args, "id");
        let pass = Zeroizing::new(field(args, "passphrase").to_string());
        if pass.contains('\0') || !(12..=256).contains(&pass.len()) {
            return Err("Use 12 to 256 bytes for your passphrase.".into());
        }
        let raw = Zeroizing::new(if id.is_empty() {
            crate::config_backup::capture_local(root).await?
        } else {
            if !archives(root)?.iter().any(|v| field(v, "id") == id) {
                return Err("Select an existing backup.".into());
            }
            vault::open(
                &fs::read(root.join("local-backups").join(id)).map_err(|_| "Backup not found.")?,
            )?
        });
        let file = tokio::task::spawn_blocking(move || portable(&raw, &pass))
            .await
            .map_err(|_| "Failed to protect backup.")??;
        return Ok(json!({"data":STANDARD.encode(file)}));
    }
    if op == "studio.schedule" {
        let hours = args["hours"]
            .as_i64()
            .filter(|v| (0..=720).contains(v))
            .ok_or("Use an interval of 1–720 hours or zero to disable.")?;
        if hours != 0 && !vault::enabled() {
            return Err("Configure a private installation key to schedule local backups.".into());
        }
        let keep = args["keep"]
            .as_u64()
            .filter(|v| (1..=90).contains(v))
            .ok_or("Keep between 1 and 90 backups.")? as usize;
        s.hours = hours;
        s.keep = keep;
        s.next = if hours > 0 { now() + hours * 3600 } else { 0 };
    } else {
        archive(root, &mut s).await?
    }
    access::save_json(root, LOCAL, &s)?;
    Ok(json!(s))
}

// Approval follows a replacement only after Workloads has checked the exact
// prior ID and completed its normal health-gated swap. External IDs never inherit it.
async fn target(ctx: &str, id: &str) -> Result<Value> {
    if !engine::full_id(id) {
        return Err("Select an existing Docker container.".into());
    }
    let fmt = r#"{"id":{{json .Id}},"image":{{json .Config.Image}},"imageId":{{json .Image}},"name":{{json .Name}},"state":{{json .State.Status}},"managed":{{json (index .Config.Labels "com.docker.compose.project")}},"protected":{{json (index .Config.Labels "io.zentauri.protected")}},"swarm":{{json (index .Config.Labels "com.docker.swarm.service.name")}}}"#;
    let raw = engine::read(ctx, &["container", "inspect", "--format", fmt, id])
        .await
        .map_err(|_| "This container was removed or replaced.")?;
    let result: Value =
        serde_json::from_str(&raw).map_err(|_| "Cannot read container identity.")?;
    if result["id"] != id
        || result["protected"] == "true"
        || !field(&result, "swarm").is_empty()
        || !field(&result, "managed").is_empty()
        || crate::workloads::reserved_container(field(&result, "name").trim_start_matches('/'))
    {
        return Err("Choose an unprotected standalone container.".into());
    }
    let image = field(&result, "image");
    engine::tag_parts(image)?;
    if image.starts_with("sha256:") {
        return Err("Select a container created from a mutable image tag.".into());
    }
    Ok(result)
}
async fn apply(rule: &mut Rule, root: &Path) -> Result<()> {
    let c = target(&rule.context, &rule.id).await?;
    if field(&c, "name").trim_start_matches('/') != rule.name || field(&c, "image") != rule.image {
        return Err("Identity changed.".into());
    }
    if field(&c, "state") != "running" {
        rule.status = "Skipped · not running".into();
        return Ok(());
    }
    let local = engine::read(
        &rule.context,
        &["image", "inspect", "--format", "{{.Id}}", &rule.image],
    )
    .await?;
    let update = engine::check_image(&rule.context, &rule.image).await?;
    if update["update"] != true && local.trim() == field(&c, "imageId") {
        rule.status = "Current".into();
        return Ok(());
    }
    if rule.context == "default"
        && crate::infra6::gate(root, &rule.image, field(&update, "remote")).is_err()
    {
        rule.status = "Held by Update lab policy".into();
        return Ok(());
    }
    let new = workloads::action(
        &rule.context,
        "workload.update",
        &json!({"ids":[rule.id],"pull":true,"backupVolumes":rule.backup,"confirm":"UPDATE"}),
        root,
    )
    .await?;
    let id = field(&new["changed"][0], "id");
    if !engine::full_id(id) {
        return Err("Review the replacement in Containers.".into());
    }
    rule.id = id.to_owned();
    rule.status = "Updated · startup verified".into();
    Ok(())
}
async fn check_rule(root: &Path, list: &mut [Rule], n: usize) -> Result<()> {
    let r = &mut list[n];
    r.last = now();
    r.next = r.last + r.hours * 3600;
    r.status = "Check interrupted · review before retrying".into();
    access::save_json(root, AUTO, &list)?;
    let r = &mut list[n];
    let ok = apply(r, root).await.is_ok();
    if !ok {
        r.status = "Check failed · review image, backup and startup".into();
    }
    access::save_json(root, AUTO, &list)?;
    if ok {
        Ok(())
    } else {
        Err(
            "Check failed. Inspect the registry, volume backups and container recovery points."
                .into(),
        )
    }
}
async fn automate(app: &App, ctx: &str, op: &str, args: &Value) -> Result<Value> {
    if ctx != "default" || std::env::var_os("ZENTAURI_CHANGE_FILE").is_some() {
        return Err(
            "Update automation requires the local default context without change control.".into(),
        );
    }
    let _guard = RUN.try_lock().map_err(|_| BUSY)?;
    let root = app.root();
    let mut list = rules(root)?;
    let id = field(args, "id");
    let pos = list.iter().position(|r| r.id == id && r.context == ctx);
    if op == "studio.checkNow" {
        let n = pos.ok_or("Rule not found.")?;
        check_rule(root, &mut list, n).await?;
        return Ok(json!({}));
    }
    let hours = args["hours"]
        .as_i64()
        .filter(|v| (0..=720).contains(v))
        .ok_or("Choose an interval from 1 to 720 hours.")?;
    if let Some(n) = pos {
        list.remove(n);
    }
    if hours > 0 {
        if list.len() >= 64 {
            return Err("Limit of 64 local rules reached.".into());
        }
        let c = target(ctx, id).await?;
        let name = field(&c, "name").trim_start_matches('/');
        if field(args, "confirm") != name || field(args, "image") != field(&c, "image") {
            return Err("Type the current container name and verify its image.".into());
        }
        list.push(Rule {
            context: ctx.into(),
            id: id.into(),
            image: field(&c, "image").into(),
            name: name.into(),
            backup: args["backup"] == true,
            hours,
            last: 0,
            next: now() + 3600 * hours,
            status: "Scheduled".into(),
        });
    }
    access::save_json(root, AUTO, &list)?;
    Ok(json!({}))
}
pub async fn tick(app: &App) {
    if app.maintenance {
        return;
    }
    let root = app.root();
    if let Ok(_lock) = LOCK.try_lock()
        && let Ok(mut schedule) = plan(root)
        && schedule.hours > 0
        && schedule.next <= now()
    {
        let ok = archive(root, &mut schedule).await.is_ok();
        schedule.failed = !ok;
        schedule.next = now() + schedule.hours * 3600;
        let saved = access::save_json(root, LOCAL, &schedule).is_ok();
        app.log(
            "Backup",
            "studio.backup",
            "default",
            "",
            ok && saved,
            "scheduler",
        )
        .await;
    }
    if app.unrestricted()
        && !crate::control::maintenance(root)
        && std::env::var_os("ZENTAURI_CHANGE_FILE").is_none()
        && let Ok(_guard) = RUN.try_lock()
        && let Ok(mut list) = rules(root)
        && let Some(n) = list
            .iter()
            .position(|r| r.context == "default" && r.next <= now())
    {
        let ok = check_rule(root, &mut list, n).await.is_ok();
        app.log(
            "Auto update",
            "studio.checkNow",
            "default",
            &list[n].name,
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
    fn backup_passphrase_is_independent_and_authenticated() {
        let text = b"fixture";
        let password = "a private test passphrase";
        let mut wrapped = portable(text, password).unwrap();
        assert_eq!(unpack(&wrapped, password).unwrap(), text);
        assert!(unpack(&wrapped, "not the passphrase").is_err());
        *wrapped.last_mut().unwrap() ^= 1;
        assert!(unpack(&wrapped, password).is_err());
        assert!(!archive_id(
            "../config-1234567890-22222222222222222222222222222222.ztv"
        ))
    }
}
