//! Additional allowlists on existing image operations. Credentials remain with
//! Docker. Neither saving nor enforcing a rule reads the Docker credential store.
use super::*;
use crate::{App, Request, engine, field, policy};

const INVALID: &str = "Use a registry hostname with an optional port.";
const LIMIT: usize = 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Rule {
    context: String,
    host: String,
    users: BTreeSet<String>,
    teams: BTreeSet<String>,
    version: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    #[serde(rename = "name")]
    _name: String,
    context: String,
    restricted: bool,
    users: BTreeSet<String>,
    teams: BTreeSet<String>,
    version: String,
}

// Normalize only for this additional restriction. Never widen the server's
// ZENTAURI_REGISTRIES image policy, which runs independently before Docker.
fn registry_key(value: &str) -> Option<String> {
    if value == "https://index.docker.io/v1/" {
        return Some("docker.io".into());
    }
    if value.len() > 259 || !engine::valid_registry(value) {
        return None;
    }
    let (host, suffix) = if value.starts_with('[') {
        let (ip, rest) = value.strip_prefix('[')?.split_once(']')?;
        (
            format!("[{}]", ip.parse::<std::net::Ipv6Addr>().ok()?),
            rest,
        )
    } else {
        let (host, rest) = value.split_at(value.find(':').unwrap_or(value.len()));
        (host.to_ascii_lowercase(), rest)
    };
    if !suffix.is_empty() {
        let port = suffix.strip_prefix(':')?.parse::<u16>().ok()?;
        if port == 0 {
            return None;
        }
        if port != 443 {
            return Some(format!("{host}:{port}"));
        }
    }
    match host.as_str() {
        "index.docker.io" | "registry-1.docker.io" | "registry.hub.docker.com" => {
            Some("docker.io".into())
        }
        _ => Some(host),
    }
}

impl Directory {
    pub(super) fn validate_registry_rules(
        &self,
        users: &BTreeSet<&String>,
        teams: &BTreeSet<&String>,
    ) -> Result<(), String> {
        if self.registry_rules.len() > LIMIT {
            return Err("Too many registry permission rules.".into());
        }
        let mut keys = BTreeSet::new();
        for r in &self.registry_rules {
            if !valid_context(&r.context)
                || registry_key(&r.host).as_ref() != Some(&r.host)
                || Uuid::parse_str(&r.version).is_err()
                || !keys.insert((&r.context, &r.host))
                || r.users.len() + r.teams.len() > LIMIT
                || !r.users.iter().all(|n| users.contains(n))
                || !r.teams.iter().all(|n| teams.contains(n))
            {
                return Err("Invalid registry permissions. Select existing users or teams and refresh the registry.".into());
            }
        }
        Ok(())
    }

    pub(super) fn remove_registry_principal(&mut self, name: &str, team: bool) {
        for rule in &mut self.registry_rules {
            let entries = if team {
                &mut rule.teams
            } else {
                &mut rule.users
            };
            if entries.remove(name) {
                // Keep a now-empty rule restrictive across account recreation.
                rule.version = Uuid::new_v4().to_string();
            }
        }
    }

    pub(super) fn permits_registry(&self, user: &str, context: &str, image: &str) -> bool {
        let rules = || self.registry_rules.iter().filter(|r| r.context == context);
        if rules().next().is_none() {
            return true;
        }
        // Docker may also resolve a bare hex prefix as a local image ID. It
        // cannot prove which registry the image came from. Require a name.
        if (4..=64).contains(&image.len()) && image.bytes().all(|b| b.is_ascii_hexdigit()) {
            return false;
        }
        let Some(host) = policy::image_registry(image)
            .ok()
            .and_then(|host| registry_key(&host))
        else {
            return false;
        };
        let Some(rule) = rules().find(|r| r.host == host) else {
            return true;
        };
        rule.users.contains(user)
            || self
                .memberships(user)
                .iter()
                .any(|name| rule.teams.contains(*name))
    }
}

impl App {
    // Always invoked after the standard role and exact container scope checks.
    pub(crate) async fn registry_permitted(&self, user: &Value, request: &Request) -> bool {
        if user["admin"] == true {
            return true;
        }
        let image = match request.op.as_str() {
            "image.pull" => field(&request.args, "name"),
            "container.create" => field(&request.args, "image"),
            _ => return true,
        };
        let (user, context, image) = (
            field(user, "name").to_owned(),
            request.context.clone(),
            image.to_owned(),
        );
        self.access(move |a| a.directory.permits_registry(&user, &context, &image))
            .await
    }
}

impl Access {
    pub(crate) fn registry_action(
        &mut self,
        context: &str,
        op: &str,
        args: &Value,
    ) -> Result<Value, String> {
        if !valid_context(context) {
            return Err("Select a Docker environment.".into());
        }
        let host = registry_key(field(args, "name")).ok_or(INVALID)?;
        let matches = |r: &Rule| r.context == context && r.host == host;
        match op {
            "registry.permissions" => (),
            "registry.savePermissions" => {
                let change: Change = serde_json::from_value(args.clone()).map_err(
                    |_| "Supply a registry, version, restriction and selected users and teams.",
                )?;
                let prior = self.directory.registry_rules.iter().find(|r| matches(r));
                if change.version != prior.map_or("", |r| r.version.as_str())
                    || change.context != context
                {
                    return Err(
                        "Registry permissions have changed. Refresh and review before saving."
                            .into(),
                    );
                }
                let mut next = self.directory.clone();
                next.registry_rules.retain(|r| !matches(r));
                if change.restricted {
                    next.registry_rules.push(Rule {
                        context: context.into(),
                        host: host.clone(),
                        users: change.users,
                        teams: change.teams,
                        version: Uuid::new_v4().to_string(),
                    });
                } else if !change.users.is_empty() || !change.teams.is_empty() {
                    return Err("Clear the selection to restore standard role access.".into());
                }
                self.commit(next)?;
            }
            _ => return Err("Unknown registry permission operation.".into()),
        }
        let rule = self.directory.registry_rules.iter().find(|r| matches(r));
        let users: Vec<_> = self
            .directory
            .users
            .iter()
            .filter(|u| !u.profile.admin || rule.is_some_and(|r| r.users.contains(&u.profile.name)))
            .map(|u| &u.profile.name)
            .collect();
        let teams: Vec<_> = self.directory.teams.iter().map(|t| &t.name).collect();
        Ok(json!({
            "name":host, "context":context, "restricted":rule.is_some(),
            "version": rule.map_or("",|r|r.version.as_str()),
            "users":rule.map(|r|&r.users).cloned().unwrap_or_default(),
            "teams":rule.map(|r|&r.teams).cloned().unwrap_or_default(),
            "availableUsers":users, "availableTeams":teams
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SAVE: &str = "registry.savePermissions";
    const READ: &str = "registry.permissions";

    #[test]
    fn registry_aliases_are_conservative_and_context_scoped() {
        let mut d = Directory::default();
        assert!(d.permits_registry("lee", "east", "sha256:local"));
        d.registry_rules.push(Rule {
            context: "east".into(),
            host: "docker.io".into(),
            users: BTreeSet::new(),
            teams: BTreeSet::new(),
            version: Uuid::new_v4().to_string(),
        });
        for value in [
            "alpine",
            "library/alpine:latest",
            "index.docker.io/alpine",
            "DOCKER.IO:443/nginx",
            "registry-1.docker.io/a",
            "registry.hub.docker.com/a",
            "sha256:abcd",
            "abc12345",
            "bad host/a",
            "/invalid",
            "team/a@sha256:123",
        ] {
            assert!(!d.permits_registry("lee", "east", value), "{value}");
            assert!(d.permits_registry("lee", "west", value));
        }
        let pinned = format!("team/a@sha256:{}", "a".repeat(64));
        assert!(!d.permits_registry("lee", "east", &pinned));
        assert!(d.permits_registry("lee", "east", "ghcr.io/a/b:1"));
        assert!(d.permits_registry("lee", "east", "localhost:8080/a/b"));
        assert_eq!(
            registry_key("[0:0:0:0:0:0:0:1]:05000"),
            Some("[::1]:5000".into())
        );
        assert_eq!(
            registry_key("https://index.docker.io/v1/"),
            Some("docker.io".into())
        );
        for invalid in [
            "--debug",
            "foo:0",
            "foo:99999",
            "org/path",
            "https://ghcr.io",
        ] {
            assert_eq!(registry_key(invalid), None);
        }
    }

    #[test]
    fn deny_by_default_persists_after_deleting_and_recreating_principals() {
        let tmp = tempfile::tempdir().unwrap();
        let mut access = Access::open(tmp.path()).unwrap();
        let pass = "Temporary-user-942!";
        access.setup("owner", pass).unwrap();
        let member = json!({"name":"Ari","admin":false,"grants":{"lab":"viewer"},"password":pass});
        let team = json!({"name":"Ops","members":["Ari"],"grants":{}});
        access.manage("user.save", &member).unwrap();
        access.manage("team.save", &team).unwrap();
        let mut change = json!({"name":"GHCR.IO", "restricted":true,"users":[],"teams":["Ops"],"version":"", "context":"lab"});
        assert!(access.registry_action("elsewhere", SAVE, &change).is_err());
        let reply = access.registry_action("lab", SAVE, &change).unwrap();
        assert_eq!(reply["name"], "ghcr.io");
        assert!(access.registry_action("lab", SAVE, &change).is_err());
        change["version"] = reply["version"].clone();
        drop(access);
        let mut a = Access::open(tmp.path()).unwrap();
        let test = |a: &Access| {
            a.directory
                .permits_registry("Ari", "lab", "ghcr.io:443/acme/product:stable")
        };
        assert!(test(&a));
        assert_eq!(a.session_profile("Ari").unwrap()["grants"]["lab"], "viewer");
        a.manage("team.save", &json!({"name":"Ops","members":[],"grants":{}}))
            .unwrap();
        assert!(!test(&a));
        change["users"] = json!(["unknown"]);
        assert!(a.registry_action("lab", SAVE, &change).is_err());
        assert!(!test(&a));
        change["users"] = json!(["Ari"]);
        a.registry_action("lab", SAVE, &change).unwrap();
        assert!(test(&a));
        a.manage("team.remove", &team).unwrap();
        a.manage("user.remove", &member).unwrap();
        a.manage("user.save", &member).unwrap();
        a.manage("team.save", &team).unwrap();
        assert!(!test(&a));
        let rule = a
            .registry_action("lab", READ, &json!({"name":"ghcr.io"}))
            .unwrap();
        assert_eq!(rule["restricted"], true);
        assert_eq!(rule["users"], json!([]));
        assert_eq!(rule["teams"], json!([]));
        let clear = json!({"name":"ghcr.io","context":"lab","version":rule["version"],"users":[],"teams":[],"restricted":false});
        a.registry_action("lab", SAVE, &clear).unwrap();
        assert!(test(&a));
    }
}
