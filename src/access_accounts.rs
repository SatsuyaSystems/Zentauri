//! Registry profiles keep Docker login state unchanged. A selected profile is
//! materialized for a single child process, never in the persistent data tree.
use super::*;
use crate::{engine, field, policy, vault};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::os::unix::fs::DirBuilderExt;

const FILE: &str = "registry-profiles.json";
const INVALID: &str =
    "Registry account unavailable. Verify access, the registry name and encryption key.";
const KEY: &str = "Configure ZENTAURI_KEY_FILE before saving registry accounts.";
#[derive(Clone, Deserialize, Serialize)]
struct ProfileEntry {
    id: String,
    owner: String,
    label: String,
    host: String,
    provider: String,
    username: String,
    shared: bool,
    secret: String,
}

pub(crate) struct DockerConfig(PathBuf);
impl AsRef<Path> for DockerConfig {
    fn as_ref(&self) -> &Path {
        &self.0
    }
}
impl Drop for DockerConfig {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn host(value: &str) -> Result<String, String> {
    let value = value.to_ascii_lowercase();
    if !engine::valid_registry(&value)
        || value.len() > 259
        || policy::image_registry(&format!("{value}/test:latest"))? != value
    {
        return Err("Use a qualified registry host with an optional port, or docker.io.".into());
    }
    Ok(value)
}
fn read(root: &Path) -> Result<Vec<ProfileEntry>, String> {
    let data: Vec<ProfileEntry> = read_json(root, FILE)?.unwrap_or_default();
    let mut ids = BTreeSet::new();
    if data.len() > 128
        || data.iter().any(|e| {
            Uuid::parse_str(&e.id).is_err()
                || !ids.insert(&e.id)
                || host(&e.host).as_ref() != Ok(&e.host)
                || e.secret.len() > 96_000
        })
    {
        return Err(INVALID.into());
    }
    Ok(data)
}
fn temporary(host: &str, username: &str, password: &str) -> Result<DockerConfig, String> {
    let path = std::env::temp_dir().join(format!("zentauri-login-{}", Uuid::new_v4()));
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&path)
        .map_err(|_| INVALID)?;
    let dir = DockerConfig(path);
    let key = if host == "docker.io" {
        "https://index.docker.io/v1/"
    } else {
        host
    };
    let auth = STANDARD.encode(format!("{username}:{password}"));
    save_json(
        dir.as_ref(),
        "config.json",
        &json!({"auths":{(key):{"auth":auth}}}),
    )?;
    Ok(dir)
}

impl ProfileEntry {
    fn summary(&self, own: bool) -> Value {
        json!({"id":self.id,"label":self.label,"host":self.host,"provider":self.provider,
            "shared":self.shared,"own":own, "username":if own{Some(&self.username)}else{None}})
    }
    fn materialize(&self) -> Result<DockerConfig, String> {
        let encrypted = STANDARD.decode(&self.secret).map_err(|_| INVALID)?;
        if !vault::enabled() {
            return Err(KEY.into());
        }
        let clear = vault::open(&encrypted)?;
        if clear == encrypted {
            return Err(INVALID.into());
        }
        let (id, server, user, password): (String, String, String, String) =
            serde_json::from_slice(&clear).map_err(|_| INVALID)?;
        if (id, server, user) != (self.id.clone(), self.host.clone(), self.username.clone()) {
            return Err(INVALID.into());
        }
        temporary(&self.host, &self.username, &password)
    }
}

/// Stack revisions may use only intentionally shared profiles, also for
/// scheduled redeployments where no interactive user is present.
pub(crate) fn registry_config(root: &Path, id: &str) -> Result<Option<DockerConfig>, String> {
    if id.is_empty() {
        return Ok(None);
    }
    read(root)?
        .into_iter()
        .find(|e| e.shared && e.id == id)
        .ok_or(INVALID)?
        .materialize()
        .map(Some)
}

tokio::task_local! {pub(crate) static CONFIG: DockerConfig;}
pub(crate) fn configure(cmd: &mut tokio::process::Command) {
    let _ = CONFIG.try_with(|v| {
        cmd.env("DOCKER_CONFIG", v.as_ref());
    });
}

impl Access {
    pub(crate) fn account_action(
        &self,
        user: &Value,
        context: &str,
        op: &str,
        args: &Value,
    ) -> Result<Value, String> {
        let root = &self.dir;
        let global = user["admin"] == true;
        let username = field(user, "name");
        let account = self.user_id(username).ok_or(INVALID)?;
        let mut entries = read(root)?;
        match op {
            "registry.profiles" => (),
            "registry.profileRemove" => {
                let entry = entries
                    .iter()
                    .find(|e| {
                        e.id == field(args, "id") && (e.owner == account || global && e.shared)
                    })
                    .ok_or(INVALID)?;
                if entry.label != field(args, "confirm") {
                    return Err("Confirm the account label.".into());
                }
                entries.retain(|e| e.id != field(args, "id"));
                save_json(root, FILE, &entries)?;
            }
            "registry.profileSave" => {
                if !vault::enabled() {
                    return Err(KEY.into());
                }
                let server = host(field(args, "host"))?;
                let label = field(args, "name").trim();
                let provider = field(args, "provider");
                let shared = args["shared"] == true;
                let password = field(args, "password");
                let login = field(args, "username");
                let valid = match provider {
                    "hub" => server == "docker.io",
                    "ghcr" => server == "ghcr.io",
                    "gitlab" => server == "registry.gitlab.com",
                    "azure" => server.ends_with(".azurecr.io"),
                    "ecr" => {
                        server.ends_with(".amazonaws.com")
                            && server.contains(".dkr.ecr.")
                            && login == "AWS"
                    }
                    "harbor" | "generic" => true,
                    _ => false,
                };
                if !valid
                    || (!global && shared)
                    || label.is_empty()
                    || label.len() > 72
                    || label.chars().any(char::is_control)
                    || password.is_empty()
                    || password.len() > 32768
                    || password.chars().any(char::is_control)
                    || login.is_empty()
                    || login.len() > 256
                    || login.contains(':')
                    || login.chars().any(char::is_control)
                {
                    return Err(
                        "Check provider, registry hostname, account label and credentials.".into(),
                    );
                }
                policy::check_image(&format!("{server}/test:latest"))?;
                if !global
                    && !self.directory.permits_registry(
                        username,
                        context,
                        &format!("{server}/test:latest"),
                    )
                {
                    return Err(INVALID.into());
                }
                let id = if let Some(id) = args["id"].as_str().filter(|s| !s.is_empty()) {
                    let item = entries
                        .iter()
                        .find(|e| {
                            e.id == id
                                && e.host == server
                                && e.shared == shared
                                && (e.owner == account || e.shared && global)
                        })
                        .ok_or(INVALID)?;
                    if item.username != login {
                        return Err("Use a new account for a different username.".into());
                    }
                    entries.retain(|e| e.id != id);
                    id.to_owned()
                } else {
                    Uuid::new_v4().to_string()
                };
                if entries.len() >= 128
                    || entries.iter().filter(|e| e.owner == account).count() >= 24
                {
                    return Err("Remove an unused profile first.".into());
                }
                let raw =
                    serde_json::to_vec(&(&id, &server, login, password)).map_err(|_| INVALID)?;
                let secret = STANDARD.encode(vault::seal(&raw)?);
                entries.push(ProfileEntry {
                    id,
                    owner: account.clone(),
                    host: server,
                    provider: provider.into(),
                    label: label.into(),
                    username: login.into(),
                    shared,
                    secret,
                });
                save_json(root, FILE, &entries)?;
            }
            _ => return Err(INVALID.into()),
        }
        let profiles = entries
            .iter()
            .filter(|e| {
                e.owner == account
                    || e.shared
                        && (global
                            || self.directory.permits_registry(
                                username,
                                context,
                                &format!("{}/test:latest", e.host),
                            ))
            })
            .map(|e| e.summary(e.owner == account || global && e.shared))
            .collect::<Vec<_>>();
        Ok(json!({"profiles":profiles,"enabled":vault::enabled()}))
    }

    fn account_config(
        &self,
        username: &str,
        image: &str,
        id: &str,
    ) -> Result<DockerConfig, String> {
        let owner = self.user_id(username).ok_or(INVALID)?;
        let host = policy::image_registry(image)?;
        read(&self.dir)?
            .into_iter()
            .find(|e| e.id == id && e.host == host && (e.shared || e.owner == owner))
            .ok_or(INVALID)?
            .materialize()
    }
}
impl crate::App {
    pub(crate) async fn account_pull(
        &self,
        user: &Value,
        context: &str,
        op: &str,
        args: &Value,
    ) -> Result<Value, String> {
        if context != "default" {
            return Err("Registry profiles require the local default context.".into());
        }
        let (name, image, id) = (
            field(user, "name").to_owned(),
            field(args, "name").to_owned(),
            field(args, "registryAccount").to_owned(),
        );
        let config = self
            .access(move |a| a.account_config(&name, &image, &id))
            .await?;
        CONFIG
            .scope(config, engine::action(context, op, args))
            .await
    }
}
