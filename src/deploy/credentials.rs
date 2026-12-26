//! Saved Git credentials live outside projects. Personal records cannot be
//! used by another administrator or by a background poller/webhook.
use super::*;

const DENIED: &str = "Select a credential you can use for this exact HTTPS repository.";
const LOCKED: &str = "Configure the server encryption key to save Git credentials.";
const MANUAL: &str = "Personal credentials support manual deployments only. Choose shared credentials for polling or webhooks.";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    id: String,
    owner: String,
    label: String,
    secret: GitCredential,
}

fn path(root: &Path, id: &str) -> Result<PathBuf> {
    if !folder_id(id) {
        return Err(DENIED.into());
    }
    Ok(root.join("git-credentials").join(format!("{id}.sealed")))
}

fn load(root: &Path, id: &str) -> Result<Record> {
    let file = path(root, id)?;
    let meta = fs::symlink_metadata(&file).map_err(|_| DENIED)?;
    if !meta.is_file() || meta.len() > 64 * 1024 || !crate::vault::enabled() {
        return Err(DENIED.into());
    }
    protect(&file, false)?;
    if !crate::vault::is_encrypted(&file)? {
        return Err(DENIED.into());
    }
    let data = zeroize::Zeroizing::new(crate::vault::open(&fs::read(&file).map_err(|_| STORAGE)?)?);
    let entry: Record = serde_json::from_slice(&data).map_err(|_| STORAGE)?;
    if entry.id != id || !valid(&entry.secret) {
        return Err(DENIED.into());
    }
    Ok(entry)
}
fn valid(secret: &GitCredential) -> bool {
    credential_url(&secret.repository)
        && !secret.username.contains(':')
        && [&secret.username, &secret.token]
            .iter()
            .all(|v| !v.is_empty() && v.len() <= 8192 && v.bytes().all(|c| c.is_ascii_graphic()))
}
impl Record {
    fn visible(&self, user: &str, global: bool) -> bool {
        if self.owner.is_empty() {
            global
        } else {
            self.owner == user
        }
    }
    fn check(&self, url: &str, user: Option<&str>, automatic: bool) -> Result<()> {
        if self.secret.repository != url
            || !self.owner.is_empty() && user.is_some_and(|id| self.owner != id)
        {
            return Err(DENIED.into());
        }
        if automatic && !self.owner.is_empty() {
            return Err(MANUAL.into());
        }
        Ok(())
    }
    fn summary(&self) -> Value {
        json!({"id":self.id,"label":self.label,"repository":self.secret.repository,"shared":self.owner.is_empty()})
    }
}
pub(super) fn check(
    root: &Path,
    url: &str,
    id: &str,
    user: Option<&str>,
    automatic: bool,
) -> Result<()> {
    if id.is_empty() {
        return Ok(());
    }
    load(root, id)?.check(url, user, automatic)
}
pub(super) fn records(root: &Path, url: &str, id: &str) -> Result<Vec<GitCredential>> {
    if id.is_empty() {
        return git_credentials();
    }
    let record = load(root, id)?;
    record.check(url, None, false)?;
    Ok(vec![record.secret])
}

pub(super) fn manage(
    root: &Path,
    op: &str,
    args: &Value,
    user: &str,
    global: bool,
) -> Result<Value> {
    if user.is_empty() {
        return Err(DENIED.into());
    }
    let dir = root.join("git-credentials");
    private_dir(&dir, true)?;
    let mut ids = Vec::new();
    for file in fs::read_dir(&dir).map_err(|_| STORAGE)? {
        let item = file.map_err(|_| STORAGE)?.path();
        if item.extension().is_some_and(|v| v == "sealed") {
            ids.push(
                item.file_stem()
                    .and_then(|v| v.to_str())
                    .ok_or(STORAGE)?
                    .to_string(),
            );
        }
    }
    if op == "deploy.credentials" {
        let mut items = vec![];
        if crate::vault::enabled() {
            for id in ids {
                let item = load(root, &id)?;
                if item.visible(user, global) {
                    items.push(item.summary());
                }
            }
        }
        return Ok(json!({"enabled":crate::vault::enabled(),"items":items}));
    }
    if !crate::vault::enabled() {
        return Err(LOCKED.into());
    }
    let id = args["id"].as_str().unwrap_or_default();
    let existing = if !id.is_empty() {
        let record = load(root, id)?;
        if !record.visible(user, global) {
            return Err(DENIED.into());
        }
        Some(record)
    } else {
        None
    };
    if op == "deploy.credentialRemove" && existing.is_some() {
        fs::remove_file(path(root, id)?).map_err(|_| STORAGE)?;
        return Ok(json!({}));
    }
    if op != "deploy.credentialSave" {
        return Err(DENIED.into());
    }
    let shared = args["shared"] == true;
    if shared && !global {
        return Err(DENIED.into());
    }
    let val = |name: &str| args[name].as_str().unwrap_or_default().to_owned();
    let item = Record {
        id: if existing.is_some() {
            id.into()
        } else {
            Uuid::new_v4().simple().to_string()
        },
        owner: if shared { String::new() } else { user.into() },
        label: val("label").trim().to_owned(),
        secret: GitCredential {
            repository: val("repository"),
            username: val("username"),
            token: val("token"),
        },
    };
    if existing
        .as_ref()
        .is_some_and(|r| r.owner != item.owner || r.secret.repository != item.secret.repository)
    {
        return Err("Rotation must keep the original repository and visibility.".into());
    }
    if !valid(&item.secret)
        || item.label.is_empty()
        || item.label.len() > 100
        || item.label.chars().any(char::is_control)
    {
        return Err("Enter a label, exact HTTPS repository URL without escapes, username and token without whitespace.".into());
    }
    if existing.is_none() {
        let mut count = 0;
        for id in &ids {
            if load(root, id)?.owner == item.owner {
                count += 1;
            }
        }
        if count >= 32 || ids.len() >= 1024 {
            return Err("Remove an unused credential first.".into());
        }
    }
    let bytes = zeroize::Zeroizing::new(serde_json::to_vec(&item).map_err(|_| STORAGE)?);
    let payload = crate::vault::seal(&bytes)?;
    let destination = path(root, &item.id)?;
    let temp = dir.join(format!("{}.tmp", Uuid::new_v4()));
    if let Err(error) = write_private(&temp, &payload)
        .and_then(|_| fs::rename(&temp, destination).map_err(|_| STORAGE.into()))
    {
        let _ = fs::remove_file(temp);
        return Err(error);
    }
    Ok(item.summary())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_repository_scope_and_manual_only() {
        let url = "https://git.example.test/team/repo.git";
        let mut item = Record {
            id: "x".into(),
            owner: "me".into(),
            label: "Example".into(),
            secret: GitCredential {
                repository: url.into(),
                username: "account".into(),
                token: "private".into(),
            },
        };
        assert!(item.check(url, Some("me"), false).is_ok());
        assert!(item.check(url, Some("admin"), false).is_err());
        assert!(item.check(url, None, true).is_err());
        assert!(!item.visible("other", true));
        assert!(!item.summary().to_string().contains("private"));
        item.owner.clear();
        assert!(item.check(url, None, true).is_ok());
        assert!(!item.visible("other", false));
        assert!(item.check(&format!("{url}/other"), None, true).is_err());
        item.secret.token = "invalid\n".into();
        assert!(!valid(&item.secret));
    }
}
