//! Passkeys are scoped to one origin and to the account's current password generation.
use super::*;
use crate::field;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use sha2::{Digest, Sha256};
use std::process::{Command, Stdio};
const BAD: &str = "Authentication failed. Try again on the original HTTPS hostname.";
const KEYS: &str = "passkeys.json";
const STORE: &str = "secrets.json";
pub(super) struct Challenge {
    origin: String,
    account: Option<String>,
    started: Instant,
}
fn identity(user: &User) -> String {
    B64.encode(Sha256::digest(format!(
        "{}:{}",
        user.id,
        user.phc.as_deref().unwrap_or_default()
    )))
}
fn verify(input: &Value) -> Result<Value, String> {
    let mut child = Command::new("python3")
        .args(["-IB", "/usr/local/lib/zentauri/passkeys.py"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| BAD)?;
    child
        .stdin
        .take()
        .ok_or(BAD)?
        .write_all(input.to_string().as_bytes())
        .map_err(|_| BAD)?;
    let out = child.wait_with_output().map_err(|_| BAD)?;
    if !out.status.success() {
        return Err(BAD.into());
    }
    serde_json::from_slice(&out.stdout).map_err(|_| BAD.into())
}
impl Access {
    pub(crate) fn describe_device(&mut self, token: &str, agent: &str) {
        if let Some(session) = self.sessions.get_mut(token) {
            let platform = ["Android", "iPhone", "iPad", "Windows", "Macintosh", "Linux"]
                .iter()
                .find(|p| agent.contains(**p))
                .unwrap_or(&"Device");
            let client = ["Edg/", "Firefox/", "Chrome/", "Safari/", "curl/"]
                .iter()
                .find(|p| agent.contains(**p))
                .unwrap_or(&"Browser");
            session.device = format!("{} · {}", platform, client.trim_end_matches('/'));
            let name = session.name.clone();
            let device = session.device.clone();
            self.note_signin(&name, &device, agent);
        }
    }
    pub(crate) fn devices(
        &mut self,
        body: Value,
        session: &str,
        ip: &str,
        origin: &str,
        agent: &str,
    ) -> Result<(Value, Option<String>), String> {
        let method = field(&body, "method");
        let login = matches!(method, "device.login" | "device.finishLogin");
        let add = matches!(method, "device.register" | "device.finishRegister");
        let profile = if login {
            Value::Null
        } else {
            self.user(session).ok_or(BAD)?
        };
        let name = field(&profile, "name").to_owned();
        let local = self.directory.users.iter().find(|u| {
            u.profile.name == name
                && u.profile.provider.is_none()
                && u.phc.is_some()
                && !session.starts_with("sso_")
        });
        let generation = local.map(identity);
        let uid = local.map(|v| v.id.clone());
        if matches!(
            method,
            "device.factorStatus"
                | "device.factorBegin"
                | "device.factorEnable"
                | "device.factorDisable"
                | "device.accessReport"
                | "device.elevate"
                | "device.endElevation"
                | "device.dismiss"
        ) {
            return self
                .factor_action(&body, &profile, session, ip, uid.as_deref())
                .map(|r| (r, None));
        }
        let mut keys: Vec<Value> = read_json(&self.dir, KEYS)?.unwrap_or_default();
        let now = Timestamp::now().as_second();
        if method == "device.status" || method == "device.revoke" {
            self.sessions.retain(|_, s| s.issued.elapsed() < s.lifetime);
            if method == "device.revoke" {
                let target = field(&body, "id");
                self.sessions
                    .retain(|t, s| t == session || s.name != name || s.id != target);
            }
            let sessions=self.sessions.iter().filter(|(_,s)|s.name==name).map(|(t,s)|json!({"id":s.id,"current":t==session,"name":s.device,"at":now-s.issued.elapsed().as_secs() as i64})).collect::<Vec<_>>();
            let registered=keys.iter().filter(|k|generation.as_deref().is_some_and(|g|k["account"]==g)).map(|k|json!({"key":k["key"],"label":k["label"],"origin":k["origin"],"at":k["at"]})).collect::<Vec<_>>();
            return Ok((
                json!({"sessions":sessions,"keys":registered,"local":generation.is_some(),"vault":crate::vault::enabled()&&profile["admin"]==true&&generation.is_some()}),
                None,
            ));
        }
        if method.starts_with("device.secret") {
            if generation.is_none() || profile["admin"] != true || !crate::vault::enabled() {
                return Err("Use a local administrator and enable the installation vault.".into());
            }
            let mut entries: BTreeMap<String, String> =
                read_json(&self.dir, STORE)?.unwrap_or_default();
            let label = field(&body, "label");
            if method != "device.secrets" {
                self.verify(&name, field(&body, "password"), ip)?;
                if label.is_empty()
                    || label.len() > 72
                    || !label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
                {
                    return Err("Use letters, numbers, dots, dashes or underscores.".into());
                }
                match method {
                    "device.secretSave" => {
                        let value = field(&body, "value");
                        if value.is_empty()
                            || value.len() > 8192
                            || entries.len() >= 256
                            || entries.contains_key(label)
                        {
                            return Err("Choose a new name and a value up to 8 KiB.".into());
                        }
                        entries.insert(
                            label.into(),
                            B64.encode(crate::vault::seal(value.as_bytes())?),
                        );
                    }
                    "device.secretRemove" => {
                        entries.remove(label);
                    }
                    "device.secretRead" => {
                        let encrypted = B64
                            .decode(entries.get(label).ok_or(BAD)?)
                            .map_err(|_| BAD)?;
                        if !crate::vault::has_envelope(&encrypted) {
                            return Err(BAD.into());
                        }
                        let value =
                            String::from_utf8(crate::vault::open(&encrypted)?).map_err(|_| BAD)?;
                        return Ok((json!({"value":value}), None));
                    }
                    _ => return Err(BAD.into()),
                }
                save_json(&self.dir, STORE, &entries)?;
            }
            return Ok((json!(entries.keys().collect::<Vec<_>>()), None));
        }
        if !login && generation.is_none() {
            return Err(BAD.into());
        }
        if method == "device.remove" {
            self.verify(&name, field(&body, "password"), ip)?;
            keys.retain(|k| {
                k["account"] != generation.as_deref().unwrap_or_default() || k["key"] != body["key"]
            });
            save_json(&self.dir, KEYS, &keys)?;
            return Ok((json!({}), None));
        }
        let uri = origin.parse::<axum::http::Uri>().map_err(|_| BAD)?;
        let host = uri.host().ok_or(BAD)?;
        if !(uri.scheme_str() == Some("https") || host == "localhost")
            || host.parse::<std::net::IpAddr>().is_ok()
            || host.contains(['[', ']'])
        {
            return Err("Passkeys require HTTPS on a DNS hostname or localhost.".into());
        }
        self.challenges
            .retain(|_, c| c.started.elapsed() < Duration::from_secs(120));
        if matches!(method, "device.login" | "device.register") {
            if self.challenges.len() >= 128 {
                return Err("Wait for pending authentication requests to expire.".into());
            }
            if add {
                self.verify(&name, field(&body, "password"), ip)?
            }
            let nonce = B64.encode(rand::random::<[u8; 32]>());
            self.challenges.insert(
                nonce.clone(),
                Challenge {
                    origin: origin.into(),
                    started: Instant::now(),
                    account: generation.clone(),
                },
            );
            let options = if let Some(id) = uid {
                json!({"challenge":nonce,"rp":{"id":host,"name":"Zentauri"},"user":{"name":name,"displayName":name,"id":B64.encode(id)},"pubKeyCredParams":[{"type":"public-key","alg":-7},{"type":"public-key","alg":-257}],"timeout":90000,"attestation":"none","authenticatorSelection":{"residentKey":"required","requireResidentKey":true,"userVerification":"required"},"excludeCredentials":keys.iter().filter(|k|k["origin"]==origin && generation.as_ref().is_some_and(|g|k["account"]==g.as_str())).map(|k|json!({"type":"public-key","id":k["id"]})).collect::<Vec<_>>()})
            } else {
                json!({"challenge":nonce,"rpId":host,"timeout":90000,"userVerification":"required"})
            };
            return Ok((options, None));
        }
        let challenge = field(&body, "challenge");
        let pending = self.challenges.remove(challenge).ok_or(BAD)?;
        if pending.origin != origin
            || pending.account != generation
            || !matches!(method, "device.finishLogin" | "device.finishRegister")
        {
            return Err(BAD.into());
        }
        let id = field(&body["credential"], "rawId");
        if id.is_empty() || id.len() > 2048 || body["credential"].to_string().len() > 32768 {
            return Err(BAD.into());
        }
        let mut request = json!({"credential":body["credential"],"challenge":challenge,"origin":origin,"register":add});
        if add {
            let label = field(&body, "label").trim();
            if label.is_empty()
                || label.len() > 64
                || keys.len() >= 1024
                || keys.iter().any(|k| k["id"] == id && k["origin"] == origin)
            {
                return Err("Use a new key and a short label.".into());
            }
            let value = verify(&request)?;
            keys.push(json!({"key":Uuid::new_v4().simple().to_string(),"label":label,"account":generation,"id":id,"data":value["data"],"counter":value["counter"],"origin":origin,"at":now}));
            save_json(&self.dir, KEYS, &keys)?;
            Ok((json!({}), None))
        } else {
            let key = keys
                .iter_mut()
                .find(|k| k["origin"] == origin && k["id"] == id)
                .ok_or(BAD)?;
            let user = self
                .directory
                .users
                .iter()
                .find(|u| {
                    u.phc.is_some() && u.profile.provider.is_none() && key["account"] == identity(u)
                })
                .ok_or(BAD)?;
            request["user"] = json!(user.id);
            request["data"] = key["data"].clone();
            let result = verify(&request)?;
            let count = result["counter"].as_u64().ok_or(BAD)?;
            let last = key["counter"].as_u64().ok_or(BAD)?;
            if (count != 0 || last != 0) && count <= last {
                return Err(BAD.into());
            }
            key["counter"] = json!(count);
            save_json(&self.dir, KEYS, &keys)?;
            let user = user.profile.name.clone();
            let token = self.issue_session(&user, false)?;
            self.describe_device(&token, agent);
            self.record(&user, "auth.passkey", "", "", true, ip);
            Ok((json!({}), Some(token)))
        }
    }
}
