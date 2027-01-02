//! Docker Compose projects managed by Zentauri. Compose and every revision of
//! an enrolled repository must be trusted with control of the Docker host.

mod access_report;
mod app_storage;
mod catalog;
mod changes;
mod credentials;
mod delegated;
mod git_inputs;
mod guarded;
mod image_poll;
mod migration;
mod prepared;
mod single;
use prepared::Prepared;
mod external;
mod files;
mod library;
mod refs;
mod review;
mod stack_transfer;

use crate::policy::Policy;
use axum::http::Uri;
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use subtle::ConstantTimeEq;
use tokio::{io::AsyncReadExt, process::Command, time::timeout};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;

fn valid_context(name: &str) -> bool {
    name.len() <= 255
        && name
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn project_name(name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 63
        || !name.bytes().enumerate().all(|(i, b)| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || (i > 0 && matches!(b, b'_' | b'-'))
        })
    {
        return Err("Use a lowercase stack name of up to 63 letters, digits, underscores or hyphens, beginning with a letter or digit.".into());
    }
    Ok(())
}

// The local Compose installation maps /srv/zentauri to the controller data
// directory. Check both at review and apply, without creating any files during
// preview. Custom folders elsewhere are only visible to the Docker daemon.
fn check_game_folder(data: &Path, path: &str) -> Result<()> {
    if !crate::storage::valid_game_folder(path) {
        return Err(
            "Choose a dedicated game folder outside system, account and backup directories.".into(),
        );
    }
    let Ok(relative) = Path::new(path).strip_prefix("/srv/zentauri") else {
        return Ok(());
    };
    let folder = relative
        .strip_prefix("games")
        .ok()
        .filter(|path| {
            let mut parts = path.components();
            matches!(parts.next(), Some(Component::Normal(_))) && parts.next().is_none()
        })
        .ok_or("Choose a dedicated folder under /srv/zentauri/games/.")?;
    let games = data.join("games");
    match fs::symlink_metadata(&games) {
        Ok(meta) if meta.is_dir() => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        _ => {
            return Err(
                "The games directory is not a regular directory or is inaccessible.".into(),
            );
        }
    }
    match fs::symlink_metadata(games.join(folder)) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Ok(_) => Err(
            "This game folder already exists. Choose a new folder to keep existing worlds intact."
                .into(),
        ),
        Err(_) => Err("Could not check the game folder.".into()),
    }
}

fn validate_git(repo: &str, branch: &str, file: &str) -> Result<()> {
    let url = repo.parse::<Uri>().map_err(|_| "Invalid repository URL.")?;
    if url.scheme_str() != Some("https")
        || url.host().is_none_or(str::is_empty)
        || url
            .authority()
            .is_some_and(|a| a.as_str().contains(['@', '%']))
        || url.query().is_some()
        || repo.contains(['#', '\\'])
        || repo.len() > 2048
        || url.path() == "/"
    {
        return Err("Use an HTTPS repository URL without credentials or query parameters.".into());
    }
    if branch.len() > 255
        || branch.starts_with('-')
        || branch.ends_with('.')
        || branch.contains("..")
        || branch
            .split('/')
            .any(|p| p.is_empty() || p.starts_with('.') || p.ends_with(".lock"))
        || !branch
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._/-".contains(&b))
    {
        return Err("Invalid Git branch.".into());
    }
    if file.is_empty()
        || file.len() > 512
        || file.contains('\\')
        || file.chars().any(char::is_control)
        || !Path::new(file)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
    {
        return Err("Use a Compose file path relative to the repository root.".into());
    }
    Ok(())
}

#[cfg(test)]
tokio::task_local! { static TEST_CLI: &'static str; }

// Keep server credentials out of Compose variable expansion. Preserve only
// the settings needed to locate CLI plugins, Docker contexts and SSH agents.
fn command(program: &str) -> Command {
    #[cfg(test)]
    let program = TEST_CLI.try_with(|cli| *cli).unwrap_or(program);
    let mut cmd = Command::new(program);
    cmd.kill_on_drop(true)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    for key in ["PATH", "SSL_CERT_FILE", "SSL_CERT_DIR"] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    if program == "docker" {
        for key in ["HOME", "DOCKER_CONFIG", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR"] {
            if let Some(value) = env::var_os(key) {
                cmd.env(key, value);
            }
        }
    } else {
        if let Some(path) = env::var_os("GIT_SSL_CAINFO") {
            cmd.env("GIT_SSL_CAINFO", path);
        }
        cmd.env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_ALLOW_PROTOCOL", "https");
    }
    cmd
}

// Never serialize the operator's shared tokens into project data, or include
// the source contents in errors. Re-read the file to pick up atomic rotations.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct GitCredential {
    repository: String,
    username: String,
    token: String,
}

const CREDENTIALS: &str =
    "Check the format and private permissions of ZENTAURI_GIT_CREDENTIALS_FILE.";

fn credential_url(url: &str) -> bool {
    // Keep path matching literal across Git, libcurl and the credential
    // helper. No escaped delimiters, userinfo, dot segments or wildcards.
    let Some((authority, path)) = url.strip_prefix("https://").and_then(|u| u.split_once('/'))
    else {
        return false;
    };
    let host = match authority.split_once(':') {
        Some((host, port))
            if port
                .parse::<u16>()
                .is_ok_and(|p| p > 0 && p.to_string() == port) =>
        {
            host
        }
        Some(_) => return false,
        None => authority,
    };
    url.len() <= 2048
        && host.len() <= 253
        && host.split('.').all(|part| {
            !part.is_empty()
                && part.len() <= 63
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        })
        && path.split('/').all(|part| {
            !matches!(part, "" | "." | "..")
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.~".contains(&c))
        })
}

fn read_private_json<T: serde::de::DeserializeOwned>(path: &Path, error: &str) -> Result<T> {
    use std::io::{BufReader, Read};
    let meta = fs::symlink_metadata(path).map_err(|_| error)?;
    if !path.is_absolute() || !meta.is_file() || meta.len() > 1024 * 1024 {
        return Err(error.into());
    }
    let file = fs::File::open(path).map_err(|_| error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let opened = file.metadata().map_err(|_| error)?;
        if opened.dev() != meta.dev()
            || opened.ino() != meta.ino()
            || opened.nlink() != 1
            || opened.len() > 1024 * 1024
            || !matches!(opened.mode() & 0o7777, 0o600 | 0o400)
        {
            return Err(error.into());
        }
    }
    serde_json::from_reader(BufReader::new(file.take(1024 * 1024))).map_err(|_| error.to_owned())
}

fn read_credentials(path: &Path) -> Result<Vec<GitCredential>> {
    use std::collections::HashSet;
    let records: Vec<GitCredential> = read_private_json(path, CREDENTIALS)?;
    let mut seen = HashSet::new();
    for record in &records {
        if !credential_url(&record.repository)
            || !seen.insert(&record.repository)
            || record.username.contains(':')
            || [&record.username, &record.token]
                .iter()
                .any(|v| v.is_empty() || v.len() > 8192 || !v.bytes().all(|b| b.is_ascii_graphic()))
        {
            return Err(CREDENTIALS.into());
        }
    }
    Ok(records)
}

fn git_credentials() -> Result<Vec<GitCredential>> {
    match env::var_os("ZENTAURI_GIT_CREDENTIALS_FILE") {
        Some(path) => read_credentials(Path::new(&path)),
        None => Ok(vec![]),
    }
}

// Isolate all network operations from the server's own Git checkout, local
// credential helpers and home directory. Only an exact match receives a
// disposable native 'store' entry. Never put secrets into command arguments.
fn remote_git(repo: &str, records: &[GitCredential]) -> Result<(Command, Draft)> {
    fn escape(value: &str) -> String {
        value.bytes().map(|b| format!("%{b:02X}")).collect()
    }
    let mut cmd = command("git");
    let home = env::temp_dir()
        .canonicalize()
        .map_err(|_| CREDENTIALS)?
        .join(format!("zentauri-fetch-{}", Uuid::new_v4()));
    private_dir(&home, false)?;
    let guard = Draft(Some(home.clone()));
    let mut settings = vec![("credential.helper", "")];
    if let Some(record) = records.iter().find(|r| r.repository == repo) {
        let remote = repo.strip_prefix("https://").ok_or(CREDENTIALS)?;
        let line = format!(
            "https://{}:{}@{remote}\n",
            escape(&record.username),
            escape(&record.token)
        );
        write_private(&home.join(".git-credentials"), line.as_bytes())?;
        settings.extend([
            ("credential.useHttpPath", "true"),
            ("credential.helper", "store"),
            ("http.followRedirects", "false"),
        ]);
    }
    cmd.current_dir(&home)
        .env("HOME", &home)
        .env("GIT_CEILING_DIRECTORIES", home.parent().ok_or(CREDENTIALS)?)
        .env("GIT_CONFIG_COUNT", settings.len().to_string());
    for (i, (key, value)) in settings.iter().enumerate() {
        cmd.env(format!("GIT_CONFIG_KEY_{i}"), key)
            .env(format!("GIT_CONFIG_VALUE_{i}"), value);
    }
    Ok((cmd, guard))
}

// Ask Compose to resolve relative paths and variables before matching protected mounts.
async fn verify_storage(context: &str, cmd: &mut Prepared) -> Result<()> {
    if !crate::resilience::enabled(context) {
        return Ok(());
    }
    let err = "Unable to resolve Compose storage paths.";
    let bytes = execute(
        cmd.args(["config", "--format", "json"]),
        Duration::from_secs(30),
        8 * 1024 * 1024,
        err,
    )
    .await?;
    let model: Value = serde_json::from_slice(&bytes).map_err(|_| err)?;
    let paths = model["services"]
        .as_object()
        .ok_or(err)?
        .values()
        .flat_map(|service| service["volumes"].as_array().into_iter().flatten())
        .filter(|m| m["type"] == "bind")
        .filter_map(|m| m["source"].as_str())
        .collect::<Vec<_>>();
    crate::resilience::verify(context, &json!({"paths":paths})).await
}

// Bound both time and output. A failed operation may leave files in the
// checkout, so explicitly kill and reap the direct child before returning.
async fn execute(
    cmd: &mut Command,
    duration: Duration,
    cap: u64,
    message: &str,
) -> Result<Vec<u8>> {
    let mut child = cmd
        .kill_on_drop(true)
        .stdout(if cap == 0 {
            Stdio::null()
        } else {
            Stdio::piped()
        })
        .spawn()
        .map_err(|_| format!("{message} Check that the CLI is installed."))?;
    let stderr = child.stderr.take();
    let finish = async {
        let mut data = Vec::new();
        if let Some(output) = child.stdout.take() {
            let size = output
                .take(cap + 1)
                .read_to_end(&mut data)
                .await
                .map_err(|_| message)?;
            if size as u64 > cap {
                return Err(format!("{message} Command output exceeded {cap} bytes."));
            }
        }
        if !child.wait().await.map_err(|_| message)?.success() {
            return Err(message.to_owned());
        }
        Ok(data)
    };
    let drain = async {
        if let Some(output) = stderr {
            crate::progress::watch(output).await;
        }
    };
    let result = timeout(duration, async { tokio::join!(finish, drain).0 })
        .await
        .unwrap_or_else(|_| Err(format!("{message} Command timed out.")));
    if result.is_err() && child.id().is_some() {
        let _ = timeout(Duration::from_secs(3), child.kill()).await;
    }
    result
}

async fn run(cmd: &mut Command, seconds: u64, message: &str) -> Result<()> {
    execute(cmd, Duration::from_secs(seconds), 0, message)
        .await
        .map(|_| ())
}

// Resolved Compose JSON can include rendered secrets. Keep it in memory only,
// cap its size and return controlled diagnostics instead of command output.
async fn validate_compose(cmd: &mut Command, policy: &Policy) -> Result<()> {
    const INVALID: &str = "Compose validation failed. Check your YAML, files and variables.";
    const MAX_JSON: u64 = 8 * 1024 * 1024;
    if !policy.active() {
        return run(cmd.args(["config", "--quiet"]), 30, INVALID).await;
    }
    let data = execute(
        cmd.args(["config", "--format", "json"]),
        Duration::from_secs(30),
        MAX_JSON,
        INVALID,
    )
    .await?;
    policy.check(&serde_json::from_slice(&data).map_err(|_| INVALID)?)
}

const STORAGE: &str = "Could not read or write deployment storage.";
const GIT: &str =
    "Could not fetch the repository. Check the URL, branch or tag, and server access.";
const WINDOW: &str = "Use an HH:MM-HH:MM UTC window with different start and end times.";

fn in_window(window: &str, minute: u32) -> Result<bool> {
    fn parse(time: &str) -> Option<u32> {
        let (h, m) = time.split_once(':')?;
        if h.len() != 2 || m.len() != 2 || !h.bytes().chain(m.bytes()).all(|b| b.is_ascii_digit()) {
            return None;
        }
        let (h, m) = (h.parse::<u32>().ok()?, m.parse::<u32>().ok()?);
        (h < 24 && m < 60).then_some(h * 60 + m)
    }
    if window.is_empty() {
        return Ok(true);
    }
    let (a, b) = window.split_once('-').ok_or(WINDOW)?;
    let (a, b) = (parse(a).ok_or(WINDOW)?, parse(b).ok_or(WINDOW)?);
    if a == b {
        return Err(WINDOW.into());
    }
    Ok(if a < b {
        (a..b).contains(&minute)
    } else {
        minute >= a || minute < b
    })
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Source {
    source: String,
    repository: String,
    branch: String,
    tag: bool,
    file: String,
    files: Vec<String>,
    #[serde(rename = "hasEnv")]
    has_env: bool,
    #[serde(rename = "localFiles")]
    local_files: Vec<String>,
    credential: String,
    #[serde(rename = "registryAccount")]
    registry_account: String,
    pull: String,
    force: bool,
    #[serde(rename = "stablePaths")]
    stable_paths: bool,
    #[serde(rename = "imageUpdates")]
    image_updates: bool,
    #[serde(rename = "safeUpdate")]
    safe_update: bool,
    interval: u32,
    window: String,
}

impl Source {
    fn parse(args: &Value) -> Result<Self> {
        let mut source: Self =
            serde_json::from_value(args.clone()).map_err(|_| "Invalid deployment settings.")?;
        if !matches!(source.pull.as_str(), "" | "policy" | "always" | "never")
            || source.registry_account.len() > 128
        {
            return Err("Invalid image pull or registry settings.".into());
        }
        match source.source.as_str() {
            "editor" => {
                let mut editor = files::editor(args)?;
                if source.image_updates {
                    if !(1..=10080).contains(&source.interval)
                        || !matches!(source.pull.as_str(), "" | "always")
                    {
                        return Err("Choose a 1–10080 minute interval and Default or Always pull for automatic image updates.".into());
                    }
                    in_window(&source.window, 0)?;
                    editor.image_updates = true;
                    editor.interval = source.interval;
                    editor.window = source.window;
                    editor.force = source.force;
                }
                editor.safe_update = source.safe_update;
                editor.pull = source.pull;
                editor.registry_account = source.registry_account;
                Ok(editor)
            }
            "git" => {
                if source.branch.is_empty() {
                    source.branch = "main".into();
                }
                if source.file.is_empty() {
                    source.file = "compose.yaml".into();
                }
                source.image_updates = false;
                source.safe_update = false;
                source.configure_git_inputs(args)?;
                source.validate_files()?;
                in_window(&source.window, 0)?;
                if source.interval > 10080 {
                    return Err("The interval cannot exceed 10080 minutes.".into());
                }
                Ok(source)
            }
            _ => Err("Choose the editor or Git as the deployment source.".into()),
        }
    }

    fn allowed(&self) -> Result<()> {
        let utc_minute = Timestamp::now().as_second().rem_euclid(86400) as u32 / 60;
        if in_window(&self.window, utc_minute)? {
            Ok(())
        } else {
            Err("Automatic deployment is outside the configured UTC window.".into())
        }
    }

    async fn remote_commit(&self, root: &Path) -> Result<String> {
        let records = credentials::records(root, &self.repository, &self.credential)?;
        if self.tag {
            let result = refs::list(&self.repository, &records).await?;
            return result["refs"]
                .as_array()
                .and_then(|refs| {
                    refs.iter().find(|r| {
                        r["tag"] == true && r["ambiguous"] == false && r["name"] == self.branch
                    })
                })
                .and_then(|r| r["commit"].as_str())
                .map(str::to_owned)
                .ok_or_else(|| GIT.to_owned());
        }
        let (mut cmd, _credentials) = remote_git(&self.repository, &records)?;
        let reference = format!("refs/heads/{}", self.branch);
        cmd.args([
            "ls-remote",
            "--exit-code",
            "--refs",
            "--",
            &self.repository,
            &reference,
        ]);
        output(&mut cmd, GIT)
            .await?
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .find(|(hash, name)| *name == reference && valid_commit(hash))
            .map(|(hash, _)| hash.to_owned())
            .ok_or_else(|| GIT.into())
    }
}

fn valid_commit(hash: &str) -> bool {
    matches!(hash.len(), 40 | 64) && hash.bytes().all(|c| c.is_ascii_hexdigit())
}

// Capture only commands with a single bounded output line. CLI diagnostics
// can contain passwords and interpolated config, so never return them.
async fn output(cmd: &mut Command, message: &str) -> Result<String> {
    let data = execute(cmd, Duration::from_secs(30), 8192, message).await?;
    Ok(String::from_utf8_lossy(&data).trim().to_owned())
}

fn write_private(path: &Path, contents: &[u8]) -> Result<()> {
    use std::io::Write;
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|_| STORAGE)?;
    file.write_all(contents)
        .and_then(|_| file.sync_all())
        .map_err(|_| STORAGE.into())
}

fn protect(path: &Path, directory: bool) -> Result<()> {
    let meta = fs::symlink_metadata(path).map_err(|_| STORAGE)?;
    if !(if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    }) {
        return Err(
            "Deployment storage cannot contain links in place of records or directories.".into(),
        );
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        if !directory && meta.nlink() != 1 {
            return Err("Deployment records must be private files.".into());
        }
        let mode = if directory { 0o700 } else { 0o600 };
        if meta.mode() & 0o7777 != mode {
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).map_err(|_| STORAGE)?;
        }
    }
    Ok(())
}

fn private_dir(path: &Path, allow_existing: bool) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(path) {
        Ok(()) => (),
        Err(e) if allow_existing && e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(_) => return Err(STORAGE.into()),
    }
    protect(path, true)
}

fn folder_id(name: &str) -> bool {
    name.len() == 32 && name.bytes().all(|c| c.is_ascii_hexdigit())
}

#[derive(Clone, Serialize, Deserialize)]
struct Revision {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    change: Option<String>,
    revision: String,
    time: i64,
    commit: String,
    folder: String,
    settings: Source,
}

impl Revision {
    async fn stage(dir: &Path, folder: String, settings: Source, args: &Value) -> Result<Self> {
        let commit = if settings.source == "git" {
            let (mut clone, credentials) = remote_git(
                &settings.repository,
                &credentials::records(
                    dir.parent().ok_or(STORAGE)?,
                    &settings.repository,
                    &settings.credential,
                )?,
            )?;
            clone
                .args([
                    "clone",
                    "--depth=1",
                    "--single-branch",
                    "--no-tags",
                    "--no-recurse-submodules",
                    "--branch",
                    &settings.branch,
                    "--",
                    &settings.repository,
                ])
                .arg(dir);
            crate::progress::phase("Fetching Git repository");
            run(&mut clone, 120, GIT).await?;
            drop(credentials);
            // Git also accepts a tag as --branch. Never switch automation
            // to a tag with the same name when a branch has disappeared.
            let mut head = command("git");
            head.current_dir(dir);
            if settings.tag {
                head.args(["rev-parse", "--abbrev-ref", "HEAD"]);
                if output(&mut head, GIT).await? != "HEAD" {
                    return Err("Select a tag with a name distinct from any branch.".into());
                }
            } else {
                head.args(["symbolic-ref", "--quiet", "HEAD"]);
                if output(&mut head, GIT).await? != format!("refs/heads/{}", settings.branch) {
                    return Err("The requested Git branch is unavailable.".into());
                }
            }
            let mut rev = command("git");
            rev.current_dir(dir).args(["rev-parse", "--verify", "HEAD"]);
            let commit = output(&mut rev, GIT).await?;
            if !valid_commit(&commit) {
                return Err(GIT.into());
            }
            settings.write_git_inputs(dir, args)?;
            commit
        } else {
            crate::vault::save_private(
                &dir.join(&settings.file),
                args["yaml"].as_str().ok_or(STORAGE)?.as_bytes(),
            )?;
            for (file, text) in settings.files.iter().zip(files::overrides(args)?) {
                crate::vault::save_private(&dir.join(file), text.as_bytes())?;
            }
            if settings.has_env {
                crate::vault::save_private(
                    &dir.join(".env"),
                    args["env"].as_str().ok_or(STORAGE)?.as_bytes(),
                )?;
            }
            String::new()
        };
        let revision = if commit.is_empty() {
            folder[..12].to_string()
        } else {
            format!(
                "{}-{}",
                commit.chars().take(8).collect::<String>(),
                &folder[..6]
            )
        };
        Ok(Self {
            revision,
            change: None,
            time: 0,
            commit,
            folder,
            settings,
        })
    }

    fn path(&self, root: &Path) -> Result<PathBuf> {
        let path = self.input_path(root, &self.settings.file)?;
        for name in self.settings.inputs().skip(1) {
            self.input_path(root, name)?;
        }
        Ok(path)
    }
    fn same_source(&self, root: &Path, draft: &Revision, dir: &Path) -> bool {
        if self.settings != draft.settings
            || self.commit != draft.commit
            || self.path(root).is_err()
        {
            return false;
        }
        self.settings.inputs().filter(|file|self.settings.source=="editor" || file.starts_with(git_inputs::PREFIX)).all(|file| {
                let Ok(path) = self.input_path(root, file) else {
                    return false;
                };
                matches!((crate::vault::read_private(&path),crate::vault::read_private(&dir.join(file))),(Ok(a),Ok(b)) if a==b)
            })
    }
}

// A rejected Git revision may be fetched every polling interval. Discard its
// checkout on validation failure, but never clean up one exposed to 'up':
// applications may already have written bind-mounted data into it.
struct Draft(Option<PathBuf>);

impl Draft {
    fn discard(&mut self) -> Result<()> {
        if let Some(path) = self.0.take() {
            fs::remove_dir_all(path).map_err(|_| STORAGE)?;
        }
        Ok(())
    }
}

impl Drop for Draft {
    fn drop(&mut self) {
        let _ = self.discard();
    }
}

enum Trigger<'a> {
    Manual,
    Poll,
    Webhook,
    Delegated(&'a Value),
    ImagePoll(&'a [review::Member]),
}

enum Target<'a> {
    Fresh(Source, &'a Value),
    Existing(Revision),
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Project {
    context: String,
    name: String,
    #[serde(default)]
    display_name: String,
    // The original containers belong to an external project until the
    // administrator explicitly deploys through Zentauri for the first time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    imported: Option<Vec<String>>,
    // Persist the candidate before 'up'. Even if it fails midway we can
    // retry it, roll back to the last good revision, or tear the project down.
    pending: Option<Revision>,
    history: Vec<Revision>,
    token_hash: String,
    #[serde(default)]
    webhook_pull: String,
    checked: i64,
    message: String,
}

impl Project {
    fn restore(&mut self, root: &Path) -> Result<()> {
        project_name(&self.name)?;
        if self.imported.is_some()
            && (self.pending.is_some()
                || self.history.len() != 1
                || self.history[0].settings.source != "editor"
                || !self.token_hash.is_empty())
        {
            return Err("Invalid imported project record.".into());
        }
        if !valid_context(&self.context) || (self.history.is_empty() && self.pending.is_none()) {
            return Err("Invalid deployment record.".into());
        }
        for revision in self.history.iter().chain(self.pending.iter()) {
            let settings = &revision.settings;
            if !folder_id(&revision.folder) {
                return Err("Invalid deployment directory.".into());
            }
            settings.validate_files()?;
            match settings.source.as_str() {
                "git" => {
                    validate_git(&settings.repository, &settings.branch, &settings.file)?;
                    in_window(&settings.window, 0)?;
                    if !valid_commit(&revision.commit) || settings.interval > 10080 {
                        return Err("Invalid Git revision record.".into());
                    }
                }
                "editor" if settings.file == "compose.yaml" => (),
                _ => return Err("Invalid deployment source.".into()),
            }
            let dir = root.join(&revision.folder);
            // A missing checkout can be restored by syncing the repository.
            if fs::symlink_metadata(&dir).is_ok() {
                protect(&dir, true)?;
                if settings.source == "editor" {
                    for file in settings.inputs().map(|name| dir.join(name)) {
                        if fs::symlink_metadata(&file).is_ok() {
                            protect(&file, false)?;
                        }
                    }
                }
            }
        }
        if self.pending.is_some() && self.message.is_empty() {
            self.message =
                "Deployment interrupted. Verify the stack before retrying or rolling back.".into();
        }
        Ok(())
    }

    fn latest(&self) -> &Revision {
        self.pending.as_ref().unwrap_or_else(|| &self.history[0])
    }

    fn key(&self) -> String {
        format!(
            "{:x}",
            Sha256::digest(format!("{}\0{}", self.context, self.name))
        )
    }

    fn summary(&self) -> Value {
        let latest = self.latest();
        let mut entry = json!(latest.settings);
        if let Some(fields) = entry.as_object_mut() {
            fields.remove("credential");
            fields.remove("registryAccount");
        }
        entry["name"] = json!(self.name);
        entry["deployedCommit"] = json!(self.history.first().map_or("", |r| r.commit.as_str()));
        entry["lastChecked"] = json!(self.checked);
        entry["webhookEnabled"] = json!(!self.token_hash.is_empty());
        entry["displayName"] = json!(self.display_name);
        entry["imported"] = json!(self.imported.is_some());
        entry["revision"] = json!(self.history.first().map_or("", |v| v.revision.as_str()));
        entry["updated"] = json!(self.history.first().map_or(self.checked, |v| v.time));
        entry["status"] = json!(if !self.message.is_empty() {
            "failed"
        } else if self.pending.is_some() {
            "pending"
        } else {
            "deployed"
        });
        entry["message"] = json!(self.message);
        entry
    }

    fn compose(&self, root: &Path, revision: &Revision) -> Result<Prepared> {
        let path = revision.path(root)?;
        let mut cmd = Prepared::new(command("docker"));
        let work = path.parent().ok_or(STORAGE)?.to_owned();
        let editor = revision.settings.source == "editor";
        let input = |cmd: &mut Prepared, path: PathBuf| -> Result<PathBuf> {
            if editor { cmd.input(&path) } else { Ok(path) }
        };
        let path = input(&mut cmd, path)?;
        // A repository .env must never opt into orphan cleanup on the operator's behalf.
        cmd.env("COMPOSE_REMOVE_ORPHANS", "false")
            .current_dir(&work)
            .args([
                "--context",
                &self.context,
                "compose",
                "--project-name",
                &self.name,
                "--file",
            ])
            .arg(path);
        if editor && cmd.private() {
            cmd.arg("--project-directory")
                .arg(&work)
                .env("COMPOSE_DISABLE_ENV_FILE", "true");
        }
        for name in &revision.settings.files {
            let path = input(&mut cmd, revision.input_path(root, name)?)?;
            cmd.arg("--file").arg(path);
        }
        if revision.settings.stable_paths {
            cmd.arg("--project-directory")
                .arg(self.stable_dir()?)
                .env("COMPOSE_DISABLE_ENV_FILE", "true");
        }
        for file in &revision.settings.local_files {
            let path = cmd.input(&revision.input_path(root, file)?)?;
            cmd.arg("--file").arg(path);
        }
        if revision.settings.has_env {
            let env = cmd.input(&revision.input_path(root, revision.settings.env_name())?)?;
            cmd.arg("--env-file").arg(env);
        }
        Ok(cmd)
    }

    async fn check_name(&self) -> Result<()> {
        let mut cmd = command("docker");
        cmd.args([
            "--context",
            &self.context,
            "ps",
            "-aq",
            "--last",
            "1",
            "--filter",
            &format!("label=com.docker.compose.project={}", self.name),
        ]);
        if !output(&mut cmd, "Could not check the Docker environment.")
            .await?
            .is_empty()
        {
            return Err("An unmanaged Compose project already uses this name.".into());
        }
        Ok(())
    }
}

pub struct Deploy {
    root: PathBuf,
    projects: Vec<Project>,
    approvals: Option<PathBuf>,
    policy: Policy,
    review_key: [u8; 16],
}

impl Deploy {
    pub fn open(dir: &Path) -> Result<Self> {
        git_credentials()?;
        let root = dir.join("deployments");
        private_dir(&root, true)?;
        let root = root.canonicalize().map_err(|_| STORAGE)?;
        let projects = Self::load_projects(&root, true)?;
        let store = Self {
            root,
            projects,
            approvals: changes::path()?,
            policy: Policy::from_env()?,
            review_key: *Uuid::new_v4().as_bytes(),
        };
        // App::open still holds the exclusive data directory lock and has
        // validated the installation key. No deployments or readers run yet.
        if crate::vault::enabled() {
            migration::upgrade(&store)?;
        }
        Ok(store)
    }

    fn load_projects(root: &Path, clean_drafts: bool) -> Result<Vec<Project>> {
        let mut projects = Vec::new();
        for entry in fs::read_dir(root).map_err(|_| STORAGE)? {
            let path = entry.map_err(|_| STORAGE)?.path();
            // Access::open holds the exclusive data directory lock. Only
            // pre-deployment staging directories ever use this prefix.
            if clean_drafts
                && path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .and_then(|s| s.strip_prefix(".draft-"))
                    .is_some_and(folder_id)
            {
                protect(&path, true)?;
                fs::remove_dir_all(path).map_err(|_| STORAGE)?;
                continue;
            }
            if path.extension().is_some_and(|s| s == "json") {
                protect(&path, false)?;
                let mut p: Project = serde_json::from_slice(&fs::read(&path).map_err(|_| STORAGE)?)
                    .map_err(|_| STORAGE)?;
                if path != root.join(format!("{}.json", p.key())) {
                    return Err("Invalid deployment record.".into());
                }
                p.restore(root)?;
                projects.push(p);
            }
        }
        Ok(projects)
    }

    pub fn reload_after_restore(&mut self) -> Result<()> {
        // The caller holds the deployment mutex. Invalidate pre-restore review tokens.
        self.projects = Self::load_projects(&self.root, false)?;
        self.review_key = *Uuid::new_v4().as_bytes();
        Ok(())
    }

    pub fn list(&self, context: &str) -> Value {
        Value::Array(
            self.projects
                .iter()
                .filter(|p| p.context == context)
                .map(Project::summary)
                .collect(),
        )
    }

    fn save(&mut self, p: &Project) -> Result<()> {
        let tmp = self.root.join(format!("{}.tmp", Uuid::new_v4()));
        let data = serde_json::to_vec(p).map_err(|_| STORAGE)?;
        if let Err(e) = write_private(&tmp, &data).and_then(|_| {
            fs::rename(&tmp, self.root.join(format!("{}.json", p.key())))
                .map_err(|_| STORAGE.into())
        }) {
            let _ = fs::remove_file(tmp);
            return Err(e);
        }
        if let Some(record) = self
            .projects
            .iter_mut()
            .find(|r| r.context == p.context && r.name == p.name)
        {
            record.clone_from(p);
        } else {
            self.projects.push(p.clone());
        }
        Ok(())
    }

    async fn apply(
        &mut self,
        mut p: Project,
        target: Target<'_>,
        trigger: Trigger<'_>,
        pull: bool,
        submitted: Option<(&str, &Value)>,
    ) -> Result<()> {
        let auto = matches!(
            trigger,
            Trigger::Poll | Trigger::Webhook | Trigger::ImagePoll(_)
        );
        let automatic = if auto {
            Some(review::members(&p, true).await?)
        } else {
            None
        };
        let duplicate = matches!(&target, Target::Fresh(_,args) if args.get("copyOf").is_some());
        let initial = p.history.is_empty() && p.pending.is_none();
        let mut draft = Draft(None);
        let mut revision = match target {
            Target::Fresh(settings, args) => {
                let folder = Uuid::new_v4().simple().to_string();
                let dir = self.root.join(format!(".draft-{folder}"));
                private_dir(&dir, false)?;
                draft.0 = Some(dir.clone());
                let candidate = Revision::stage(&dir, folder, settings, args).await?;
                if let Some(previous) = p.pending.as_ref().filter(|prior| {
                    self.approvals.is_none() && prior.same_source(&self.root, &candidate, &dir)
                }) {
                    // Retry the same failed checkout. It might already be
                    // serving as a bind mount for a partially started stack.
                    draft.discard()?;
                    previous.clone()
                } else {
                    let dest = self.root.join(&candidate.folder);
                    fs::rename(&dir, &dest).map_err(|_| STORAGE)?;
                    draft.0 = Some(dest);
                    candidate
                }
            }
            Target::Existing(revision) => revision,
        };
        if let Some(path) = &self.approvals {
            revision.change = Some(changes::approved(path, &p, &revision, Timestamp::now())?);
        }
        crate::progress::phase("Validating Compose and storage");
        revision.settings.check_policy()?;
        verify_storage(&p.context, &mut p.compose(&self.root, &revision)?).await?;
        p.check_binds(&self.root, &revision).await?;
        let mut validation = p.compose(&self.root, &revision)?;
        validate_compose(&mut validation, &self.policy).await?;
        if revision.settings.image_updates {
            p.poll_tags(&self.root, &revision).await?;
        }
        if duplicate {
            p.check_duplicate(&self.root, &revision).await?;
            p.check_name().await?;
        }
        if let Some(ids) = p.imported.take() {
            external::verify(&self.root, &p, p.latest(), &json!(ids), &self.policy).await?;
        }
        crate::progress::phase("Checking existing containers");
        let mut compose = p.compose(&self.root, &revision)?;
        let live = review::members(&p, true).await?;
        if initial && !live.is_empty() || automatic.as_ref().is_some_and(|members| *members != live)
        {
            return Err("The project's live containers changed. Check Docker and retry.".into());
        }
        if let Trigger::ImagePoll(selected) = trigger
            && selected != live
        {
            return Err("The service set changed during image polling.".into());
        }
        if let Trigger::Delegated(ids) = trigger {
            delegated::validate(&p, &self.root, &revision, &live, ids).await?;
            if review::members(&p, true).await? != live {
                return Err("Stack membership changed. Refresh and retry.".into());
            }
        }
        let mut storage = Value::Null;
        compose.args(["up", "--detach"]);
        if let Some((action, args)) = submitted
            && (!initial || args.get("review").is_some())
        {
            let shape = self.review(&p, &revision, action, &live).await?;
            storage = shape["appStorage"].clone();
            if review::check_review(&shape, args)? {
                compose.arg("--remove-orphans");
            }
            if review::members(&p, true).await? != live {
                return Err("Project membership changed. Review again.".into());
            }
        }
        let policy = if matches!(trigger, Trigger::Webhook) && !p.webhook_pull.is_empty() {
            &p.webhook_pull
        } else {
            &revision.settings.pull
        };
        let pull = match policy.as_str() {
            "always" => Some("always"),
            "never" => Some("never"),
            "" if pull => Some("always"),
            _ => None,
        };
        if let Some(policy) = pull {
            compose.args(["--pull", policy]);
        }
        if !revision.settings.registry_account.is_empty() && p.context != "default" {
            return Err("Registry accounts require the local default context.".into());
        }
        let registry = crate::access::registry_config(
            self.root.parent().ok_or(STORAGE)?,
            &revision.settings.registry_account,
        )?;
        if let Some(config) = registry.as_ref() {
            let path: &Path = config.as_ref();
            compose.env("DOCKER_CONFIG", path);
        }
        // Validation may take time. Re-read the operator's export before applying.
        if let Some(path) = &self.approvals {
            let ticket = changes::approved(path, &p, &revision, Timestamp::now())?;
            if revision.change.as_ref() != Some(&ticket) {
                return Err(
                    "Change approval replaced during validation. Retry the deployment.".into(),
                );
            }
        }
        if auto {
            revision.settings.allowed()?;
        }
        let mut restore = guarded::prepare(self, &p, &revision, &live, &mut compose).await?;
        let members: Vec<_> = live
            .iter()
            .map(|m| (m.id.as_str(), m.name.as_str()))
            .collect();
        if crate::storage::game::before_deploy(
            self.root.parent().ok_or(STORAGE)?,
            &p.context,
            &members,
        )
        .await?
            && review::members(&p, true).await? != live
        {
            return Err("The project changed during its game backup. Refresh and retry.".into());
        }
        app_storage::create(self.root.parent().ok_or(STORAGE)?, &p.name, &storage)?;
        if initial
            && let Some(("save", args)) = submitted
            && args.get("review").is_some()
        {
            crate::storage::game::prepare_folder(
                self.root.parent().ok_or(STORAGE)?,
                &p.context,
                &p.name,
                args,
            )
            .await?;
        }
        p.checked = Timestamp::now().as_second();
        p.pending = Some(revision.clone());
        p.message.clear();
        self.save(&p)?;
        draft.0 = None;
        crate::progress::phase("Applying Compose configuration");
        compose
            .env("COMPOSE_PROGRESS", "plain")
            .stderr(Stdio::piped());
        let result = run(
            &mut compose,
            600,
            "Compose deployment failed. Check images, ports, resource limits and Docker access.",
        )
        .await;
        p.checked = Timestamp::now().as_second();
        if result.is_err()
            && let Some(previous) = restore.as_mut()
        {
            let message = if previous.restore(&p).await.is_ok() {
                p.pending = None;
                "Update failed. Previous images and configuration restored. Persistent data was not reverted."
            } else {
                "Update and automatic rollback failed. Review the saved revision, container logs and data backups before retrying."
            };
            p.message = message.into();
            self.save(&p)?;
            return Err(message.into());
        }
        crate::progress::phase("Saving stack revision");
        match &result {
            Ok(()) => {
                p.pending = None;
                p.history.retain(|v| v.revision != revision.revision);
                p.history.insert(
                    0,
                    Revision {
                        time: Timestamp::now().as_second(),
                        ..revision
                    },
                );
                p.history.truncate(20);
            }
            Err(error) => p.message.clone_from(error),
        }
        self.save(&p)?;
        if initial {
            result.map_err(|message| {
                format!(
                    "{message} The stack was saved. Open Manage under Stacks to retry or remove it."
                )
            })
        } else {
            result
        }
    }

    async fn sync(
        &mut self,
        p: Project,
        submitted: Option<&Value>,
        trigger: Trigger<'_>,
    ) -> Result<()> {
        let mut inputs = json!({});
        let target = if p.latest().settings.source == "git" {
            p.latest().read_git_inputs(&self.root, &mut inputs)?;
            Target::Fresh(p.latest().settings.clone(), &inputs)
        } else {
            Target::Existing(p.latest().clone())
        };
        self.apply(
            p,
            target,
            trigger,
            true,
            submitted.map(|args| ("sync", args)),
        )
        .await
    }

    #[cfg(test)]
    pub async fn action(&mut self, context: &str, op: &str, args: &Value) -> Result<Value> {
        self.action_as(context, op, args, "fixture", true).await
    }
    pub async fn action_as(
        &mut self,
        context: &str,
        op: &str,
        args: &Value,
        user: &str,
        global: bool,
    ) -> Result<Value> {
        if matches!(
            op,
            "deploy.credentials" | "deploy.credentialSave" | "deploy.credentialRemove"
        ) {
            return credentials::manage(&self.root, op, args, user, global);
        }
        if !global {
            return Err("Deployment management requires an administrator.".into());
        }
        let name = args["name"].as_str().unwrap_or_default();
        if op == "deploy.refs" {
            let url = args["repository"].as_str().ok_or(GIT)?;
            let id = if args["useSaved"] != true {
                args["credential"].as_str().unwrap_or_default()
            } else {
                let p = self
                    .projects
                    .iter()
                    .find(|p| {
                        p.context == context
                            && p.name == name
                            && p.latest().settings.repository == url
                    })
                    .ok_or("This saved Git source changed. Refresh first.")?;
                &p.latest().settings.credential
            };
            credentials::check(&self.root, url, id, Some(user), false)?;
            return refs::list(url, &credentials::records(&self.root, url, id)?).await;
        }
        if op == "deploy.catalog" {
            return catalog::action(&self.root, args).await;
        }
        if op.starts_with("deploy.template") {
            return library::templates(&self.root, op, args);
        }
        project_name(name)?;
        if !valid_context(context) {
            return Err("Invalid Docker context.".into());
        }
        if matches!(op, "deploy.movePreview" | "deploy.move") {
            return self.transfer(context, op, args).await;
        }
        let found = self
            .projects
            .iter()
            .find(|p| p.context == context && p.name == name)
            .cloned();
        let task = if op == "deploy.preview" {
            args["action"].as_str().unwrap_or_default()
        } else {
            op.strip_prefix("deploy.").unwrap_or("")
        };
        if task == "save"
            && args["createOnly"] == true
            && let Some(path) = args["gameFolder"].as_str()
        {
            check_game_folder(self.root.parent().ok_or(STORAGE)?, path)?;
        }
        if task == "save" && args["source"] == "git" {
            let settings = Source::parse(args)?;
            credentials::check(
                &self.root,
                &settings.repository,
                &settings.credential,
                Some(user),
                settings.interval > 0,
            )?;
        } else if matches!(task, "sync" | "token")
            && let Some(p) = &found
        {
            let settings = &p.latest().settings;
            credentials::check(
                &self.root,
                &settings.repository,
                &settings.credential,
                Some(user),
                task == "token",
            )?;
        }
        if op == "deploy.preview" {
            let action = args["action"]
                .as_str()
                .ok_or("Choose a deployment action.")?;
            if !matches!(action, "sync" | "save" | "rollback" | "remove")
                || found.is_none() && action != "save"
            {
                return Err("Managed stack or action not found.".into());
            }
            if found.is_some() && args["createOnly"] == true {
                return Err("A stack with this name already exists.".into());
            }
            if found.as_ref().is_some_and(|p| p.imported.is_some())
                && matches!(action, "rollback" | "remove")
            {
                return Err("Detach the imported project instead.".into());
            }
            let conflict = review::check_revision(found.as_ref(), args).is_err();
            let p = match found {
                Some(p) => p,
                None => {
                    let p = Project {
                        context: context.into(),
                        name: name.into(),
                        ..Default::default()
                    };
                    p.check_name().await?;
                    p
                }
            };
            let mut shape = self.preview(&p, action, args).await?;
            if conflict {
                shape["conflict"] = json!(true);
                shape["review"] = Value::Null;
            }
            return Ok(shape);
        }
        if matches!(
            op,
            "deploy.save" | "deploy.sync" | "deploy.rollback" | "deploy.remove"
        ) {
            review::check_revision(found.as_ref(), args)?;
        }
        if matches!(op, "deploy.import" | "deploy.compare") {
            if found.is_some() || self.approvals.is_some() {
                return Err("Only external Compose projects can be imported.".into());
            }
            if op == "deploy.import" && args["confirm"] != name {
                return Err("Type the project name to confirm import.".into());
            }
            let mut editor = args.clone();
            editor["source"] = json!("editor");
            let settings = Source::parse(&editor)?;
            let ids: Vec<String> = serde_json::from_value(args["ids"].clone())
                .map_err(|_| "Refresh the project before importing.")?;
            let folder = Uuid::new_v4().simple().to_string();
            let dir = self.root.join(&folder);
            private_dir(&dir, false)?;
            let mut draft = Draft(Some(dir.clone()));
            let mut revision = Revision::stage(&dir, folder, settings, args).await?;
            let mut p = Project {
                context: context.into(),
                name: name.into(),
                imported: Some(ids),
                ..Default::default()
            };
            if op == "deploy.compare" {
                return external::check(
                    &self.root,
                    &p,
                    &revision,
                    &args["ids"],
                    &self.policy,
                    true,
                )
                .await;
            }
            external::verify(&self.root, &p, &revision, &args["ids"], &self.policy).await?;
            revision.time = Timestamp::now().as_second();
            p.history.push(revision);
            self.save(&p)?;
            draft.0 = None;
            return Ok(json!({}));
        }
        if op == "deploy.save" {
            if let Some(copy) = args.get("copyOf")
                && (found.is_some()
                    || !self.projects.iter().any(|r| {
                        r.context == context
                            && copy == &r.name
                            && args["copyRevision"] == r.latest().revision
                    }))
            {
                return Err(
                    "Use a new name and the latest saved revision to duplicate a stack.".into(),
                );
            }
            if found.is_some() && args["createOnly"] == true {
                return Err("A stack with this name already exists.".into());
            }
            let settings = Source::parse(args)?;
            let p = match found {
                Some(mut p) => {
                    let old = &p.latest().settings;
                    if old.source == "editor"
                        || old.credential != settings.credential
                        || old.registry_account != settings.registry_account
                        || old.has_env
                        || settings.has_env
                        || !old.local_files.is_empty()
                        || !settings.local_files.is_empty()
                        || old.stable_paths != settings.stable_paths
                        || old.pull != settings.pull
                        || old.safe_update != settings.safe_update
                        || old.repository != settings.repository
                        || old.branch != settings.branch
                        || old.tag != settings.tag
                        || old.file != settings.file
                        || old.files != settings.files
                    {
                        p.token_hash.clear();
                    }
                    p
                }
                None => {
                    let p = Project {
                        context: context.into(),
                        name: name.into(),
                        ..Project::default()
                    };
                    p.check_name().await?;
                    p
                }
            };
            self.apply(
                p,
                Target::Fresh(settings, args),
                Trigger::Manual,
                false,
                Some(("save", args)),
            )
            .await?;
            return Ok(json!({}));
        }
        let mut p = found.ok_or("Managed stack not found.")?;
        match op {
            "deploy.rename" => {
                let display = args["displayName"]
                    .as_str()
                    .ok_or("Enter a display name.")?
                    .trim();
                if display.chars().count() > 80
                    || display.chars().any(char::is_control)
                    || !display.is_empty()
                        && self.projects.iter().any(|other| {
                            other.context == context
                                && other.name != name
                                && (display.eq_ignore_ascii_case(&other.name)
                                    || display.eq_ignore_ascii_case(&other.display_name))
                        })
                {
                    return Err(
                        "Choose a unique, single-line display name up to 80 characters.".into(),
                    );
                }
                p.display_name = display.to_owned();
                self.save(&p)?;
            }
            "deploy.detach" => {
                if p.imported.is_none() || args["confirm"] != name {
                    return Err(
                        "Only an unchanged import can be detached. Confirm the project name."
                            .into(),
                    );
                }
                // This revision has never been used for Compose up, so only
                // remove our own copy of the input, never a host project path.
                fs::remove_file(self.root.join(format!("{}.json", p.key())))
                    .map_err(|_| STORAGE)?;
                self.projects
                    .retain(|r| r.context != context || r.name != name);
                let folder = self.root.join(&p.latest().folder);
                if fs::symlink_metadata(&folder).is_ok_and(|m| m.is_dir()) {
                    for file in p.latest().settings.inputs() {
                        let _ = fs::remove_file(folder.join(file));
                    }
                    let _ = fs::remove_dir(folder);
                }
            }
            "deploy.remove" | "deploy.rollback" if p.imported.is_some() => {
                return Err("Imported projects remain external until deployed. Detach the saved copy instead.".into());
            }
            "deploy.details" => {
                let mut details = p.summary();
                details["credential"] = json!(p.latest().settings.credential);
                details["registryAccount"] = json!(p.latest().settings.registry_account);
                details["webhookPull"] = json!(p.webhook_pull);
                p.latest().contents(&self.root, &mut details)?;
                details["currentRevision"] = json!(p.latest().revision);
                details["history"] = Value::Array(
                    p.history
                        .iter()
                        .map(|r| json!({"revision":r.revision,"time":r.time,"change":r.change,"commit":r.commit}))
                        .collect(),
                );
                return Ok(details);
            }
            "deploy.revision" => {
                let r = p
                    .history
                    .iter()
                    .find(|r| args["revision"] == r.revision)
                    .ok_or("Revision not found.")?;
                let mut details = json!({"revision":r.revision,"time":r.time,"commit":r.commit,"source":r.settings.source,"files":r.settings.inputs().collect::<Vec<_>>()});
                r.contents(&self.root, &mut details)?;
                if let Some(fields) = details.as_object_mut() {
                    fields.remove("env");
                }
                return Ok(details);
            }
            "deploy.readiness" => return review::readiness(&p).await,
            "deploy.disableToken" => {
                p.token_hash.clear();
                self.save(&p)?;
            }
            "deploy.token" => {
                if p.imported.is_some() || p.pending.is_some() {
                    return Err("Deploy this stack successfully before enabling webhooks.".into());
                }
                p.latest().settings.check_policy()?;
                if p.latest().settings.source == "editor"
                    && args["expectedRevision"] != p.latest().revision
                {
                    return Err(
                        "Confirm the saved revision before enabling an editor webhook.".into(),
                    );
                }
                let pull = args["webhookPull"].as_str().unwrap_or_default();
                if !matches!(pull, "" | "always" | "policy" | "never") {
                    return Err("Choose a webhook pull policy.".into());
                }
                p.webhook_pull = pull.into();
                let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
                p.token_hash = format!("{:x}", Sha256::digest(&token));
                self.save(&p)?;
                return Ok(json!({"token":token}));
            }
            "deploy.sync" => self.sync(p, Some(args), Trigger::Manual).await?,
            "deploy.rollback" => {
                let mut revision = p
                    .history
                    .iter()
                    .find(|r| r.revision == args["revision"].as_str().unwrap_or_default())
                    .cloned()
                    .ok_or("Revision not found.")?;
                // Do not immediately overwrite a rollback from the branch tip.
                revision.settings.interval = 0;
                revision.settings.image_updates = false;
                revision.settings.force = false;
                p.token_hash.clear();
                self.apply(
                    p,
                    Target::Existing(revision),
                    Trigger::Manual,
                    false,
                    Some(("rollback", args)),
                )
                .await?;
            }
            "deploy.remove" => {
                let mut compose = p.compose(&self.root, p.latest())?;
                let live = review::members(&p, true).await?;
                let shape = self.review(&p, p.latest(), "remove", &live).await?;
                compose.arg("down");
                if review::check_review(&shape, args)? {
                    compose.arg("--remove-orphans");
                }
                if review::members(&p, true).await? != live {
                    return Err("Project membership changed. Review again.".into());
                }
                crate::progress::phase("Removing stack resources");
                compose
                    .env("COMPOSE_PROGRESS", "plain")
                    .stderr(Stdio::piped());
                run(&mut compose, 240, "Could not remove the Compose project.").await?;
                // Do not delete volumes or checkout files, which may contain bind-mounted data.
                fs::remove_file(self.root.join(format!("{}.json", p.key())))
                    .map_err(|_| STORAGE)?;
                self.projects
                    .retain(|r| r.context != context || r.name != name);
            }
            _ => return Err("Unknown deployment action.".into()),
        }
        Ok(json!({}))
    }

    fn webhook_project(&self, token: &str) -> Option<&Project> {
        if token.len() != 64 {
            return None;
        }
        let hash = format!("{:x}", Sha256::digest(token));
        self.projects.iter().find(|p| {
            p.imported.is_none() && bool::from(p.token_hash.as_bytes().ct_eq(hash.as_bytes()))
        })
    }

    pub fn webhook_target(&self, token: &str) -> Option<(String, String)> {
        self.webhook_project(token)
            .map(|p| (p.context.clone(), p.name.clone()))
    }

    // A failed 'up' may already have saved a new pending revision. Reload
    // the latest in-memory record instead of overwriting it with the old one.
    fn failure(&mut self, context: &str, name: &str, message: &str) -> Result<()> {
        let mut p = self
            .projects
            .iter()
            .find(|r| r.context == context && r.name == name)
            .cloned()
            .ok_or(STORAGE)?;
        p.checked = Timestamp::now().as_second();
        p.message = message.into();
        self.save(&p)
    }

    pub async fn webhook(&mut self, token: &str) -> Result<(String, String)> {
        let p = self
            .webhook_project(token)
            .cloned()
            .ok_or("Invalid webhook token.")?;
        let s = &p.latest().settings;
        s.allowed()?;
        s.check_policy()?;
        credentials::check(&self.root, &s.repository, &s.credential, None, true)?;
        let key = (p.context.clone(), p.name.clone());
        if let Err(message) = self.sync(p, None, Trigger::Webhook).await {
            self.failure(&key.0, &key.1, &message)?;
            return Err(message);
        }
        Ok(key)
    }

    pub async fn poll(&mut self) -> Vec<(String, String, Result<()>)> {
        let mut attempts = Vec::new();
        for mut p in self.projects.clone() {
            let now = Timestamp::now().as_second();
            let settings = &p.latest().settings;
            if settings.interval == 0
                || (now >= p.checked
                    && now.saturating_sub(p.checked) < i64::from(settings.interval) * 60)
                || settings.allowed().is_err()
            {
                continue;
            }
            if settings.source == "editor" {
                if !settings.image_updates || p.pending.is_some() {
                    continue;
                }
                let result = self.editor_poll(p.clone()).await;
                if let Err(message) = &result {
                    let _ = self.failure(&p.context, &p.name, message);
                }
                if result != Ok(false) {
                    attempts.push((p.context, p.name, result.map(|_| ())));
                }
                continue;
            }
            let commit = match credentials::check(
                &self.root,
                &settings.repository,
                &settings.credential,
                None,
                true,
            )
            .and_then(|_| settings.check_policy())
            {
                Ok(()) => settings.remote_commit(&self.root).await,
                Err(e) => Err(e),
            };
            p.checked = Timestamp::now().as_second();
            let result = match commit {
                Ok(sha)
                    if p.pending.is_none()
                        && !p.latest().settings.force
                        && sha == p.latest().commit
                        && p.latest().path(&self.root).is_ok() =>
                {
                    p.message.clear();
                    if let Err(e) = self.save(&p) {
                        attempts.push((p.context, p.name, Err(e)));
                    }
                    continue;
                }
                Ok(sha)
                    if self.approvals.is_none()
                        && sha == p.latest().commit
                        && p.latest().path(&self.root).is_ok() =>
                {
                    self.apply(
                        p.clone(),
                        Target::Existing(p.latest().clone()),
                        Trigger::Poll,
                        true,
                        None,
                    )
                    .await
                }
                Ok(_) => self.sync(p.clone(), None, Trigger::Poll).await,
                Err(e) => Err(e),
            };
            let result = result.map_err(|error| {
                self.failure(&p.context, &p.name, &error)
                    .err()
                    .unwrap_or(error)
            });
            attempts.push((p.context, p.name, result));
        }
        attempts
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const REPO: &str = "https://git.example.test:8443/Team/app.git";

    #[cfg(unix)]
    async fn reviewed(store: &mut Deploy, op: &str, args: &Value) -> Result<Value> {
        let mut req = args.clone();
        req["action"] = json!(op.strip_prefix("deploy.").unwrap());
        req["expectedRevision"] = json!(
            store
                .projects
                .first()
                .map_or("", |p| p.latest().revision.as_str())
        );
        let shape = store.action("local", "deploy.preview", &req).await?;
        assert!(!shape.to_string().contains("private"));
        req["review"] = shape["review"].clone();
        store.action("local", op, &req).await
    }

    fn sample_credential() -> Value {
        json!({"repository":REPO, "username":"test+user@example.test", "token":"fixture:/+%@#"})
    }

    #[test]
    fn git_credentials_reject_ambiguous_urls_and_invalid_records_without_echoing_input() {
        assert!(credential_url(REPO));
        for invalid in [
            "http://example.test/a",
            "https://me:password@example.test/a",
            "https://*.example.test/a",
            "https://git.example.test/a?token=foo",
            "https://git.example.test/a%2Fb",
            "https://git.example.test/a#branch",
            "https://git.example.test/a//b",
            "https://git.example.test/a/../b",
            "https://git.example.test/a/./b",
            "https://git.example.test/a/",
            "https://git.example.test:0/a",
            "https://git.example.test:0443/a",
            "https://git.example.test/a\\b",
            "https://git.example.test/a\nnext",
        ] {
            assert!(!credential_url(invalid), "{invalid}");
        }
        let tmp = tempdir().unwrap();
        let path = tmp.path().join("credentials.json");
        write_private(&path, b"[]").unwrap();
        for records in [
            json!([sample_credential(), sample_credential()]),
            json!([{"repository":REPO,"username":"u","token":"first\nsecond"}]),
            json!([{"repository":REPO,"username":"u","token":""}]),
            json!([{"repository":REPO,"username":"u","token":"fixture","branch":"main"}]),
        ] {
            fs::write(&path, records.to_string()).unwrap();
            assert_eq!(read_credentials(&path).err().as_deref(), Some(CREDENTIALS));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::{PermissionsExt, symlink};
            fs::write(&path, b"[]").unwrap();
            let link = tmp.path().join("link");
            symlink(&path, &link).unwrap();
            assert!(read_credentials(&link).is_err());
            let alias = tmp.path().join("alias");
            fs::hard_link(&path, &alias).unwrap();
            assert!(read_credentials(&path).is_err());
            fs::remove_file(alias).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(read_credentials(&path).is_err());
        }
    }

    #[tokio::test]
    async fn private_git_uses_exact_project_and_an_isolated_native_helper() {
        use tokio::io::AsyncWriteExt;
        let tmp = tempdir().unwrap();
        let path = tmp.path().join("credentials.json");
        let records = json!([sample_credential(),{"repository":"https://git.example.test:8443/Team/other.git","username":"other","token":"unrelated"}]).to_string();
        write_private(&path, records.as_bytes()).unwrap();
        let keys = read_credentials(&path).unwrap();
        for other in [
            "https://git.example.test:8443/team/app.git",
            "https://git.example.test/Team/app.git",
            "https://git.example.test:8443/Team/app",
            "https://git.example.test:8443/Team/app.git/sub",
            "https://git.example.test:8443/Team/app.git-other",
            "https://git.example.test:8443/Team/%61pp.git",
        ] {
            let (git, guard) = remote_git(other, &keys).unwrap();
            let empty_home = guard.0.as_ref().unwrap();
            assert_eq!(git.as_std().get_current_dir(), Some(empty_home.as_path()));
            assert!(!empty_home.join(".git-credentials").exists());
            assert!(
                git.as_std()
                    .get_envs()
                    .all(|(_, v)| v != Some(std::ffi::OsStr::new("store")))
            );
        }
        for project in ["app", "other"] {
            let (mut git, guard) = remote_git(REPO, &keys).unwrap();
            let dir = guard.0.as_ref().unwrap().clone();
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                assert_eq!(fs::metadata(&dir).unwrap().mode() & 0o777, 0o700);
                assert_eq!(
                    fs::metadata(dir.join(".git-credentials")).unwrap().mode() & 0o777,
                    0o600
                );
            }
            let docker = command("docker");
            assert!(docker.as_std().get_envs().all(|(key, value)| {
                let key = key.to_string_lossy();
                !key.starts_with("GIT_")
                    && !key.starts_with("ZENTAURI_")
                    && value != Some(dir.as_os_str())
                    && value != Some(path.as_os_str())
            }));
            let env: Vec<_> = git.as_std().get_envs().filter_map(|(_, v)| v).collect();
            assert!(env.contains(&std::ffi::OsStr::new("http.followRedirects")));
            assert!(env.iter().all(|v| !v.to_string_lossy().contains("fixture")));
            // 'credential fill' only consults local helpers. No URL fetch,
            // repository, external account, or network operation is involved.
            let mut child = git
                .args(["credential", "fill"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(
                    format!(
                        "protocol=https\nhost=git.example.test:8443\npath=Team/{project}.git\n\n"
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            let response = timeout(Duration::from_secs(5), child.wait_with_output())
                .await
                .unwrap()
                .unwrap();
            if project == "app" {
                assert!(response.status.success());
                let result = String::from_utf8(response.stdout).unwrap();
                assert!(result.contains("username=test+user@example.test\n"));
                assert!(result.contains("password=fixture:/+%@#\n"));
            } else {
                assert!(!response.status.success());
                assert!(response.stdout.is_empty());
            }
            drop(guard);
            assert!(!dir.exists());
        }
        assert!(fs::read_to_string(path).unwrap() == records);
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn subprocesses_have_deadlines_and_bounded_output() {
        let mut sleeper = Command::new("/bin/sleep");
        let wait = execute(sleeper.arg("15"), Duration::from_millis(25), 0, "Test");
        let message = timeout(Duration::from_secs(4), wait)
            .await
            .unwrap()
            .unwrap_err();
        assert!(message.contains("timed out"));
        let message = execute(
            Command::new("/usr/bin/printf").arg("sensitive"),
            Duration::from_secs(2),
            4,
            "Test",
        )
        .await
        .unwrap_err();
        assert!(message.contains("exceeded"));
        assert!(!message.contains("sensitive"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn private_storage_recovers_interrupted_staging_and_keeps_mounted_data() {
        use std::os::unix::fs::{MetadataExt, symlink};
        let tmp = tempdir().unwrap();
        let mut store = Deploy::open(tmp.path()).unwrap();
        store.policy = Policy::default();
        let args = json!({"name":"api", "source":"editor","yaml":"services: {}"});
        TEST_CLI
            .scope("/bin/true", store.action("local", "deploy.save", &args))
            .await
            .unwrap();
        let mut p = store.projects[0].clone();
        p.pending = p.history.pop();
        store.save(&p).unwrap();
        let file = p.latest().path(&store.root).unwrap();
        let checkout = file.parent().unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().mode() & 0o777;
        assert_eq!(mode(&store.root), 0o700);
        assert_eq!(mode(checkout), 0o700);
        assert_eq!(mode(&file), 0o600);
        assert_eq!(mode(&store.root.join(format!("{}.json", p.key()))), 0o600);
        let mounted = checkout.join("application-data");
        fs::write(&mounted, "preserve").unwrap();
        let abandoned = store
            .root
            .join(format!(".draft-{}", Uuid::new_v4().simple()));
        fs::create_dir(&abandoned).unwrap();
        fs::write(abandoned.join("partial"), "incomplete clone").unwrap();
        let mut restored = Deploy::open(tmp.path()).unwrap();
        restored.policy = Policy::default();
        assert!(!abandoned.exists());
        assert_eq!(restored.list("local")[0]["status"], "failed");
        TEST_CLI
            .scope("/bin/true", reviewed(&mut restored, "deploy.save", &args))
            .await
            .unwrap();
        assert_eq!(restored.list("local")[0]["status"], "deployed");
        assert_eq!(
            restored.projects[0].latest().path(&restored.root).unwrap(),
            file
        );
        assert_eq!(fs::read_to_string(mounted).unwrap(), "preserve");
        assert_eq!(fs::read_dir(&restored.root).unwrap().count(), 2);
        symlink(&file, restored.root.join("redirect.json")).unwrap();
        assert!(Deploy::open(tmp.path()).is_err());
        let other = tempdir().unwrap();
        symlink(&restored.root, other.path().join("deployments")).unwrap();
        assert!(Deploy::open(other.path()).is_err());
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn validation_reads_resolved_json_and_never_echoes_rendered_secrets() {
        let policy = Policy::new(true, false, "docker.io").unwrap();
        let render = |text: &str| {
            let mut cmd = Command::new("/usr/bin/printf");
            cmd.arg(text).stderr(Stdio::null()).kill_on_drop(true);
            cmd
        };
        let valid = r#"{"services":{"web":{"image":"nginx"}}}"#;
        let denied = r#"{"services":{"web":{"image":"nginx","environment":{"PASSWORD":"sensitive"},"privileged":true}}}"#;
        validate_compose(&mut render(valid), &policy).await.unwrap();
        let rejected = validate_compose(&mut render(denied), &policy)
            .await
            .unwrap_err();
        assert!(rejected.contains("privileged"));
        assert!(!rejected.contains("sensitive"));
        let invalid = validate_compose(&mut render("malformed sensitive config"), &policy)
            .await
            .unwrap_err();
        assert!(!invalid.contains("sensitive"));
    }

    #[test]
    fn new_game_folders_are_separate_and_review_has_no_side_effects() {
        let data = tempdir().unwrap();
        let check = |path| check_game_folder(data.path(), path);
        let path = "/srv/zentauri/games/test";
        assert!(check(path).is_ok());
        let games = data.path().join("games");
        assert!(!games.exists());
        assert!(check("/mnt/ssd/custom").is_ok());
        for protected in [
            "/srv/zentauri",
            "/srv/zentauri/games",
            "/srv/zentauri/access.json",
            "/srv/zentauri/games/../deployments",
            "/srv/zentauri/games/test/nested",
        ] {
            assert!(check(protected).is_err());
        }
        fs::create_dir(&games).unwrap();
        assert!(check(path).is_ok());
        fs::create_dir(games.join("test")).unwrap();
        assert!(check(path).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(games.join("missing"), games.join("broken")).unwrap();
            assert!(check("/srv/zentauri/games/broken").is_err());
            let other = tempdir().unwrap();
            std::os::unix::fs::symlink(other.path(), other.path().join("games")).unwrap();
            assert!(check_game_folder(other.path(), path).is_err());
        }
    }

    #[test]
    fn restricts_names_repositories_branches_and_paths() {
        for name in ["", "-new", "foo:bar", "a/b", "foo;echo", "FOO", "."] {
            assert!(project_name(name).is_err());
        }
        let repo = "https://example.com/org/project.git";
        assert!(validate_git(repo, "release/v1.0", "ops/compose.yml").is_ok());
        for url in [
            "http://example.com/repo",
            "file:///etc",
            "git@example.com:project",
            "https://me:secret@example.com/repo",
            "https://example.com/repo?secret=token",
            "https://example.com/repo#main",
            "--config",
        ] {
            assert!(validate_git(url, "main", "compose.yaml").is_err(), "{url}");
        }
        for branch in ["-foo", "a/b..c", "../main", "release/.git", "a b", "a.lock"] {
            assert!(validate_git(repo, branch, "compose.yaml").is_err());
        }
        for path in ["", "/tmp/bad", "release/../compose.yml", r"..\outside"] {
            assert!(validate_git(repo, "main", path).is_err());
        }
        for n in [json!(-1), json!(10081), json!(0.5)] {
            assert!(
                Source::parse(&json!({"source":"git","repository":repo,"interval":n})).is_err()
            );
        }
    }

    #[test]
    fn utc_windows_are_start_inclusive_end_exclusive_and_span_midnight() {
        assert!(in_window("", 999).unwrap());
        assert!(in_window("01:00-03:00", 60).unwrap());
        assert!(!in_window("01:00-03:00", 180).unwrap());
        assert!(in_window("23:00-00:30", 1380).unwrap());
        assert!(in_window("23:00-00:30", 29).unwrap());
        assert!(!in_window("23:00-00:30", 30).unwrap());
        for window in [
            "24:00-01:30",
            "01:00",
            "1:30-3:00",
            "00:00-00:00",
            "23:00-23:60",
        ] {
            assert!(in_window(window, 0).is_err());
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn validation_error_discards_draft_and_preserves_last_revision() {
        let tmp = tempdir().unwrap();
        let mut store = Deploy::open(tmp.path()).unwrap();
        let args = json!({"name":"api", "source":"editor", "yaml":"services: {}"});
        store.policy = Policy::default();
        TEST_CLI
            .scope("/bin/true", store.action("local", "deploy.save", &args))
            .await
            .unwrap();
        let count = fs::read_dir(&store.root).unwrap().count();
        let before = store.list("local");
        let mut args = args;
        args["expectedRevision"] = before[0]["revision"].clone();
        let err = TEST_CLI
            .scope("/bin/false", store.action("local", "deploy.save", &args))
            .await
            .unwrap_err();
        assert!(err.contains("validation failed"));
        assert_eq!(fs::read_dir(&store.root).unwrap().count(), count);
        assert_eq!(store.list("local"), before);

        let first = store.projects[0].latest();
        let file = first.path(&store.root).unwrap();
        let original = tmp.path().join("outside.yaml");
        fs::rename(&file, &original).unwrap();
        std::os::unix::fs::symlink(original, file).unwrap();
        assert!(first.path(&store.root).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn editor_save_rollback_and_remove_keep_secrets_and_data_private() {
        // Substitute a successful executable; no Docker daemon or shell is used.
        TEST_CLI.scope("/bin/true", async {
            let tmp = tempdir().unwrap();
            let mut store = Deploy::open(tmp.path()).unwrap();
            store.policy = Policy::default();
            let name = json!({"name":"api"});
            for yaml in ["first private value", "second private value"] {
                let args = json!({"name":"api","source":"editor","yaml":yaml,"repository":"omitted","interval":5});
                reviewed(&mut store, "deploy.save", &args).await.unwrap();
            }
            let mut store = Deploy::open(tmp.path()).unwrap();
            store.policy = Policy::default();
            assert_eq!(store.list("other"), json!([]));
            let duplicate = json!({"name":"api","source":"editor","yaml":"do not replace","createOnly":true});
            assert!(store.action("local", "deploy.save", &duplicate).await.is_err());
            let list = store.list("local");
            assert_eq!(list[0]["status"], "deployed");
            assert_eq!(list[0]["interval"], 0);
            assert!(!list.to_string().contains("private"));
            assert!(!list.to_string().contains("omitted"));
            assert!(store.action("local", "deploy.token", &name).await.is_err());
            let hook=store.action("local","deploy.token",&json!({"name":"api","expectedRevision":list[0]["revision"],"webhookPull":"never"})).await.unwrap();
            let token=hook["token"].as_str().unwrap();
            assert!(store.webhook(token).await.is_ok());
            let details = store.action("local", "deploy.details", &name).await.unwrap();
            assert_eq!(details["yaml"], "second private value");
            assert_eq!(details["history"].as_array().unwrap().len(), 2);
            let rollback = json!({"name":"api","revision":details["history"][1]["revision"]});
            reviewed(&mut store,"deploy.rollback",&rollback).await.unwrap();
            let details = store.action("local", "deploy.details", &name).await.unwrap();
            assert!(store.webhook_target(token).is_none());
            assert_eq!(details["yaml"], "first private value");
            assert_eq!(details["revision"], rollback["revision"]);
            assert!(store.poll().await.is_empty());
            let path = store.projects[0].latest().path(&store.root).unwrap();
            reviewed(&mut store,"deploy.remove",&name).await.unwrap();
            assert!(path.exists());
            assert_eq!(Deploy::open(tmp.path()).unwrap().list("local"), json!([]));
        }).await;
    }

    #[tokio::test]
    async fn rotating_webhook_stores_only_hash_and_revokes_old_token() {
        let tmp = tempdir().unwrap();
        let mut store = Deploy::open(tmp.path()).unwrap();
        let settings =
            Source::parse(&json!({"source":"git","repository":"https://example.com/repo"}))
                .unwrap();
        let p = Project {
            context: "local".into(),
            name: "api".into(),
            history: vec![Revision {
                revision: "abc".into(),
                change: None,
                time: 1,
                commit: "a".repeat(40),
                folder: "b".repeat(32),
                settings,
            }],
            ..Project::default()
        };
        store.save(&p).unwrap();
        let name = json!({"name":"api"});
        let first = store.action("local", "deploy.token", &name).await.unwrap();
        let token = first["token"].as_str().unwrap();
        assert_eq!(token.len(), 64);
        let file = fs::read_to_string(store.root.join(format!("{}.json", p.key()))).unwrap();
        assert!(!file.contains(token));
        assert!(file.contains(&format!("{:x}", Sha256::digest(token))));
        let details = store
            .action("local", "deploy.details", &name)
            .await
            .unwrap();
        assert!(!details.to_string().contains("token"));
        let second = store.action("local", "deploy.token", &name).await.unwrap();
        assert_ne!(first, second);
        let mut store = Deploy::open(tmp.path()).unwrap();
        assert!(store.webhook_target(token).is_none());
        let current = second["token"].as_str().unwrap();
        assert_eq!(
            store.webhook_target(current),
            Some(("local".into(), "api".into()))
        );
        assert_eq!(
            store.webhook(token).await.unwrap_err(),
            "Invalid webhook token."
        );
        assert!(store.poll().await.is_empty());
        #[cfg(unix)]
        TEST_CLI
            .scope("/bin/false", async {
                let mut project = store.projects[0].clone();
                project.history[0].settings.interval = 5;
                store.save(&project).unwrap();
                for _ in 0..3 {
                    assert!(store.webhook(current).await.is_err());
                    assert_eq!(
                        store.webhook_target(current),
                        Some(("local".into(), "api".into()))
                    );
                    assert_eq!(store.list("local")[0]["status"], "failed");
                    assert_eq!(fs::read_dir(&store.root).unwrap().count(), 1);
                }
                assert!(store.poll().await.is_empty());
                store.projects[0].checked = 0;
                let attempts = store.poll().await;
                assert_eq!(attempts.len(), 1);
                assert!(attempts[0].2.is_err());
                assert!(store.poll().await.is_empty());
                assert_eq!(
                    Deploy::open(tmp.path()).unwrap().list("local")[0]["status"],
                    "failed"
                );
            })
            .await;
    }
}
