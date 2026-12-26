//! Checks assertions from a trusted identity proxy. Only the access directory
//! can turn a validated identity into a session or assign permissions.
use axum::http::HeaderMap;
use sha2::{Digest, Sha256};
use std::{env, fs::File, io::Read, path::Path};
use subtle::ConstantTimeEq;

const SECRET_FILE: &str = "ZENTAURI_SSO_SECRET_FILE";
const USER: &str = "x-zentauri-user";
const SECRET: &str = "x-zentauri-secret";
const REJECTED: &str = "Invalid proxy authentication.";

pub struct Sso {
    digest: [u8; 32],
    mapping: Option<crate::directory::Mapping>,
}

impl Sso {
    pub fn from_env() -> Result<Option<Self>, String> {
        let mut proxy = env::var_os(SECRET_FILE)
            .map(|path| Self::load(Path::new(&path)))
            .transpose()?;
        if let Some(mapping) =
            crate::directory::config::<crate::directory::Mapping>("ZENTAURI_SSO_MAPPING_FILE")?
        {
            mapping.validate()?;
            proxy
                .as_mut()
                .ok_or("SSO group synchronization requires a trusted proxy secret.")?
                .mapping = Some(mapping);
        }
        Ok(proxy)
    }

    fn load(path: &Path) -> Result<Self, String> {
        let mut bytes = Vec::new();
        // One optional line ending, plus a byte to detect overlong input.
        File::open(path)
            .and_then(|file| file.take(4099).read_to_end(&mut bytes))
            .map_err(|error| format!("Cannot read {SECRET_FILE}: {error}"))?;
        let secret = bytes
            .strip_suffix(b"\r\n")
            .or_else(|| bytes.strip_suffix(b"\n"))
            .unwrap_or(&bytes);
        if !(32..=4096).contains(&secret.len()) || !secret.iter().all(u8::is_ascii_graphic) {
            return Err(format!(
                "{SECRET_FILE} must contain 32–4096 printable ASCII characters without spaces on one line."
            ));
        }
        Ok(Self {
            digest: Sha256::digest(secret).into(),
            mapping: None,
        })
    }

    pub fn claims(&self, headers: &HeaderMap) -> Result<Option<(String, Vec<String>)>, String> {
        let Some(mapping) = &self.mapping else {
            return Ok(None);
        };
        let mut values = headers.get_all("x-zentauri-groups").iter();
        let value = values
            .next()
            .ok_or(REJECTED)?
            .to_str()
            .map_err(|_| REJECTED)?;
        if values.next().is_some() || value.len() > 8192 || value.chars().any(char::is_control) {
            return Err(REJECTED.into());
        }
        let teams = mapping.mapped(value.split(',').map(str::trim));
        Ok(Some((format!("proxy.{}", mapping.issuer), teams)))
    }

    pub fn authenticate(&self, headers: &HeaderMap) -> Result<Option<String>, String> {
        let mut secrets = headers.get_all(SECRET).iter();
        let mut users = headers.get_all(USER).iter();
        // Treat incomplete or repeated assertions as errors, never as local login.
        let (secret, user) = match (secrets.next(), users.next()) {
            (None, None) => return Ok(None),
            (Some(s), Some(u)) if secrets.next().is_none() && users.next().is_none() => (s, u),
            _ => return Err(REJECTED.into()),
        };
        let presented: [u8; 32] = Sha256::digest(secret.as_bytes()).into();
        if !bool::from(self.digest.ct_eq(&presented)) {
            return Err(REJECTED.into());
        }
        let name = user.to_str().map_err(|_| REJECTED)?;
        crate::access::validate_name(name, false).map_err(|_| REJECTED)?;
        Ok(Some(name.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use std::io::Write;
    use tempfile::NamedTempFile;

    const KEY: &str = "0123456789abcdef0123456789abcdef";

    fn configured(bytes: &[u8]) -> Result<Sso, String> {
        let mut file = NamedTempFile::new().unwrap();
        file.write_all(bytes).unwrap();
        Sso::load(file.path())
    }

    fn assertion() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(USER, HeaderValue::from_static("Case.Name+prod@example.net"));
        headers.insert(SECRET, HeaderValue::from_static(KEY));
        headers
    }

    #[test]
    fn validates_file_and_accepts_one_line_ending() {
        for ending in ["", "\n", "\r\n"] {
            let sso = configured(format!("{KEY}{ending}").as_bytes()).unwrap();
            assert_eq!(
                sso.authenticate(&assertion()).unwrap().as_deref(),
                Some("Case.Name+prod@example.net")
            );
            assert!(sso.authenticate(&HeaderMap::new()).unwrap().is_none());
        }
        for bad in [
            "",
            "short",
            &KEY[..31],
            &format!("{KEY}\n\n"),
            &format!(" {KEY}"),
            &"x".repeat(4097),
        ] {
            assert!(configured(bad.as_bytes()).is_err());
        }
    }

    #[test]
    fn rejects_partial_duplicate_and_invalid_assertions() {
        let sso = configured(KEY.as_bytes()).unwrap();
        for field in [USER, SECRET] {
            let mut headers = assertion();
            let value = headers.remove(field).unwrap();
            assert_eq!(sso.authenticate(&headers), Err(REJECTED.to_string()));
            headers.append(field, value.clone());
            headers.append(field, value);
            assert_eq!(sso.authenticate(&headers), Err(REJECTED.to_string()));
        }
        for (field, invalid) in [
            (USER, ""),
            (USER, "a,b"),
            (USER, " trailing "),
            (SECRET, "invalid"),
            (SECRET, "0123456789abcdef0123456789abcde0"),
        ] {
            let mut headers = assertion();
            headers.insert(field, HeaderValue::from_static(invalid));
            assert_eq!(sso.authenticate(&headers), Err(REJECTED.to_string()));
        }
    }

    #[tokio::test]
    async fn session_stays_bound_to_the_preprovisioned_proxy_identity() {
        use axum::{
            extract::{ConnectInfo, State},
            http::{StatusCode, header},
        };
        use std::{net::SocketAddr, sync::Arc};

        let dir = tempfile::tempdir().unwrap();
        let mut app = crate::App::open(dir.path().into()).unwrap();
        app.sso = Some(configured(KEY.as_bytes()).unwrap());
        app.accounts
            .lock()
            .unwrap()
            .setup("case.name+prod@example.net", "local-test-password")
            .unwrap();
        let app = Arc::new(app);
        let peer = SocketAddr::from(([127, 0, 0, 1], 8080));
        let mut headers = assertion();
        headers.insert("x-zentauri", HeaderValue::from_static("1"));
        let response =
            crate::sso_login(State(app.clone()), ConnectInfo(peer), headers.clone()).await;
        assert_eq!(response.status(), StatusCode::OK);
        let cookie = response.headers()[header::SET_COOKIE].to_str().unwrap();
        assert!(cookie.contains("; Secure") && cookie.contains("; HttpOnly"));
        headers.insert(
            header::COOKIE,
            cookie.split(';').next().unwrap().parse().unwrap(),
        );
        assert_eq!(
            app.user(&headers).await.unwrap()["name"],
            "case.name+prod@example.net"
        );

        headers.insert(USER, HeaderValue::from_static("someone-else"));
        assert!(app.user(&headers).await.is_none());
        let response =
            crate::sso_login(State(app.clone()), ConnectInfo(peer), headers.clone()).await;
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        headers.remove(USER);
        headers.remove(SECRET);
        assert!(app.user(&headers).await.is_none());
    }
}
