//! Per-account Docker visibility and expiring personal API credentials.
use super::*;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct ApiKey {
    id: String,
    pub(super) owner: String,
    label: String,
    hash: String,
    expires: i64,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Restriction {
    pub(super) user: String,
    pub(super) context: String,
    ids: BTreeSet<String>,
}

impl Access {
    fn with_limits(&self, username: &str) -> Option<Value> {
        let mut profile = self.directory.effective(username)?;
        let mut limits = BTreeMap::new();
        if !profile.admin {
            for scope in self
                .directory
                .restrictions
                .iter()
                .filter(|s| s.user == username)
            {
                if let Some(role) = profile.grants.get_mut(&scope.context) {
                    *role = (*role).min(Role::Operator);
                    limits.insert(&scope.context, &scope.ids);
                }
            }
        }
        let mut user = json!(profile);
        if !limits.is_empty() {
            user["limits"] = json!(limits)
        }
        self.directory.apply_shares(&mut user, username);
        Some(user)
    }
    pub(super) fn session_profile(&self, username: &str) -> Option<Value> {
        let mut user=self.with_limits(username)?;
        self.apply_elevation(username,&mut user);
        Some(user)
    }
    pub(crate) fn bearer(&self, secret: &str) -> Option<Value> {
        if !secret.starts_with("zt_") || secret.len() != 67 {
            return None;
        }
        let hash = format!("{:x}", Sha256::digest(secret));
        let now = Timestamp::now().as_second();
        let key =
            self.directory.api_keys.iter().find(|k| {
                k.expires > now && bool::from(k.hash.as_bytes().ct_eq(hash.as_bytes()))
            })?;
        self.with_limits(&key.owner)
    }
    pub(crate) fn key_action(
        &mut self,
        username: &str,
        op: &str,
        args: &Value,
    ) -> Result<Value, String> {
        let now = Timestamp::now().as_second();
        let mut next = self.directory.clone();
        next.api_keys.retain(|k| k.expires > now);
        if !next
            .users
            .iter()
            .any(|u| u.profile.name == username && u.profile.provider.is_none())
        {
            return Err("Personal tokens require a local account.".into());
        }
        match op {
            "token.list" => Ok(json!(
                next.api_keys
                    .iter()
                    .filter(|k| k.owner == username)
                    .map(|k| json!({"id":k.id,"label":k.label,"expires":k.expires}))
                    .collect::<Vec<_>>()
            )),
            "token.issue" => {
                let label = args["name"].as_str().unwrap_or("").trim();
                if label.is_empty() || label.len() > 72 || label.chars().any(char::is_control) {
                    return Err("Use a token label of 1–72 characters.".into());
                }
                let days = args["days"]
                    .as_i64()
                    .filter(|n| (1..=90).contains(n))
                    .ok_or("Choose a lifetime of 1–90 days.")?;
                if next.api_keys.iter().filter(|k| k.owner == username).count() >= 10 {
                    return Err("Revoke an existing token first.".into());
                }
                let secret = format!("zt_{}", Alphanumeric.sample_string(&mut OsRng, 64));
                next.api_keys.push(ApiKey {
                    id: Uuid::new_v4().to_string(),
                    owner: username.into(),
                    label: label.into(),
                    hash: format!("{:x}", Sha256::digest(&secret)),
                    expires: now + days * 86400,
                });
                self.commit(next)?;
                Ok(json!({"token":secret}))
            }
            "token.revoke" => {
                let index = next
                    .api_keys
                    .iter()
                    .position(|k| k.owner == username && args["id"] == k.id)
                    .ok_or("Token not found.")?;
                next.api_keys.remove(index);
                self.commit(next)?;
                Ok(json!({}))
            }
            _ => Err("Unknown token action.".into()),
        }
    }

    pub(crate) fn scope_action(
        &mut self,
        context: &str,
        op: &str,
        args: &Value,
    ) -> Result<Value, String> {
        if !valid_context(context) {
            return Err("Choose an environment.".into());
        }
        let mut next = self.directory.clone();
        if op == "scope.list" {
            return Ok(json!(
                next.users
                    .iter()
                    .filter_map(|u| {
                        let p = next.effective(&u.profile.name)?;
                        if p.admin || !p.grants.contains_key(context) {
                            return None;
                        }
                        let ids = next
                            .restrictions
                            .iter()
                            .find(|r| r.user == p.name && r.context == context)
                            .map(|r| &r.ids);
                        Some(json!({"name":p.name,"ids":ids}))
                    })
                    .collect::<Vec<_>>()
            ));
        }
        let name = args["name"].as_str().ok_or("Select a user.")?;
        let p = next.effective(name).ok_or("User not found.")?;
        if p.admin || !p.grants.contains_key(context) {
            return Err("Select a non-admin with environment access.".into());
        }
        next.restrictions
            .retain(|r| r.user != name || r.context != context);
        if op == "scope.save" {
            let ids: BTreeSet<String> = serde_json::from_value(args["ids"].clone())
                .map_err(|_| "Select a list of container IDs.")?;
            if ids.len() > 2000 || ids.iter().any(|s| !crate::engine::full_id(s)) {
                return Err("Use at most 2,000 full container IDs.".into());
            }
            next.restrictions.push(Restriction {
                user: name.to_owned(),
                context: context.into(),
                ids,
            });
        } else if op != "scope.clear" {
            return Err("Unsupported scope operation.".into());
        }
        self.commit(next)?;
        Ok(json!({}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn helpdesk_and_restricted_tokens_match_the_effective_directory() {
        let t = tempfile::tempdir().unwrap();
        let mut a = Access::open(t.path()).unwrap();
        let pass = "Temporary-user-942!";
        a.setup("owner", pass).unwrap();
        for name in ["help", "limited"] {
            a.manage(
                "user.save",
                &json!({"name":name,"admin":false,"grants":{"local":"viewer"},"password":pass}),
            )
            .unwrap();
        }
        a.manage(
            "team.save",
            &json!({"name":"Support","members":["help","limited"],"grants":{"local":"helpdesk"}}),
        )
        .unwrap();
        a.manage(
            "group.save",
            &json!({"name":"East","contexts":["local"],"teams":{},"users":{"limited":"admin"}}),
        )
        .unwrap();
        let old = "a".repeat(64);
        let new = "b".repeat(64);
        let req = |id: &str| crate::Request {
            op: "container.logs".into(),
            context: "local".into(),
            args: json!({"id":id}),
        };
        let secret = a
            .key_action("limited", "token.issue", &json!({"name":"test","days":1}))
            .unwrap()["token"]
            .as_str()
            .unwrap()
            .to_owned();
        a.scope_action(
            "local",
            "scope.save",
            &json!({"name":"limited","ids":[old]}),
        )
        .unwrap();
        let directory = a.manage("user.list", &Value::Null).unwrap();
        let limited = a.bearer(&secret).unwrap();
        assert_eq!(limited["grants"]["local"], "operator");
        let entries = directory["effective"].as_array().unwrap();
        let row = entries.iter().find(|r| r["name"] == "limited").unwrap();
        assert_eq!(row["grants"], limited["grants"]);
        assert_eq!(row["limits"], limited["limits"]);
        let help = a.session_profile("help").unwrap();
        assert_eq!(help["grants"]["local"], "helpdesk");
        for op in ["container.logs", "container.inspect", "container.stats"] {
            assert!(crate::allowed(
                &help,
                &crate::Request {
                    op: op.into(),
                    ..req(&new)
                },
                false
            ));
        }
        for op in [
            "container.start",
            "container.remove",
            "workload.edit",
            "container.console",
            "container.attach",
        ] {
            assert!(!crate::allowed(
                &help,
                &crate::Request {
                    op: op.into(),
                    ..req(&new)
                },
                false
            ));
        }
        assert!(crate::allowed(&limited, &req(&old), false));
        assert!(!crate::allowed(&limited, &req(&new), false));
        a.scope_action(
            "local",
            "scope.save",
            &json!({"name":"limited","ids":[new]}),
        )
        .unwrap();
        let changed = a.bearer(&secret).unwrap();
        assert!(!crate::allowed(&changed, &req(&old), false));
        assert!(crate::allowed(&changed, &req(&new), false));
    }

    #[test]
    fn tokens_and_scopes_follow_accounts() {
        let t = tempfile::tempdir().unwrap();
        let mut a = Access::open(t.path()).unwrap();
        let pass = "Temporary-user-942!";
        a.setup("owner", pass).unwrap();
        let user =
            json!({"name":"alex","admin":false,"grants":{"default":"admin"},"password":pass});
        a.manage("user.save", &user).unwrap();
        let secret = a
            .key_action("alex", "token.issue", &json!({"name":"CI","days":1}))
            .unwrap()["token"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(a.bearer(&secret).unwrap()["grants"]["default"], "admin");
        assert!(
            !fs::read_to_string(t.path().join("access.json"))
                .unwrap()
                .contains(&secret)
        );
        a.scope_action(
            "default",
            "scope.save",
            &json!({"name":"alex","ids":["a".repeat(64)]}),
        )
        .unwrap();
        assert_eq!(a.bearer(&secret).unwrap()["grants"]["default"], "operator");
        drop(a);
        let mut a = Access::open(t.path()).unwrap();
        assert_eq!(
            a.bearer(&secret).unwrap()["limits"]["default"][0],
            "a".repeat(64)
        );
        a.manage("user.save", &user).unwrap();
        assert!(a.bearer(&secret).is_none());
    }
}
