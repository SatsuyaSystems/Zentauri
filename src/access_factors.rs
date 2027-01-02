//! Optional second factor for local password sign-in and short-lived browser grants.
use super::*;
use crate::{field, portal, vault};
use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

const SIGN_INS: &str = "signins.json";
const CODE_ERROR: &str = "Enter a fresh authenticator code or an unused recovery code.";
const INVALID: &str = "Use an eligible local account and review the current settings.";
const ROOT: &str = "default";

#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Totp {
    secret: String,
    last: i64,
    recovery: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Elevation {
    pub(super) issuer: String,
    until: i64,
}

pub(super) struct Pending {
    factor: Totp,
    at: Instant,
    session_id: String,
}

type Signins = BTreeMap<String, VecDeque<Value>>;

fn digest(value: &str) -> String {
    B64.encode(Sha256::digest(value.as_bytes()))
}

impl Totp {
    fn consume(&mut self, code: &str, allow_recovery: bool) -> Result<(), String> {
        if allow_recovery && code.len() == 24 {
            let proof = digest(code);
            if let Some(i) = self
                .recovery
                .iter()
                .position(|v| bool::from(v.as_bytes().ct_eq(proof.as_bytes())))
            {
                self.recovery.remove(i);
                return Ok(());
            }
        }
        if code.len() != 6 || !code.bytes().all(|c| c.is_ascii_digit()) {
            return Err(CODE_ERROR.into());
        }
        let secret = portal::unseal(&self.secret)?;
        let result = portal::helper(json!({"op":"otp","secret":secret,"code":code}))?;
        let step = result["step"]
            .as_i64()
            .filter(|t| *t > self.last)
            .ok_or(CODE_ERROR)?;
        self.last = step;
        Ok(())
    }
}

impl Access {
    pub(crate) fn portal_owner(&self, id: &str) -> bool {
        self.directory
            .users
            .iter()
            .any(|u| u.id == id && u.profile.admin)
    }
    pub(crate) fn login_factor(
        &mut self,
        username: &str,
        password: &str,
        ip: &str,
        code: &str,
    ) -> Result<String, String> {
        self.verify(username, password, ip)?;
        let user = self
            .directory
            .users
            .iter()
            .find(|u| {
                u.profile.name.eq_ignore_ascii_case(username.trim())
                    && u.phc.is_some()
                    && u.profile.provider.is_none()
            })
            .ok_or(AUTH_ERROR)?;
        let id = user.id.clone();
        let name = user.profile.name.clone();
        if self.directory.factors.contains_key(&id) {
            self.factor_attempt(&id, ip)?;
            let mut next = self.directory.clone();
            next.factors
                .get_mut(&id)
                .ok_or(AUTH_ERROR)?
                .consume(code.trim(), true)?;
            self.commit(next)?;
            self.otp_failures.retain(|f| f.name != id);
        }
        self.issue_session(&name, false)
    }

    fn factor_attempt(&mut self, id: &str, ip: &str) -> Result<(), String> {
        self.otp_failures
            .retain(|f| f.time.elapsed() < LOGIN_WINDOW);
        if self.otp_failures.len() >= 60
            || self.otp_failures.iter().filter(|f| f.name == id).count() >= 5
            || self.otp_failures.iter().filter(|f| f.ip == ip).count() >= 20
        {
            return Err("Too many code attempts. Try again in a minute.".into());
        }
        self.otp_failures.push_back(Failure {
            name: id.to_owned(),
            ip: ip.to_owned(),
            time: Instant::now(),
        });
        Ok(())
    }

    pub(super) fn note_signin(&self, name: &str, device: &str, agent: &str) {
        let Some(id) = self.user_id(name) else { return };
        let Ok(all) = read_json::<Signins>(&self.dir, SIGN_INS) else {
            return;
        };
        let mut all = all.unwrap_or_default();
        all.retain(|key, _| self.directory.users.iter().any(|u| u.id == *key));
        let entries = all.entry(id.clone()).or_default();
        let fingerprint = digest(&format!(
            "{id}:{}",
            agent.chars().take(512).collect::<String>()
        ));
        let new = !entries.is_empty() && !entries.iter().any(|s| s["fingerprint"] == fingerprint);
        entries.push_front(json!({"at":Timestamp::now().as_second(),"device":device,"fingerprint":fingerprint,"new":new,"notice":new}));
        entries.truncate(30);
        if save_json(&self.dir, SIGN_INS, &all).is_err() {
            eprintln!("Could not record browser history.")
        }
    }

    pub(super) fn apply_elevation(&self, name: &str, user: &mut Value) {
        let Some(id) = self.user_id(name) else { return };
        let Some(grant) = self.directory.elevations.get(&id) else {
            return;
        };
        if user["admin"] == true
            || !user["limits"][ROOT].is_null()
            || user["resources"][ROOT]["limited"] == true
            || grant.until <= Timestamp::now().as_second()
            || !self
                .directory
                .users
                .iter()
                .any(|u| u.id == grant.issuer && u.profile.admin)
        {
            return;
        }
        user["grants"][ROOT] = json!("admin");
        user["temporaryAdminUntil"] = json!(grant.until);
    }

    pub(super) fn factor_action(
        &mut self,
        args: &Value,
        profile: &Value,
        session: &str,
        ip: &str,
        local: Option<&str>,
    ) -> Result<Value, String> {
        let name = field(profile, "name");
        let id = self.user_id(name).ok_or(INVALID)?;
        let op = field(args, "method");
        let global = profile["admin"] == true;
        let now = Timestamp::now().as_second();
        match op {
            "device.factorStatus" | "device.dismiss" => {
                let mut all: Signins = read_json(&self.dir, SIGN_INS)?.unwrap_or_default();
                if op == "device.dismiss" {
                    if let Some(history) = all.get_mut(&id) {
                        for item in history {
                            item["notice"] = json!(false)
                        }
                    }
                    save_json(&self.dir, SIGN_INS, &all)?;
                }
                let history:Vec<_>=all.get(&id).into_iter().flatten().map(|s|json!({"at":s["at"],"device":s["device"],"new":s["new"],"notice":s["notice"]})).collect();
                let factor = self.directory.factors.get(&id);
                return Ok(
                    json!({"enabled":factor.is_some(),"remaining":factor.map(|f|f.recovery.len()).unwrap_or_default(),
                "available":local.is_some()&&vault::enabled()&&Path::new("/usr/local/lib/zentauri/portal.py").is_file(),
                "global":global,"history":history,"temporary":profile["temporaryAdminUntil"]}),
                );
            }
            "device.accessReport" if global => {
                let entries=self.directory.users.iter().map(|u|{
                    let account=&u.profile.name;
                    let teams=self.directory.memberships(account);
                    let inherited=self.directory.groups.iter().filter(|g|g.users.contains_key(account)||teams.iter().any(|t|g.teams.contains_key(*t))).map(|g|&g.name).collect::<Vec<_>>();
                    json!({"user":account,"direct":u.profile.grants,"effective":self.session_profile(account),"teams":teams,"groups":inherited})
                }).collect::<Vec<_>>();
                return Ok(json!(entries));
            }
            _ => (),
        }
        if local != Some(id.as_str()) {
            return Err(INVALID.into());
        }
        self.verify(name, field(args, "password"), ip)?;
        let sid = self.sessions.get(session).ok_or(INVALID)?.id.clone();
        let mut next = self.directory.clone();
        self.enrolling
            .retain(|_, p| p.at.elapsed() < Duration::from_secs(600));
        match op {
            "device.factorBegin" if !next.factors.contains_key(&id) && vault::enabled() => {
                let setup = portal::helper(json!({"op":"begin","user":name}))?;
                let recovery: Vec<_> = (0..8)
                    .map(|_| Alphanumeric.sample_string(&mut OsRng, 24))
                    .collect();
                self.enrolling.insert(
                    id,
                    Pending {
                        session_id: sid,
                        at: Instant::now(),
                        factor: Totp {
                            secret: portal::seal(field(&setup, "secret"))?,
                            last: 0,
                            recovery: recovery.iter().map(|c| digest(c)).collect(),
                        },
                    },
                );
                return Ok(json!({"secret":setup["secret"],"qr":setup["qr"],"recovery":recovery}));
            }
            "device.factorEnable" if !next.factors.contains_key(&id) && args["saved"] == true => {
                self.factor_attempt(&id, ip)?;
                let pending = self
                    .enrolling
                    .get_mut(&id)
                    .filter(|p| p.session_id == sid)
                    .ok_or("Setup expired. Start again in this session.")?;
                pending.factor.consume(field(args, "code").trim(), false)?;
                next.factors.insert(id.clone(), pending.factor.clone());
            }
            "device.factorDisable" => {
                self.factor_attempt(&id, ip)?;
                next.factors
                    .get_mut(&id)
                    .ok_or(INVALID)?
                    .consume(field(args, "code").trim(), true)?;
                next.factors.remove(&id);
            }
            "device.elevate" | "device.endElevation" if global => {
                let account = field(args, "user");
                let target = self
                    .directory
                    .users
                    .iter()
                    .find(|u| u.profile.name == account && !u.profile.admin)
                    .ok_or(INVALID)?;
                if op == "device.endElevation" {
                    next.elevations.remove(&target.id);
                } else {
                    let minutes = args["minutes"]
                        .as_i64()
                        .filter(|v| (5..=240).contains(v))
                        .ok_or(INVALID)?;
                    let effective = self.session_profile(account).ok_or(INVALID)?;
                    if effective["resources"][ROOT]["limited"] == true
                        || !effective["limits"][ROOT].is_null()
                        || effective["grants"][ROOT] == "admin"
                    {
                        return Err("Choose a user without existing admin rights or resource restrictions on default.".into());
                    }
                    next.elevations.insert(
                        target.id.clone(),
                        Elevation {
                            issuer: id,
                            until: now + 60 * minutes,
                        },
                    );
                }
                self.commit(next)?;
                return Ok(json!({}));
            }
            _ => return Err(INVALID.into()),
        }
        self.commit(next)?;
        self.otp_failures.retain(|f| f.name != id);
        self.enrolling.remove(&id);
        self.sessions.retain(|t, s| s.name != name || t == session);
        Ok(json!({}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn elevation_is_browser_only_and_expires_live() {
        let d = tempfile::tempdir().unwrap();
        let mut a = Access::open(d.path()).unwrap();
        let p = "fixture sample password";
        a.setup("owner", p).unwrap();
        a.manage(
            "user.save",
            &json!({"name":"alex","admin":false,"grants":{"default":"viewer"},"password":p}),
        )
        .unwrap();
        let t = a.login("alex", p, "test").unwrap();
        let id = a.user_id("alex").unwrap();
        let issuer = a.user_id("owner").unwrap();
        a.directory.elevations.insert(
            id.clone(),
            Elevation {
                issuer,
                until: Timestamp::now().as_second() + 600,
            },
        );
        assert_eq!(a.user(&t).unwrap()["grants"][ROOT], "admin");
        a.directory.elevations.get_mut(&id).unwrap().until = 1;
        assert_eq!(a.user(&t).unwrap()["grants"][ROOT], "viewer");
    }

    #[test]
    fn one_use_recovery_code() {
        let mut factor = Totp {
            secret: String::new(),
            last: 0,
            recovery: vec![digest("ABCDEFGHIJKLMNOPQRSTUVWX")],
        };
        assert!(factor.consume("ABCDEFGHIJKLMNOPQRSTUVWX", true).is_ok());
        assert!(factor.consume("ABCDEFGHIJKLMNOPQRSTUVWX", true).is_err());
    }
}
