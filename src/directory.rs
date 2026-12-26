//! Optional LDAPS authentication with a read-only account lookup and a second,
//! independently authenticated read as the directory user.
use crate::access::{Access, validate_name};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    task::{JoinSet, spawn_blocking},
    time::timeout,
};

const INVALID: &str = "Invalid identity provider configuration.";
const REJECTED: &str = "Directory sign-in failed. Check your credentials and team access.";
const SYNC_FAILED: &str = "Directory synchronization failed.";
const BATCH_SIZE: usize = 24;
const CONCURRENCY: usize = 4;

fn default_sync_minutes() -> u32 {
    15
}

pub fn config<T: serde::de::DeserializeOwned>(key: &str) -> Result<Option<T>, String> {
    let Some(file) = env::var_os(key) else {
        return Ok(None);
    };
    let path = Path::new(&file);
    if !path.is_absolute()
        || !fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() <= 1024 * 1024)
    {
        return Err(format!("Check the JSON configuration file in {key}."));
    }
    let bytes = fs::read(path).map_err(|_| format!("Cannot read {key}."))?;
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| format!("Invalid JSON configuration in {key}."))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mapping {
    pub issuer: String,
    groups: BTreeMap<String, String>,
}

impl Mapping {
    pub fn validate(&self) -> Result<(), String> {
        validate_name(&self.issuer, false)?;
        if self.groups.is_empty() || self.groups.len() > 2048 {
            return Err(INVALID.into());
        }
        for (group, team) in &self.groups {
            if group.is_empty()
                || group.len() > 2048
                || group.chars().any(char::is_control)
                || group.trim() != group
            {
                return Err(INVALID.into());
            }
            validate_name(team, true)?;
        }
        Ok(())
    }

    pub fn mapped<'a>(&self, groups: impl IntoIterator<Item = &'a str>) -> Vec<String> {
        groups
            .into_iter()
            .filter_map(|s| self.groups.get(s).cloned())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    endpoint: String,
    base: String,
    reader: String,
    #[serde(rename = "passwordFile")]
    password_file: PathBuf,
    #[serde(rename = "caFile")]
    ca_file: PathBuf,
    attribute: String,
    mapping: Mapping,
    #[serde(rename = "syncMinutes", default = "default_sync_minutes")]
    sync_minutes: u32,
}

impl Settings {
    fn validate(&self) -> Result<(), String> {
        self.mapping.validate()?;
        if !self
            .endpoint
            .strip_prefix("ldaps://")
            .is_some_and(crate::engine::valid_registry)
            || !matches!(
                self.attribute.as_str(),
                "uid" | "sAMAccountName" | "userPrincipalName"
            )
            || [&self.reader, &self.base]
                .iter()
                .any(|d| d.is_empty() || d.len() > 4096 || d.chars().any(char::is_control))
            || !self.ca_file.is_absolute()
            || !self.ca_file.is_file()
            || !self.password_file.is_absolute()
            || !self
                .password_file
                .metadata()
                .is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= 4096)
        {
            return Err(INVALID.into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if self
                .password_file
                .metadata()
                .map_err(|_| INVALID)?
                .permissions()
                .mode()
                & 0o077
                != 0
            {
                return Err("The LDAP reader password must be a private file.".into());
            }
        }
        Ok(())
    }

    async fn search(&self, user: Option<(&str, &str)>, filter: &str) -> Result<String, ()> {
        let mut cmd = Command::new("ldapsearch");
        cmd.env_clear()
            .env("PATH", env::var_os("PATH").unwrap_or_default())
            .env("LDAPTLS_CACERT", &self.ca_file)
            .env("LDAPTLS_REQCERT", "demand")
            .env("LDAPTLS_REQSAN", "demand")
            .current_dir("/")
            .kill_on_drop(true)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .args([
                "-LLL",
                "-x",
                "-o",
                "ldif-wrap=no",
                "-o",
                "nettimeout=4",
                "-l",
                "5",
                "-z",
                "2",
                "-H",
                &self.endpoint,
            ]);
        match user {
            Some((dn, _)) => {
                cmd.stdin(Stdio::piped()).args([
                    "-D",
                    dn,
                    "-y",
                    "/dev/stdin",
                    "-b",
                    dn,
                    "-s",
                    "base",
                    filter,
                    &self.attribute,
                ]);
            }
            None => {
                cmd.stdin(Stdio::null())
                    .args(["-D", &self.reader, "-y"])
                    .arg(&self.password_file)
                    .args([
                        "-b",
                        &self.base,
                        "-s",
                        "sub",
                        filter,
                        &self.attribute,
                        "memberOf",
                    ]);
                if self.attribute != "uid" {
                    cmd.arg("userAccountControl");
                }
            }
        }
        let mut child = cmd.spawn().map_err(|_| ())?;
        if let Some((_, password)) = user {
            let mut input = child.stdin.take().ok_or(())?;
            input.write_all(password.as_bytes()).await.map_err(|_| ())?;
        }
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .ok_or(())?
            .take(262145)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| ())?;
        if bytes.len() > 262144 || !child.wait().await.map_err(|_| ())?.success() {
            return Err(());
        }
        String::from_utf8(bytes).map_err(|_| ())
    }

    async fn lookup(&self, username: &str) -> Result<Option<Entry>, ()> {
        // The account grammar excludes LDAP filter delimiters and escape syntax.
        validate_name(username, false).map_err(|_| ())?;
        let filter = format!("({}={username})", self.attribute);
        let text = self.search(None, &filter).await?;
        reader_entry(&text, &self.attribute, username)
    }

    async fn verify(&self, username: &str, password: &str) -> Result<(String, Vec<String>), ()> {
        if password.is_empty() || password.len() > 4096 || password.contains('\0') {
            return Err(());
        }
        let account = self.lookup(username).await?.ok_or(())?;
        let attr = &self.attribute;
        let filter = format!("({attr}={username})");
        let bound = entry(
            &self.search(Some((&account.dn, password)), &filter).await?,
            attr,
        )?;
        if bound.dn != account.dn || bound.name != account.name {
            return Err(());
        }
        Ok((
            account.name,
            self.mapping
                .mapped(account.groups.iter().map(String::as_str)),
        ))
    }

    async fn memberships(&self, username: &str) -> Result<Vec<String>, ()> {
        let Some(account) = self.lookup(username).await? else {
            return Ok(vec![]);
        };
        // A case-only rename still changes the canonical provider identity.
        if account.name != username {
            return Ok(vec![]);
        }
        Ok(self
            .mapping
            .mapped(account.groups.iter().map(String::as_str)))
    }
}

#[derive(Default)]
struct Entry {
    dn: String,
    name: String,
    groups: Vec<String>,
    control: Option<u32>,
}

/// Only an unambiguous successful reader query may indicate absence or
/// disability. Malformed results and unreadable AD flags are failures.
fn reader_entry(ldif: &str, attribute: &str, username: &str) -> Result<Option<Entry>, ()> {
    if ldif.trim().is_empty() {
        return Ok(None);
    }
    let account = entry(ldif, attribute)?;
    if !account.name.eq_ignore_ascii_case(username) {
        return Err(());
    }
    if attribute != "uid" && account.control.ok_or(())? & 0x0002 != 0 {
        return Ok(None);
    }
    Ok(Some(account))
}

fn entry(ldif: &str, attribute: &str) -> Result<Entry, ()> {
    let mut account = Entry::default();
    for line in ldif
        .lines()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
    {
        let (key, value) = line.split_once(':').ok_or(())?;
        let value = if let Some(s) = value.strip_prefix(':') {
            String::from_utf8(STANDARD.decode(s.trim_start()).map_err(|_| ())?).map_err(|_| ())?
        } else {
            value.strip_prefix(' ').ok_or(())?.to_owned()
        };
        if value.is_empty() || value.chars().any(char::is_control) {
            return Err(());
        }
        if key.eq_ignore_ascii_case("dn") && account.dn.is_empty() {
            account.dn = value;
        } else if key.eq_ignore_ascii_case(attribute) && account.name.is_empty() {
            account.name = value;
        } else if key.eq_ignore_ascii_case("memberOf") {
            account.groups.push(value);
        } else if attribute != "uid"
            && key.eq_ignore_ascii_case("userAccountControl")
            && account.control.is_none()
        {
            account.control = Some(value.parse().map_err(|_| ())?);
        } else {
            return Err(());
        }
    }
    validate_name(&account.name, false).map_err(|_| ())?;
    if account.dn.is_empty() {
        return Err(());
    }
    Ok(account)
}

pub struct Directory {
    settings: Arc<Settings>,
    attempts: Mutex<VecDeque<(Instant, String, String)>>,
}

impl Directory {
    pub fn open() -> Result<Option<Self>, String> {
        let Some(settings) = config::<Settings>("ZENTAURI_LDAP_FILE")? else {
            return Ok(None);
        };
        settings.validate()?;
        Ok(Some(Self {
            settings: Arc::new(settings),
            attempts: Mutex::default(),
        }))
    }

    pub fn provider(&self) -> String {
        format!("ldap.{}", self.settings.mapping.issuer)
    }

    /// Fetch groups for existing users only. No account lock crosses an LDAP
    /// query. Return changes and sanitized failures for the caller's audit log.
    pub async fn reconcile(
        &self,
        accounts: Arc<Mutex<Access>>,
    ) -> Vec<(String, Result<(), String>)> {
        let interval = Duration::from_secs(u64::from(self.settings.sync_minutes) * 60);
        if interval.is_zero() {
            return vec![];
        }
        let provider = self.provider();
        let store = accounts.clone();
        let Ok(Ok(batch)) = spawn_blocking(move || {
            store
                .lock()
                .map(|mut a| a.ldap_batch(&provider, interval, BATCH_SIZE))
                .map_err(|_| ())
        })
        .await
        else {
            return vec![(String::new(), Err(SYNC_FAILED.into()))];
        };
        let mut events = Vec::new();
        for chunk in batch.chunks(CONCURRENCY) {
            let mut tasks = JoinSet::new();
            for (name, started) in chunk {
                let settings = self.settings.clone();
                let store = accounts.clone();
                let provider = self.provider();
                let name = name.clone();
                let started = *started;
                tasks.spawn(async move {
                    let result = timeout(Duration::from_secs(7), settings.memberships(&name)).await;
                    let Ok(Ok(teams)) = result else {
                        return (name, Err(()));
                    };
                    let user = name.clone();
                    let changed = spawn_blocking(move || {
                        store
                            .lock()
                            .map_err(|_| ())?
                            .reconcile_ldap(&provider, &user, &teams, started)
                            .map_err(|_| ())
                    })
                    .await
                    .unwrap_or(Err(()));
                    (name, changed)
                });
            }
            while let Some(task) = tasks.join_next().await {
                match task {
                    Ok((_, Ok(false))) => {}
                    Ok((name, Ok(true))) => events.push((name, Ok(()))),
                    Ok((name, Err(()))) => events.push((name, Err(SYNC_FAILED.into()))),
                    Err(_) => events.push((String::new(), Err(SYNC_FAILED.into()))),
                }
            }
        }
        events
    }

    pub async fn login(
        &self,
        username: &str,
        password: &str,
        ip: &str,
    ) -> Result<(String, Vec<String>), String> {
        {
            let mut attempts = self.attempts.lock().map_err(|_| REJECTED)?;
            attempts.retain(|(when, _, _)| when.elapsed() < Duration::from_secs(60));
            if attempts.len() >= 60
                || attempts
                    .iter()
                    .filter(|(_, name, _)| name.eq_ignore_ascii_case(username))
                    .count()
                    >= 5
                || attempts.iter().filter(|(_, _, peer)| peer == ip).count() >= 20
            {
                return Err("Too many directory requests. Wait a minute and try again.".into());
            }
            attempts.push_back((
                Instant::now(),
                username.chars().take(64).collect(),
                ip.into(),
            ));
        }
        timeout(
            Duration::from_secs(15),
            self.settings.verify(username, password),
        )
        .await
        .ok()
        .and_then(Result::ok)
        .ok_or_else(|| REJECTED.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn absence_is_distinct_from_failed_reads_and_disabled_ad_users_are_denied() {
        assert!(reader_entry("", "uid", "lee").unwrap().is_none());
        assert!(reader_entry("# referral", "uid", "lee").is_err());
        let uid = "dn: uid=lee,dc=example\nuid: lee\n";
        assert!(reader_entry(uid, "uid", "lee").unwrap().is_some());
        assert!(reader_entry(uid, "uid", "other").is_err());
        for attr in ["sAMAccountName", "userPrincipalName"] {
            let record = format!("dn: cn=Lee,dc=example\n{attr}: lee\n");
            let parse = |extra: &str| reader_entry(&format!("{record}{extra}"), attr, "LEE");
            assert!(parse("").is_err());
            assert!(parse("userAccountControl: unknown").is_err());
            assert!(parse("userAccountControl: 512\nuserAccountControl: 514").is_err());
            assert!(parse("userAccountControl: 66048").unwrap().is_some());
            assert!(parse("userAccountControl: 66050").unwrap().is_none());
        }
    }

    #[test]
    fn legacy_settings_default_to_quarter_hour_checks_and_allow_opt_out() {
        let mut settings = serde_json::json!({
            "endpoint":"ldaps://example.org", "base":"dc=example", "reader":"cn=test",
            "passwordFile":"/private/reader", "caFile":"/private/ca", "attribute":"uid",
            "mapping":{"issuer":"internal","groups":{"ops":"Operators"}}
        });
        let minutes = |value| {
            serde_json::from_value::<Settings>(value)
                .unwrap()
                .sync_minutes
        };
        assert_eq!(minutes(settings.clone()), 15);
        settings["syncMinutes"] = 0.into();
        assert_eq!(minutes(settings.clone()), 0);
        settings["syncMinutes"] = (-1).into();
        assert!(serde_json::from_value::<Settings>(settings).is_err());
    }

    #[test]
    fn only_a_single_exact_entry_is_accepted() {
        let text = "dn: uid=jane,dc=example\nuid:: amFuZQ==\nmemberOf: cn=Ops,dc=example\n";
        let record = entry(text, "uid").unwrap();
        assert_eq!(record.name, "jane");
        assert_eq!(record.groups, vec!["cn=Ops,dc=example"]);
        for suffix in [
            "uid: other",
            "dn: second",
            "memberOf:: !!!",
            "memberOf:< file:///somewhere",
            "ref: ldaps://other",
            " extra",
        ] {
            assert!(entry(&format!("{text}{suffix}"), "uid").is_err());
        }
        assert!(entry("uid: jane", "uid").is_err());
    }
    #[test]
    fn teams_require_an_explicit_external_mapping() {
        let map: Mapping = serde_json::from_str(
            r#"{"issuer":"hq","groups":{"ops":"Operators","qa":"Quality assurance"}}"#,
        )
        .unwrap();
        map.validate().unwrap();
        assert_eq!(map.mapped(["admin", "ops", "ops"]), vec!["Operators"]);
        assert!(map.mapped(["Ops", "admin"]).is_empty());
    }
}
