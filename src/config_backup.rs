//! Operator-pinned S3 backups. API callers can control timing only. A backup
//! may contain password hashes, automation settings and private Compose files.
use crate::access::{read_json, save_json};
use axum::http::Uri;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Mutex,
    time::timeout,
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
const STATE: &str = "config-backup.json";
const SETTINGS: &str =
    "Check ZENTAURI_BACKUP_FILE, its private permissions and HTTPS storage settings.";
const SNAPSHOT: &str = "Could not capture a stable configuration snapshot. Check Python, files, temporary space and the 32 MiB input limit.";
const UPLOAD: &str = "Upload failed. Check curl, TLS, credentials, region and write access to the configured bucket.";
const BUSY: &str = "A configuration backup is already running.";
static LOCK: Mutex<()> = Mutex::const_new(());

fn now() -> i64 {
    jiff::Timestamp::now().as_second()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Destination {
    endpoint: String,
    bucket: String,
    region: String,
    #[serde(default)]
    prefix: String,
    access_key: String,
    secret_key: String,
    #[serde(default)]
    session_token: String,
    #[serde(default)]
    ca_file: String,
}

fn path_part(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

impl Destination {
    fn validate(&self) -> Result<()> {
        let url = self.endpoint.parse::<Uri>().map_err(|_| SETTINGS)?;
        let host = url.host().ok_or(SETTINGS)?;
        let safe = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_graphic());
        let slug = |s: &str| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        };
        if url.scheme_str() != Some("https")
            || !host
                .split('.')
                .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
            || url.authority().is_none_or(|a| {
                a.as_str() != self.endpoint.strip_prefix("https://").unwrap_or_default()
                    || a.as_str().contains('@')
                    || (a.as_str().contains(':') && url.port_u16().unwrap_or_default() == 0)
            })
            || !(3..=63).contains(&self.bucket.len())
            || !self
                .bucket
                .split('.')
                .all(|s| slug(s) && !s.starts_with('-') && !s.ends_with('-'))
            || !slug(&self.region)
            || self.region.len() > 64
            || self.prefix.len() > 512
            || (!self.prefix.is_empty() && !self.prefix.split('/').all(path_part))
            || !safe(&self.access_key)
            || self.access_key.contains(':')
            || !safe(&self.secret_key)
            || (!self.session_token.is_empty() && !safe(&self.session_token))
            || (!self.ca_file.is_empty()
                && (!Path::new(&self.ca_file).is_absolute()
                    || self.ca_file.chars().any(char::is_control)))
        {
            return Err(SETTINGS.into());
        }
        Ok(())
    }
    fn base(&self) -> String {
        let mut path = format!("{}/{}", self.endpoint, self.bucket);
        if !self.prefix.is_empty() {
            path.push('/');
            path.push_str(&self.prefix)
        }
        path
    }
    fn secret_config(&self) -> String {
        // Only printable ASCII is accepted. JSON quoting escapes both quote
        // and backslash for curl's double-quoted config format.
        let mut text = format!(
            "user = {}\n",
            json!(format!("{}:{}", self.access_key, self.secret_key))
        );
        if !self.session_token.is_empty() {
            text.push_str(&format!(
                "header = {}\n",
                json!(format!("x-amz-security-token: {}", self.session_token))
            ));
        }
        text
    }
}

fn destination(root: &Path) -> Result<Destination> {
    use std::io::Read;
    let path = PathBuf::from(env::var_os("ZENTAURI_BACKUP_FILE").ok_or(SETTINGS)?);
    let meta = fs::symlink_metadata(&path).map_err(|_| SETTINGS)?;
    if !path.is_absolute()
        || !meta.is_file()
        || meta.len() > 32768
        || path
            .canonicalize()
            .map_err(|_| SETTINGS)?
            .starts_with(root.canonicalize().map_err(|_| SETTINGS)?)
    {
        return Err(SETTINGS.into());
    }
    let file = fs::File::open(&path).map_err(|_| SETTINGS)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let info = file.metadata().map_err(|_| SETTINGS)?;
        if info.ino() != meta.ino()
            || info.dev() != meta.dev()
            || info.mode() & 0o077 != 0
            || info.nlink() != 1
        {
            return Err(SETTINGS.into());
        }
    }
    let target: Destination = serde_json::from_reader(file.take(32769)).map_err(|_| SETTINGS)?;
    target.validate()?;
    Ok(target)
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Schedule {
    hours: u32,
    next: i64,
    last_attempt: i64,
    last_success: i64,
    last_object: String,
    size: u64,
    error: String,
}

impl Schedule {
    fn load(root: &Path) -> Result<Self> {
        let schedule: Self = read_json(root, STATE)?.unwrap_or_default();
        if schedule.hours > 720 {
            return Err("Invalid backup schedule.".into());
        }
        Ok(schedule)
    }
    fn status(&self, root: &Path) -> Value {
        let mut data = json!(self);
        data["running"] = json!(LOCK.try_lock().is_err());
        if let Ok(target) = destination(root) {
            data["destination"] = json!(target.base());
        } else if env::var_os("ZENTAURI_BACKUP_FILE").is_some() {
            data["warning"] = json!(SETTINGS);
        }
        data
    }
    async fn run(&mut self, root: &Path) -> Result<()> {
        self.last_attempt = now();
        self.error = "The previous backup was interrupted.".into();
        self.next = if self.hours == 0 { 0 } else { now() + 900 };
        save_json(root, STATE, self)?;
        let result = upload(root).await;
        match &result {
            Ok((object, size)) => {
                self.last_success = now();
                self.last_object.clone_from(object);
                self.size = *size;
                self.error.clear();
                if self.hours != 0 {
                    self.next = now() + i64::from(self.hours) * 3600;
                }
            }
            Err(error) => self.error.clone_from(error),
        }
        save_json(root, STATE, self)?;
        result.map(|_| ())
    }
}

struct Workspace(PathBuf);
impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn process(program: &str) -> Command {
    let mut command = Command::new(program);
    command
        .env_clear()
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(path) = env::var_os("PATH") {
        command.env("PATH", path);
    }
    command
}

pub(crate) async fn capture_local(root: &Path) -> Result<Vec<u8>> {
    let id = Uuid::new_v4().simple().to_string();
    let dir = env::temp_dir().join(format!("zentauri-config-{id}"));
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&dir).map_err(|_| SNAPSHOT)?;
    let work = Workspace(dir);
    let archive = work.0.join("config.tar.gz");
    let script = env::var_os("ZENTAURI_BACKUP_SCRIPT")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/usr/local/lib/zentauri/config_backup.py"));
    if !script.is_absolute() {
        return Err(SNAPSHOT.into());
    }
    let status = timeout(
        Duration::from_secs(60),
        process("python3")
            .args(["-I", "-B"])
            .arg(script)
            .arg(root.canonicalize().map_err(|_| SNAPSHOT)?)
            .arg(&archive)
            .status(),
    )
    .await
    .map_err(|_| SNAPSHOT)?
    .map_err(|_| SNAPSHOT)?;
    if !status.success() {
        return Err(SNAPSHOT.into());
    }
    tokio::fs::read(archive).await.map_err(|_| SNAPSHOT.into())
}

async fn upload(root: &Path) -> Result<(String, u64)> {
    let target = destination(root)?;
    let id = Uuid::new_v4().simple().to_string();
    let dir = env::temp_dir().join(format!("zentauri-config-{id}"));
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&dir).map_err(|_| SNAPSHOT)?;
    let work = Workspace(dir);
    let archive = work.0.join("config.tar.gz");
    let script = env::var_os("ZENTAURI_BACKUP_SCRIPT")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/usr/local/lib/zentauri/config_backup.py"));
    if !script.is_absolute() {
        return Err(SNAPSHOT.into());
    }
    let status = timeout(
        Duration::from_secs(60),
        process("python3")
            .args(["-I", "-B"])
            .arg(script)
            .arg(root.canonicalize().map_err(|_| SNAPSHOT)?)
            .arg(&archive)
            .status(),
    )
    .await
    .map_err(|_| SNAPSHOT)?
    .map_err(|_| SNAPSHOT)?;
    if !status.success() {
        return Err(SNAPSHOT.into());
    }
    let mut input = tokio::fs::File::open(&archive)
        .await
        .map_err(|_| SNAPSHOT)?;
    let mut digest = Sha256::new();
    let mut buffer = vec![0; 65536];
    let mut size = 0u64;
    loop {
        let n = input.read(&mut buffer).await.map_err(|_| SNAPSHOT)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        digest.update(&buffer[..n]);
    }
    let object = format!("zentauri-{}-{id}.tar.gz", now());
    let mut curl = process("curl");
    curl.args([
        "--disable",
        "--config",
        "-",
        "--proto",
        "=https",
        "--silent",
        "--fail",
        "--globoff",
        "--connect-timeout",
        "10",
        "--max-time",
        "150",
        "--aws-sigv4",
        &format!("aws:amz:{}:s3", target.region),
        "--header",
        "If-None-Match: *",
        "--header",
        "Content-Type: application/gzip",
        "--header",
        &format!("x-amz-content-sha256: {:x}", digest.finalize()),
        "--output",
        "/dev/null",
        "--write-out",
        "%{response_code}",
        "--upload-file",
    ])
    .arg(&archive);
    if !target.ca_file.is_empty() {
        curl.arg("--cacert").arg(&target.ca_file);
    }
    curl.arg(format!("{}/{object}", target.base()))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    let result = timeout(Duration::from_secs(160), async {
        let mut child = curl.spawn().map_err(|_| UPLOAD)?;
        child
            .stdin
            .take()
            .ok_or(UPLOAD)?
            .write_all(target.secret_config().as_bytes())
            .await
            .map_err(|_| UPLOAD)?;
        child.wait_with_output().await.map_err(|_| UPLOAD)
    })
    .await
    .map_err(|_| UPLOAD)??;
    if !result.status.success() || !matches!(&result.stdout[..], b"200" | b"201" | b"204") {
        return Err(UPLOAD.into());
    }
    Ok((object, size))
}

pub async fn action(_context: &str, op: &str, args: &Value, root: &Path) -> Result<Value> {
    if op == "backup.status" {
        return Ok(Schedule::load(root)?.status(root));
    }
    let guard = LOCK.try_lock().map_err(|_| BUSY)?;
    let mut schedule = Schedule::load(root)?;
    match op {
        "backup.save" => {
            let hours = args["hours"]
                .as_u64()
                .filter(|h| *h <= 720)
                .ok_or("Choose 1–720 hours, or 0 to pause.")?;
            if hours > 0 {
                destination(root)?;
            }
            schedule.hours = hours as u32;
            schedule.next = if hours == 0 { 0 } else { now() };
            save_json(root, STATE, &schedule)?;
        }
        "backup.run" => {
            destination(root)?;
            schedule.run(root).await?;
        }
        _ => return Err("Unknown backup action.".into()),
    }
    drop(guard);
    Ok(schedule.status(root))
}

pub async fn tick(root: &Path) -> Option<Result<()>> {
    let _guard = LOCK.try_lock().ok()?;
    let mut schedule = match Schedule::load(root) {
        Ok(s) => s,
        Err(e) => return Some(Err(e)),
    };
    if schedule.hours == 0 || schedule.next > now() {
        return None;
    }
    Some(schedule.run(root).await)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn destinations_are_single_https_origins_and_credentials_are_quoted() {
        let mut d:Destination=serde_json::from_value(json!({"endpoint":"https://s3.example.test:8443","region":"eu-west-1","bucket":"test-bucket","prefix":"daily/config","accessKey":"fixture","secretKey":"a\\b\"c"})).unwrap();
        d.validate().unwrap();
        assert_eq!(
            d.base(),
            "https://s3.example.test:8443/test-bucket/daily/config"
        );
        assert_eq!(d.secret_config(), "user = \"fixture:a\\\\b\\\"c\"\n");
        for bad in [
            "http://localhost",
            "https://user@example.com",
            "https://x/",
            "https://x/path",
            "https://x?secret",
            "https://x:bad",
            "https://x#fragment",
            "https://a,b",
            "https://x:0",
        ] {
            d.endpoint = bad.into();
            assert!(d.validate().is_err());
        }
        d.endpoint = "https://a.example.test".into();
        d.prefix = "../other".into();
        assert!(d.validate().is_err());
        d.prefix = "daily".into();
        d.secret_key = "x\nurl = other".into();
        assert!(d.validate().is_err());
    }
    #[tokio::test]
    async fn disabled_by_default_and_no_automatic_transfer_on_status() {
        let dir = tempfile::tempdir().unwrap();
        assert!(tick(dir.path()).await.is_none());
        assert_eq!(
            action("default", "backup.status", &json!({}), dir.path())
                .await
                .unwrap()["hours"],
            0
        );
        assert!(
            action("default", "backup.save", &json!({"hours":721}), dir.path())
                .await
                .is_err()
        );
    }
}
