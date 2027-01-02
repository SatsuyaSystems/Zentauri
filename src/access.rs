//! Local identities, per-environment authorization and audit history.
#[path = "access_accounts.rs"]
pub(crate) mod accounts;
#[path = "access_devices.rs"]
mod devices;
#[path = "access_factors.rs"]
mod factors;
#[path = "access_rotation.rs"]
pub(crate) mod rotation;
#[path = "access_security.rs"]
pub(crate) mod security;
#[path = "access_sharing.rs"]
pub(crate) mod sharing;
pub(crate) use accounts::registry_config;
#[path = "access_tokens.rs"]
mod personal;
#[path = "access_registry.rs"]
mod registry;
use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
};
use jiff::Timestamp;
use rand::{
    distributions::{Alphanumeric, DistString},
    rngs::OsRng,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
#[cfg(unix)]
use std::os::unix::net::UnixDatagram;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use uuid::Uuid;

const SESSION_TTL: Duration = Duration::from_secs(12 * 60 * 60);
const LOGIN_WINDOW: Duration = Duration::from_secs(60);
const AUTH_ERROR: &str = "The username or password is incorrect.";
const AUDIT_LIMIT: usize = 2_000;

fn password_hash(password: &str) -> Result<String, String> {
    if password.len() > 4096 || !(12..=1024).contains(&password.chars().count()) {
        return Err("Use a password of 12 to 1,024 characters.".into());
    }
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|phc| phc.to_string())
        .map_err(|_| "Could not secure the password.".into())
}

fn matches_password(password: &str, phc: &str) -> bool {
    password.len() <= 4096
        && PasswordHash::new(phc).is_ok_and(|hash| {
            Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok()
        })
}

fn create_private(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

pub(crate) fn save_json(dir: &Path, file: &str, data: &impl Serialize) -> Result<(), String> {
    let temp = dir.join(format!(".{file}.{}", Uuid::new_v4()));
    let bytes = serde_json::to_vec(data).map_err(|e| e.to_string())?;
    let mut handle = create_private(&temp).map_err(|e| e.to_string())?;
    let result = handle
        .write_all(&bytes)
        .and_then(|_| handle.sync_all())
        .and_then(|_| fs::rename(&temp, dir.join(file)));
    if let Err(e) = result {
        let _ = fs::remove_file(temp);
        return Err(format!("Could not save {file}: {e}"));
    }
    // The rename has already committed. Keep memory consistent even when a
    // filesystem doesn't support syncing the directory itself.
    #[cfg(unix)]
    if let Err(e) = File::open(dir).and_then(|f| f.sync_all()) {
        eprintln!("Could not flush the data directory: {e}");
    }
    Ok(())
}

pub(crate) fn read_json<T: serde::de::DeserializeOwned>(
    dir: &Path,
    file: &str,
) -> Result<Option<T>, String> {
    match fs::read(dir.join(file)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|e| format!("Invalid {file}: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Cannot read {file}: {e}")),
    }
}

// Order is significant. Team membership can augment a user's own grants.
#[derive(Clone, Copy, PartialOrd, Ord, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Role {
    Viewer,
    Helpdesk,
    Operator,
    Admin,
}

type Grants = BTreeMap<String, Role>;

#[derive(Clone, Serialize, Deserialize)]
struct Profile {
    name: String,
    admin: bool,
    grants: Grants,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct User {
    #[serde(default)]
    id: String,
    profile: Profile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    phc: Option<String>,
    // Process-local scheduling and a guard against stale LDAP results.
    #[serde(skip)]
    last_checked: Option<Instant>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Team {
    name: String,
    members: Vec<String>,
    grants: Grants,
}

#[derive(Clone, Serialize, Deserialize)]
struct EnvironmentGroup {
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    tags: Vec<String>,
    contexts: Vec<String>,
    users: Grants,
    teams: Grants,
}

#[derive(Default, Clone, Serialize, Deserialize)]
struct Directory {
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    factors: BTreeMap<String, factors::Totp>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    elevations: BTreeMap<String, factors::Elevation>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    activity_since: BTreeMap<String, i64>,
    #[serde(default)]
    security: security::Settings,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    spaces: BTreeMap<String, sharing::Space>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    api_keys: Vec<personal::ApiKey>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    restrictions: Vec<personal::Restriction>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    registry_rules: Vec<registry::Rule>,
    users: Vec<User>,
    teams: Vec<Team>,
    #[serde(default)]
    groups: Vec<EnvironmentGroup>,
}

pub(crate) fn validate_name(name: &str, team: bool) -> Result<(), String> {
    if name.len() > 64
        || !name.starts_with(|c: char| c.is_ascii_alphanumeric())
        || name.ends_with(' ')
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || ".-_+@".contains(c) || (team && c == ' '))
    {
        return Err("Use up to 64 characters. Start with a letter or digit and use letters, digits, dot, hyphen, underscore, + or @. Team and environment group names may include spaces.".into());
    }
    Ok(())
}

fn valid_provider(provider: &str) -> bool {
    provider.split_once('.').is_some_and(|(kind, name)| {
        matches!(kind, "proxy" | "ldap" | "oidc") && validate_name(name, false).is_ok()
    })
}

fn valid_context(name: &str) -> bool {
    name.len() <= 255
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

impl Directory {
    fn validate(&self) -> Result<(), String> {
        if !self
            .users
            .iter()
            .any(|u| u.profile.admin && u.profile.provider.is_none())
        {
            return Err("At least one global administrator is required.".into());
        }
        let mut users = BTreeSet::new();
        let mut external = BTreeSet::new();
        let mut ids = BTreeSet::new();
        for u in &self.users {
            validate_name(&u.profile.name, false)?;
            if !u.id.is_empty() && (Uuid::parse_str(&u.id).is_err() || !ids.insert(&u.id)) {
                return Err("Invalid stable user identifier.".into());
            }
            if !users.insert(&u.profile.name) {
                return Err("Duplicate user.".into());
            }
            if let Some(provider) = &u.profile.provider {
                if !valid_provider(provider)
                    || u.profile.admin
                    || !u.profile.grants.is_empty()
                    || u.phc.is_some()
                {
                    return Err("Invalid external identity.".into());
                }
                external.insert(&u.profile.name);
            } else {
                PasswordHash::new(u.phc.as_deref().unwrap_or_default())
                    .map_err(|_| "Invalid stored password hash.")?;
            }
        }
        let mut teams = BTreeSet::new();
        for team in &self.teams {
            validate_name(&team.name, true)?;
            if !teams.insert(&team.name) {
                return Err("Duplicate team.".into());
            }
            if !team.members.iter().all(|name| users.contains(name)) {
                return Err("One or more team members do not exist.".into());
            }
        }
        self.security.validate(self)?;
        self.validate_registry_rules(&users, &teams)?;
        self.validate_spaces(&users, &teams)?;
        let grants = self
            .users
            .iter()
            .map(|u| &u.profile.grants)
            .chain(self.teams.iter().map(|t| &t.grants));
        if grants.flat_map(|g| g.keys()).any(|name| {
            name.trim().is_empty() || name.len() > 255 || name.chars().any(char::is_control)
        }) {
            return Err("Invalid environment name.".into());
        }
        let mut names = BTreeSet::new();
        for group in &self.groups {
            validate_name(&group.name, true)?;
            if !names.insert(group.name.to_ascii_lowercase()) {
                return Err("Duplicate environment group.".into());
            }
            if group.description.chars().count() > 500
                || group.description.chars().any(char::is_control)
            {
                return Err(
                    "Use a single line of up to 500 characters for the description.".into(),
                );
            }
            if group.tags.len() > 32
                || group.tags.iter().any(|tag| {
                    tag.trim().is_empty()
                        || tag.chars().count() > 40
                        || tag.contains(',')
                        || tag.chars().any(char::is_control)
                })
            {
                return Err("Use up to 32 tags of 1–40 characters without commas.".into());
            }
            if !group.contexts.iter().all(|name| valid_context(name)) {
                return Err("Invalid Docker context name.".into());
            }
            if !group
                .users
                .keys()
                .all(|u| users.contains(u) && !external.contains(u))
                || !group.teams.keys().all(|team| teams.contains(team))
            {
                return Err("Assign roles only to existing local users and teams.".into());
            }
        }
        Ok(())
    }

    fn memberships(&self, name: &str) -> BTreeSet<&str> {
        self.teams
            .iter()
            .filter(|team| team.members.iter().any(|user| user == name))
            .map(|team| team.name.as_str())
            .collect()
    }

    fn effective(&self, name: &str) -> Option<Profile> {
        let mut profile = self
            .users
            .iter()
            .find(|u| u.profile.name == name)?
            .profile
            .clone();
        let mut grant = |context: &str, role: Role| {
            profile
                .grants
                .entry(context.to_owned())
                .and_modify(|current| *current = (*current).max(role))
                .or_insert(role);
        };
        let memberships = self.memberships(name);
        for team in self
            .teams
            .iter()
            .filter(|t| memberships.contains(t.name.as_str()))
        {
            for (context, &role) in &team.grants {
                grant(context, role);
            }
        }
        for group in &self.groups {
            let roles = group
                .users
                .get(name)
                .into_iter()
                .chain(memberships.iter().filter_map(|team| group.teams.get(*team)));
            if let Some(&role) = roles.max() {
                for context in &group.contexts {
                    grant(context, role);
                }
            }
        }
        Some(profile)
    }
}

struct Session {
    id: String,
    device: String,
    lifetime: Duration,
    name: String,
    issued: Instant,
}

struct Failure {
    name: String,
    ip: String,
    time: Instant,
}

#[cfg(unix)]
struct Syslog {
    socket: UnixDatagram,
    destination: PathBuf,
    last_warning: Option<Instant>,
}

#[cfg(unix)]
impl Syslog {
    fn new(destination: PathBuf) -> std::io::Result<Self> {
        let socket = UnixDatagram::unbound()?;
        socket.set_nonblocking(true)?;
        Ok(Self {
            socket,
            destination,
            last_warning: None,
        })
    }

    fn from_env() -> Option<Self> {
        // Unit tests inject their own temporary listener, never a host service.
        if cfg!(test) {
            return None;
        }
        let path = std::env::var_os("ZENTAURI_SYSLOG_SOCKET").filter(|p| !p.is_empty())?;
        Self::new(path.into())
            .map_err(|e| {
                eprintln!("Syslog forwarding disabled for this process: {e}");
            })
            .ok()
    }

    fn message(event: &Value) -> String {
        // Allow only identifier fields, including when a denied operation supplied
        // arbitrary text. Never forward request arguments or future audit fields.
        let label = |field: &str, limit: usize| {
            let value = event[field].as_str().unwrap_or_default();
            let authority = value.split('/').next().unwrap_or_default();
            if value.len() > limit
                || value.contains("://")
                || authority
                    .split_once('@')
                    .is_some_and(|(before, _)| before.contains(':'))
                || !value
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || " ._+-@:/[]".contains(c))
            {
                "[redacted]"
            } else {
                value
            }
        };
        let success = event["success"] == true;
        let payload = json!({
            "time": event["time"].as_i64(), "user": label("user", 64),
            "op": label("op", 64), "context": label("context", 255),
            "target": label("target", 255), "success": success, "ip": label("ip", 64)
        });
        // Local syslog convention, using local0.info or local0.warning.
        let priority = 16 * 8 + if success { 6 } else { 4 };
        let now = jiff::Zoned::now();
        format!(
            "<{priority}>{} zentauri[{}]: {payload}",
            now.strftime("%b %e %T"),
            std::process::id()
        )
    }

    fn forward(&mut self, event: &Value) {
        // Resolve the socket path for each event so receiver restarts are harmless.
        let message = Self::message(event);
        if let Err(e) = self.socket.send_to(message.as_bytes(), &self.destination)
            && self
                .last_warning
                .is_none_or(|t| t.elapsed() >= Duration::from_secs(60))
        {
            eprintln!("Could not forward audit event to syslog: {e}");
            self.last_warning = Some(Instant::now());
        }
    }
}

pub struct Access {
    pub(crate) switches: security::Switches,
    pending: HashMap<String, security::Pending>,
    dir: PathBuf,
    lock: File,
    directory: Directory,
    challenges: HashMap<String, devices::Challenge>,
    sessions: HashMap<String, Session>,
    failures: VecDeque<Failure>,
    otp_failures: VecDeque<Failure>,
    enrolling: HashMap<String, factors::Pending>,
    audit: VecDeque<Value>,
    audit_revision: String,
    #[cfg(unix)]
    syslog: Option<Syslog>,
}

impl Drop for Access {
    fn drop(&mut self) {
        // A concurrent CLI launch may still hold a duplicate file descriptor
        // between fork and exec. Release the lock before the next instance opens.
        if let Err(error) = self.lock.unlock() {
            eprintln!("Could not release the data directory lock: {error}");
        }
    }
}

impl Access {
    pub fn open(dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        // Avoid racing another process through first-run setup or overwriting
        // its access changes with our in-memory copy.
        let lock = OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("access.lock"))
            .map_err(|e| e.to_string())?;
        lock.try_lock()
            .map_err(|e| format!("Could not lock the data directory: {e}"))?;
        let mut directory = read_json::<Directory>(dir, "access.json")?;
        if let Some(directory) = &mut directory {
            directory.validate()?;
            if directory.users.iter().any(|u| u.id.is_empty()) {
                for u in &mut directory.users {
                    if u.id.is_empty() {
                        u.id = Uuid::new_v4().to_string();
                    }
                }
                save_json(dir, "access.json", directory)?;
            }
        }
        let mut audit = read_json::<VecDeque<Value>>(dir, "audit.json")?.unwrap_or_default();
        audit.truncate(AUDIT_LIMIT);
        let directory = directory.unwrap_or_default();
        Ok(Self {
            pending: HashMap::new(),
            switches: security::Switches::new(&directory.security),
            dir: dir.into(),
            lock,
            directory,
            challenges: HashMap::new(),
            sessions: HashMap::new(),
            failures: VecDeque::new(),
            otp_failures: VecDeque::new(),
            enrolling: HashMap::new(),
            audit,
            audit_revision: Uuid::new_v4().to_string(),
            #[cfg(unix)]
            syslog: Syslog::from_env(),
        })
    }

    pub(crate) fn user_id(&self, name: &str) -> Option<String> {
        self.directory
            .users
            .iter()
            .find(|u| u.profile.name == name)
            .map(|u| u.id.clone())
    }
    pub fn setup_required(&self) -> bool {
        self.directory.users.is_empty()
    }

    pub fn setup(&mut self, username: &str, password: &str) -> Result<(), String> {
        if !self.setup_required() {
            return Err("Zentauri is already configured.".into());
        }
        validate_name(username, false)?;
        let profile = Profile {
            name: username.into(),
            admin: true,
            grants: Grants::new(),
            provider: None,
        };
        let administrator = User {
            id: Uuid::new_v4().to_string(),
            profile,
            phc: Some(password_hash(password)?),
            last_checked: None,
        };
        self.commit(Directory {
            users: vec![administrator],
            ..Directory::default()
        })
    }

    fn commit(&mut self, directory: Directory) -> Result<(), String> {
        directory.validate()?;
        save_json(&self.dir, "access.json", &directory)?;
        self.switches.update(&directory.security);
        self.directory = directory;
        Ok(())
    }

    #[cfg(test)]
    pub fn login(&mut self, username: &str, password: &str, ip: &str) -> Result<String, String> {
        self.login_factor(username, password, ip, "")
    }
    fn verify(&mut self, username: &str, password: &str, ip: &str) -> Result<(), String> {
        let name = username.trim().to_ascii_lowercase();
        self.failures.retain(|f| f.time.elapsed() < LOGIN_WINDOW);
        if self.failures.len() >= 60
            || self.failures.iter().filter(|f| f.name == name).count() >= 5
            || self.failures.iter().filter(|f| f.ip == ip).count() >= 20
        {
            return Err("Too many failed sign-ins. Wait a minute and try again.".into());
        }
        let user =
            self.directory.users.iter().find(|u| {
                u.profile.provider.is_none() && u.profile.name.eq_ignore_ascii_case(&name)
            });
        // Unknown and externally authenticated names pay the same Argon2 cost.
        let candidate = user
            .and_then(|u| u.phc.as_deref())
            .or_else(|| self.directory.users.iter().find_map(|u| u.phc.as_deref()))
            .ok_or(AUTH_ERROR)?;
        if !matches_password(password, candidate) || user.is_none() {
            self.failures.push_back(Failure {
                name: name.chars().take(64).collect(),
                ip: ip.into(),
                time: Instant::now(),
            });
            return Err(AUTH_ERROR.into());
        }
        self.failures.retain(|f| f.name != name);
        Ok(())
    }

    pub fn groups(&self) -> Value {
        json!(self.directory.groups)
    }

    /// Check the exact identity and mapped team set on subsequent proxy requests.
    pub fn external_matches(&self, provider: &str, username: &str, teams: &[String]) -> bool {
        !teams.is_empty()
            && self.directory.users.iter().any(|u| {
                u.profile.name == username && u.profile.provider.as_deref() == Some(provider)
            })
            && self.directory.memberships(username) == teams.iter().map(String::as_str).collect()
    }

    /// The caller authenticates a stable provider identity and translates its
    /// claims into an explicit list of operator-approved local teams.
    pub fn sync_external(
        &mut self,
        provider: &str,
        username: &str,
        teams: &[String],
    ) -> Result<String, String> {
        self.update_external(provider, username, teams, None)?;
        Ok(self.new_session(username, provider.starts_with("proxy.")))
    }

    /// Reserve the least recently attempted identities first. Neither a slow
    /// directory nor an unavailable entry should starve later users.
    pub(crate) fn ldap_batch(
        &mut self,
        provider: &str,
        interval: Duration,
        limit: usize,
    ) -> Vec<(String, Instant)> {
        let now = Instant::now();
        let mut due: Vec<_> = self
            .directory
            .users
            .iter_mut()
            .filter(|u| {
                provider.starts_with("ldap.")
                    && u.profile.provider.as_deref() == Some(provider)
                    && u.last_checked
                        .is_none_or(|t| now.duration_since(t) >= interval)
            })
            .collect();
        due.sort_by_key(|u| u.last_checked);
        due.into_iter()
            .take(limit)
            .map(|u| {
                u.last_checked = Some(now);
                (u.profile.name.clone(), now)
            })
            .collect()
    }

    /// Only interactive authentication can provision an account or issue a
    /// session. Ignore results overtaken by a login, removal or a newer poll.
    pub(crate) fn reconcile_ldap(
        &mut self,
        provider: &str,
        username: &str,
        teams: &[String],
        started: Instant,
    ) -> Result<bool, String> {
        if !provider.starts_with("ldap.")
            || !self.directory.users.iter().any(|u| {
                u.profile.name == username
                    && u.profile.provider.as_deref() == Some(provider)
                    && u.last_checked == Some(started)
            })
        {
            return Ok(false);
        }
        self.update_external(provider, username, teams, Some(started))
    }

    fn update_external(
        &mut self,
        provider: &str,
        username: &str,
        teams: &[String],
        scheduled: Option<Instant>,
    ) -> Result<bool, String> {
        if self.setup_required()
            || !valid_provider(provider)
            || validate_name(username, false).is_err()
        {
            return Err(AUTH_ERROR.into());
        }
        let current = self
            .directory
            .users
            .iter_mut()
            .find(|u| u.profile.name.eq_ignore_ascii_case(username));
        let new_user = current.is_none();
        if let Some(user) = current {
            if user.profile.name != username || user.profile.provider.as_deref() != Some(provider) {
                return Err(AUTH_ERROR.into());
            }
            user.last_checked = Some(scheduled.unwrap_or_else(Instant::now));
        }
        let mapped: BTreeSet<_> = teams.iter().map(String::as_str).collect();
        let allowed = !mapped.is_empty()
            && mapped
                .iter()
                .all(|name| self.directory.teams.iter().any(|t| t.name == *name));
        if new_user && (!allowed || scheduled.is_some()) {
            return Err(AUTH_ERROR.into());
        }
        let existing = self.directory.memberships(username);
        if allowed && existing == mapped {
            return Ok(false);
        }
        // Even a failed write must not leave the old mapping active.
        self.sessions.retain(|_, session| session.name != username);
        if !allowed && existing.is_empty() {
            return if scheduled.is_some() && teams.is_empty() {
                Ok(false)
            } else {
                Err(AUTH_ERROR.into())
            };
        }
        let mut next = self.directory.clone();
        if new_user {
            next.users.push(User {
                id: Uuid::new_v4().to_string(),
                profile: Profile {
                    name: username.into(),
                    admin: false,
                    grants: Grants::new(),
                    provider: Some(provider.into()),
                },
                phc: None,
                last_checked: Some(Instant::now()),
            });
        }
        for team in &mut next.teams {
            team.members.retain(|m| m != username);
            if allowed && mapped.contains(team.name.as_str()) {
                team.members.push(username.into());
                team.members.sort();
            }
        }
        self.commit(next)?;
        if !allowed && (scheduled.is_none() || !teams.is_empty()) {
            return Err(AUTH_ERROR.into());
        }
        Ok(true)
    }

    /// Password and pre-provisioned proxy flows may only select local accounts.
    pub(super) fn issue_session(&mut self, name: &str, sso: bool) -> Result<String, String> {
        let username = self
            .directory
            .users
            .iter()
            .find(|user| {
                user.profile.provider.is_none() && user.profile.name.eq_ignore_ascii_case(name)
            })
            .ok_or(AUTH_ERROR)?
            .profile
            .name
            .clone();
        Ok(self.new_session(&username, sso))
    }

    fn new_session(&mut self, username: &str, sso: bool) -> String {
        self.sessions.retain(|_, s| s.issued.elapsed() < s.lifetime);
        let active = self.sessions.iter().filter(|(_, s)| s.name == username);
        if active.clone().count() >= 8
            && let Some((oldest, _)) = active.min_by_key(|(_, s)| s.issued)
        {
            self.sessions.remove(&oldest.clone());
        }
        let mut token = Alphanumeric.sample_string(&mut OsRng, 48);
        if sso {
            token.insert_str(0, "sso_");
        }
        self.sessions.insert(
            token.clone(),
            Session {
                id: Uuid::new_v4().simple().to_string(),
                device: "Browser".into(),
                name: username.to_owned(),
                issued: Instant::now(),
                lifetime: Duration::from_secs(self.session_seconds()),
            },
        );
        token
    }

    pub fn logout(&mut self, token: &str) {
        self.sessions.remove(token);
    }

    pub fn user(&mut self, token: &str) -> Option<Value> {
        let session = self.sessions.get(token)?;
        if session.issued.elapsed() >= session.lifetime {
            self.logout(token);
            return None;
        }
        self.session_profile(&session.name)
    }

    /// Trusted caller must authorize the global administrator before dispatch.
    pub fn manage(&mut self, op: &str, args: &Value) -> Result<Value, String> {
        match op {
            "user.list" => {
                // Preserve direct grants for the editor. Resolve inherited roles and ID
                // restrictions through the same path as live sessions and API tokens.
                let profiles: Vec<_> = self.directory.users.iter().map(|u| &u.profile).collect();
                let effective: Vec<_> = profiles
                    .iter()
                    .filter_map(|u| self.session_profile(&u.name))
                    .collect();
                return Ok(
                    json!({"users": profiles, "effective":effective, "teams": self.directory.teams, "groups":self.groups()}),
                );
            }
            "audit.list" => {
                return Ok(json!({
                    "events": self.audit,
                    "revision": self.audit_revision,
                    "asOf": Timestamp::now().as_second()
                }));
            }
            _ => {}
        }
        let name = args["name"].as_str().ok_or("A name is required.")?;
        let mut next = self.directory.clone();
        let mut revoke = BTreeSet::new();
        match op {
            "user.save" => {
                validate_name(name, false)?;
                let profile: Profile = serde_json::from_value(args.clone()).map_err(
                    |_| "Provide a valid user, global administrator flag and environment roles.",
                )?;
                if profile.provider.is_some() {
                    return Err("External accounts are managed by the identity provider.".into());
                }
                let password = match args.get("password") {
                    None => "",
                    Some(value) => value.as_str().ok_or("Password must be text.")?,
                };
                if let Some(user) = next
                    .users
                    .iter_mut()
                    .find(|u| u.profile.name.eq_ignore_ascii_case(name))
                {
                    if user.profile.provider.is_some() {
                        return Err(
                            "External accounts are managed by the identity provider.".into()
                        );
                    }
                    if user.profile.name != name {
                        return Err(
                            "That username already exists with different capitalization.".into(),
                        );
                    }
                    next.elevations.remove(&user.id);
                    user.profile = profile;
                    if !password.is_empty() {
                        user.phc = Some(password_hash(password)?);
                        revoke.insert(name.to_owned());
                    }
                } else {
                    next.users.push(User {
                        id: Uuid::new_v4().to_string(),
                        profile,
                        phc: Some(password_hash(password)?),
                        last_checked: None,
                    });
                }
            }
            "user.remove" => {
                let index = next
                    .users
                    .iter()
                    .position(|u| u.profile.name == name)
                    .ok_or("User not found.")?;
                let removed = next.users.remove(index);
                next.factors.remove(&removed.id);
                next.elevations
                    .retain(|subject, grant| subject != &removed.id && grant.issuer != removed.id);
                for team in &mut next.teams {
                    team.members.retain(|n| n != name);
                }
                for group in &mut next.groups {
                    group.users.remove(name);
                }
                revoke.insert(name.to_owned());
            }
            "team.save" => {
                let mut team: Team = serde_json::from_value(args.clone())
                    .map_err(|_| "Provide a valid team, members and environment roles.")?;
                team.members.sort();
                team.members.dedup();
                let previous = next.teams.iter().find(|t| t.name == name);
                for user in next.users.iter().filter(|u| u.profile.provider.is_some()) {
                    let before = previous.is_some_and(|t| t.members.contains(&user.profile.name));
                    if before != team.members.contains(&user.profile.name) {
                        return Err(
                            "External team membership is managed by the identity provider.".into(),
                        );
                    }
                }
                if let Some(existing) = next
                    .teams
                    .iter_mut()
                    .find(|t| t.name.eq_ignore_ascii_case(name))
                {
                    if existing.name != name {
                        return Err(
                            "That team already exists with different capitalization.".into()
                        );
                    }
                    *existing = team;
                } else {
                    next.teams.push(team);
                }
            }
            "team.remove" => {
                let index = next
                    .teams
                    .iter()
                    .position(|t| t.name == name)
                    .ok_or("Team not found.")?;
                let removed = next.teams.remove(index);
                for user in &mut next.users {
                    if user.profile.provider.is_some()
                        && removed.members.contains(&user.profile.name)
                    {
                        user.last_checked = None;
                        revoke.insert(user.profile.name.clone());
                    }
                }
                for group in &mut next.groups {
                    group.teams.remove(name);
                }
            }
            "group.save" => {
                let mut group: EnvironmentGroup = serde_json::from_value(args.clone())
                    .map_err(|_| "Provide a group name, contexts, user roles and team roles.")?;
                group.contexts.sort();
                group.contexts.dedup();
                group.tags = group
                    .tags
                    .into_iter()
                    .map(|tag| tag.trim().to_owned())
                    .collect();
                group.tags.sort();
                group.tags.dedup();
                if let Some(existing) = next
                    .groups
                    .iter_mut()
                    .find(|g| g.name.eq_ignore_ascii_case(name))
                {
                    if existing.name != name || args["createOnly"] == true {
                        return Err("An environment group with this name already exists.".into());
                    }
                    *existing = group;
                } else {
                    next.groups.push(group);
                }
            }
            "group.remove" => {
                let index = next
                    .groups
                    .iter()
                    .position(|g| g.name == name)
                    .ok_or("Environment group not found.")?;
                next.groups.remove(index);
            }
            _ => return Err("Unknown access operation.".into()),
        }
        next.api_keys.retain(|key| !revoke.contains(&key.owner));
        if op == "user.remove" {
            next.restrictions.retain(|scope| scope.user != name);
        }
        if matches!(op, "user.remove" | "team.remove") {
            next.remove_registry_principal(name, op == "team.remove");
            next.remove_shared_principal(name, op == "team.remove");
        }
        self.commit(next)?;
        if !revoke.is_empty() {
            self.sessions.retain(|_, s| !revoke.contains(&s.name));
        }
        Ok(json!({}))
    }

    pub fn activity_since(&self, context: &str) -> i64 {
        self.directory
            .activity_since
            .get(context)
            .copied()
            .unwrap_or_default()
    }

    pub fn clear_activity(&mut self, context: &str) -> Result<Value, String> {
        if !valid_context(context) {
            return Err("Select a Docker environment.".into());
        }
        let mut next = self.directory.clone();
        let since = Timestamp::now().as_microsecond();
        next.activity_since.insert(context.to_owned(), since);
        self.commit(next)?;
        Ok(json!({"since": since}))
    }

    fn audit_event(
        user: &str,
        op: &str,
        context: &str,
        target: &str,
        success: bool,
        ip: &str,
    ) -> Value {
        let at = Timestamp::now();
        let clipped = |value: &str| value.chars().take(255).collect::<String>();
        json!({
            "time": at.as_second(), "atMicros": at.as_microsecond(), "user": clipped(user), "op": clipped(op),
            "context": clipped(context), "target": clipped(target), "success": success, "ip": clipped(ip)
        })
    }

    /// Check the exact history the administrator reviewed, including when a full
    /// log has rotated without changing its length. Save the receipt in the same
    /// atomic replacement as the removal, before changing the in-memory view.
    pub fn clear_audit(&mut self, user: &str, ip: &str, args: &Value) -> Result<Value, String> {
        let days = match args["days"].as_i64() {
            Some(0) if args["confirm"] == "CLEAR" => 0,
            Some(0) => return Err("Type CLEAR to remove all existing entries.".into()),
            Some(days @ (7 | 30 | 90)) => days,
            _ => return Err("Choose an audit log age.".into()),
        };
        let cutoff = Timestamp::now().as_second() - days * 86_400;
        let mut next = self.audit.clone();
        next.retain(|entry| days > 0 && entry["time"].as_i64().is_none_or(|t| t >= cutoff));
        let removed = self.audit.len() - next.len();
        if args["revision"] != self.audit_revision || args["expectedCount"] != removed {
            return Err("The audit log changed. Refresh and review the entry count again.".into());
        }
        if removed == 0 {
            return Err("No audit entries match this age.".into());
        }
        let scope = if days == 0 {
            "all existing entries".to_string()
        } else {
            format!("older than {days} days")
        };
        let target = format!("{removed} removed - {scope}");
        let event = Self::audit_event(user, "audit.clear", "", &target, true, ip);
        next.push_front(event);
        save_json(&self.dir, "audit.json", &next)?;
        self.audit = next;
        self.audit_revision = Uuid::new_v4().to_string();
        #[cfg(unix)]
        if let Some(syslog) = &mut self.syslog {
            syslog.forward(&self.audit[0]);
        }
        Ok(json!({"removed": removed}))
    }

    pub fn record(
        &mut self,
        user: &str,
        op: &str,
        context: &str,
        target: &str,
        success: bool,
        ip: &str,
    ) {
        let event = Self::audit_event(user, op, context, target, success, ip);
        #[cfg(unix)]
        if let Some(syslog) = &mut self.syslog {
            syslog.forward(&event);
        }
        self.audit.push_front(event);
        self.audit.truncate(AUDIT_LIMIT);
        self.audit_revision = Uuid::new_v4().to_string();
        if let Err(e) = save_json(&self.dir, "audit.json", &self.audit) {
            eprintln!("Could not persist the audit log: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PASSWORD: &str = "local test password";
    const HOST: &str = "127.0.0.1";

    #[test]
    fn ldap_reconciliation_never_authenticates_or_recreates_users() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = Access::open(dir.path()).unwrap();
        a.setup("owner", PASSWORD).unwrap();
        for team in ["Ops", "Dev"] {
            a.manage(
                "team.save",
                &json!({"name":team, "members":[], "grants":{}}),
            )
            .unwrap();
        }
        let ops = vec!["Ops".to_string()];
        let dev = vec!["Dev".to_string()];
        let provider = "ldap.staff";
        let first = a.sync_external(provider, "Lee", &ops).unwrap();
        let second = a.sync_external(provider, "Lee", &ops).unwrap();
        let poll = |a: &mut Access| a.ldap_batch(provider, Duration::ZERO, 1)[0].1;
        let started = poll(&mut a);
        assert!(!a.reconcile_ldap(provider, "Lee", &ops, started).unwrap());
        assert!(a.user(&first).is_some());
        let started = poll(&mut a);
        assert!(a.reconcile_ldap(provider, "Lee", &dev, started).unwrap());
        assert!(a.user(&first).is_none());
        assert!(a.user(&second).is_none());
        assert!(a.sessions.is_empty());
        assert!(a.external_matches(provider, "Lee", &dev));

        let stale = poll(&mut a);
        let fresh = a.sync_external(provider, "Lee", &ops).unwrap();
        assert!(!a.reconcile_ldap(provider, "Lee", &[], stale).unwrap());
        assert!(a.user(&fresh).is_some());
        let started = poll(&mut a);
        assert!(a.reconcile_ldap(provider, "Lee", &[], started).unwrap());
        assert!(a.sessions.is_empty());
        assert!(a.directory.memberships("Lee").is_empty());
        drop(a);

        let mut a = Access::open(dir.path()).unwrap();
        assert!(a.directory.memberships("Lee").is_empty());
        let started = poll(&mut a);
        a.manage("user.remove", &json!({"name":"Lee"})).unwrap();
        assert!(!a.reconcile_ldap(provider, "Lee", &ops, started).unwrap());
        assert_eq!(a.directory.users.len(), 1);
    }

    #[test]
    fn ldap_batches_are_fair_bounded_and_provider_specific() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = Access::open(dir.path()).unwrap();
        a.setup("owner", PASSWORD).unwrap();
        a.manage(
            "team.save",
            &json!({"name":"Ops", "members":[], "grants":{}}),
        )
        .unwrap();
        let provider = "ldap.staff";
        for (realm, user) in [
            (provider, "alex"),
            (provider, "kim"),
            (provider, "lee"),
            ("ldap.other", "sam"),
            ("proxy.staff", "may"),
        ] {
            a.sync_external(realm, user, &["Ops".into()]).unwrap();
        }
        let interval = Duration::from_secs(900);
        assert!(a.ldap_batch(provider, interval, 2).is_empty());
        drop(a);
        let mut a = Access::open(dir.path()).unwrap();
        assert!(a.ldap_batch("proxy.staff", interval, 2).is_empty());
        let first = a.ldap_batch(provider, interval, 2);
        assert_eq!(first.len(), 2);
        // Even when every lookup failed, the next batch prioritizes the
        // due user who hasn't been checked yet.
        let second = a.ldap_batch(provider, Duration::ZERO, 1);
        assert_eq!(second[0].0, "lee");
        assert!(a.ldap_batch(provider, interval, 2).is_empty());
    }

    #[test]
    fn legacy_directory_migrates_groups_and_never_resurrects_deleted_principals() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = Access::open(dir.path()).unwrap();
        a.setup("owner", PASSWORD).unwrap();
        drop(a);
        let mut legacy: Value = read_json(dir.path(), "access.json").unwrap().unwrap();
        legacy.as_object_mut().unwrap().remove("groups");
        save_json(dir.path(), "access.json", &legacy).unwrap();
        let mut a = Access::open(dir.path()).unwrap();
        assert_eq!(a.groups(), json!([]));
        let member =
            json!({"name":"alex","admin":false,"grants":{"local":"viewer"},"password":PASSWORD});
        let team = json!({"name":"Ops","members":["alex"],"grants":{"east":"operator"}});
        let mut group = json!({"name":"EU fleet","description":"App hosts","tags":["prod","prod"],
            "contexts":["west","east","east"],"users":{"alex":"viewer"},"teams":{"Ops":"admin"}});
        a.manage("user.save", &member).unwrap();
        a.manage("team.save", &team).unwrap();
        a.manage("group.save", &group).unwrap();
        drop(a);
        let mut a = Access::open(dir.path()).unwrap();
        let saved = a.manage("user.list", &json!({})).unwrap();
        assert_eq!(saved["groups"], a.groups());
        assert_eq!(saved["groups"][0]["tags"], json!(["prod"]));
        assert_eq!(saved["groups"][0]["contexts"], json!(["east", "west"]));
        let token = a.login("alex", PASSWORD, HOST).unwrap();
        assert_eq!(
            a.user(&token).unwrap()["grants"],
            json!({"local":"viewer","east":"admin","west":"admin"})
        );
        group["teams"]["Ops"] = json!("viewer");
        a.manage("group.save", &group).unwrap();
        assert_eq!(a.user(&token).unwrap()["grants"]["east"], "operator");
        group["contexts"] = json!(["west", "north"]);
        a.manage("group.save", &group).unwrap();
        assert_eq!(a.user(&token).unwrap()["grants"]["north"], "viewer");
        a.manage("team.remove", &team).unwrap();
        assert_eq!(a.groups()[0]["teams"], json!({}));
        assert_eq!(a.user(&token).unwrap()["grants"]["east"], Value::Null);
        a.manage("user.remove", &member).unwrap();
        assert_eq!(a.groups()[0]["users"], json!({}));
        assert!(a.manage("group.save", &group).is_err());
        a.manage("group.remove", &group).unwrap();
        assert_eq!(a.groups(), json!([]));
    }

    #[test]
    fn invalid_groups_leave_the_previous_configuration_intact() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = Access::open(dir.path()).unwrap();
        a.setup("owner", PASSWORD).unwrap();
        let group = json!({"name":"main","contexts":["east"],"users":{},"teams":{}});
        a.manage("group.save", &group).unwrap();
        let current = a.groups();
        for (field, value) in [
            ("name", json!("MAIN")),
            ("contexts", json!(["../east"])),
            ("tags", json!(["bad,tag"])),
            ("users", json!({"unknown":"viewer"})),
            ("teams", json!({"unknown":"admin"})),
            ("users", json!({"owner":"invalid"})),
            ("createOnly", json!(true)),
        ] {
            let mut bad = group.clone();
            bad[field] = value;
            assert!(a.manage("group.save", &bad).is_err());
            assert_eq!(a.groups(), current);
        }
    }

    #[test]
    fn external_identities_are_scoped_to_their_provider_and_mapped_teams() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = Access::open(dir.path()).unwrap();
        a.setup("owner", PASSWORD).unwrap();
        let ops = vec!["Ops".into()];
        let dev = vec!["Dev".into()];
        for name in ["Ops", "Dev"] {
            a.manage("team.save", &json!({"name":name,"members":[],"grants":{}}))
                .unwrap();
        }
        a.manage("group.save",&json!({"name":"all","contexts":["east"],"users":{},"teams":{"Ops":"operator","Dev":"viewer"}})).unwrap();
        assert!(a.sync_external("proxy.corp", "OWNER", &ops).is_err());
        assert!(a.sync_external("other.corp", "Alex", &ops).is_err());
        assert!(a.sync_external("ldap.corp", "Alex", &[]).is_err());
        assert!(
            a.sync_external("ldap.corp", "Alex", &["Unknown".into()])
                .is_err()
        );
        let token = a.sync_external("proxy.corp", "Alex", &ops).unwrap();
        assert!(token.starts_with("sso_"));
        let profile = a.user(&token).unwrap();
        assert_eq!(
            profile,
            json!({"name":"Alex","admin":false,"grants":{"east":"operator"},"provider":"proxy.corp"})
        );
        assert!(a.external_matches("proxy.corp", "Alex", &ops));
        assert!(!a.external_matches("proxy.corp", "alex", &ops));
        assert!(!a.external_matches("ldap.corp", "Alex", &ops));
        assert!(!a.external_matches("proxy.corp", "Alex", &dev));
        assert!(a.sync_external("proxy.corp", "alex", &ops).is_err());
        assert!(a.sync_external("ldap.corp", "Alex", &ops).is_err());
        assert!(a.issue_session("Alex", true).is_err());
        assert!(a.login("Alex", PASSWORD, HOST).is_err());
        assert!(
            a.manage(
                "user.save",
                &json!({"name":"Alex","admin":true,"password":PASSWORD,"grants":{}})
            )
            .is_err()
        );
        assert!(
            a.manage(
                "team.save",
                &json!({"name":"Dev","members":["Alex"],"grants":{}})
            )
            .is_err()
        );
        assert!(
            a.manage(
                "group.save",
                &json!({"name":"all","contexts":["east"],"users":{"Alex":"admin"},"teams":{}})
            )
            .is_err()
        );
        let next = a.sync_external("proxy.corp", "Alex", &dev).unwrap();
        assert!(a.user(&token).is_none());
        assert_eq!(a.user(&next).unwrap()["grants"]["east"], "viewer");
        assert!(a.sync_external("proxy.corp", "Alex", &[]).is_err());
        assert!(a.user(&next).is_none());
        assert!(!a.external_matches("proxy.corp", "Alex", &dev));
        let ldap = a.sync_external("ldap.corp", "Lee", &ops).unwrap();
        assert!(!ldap.starts_with("sso_"));
        a.manage("team.remove", &json!({"name":"Ops"})).unwrap();
        assert!(a.user(&ldap).is_none());
        drop(a);
        let stored: Value = read_json(dir.path(), "access.json").unwrap().unwrap();
        assert!(stored["users"][1].get("phc").is_none());
        let mut a = Access::open(dir.path()).unwrap();
        assert!(a.sync_external("proxy.corp", "Lee", &dev).is_err());
        assert!(a.sync_external("ldap.corp", "Lee", &dev).is_ok());
    }

    #[test]
    fn setup_is_exclusive_and_never_resets_a_broken_directory() {
        let dir = tempfile::tempdir().unwrap();
        let mut access = Access::open(dir.path()).unwrap();
        assert!(Access::open(dir.path()).is_err());
        assert!(access.setup_required());
        assert!(access.setup("/bad", PASSWORD).is_err());
        assert!(access.setup("owner", "too short").is_err());
        access.setup("owner", PASSWORD).unwrap();
        assert!(!access.setup_required());
        assert!(access.setup("other", PASSWORD).is_err());
        let path = dir.path().join("access.json");
        let data = fs::read_to_string(&path).unwrap();
        assert!(data.contains("$argon2id$"));
        assert!(!data.contains(PASSWORD));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
        }
        drop(access);
        fs::write(&path, "corrupt").unwrap();
        assert!(Access::open(dir.path()).is_err());
        fs::write(path, r#"{"users":[],"teams":[]}"#).unwrap();
        assert!(Access::open(dir.path()).is_err());
    }

    #[test]
    fn admin_guard_and_password_reset_revoke_sessions() {
        let dir = tempfile::tempdir().unwrap();
        let mut access = Access::open(dir.path()).unwrap();
        access.setup("Owner", PASSWORD).unwrap();
        let token = access.login("owner", PASSWORD, HOST).unwrap();
        let mut owner = json!({"name":"Owner", "admin":false, "grants":{}});
        assert!(access.manage("user.remove", &owner).is_err());
        assert!(access.manage("user.save", &owner).is_err());
        assert_eq!(access.user(&token).unwrap()["admin"], true);
        owner["admin"] = json!(true);
        owner["password"] = json!("new local password");
        access.manage("user.save", &owner).unwrap();
        assert!(access.user(&token).is_none());
        drop(access);
        let mut access = Access::open(dir.path()).unwrap();
        assert!(access.login("Owner", PASSWORD, HOST).is_err());
        let token = access.login("Owner", "new local password", HOST).unwrap();
        assert_eq!(access.user(&token).unwrap()["name"], "Owner");
        access.logout(&token);
        assert!(access.user(&token).is_none());
    }

    #[test]
    fn roles_are_recomputed_for_live_sessions_and_dropped_on_user_removal() {
        let dir = tempfile::tempdir().unwrap();
        let mut access = Access::open(dir.path()).unwrap();
        access.setup("owner", PASSWORD).unwrap();
        let member = json!({"name":"lee","password":PASSWORD,"admin":false,
            "grants":{"local":"viewer","production":"operator"}});
        access.manage("user.save", &member).unwrap();
        let token = access.login("lee", PASSWORD, HOST).unwrap();
        let mut team = json!({"name":"Dev Ops","members":["lee","lee"],
            "grants":{"local":"admin","production":"viewer","staging":"operator"}});
        access.manage("team.save", &team).unwrap();
        let expected = json!({"name":"lee","admin":false,
            "grants":{"local":"admin","production":"operator","staging":"operator"}});
        assert_eq!(access.user(&token).unwrap(), expected);
        let list = access.manage("user.list", &json!({})).unwrap();
        assert_eq!(list["users"][1]["grants"], member["grants"]);
        assert_eq!(list["teams"][0]["members"], json!(["lee"]));
        assert!(!list.to_string().contains(PASSWORD));
        assert!(!list.to_string().contains("$argon2"));
        team["grants"]["local"] = json!("unknown");
        assert!(access.manage("team.save", &team).is_err());
        team["grants"]["local"] = json!("operator");
        team["members"] = json!(["missing"]);
        assert!(access.manage("team.save", &team).is_err());
        assert_eq!(access.user(&token).unwrap(), expected);
        access.manage("team.remove", &team).unwrap();
        assert_eq!(access.user(&token).unwrap()["grants"], member["grants"]);
        team["members"] = json!(["lee"]);
        access.manage("team.save", &team).unwrap();
        access.manage("user.remove", &member).unwrap();
        assert!(access.user(&token).is_none());
        assert_eq!(
            access.manage("user.list", &json!({})).unwrap()["teams"][0]["members"],
            json!([])
        );
    }

    #[test]
    fn failed_logins_are_throttled_and_sessions_expire() {
        let dir = tempfile::tempdir().unwrap();
        let mut access = Access::open(dir.path()).unwrap();
        access.setup("owner", PASSWORD).unwrap();
        assert_eq!(
            access.login("unknown", PASSWORD, HOST).unwrap_err(),
            AUTH_ERROR
        );
        for _ in 0..5 {
            assert_eq!(
                access.login("OWNER", "wrong", HOST).unwrap_err(),
                AUTH_ERROR
            );
        }
        assert!(
            access
                .login("owner", PASSWORD, "::1")
                .unwrap_err()
                .contains("Too many")
        );
        for failure in &mut access.failures {
            failure.time -= LOGIN_WINDOW;
        }
        let token = access.login("owner", PASSWORD, HOST).unwrap();
        access.sessions.get_mut(&token).unwrap().issued -= SESSION_TTL;
        assert!(access.user(&token).is_none());
    }

    #[test]
    fn audit_survives_restart_in_reverse_order() {
        let dir = tempfile::tempdir().unwrap();
        let mut access = Access::open(dir.path()).unwrap();
        access.record("owner", "login", "", "", true, HOST);
        access.record("guest", "container.stop", "local", "web", false, HOST);
        drop(access);
        let mut access = Access::open(dir.path()).unwrap();
        let audit = access.manage("audit.list", &json!({})).unwrap();
        let events = &audit["events"];
        assert_eq!(events[0]["op"], "container.stop");
        assert_eq!(events[0]["success"], false);
        assert_eq!(events[0]["target"], "web");
        assert_eq!(events[1]["user"], "owner");
        assert!(events[1]["time"].is_i64());
    }

    #[test]
    fn audit_cleanup_removes_only_reviewed_old_entries_and_survives_restart() {
        for days in [7, 30, 90] {
            let dir = tempfile::tempdir().unwrap();
            let mut access = Access::open(dir.path()).unwrap();
            let cutoff = Timestamp::now().as_second() - days * 86_400;
            let recent = json!({"time":cutoff+60, "context":"east", "op":"container.start"});
            let old = json!({"time":cutoff-60, "context":"west", "op":"container.stop"});
            access.audit.extend([recent.clone(), old]);
            let args = json!({"days":days,"expectedCount":1,"revision":access.audit_revision});
            let stale = json!({"expectedCount":2,"days":days,"revision":access.audit_revision});
            assert!(access.clear_audit("owner", HOST, &stale).is_err());
            assert_eq!(access.audit.len(), 2);
            assert_eq!(
                access.clear_audit("owner", HOST, &args).unwrap()["removed"],
                1
            );
            drop(access);
            let mut access = Access::open(dir.path()).unwrap();
            assert_eq!(access.audit.len(), 2);
            assert_eq!(access.audit[0]["op"], "audit.clear");
            assert_eq!(access.audit[1], recent);
            assert!(access.clear_audit("owner", HOST, &args).is_err());
        }
    }

    #[test]
    fn audit_cleanup_rejects_rotated_history_and_failed_writes() {
        let dir = tempfile::tempdir().unwrap();
        let mut access = Access::open(dir.path()).unwrap();
        access.audit.resize(AUDIT_LIMIT, json!({"time":0}));
        let mut args = json!({
            "days":0, "expectedCount":AUDIT_LIMIT, "revision":access.audit_revision, "confirm":"CLEAR"
        });
        access.record("owner", "container.start", "east", "web", true, HOST);
        assert!(access.clear_audit("owner", HOST, &args).is_err());
        let before = access.audit.clone();
        args["revision"] = json!(access.audit_revision);
        access.dir = dir.path().join("missing");
        assert!(access.clear_audit("owner", HOST, &args).is_err());
        assert_eq!(access.audit, before);
        drop(access);
        assert_eq!(Access::open(dir.path()).unwrap().audit, before);
    }

    #[cfg(unix)]
    #[test]
    fn syslog_recovers_after_receiver_appears_and_preserves_local_events() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("receiver.sock");
        let mut access = Access::open(dir.path()).unwrap();
        assert!(access.syslog.is_none());
        access.syslog = Some(Syslog::new(path.clone()).unwrap());

        access.record("owner", "auth.login", "", "", true, HOST);
        let warning = access.syslog.as_ref().unwrap().last_warning.unwrap();
        access.record("owner", "container.start", "local", "app", true, HOST);
        assert_eq!(access.syslog.as_ref().unwrap().last_warning, Some(warning));

        let receiver = match UnixDatagram::bind(path) {
            Ok(receiver) => receiver,
            Err(error) if error.kind() == std::io::ErrorKind::PermissionDenied => {
                // Some restricted builds disallow even temporary socket listeners.
                // In that case verify the unavailable-socket persistence path.
                eprintln!("Cannot bind a temporary receiver. Testing offline delivery only.");
                drop(access);
                assert_eq!(Access::open(dir.path()).unwrap().audit.len(), 2);
                return;
            }
            Err(error) => panic!("Failed to create a test receiver: {error}"),
        };
        receiver.set_nonblocking(true).unwrap();
        access.record(
            "owner",
            "image.pull",
            "local",
            "registry:5000/api:v1",
            false,
            HOST,
        );
        let mut bytes = [0; 1024];
        let len = receiver.recv(&mut bytes).unwrap();
        let line = std::str::from_utf8(&bytes[..len]).unwrap();
        assert!(line.starts_with("<132>"));
        assert!(line.contains(" zentauri["));
        let json = line.split_once("]: ").unwrap().1;
        // The local activity cursor does not change the seven-field syslog contract.
        let mut public = access.audit[0].clone();
        assert!(public.as_object_mut().unwrap().remove("atMicros").is_some());
        assert_eq!(serde_json::from_str::<Value>(json).unwrap(), public);
        assert_eq!(
            receiver.recv(&mut bytes).unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        drop(access);
        assert_eq!(Access::open(dir.path()).unwrap().audit.len(), 3);
    }

    #[cfg(unix)]
    #[test]
    fn syslog_uses_a_bounded_allowlist_and_single_line_json() {
        let mut event = json!({
            "time": 1, "success": true, "user": "owner", "op": "registry.login",
            "context": "staging\nforged", "ip": "::1", "target": "user:secret@example.com",
            "args": {"password": PASSWORD}, "token": "private-token"
        });
        let line = Syslog::message(&event);
        assert!(line.starts_with("<134>"));
        for value in ["secret", "forged", "\n", PASSWORD, "private-token"] {
            assert!(!line.contains(value));
        }
        let payload: Value = serde_json::from_str(line.split_once("]: ").unwrap().1).unwrap();
        assert_eq!(payload["target"], "[redacted]");
        assert_eq!(payload["context"], "[redacted]");
        assert_eq!(payload.as_object().unwrap().len(), 7);
        for (field, n) in [
            ("user", 64),
            ("ip", 64),
            ("op", 64),
            ("context", 255),
            ("target", 255),
        ] {
            event[field] = json!("x".repeat(n));
        }
        assert!(Syslog::message(&event).len() < 1024);
    }
}
