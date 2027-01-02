//! Browser-only account security. Identity mapping uses an issuer's stable
//! subject, never a self-asserted e-mail address or display name.
use super::*;
use crate::{App, Request, Shared, field, flag, token, trusted, vault};
use axum::{
    Json,
    extract::{ConnectInfo, Query, State},
    http::{HeaderMap, header},
    response::{IntoResponse, Redirect, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use openidconnect::{
    AuthorizationCode, ClientId, ClientSecret, CsrfToken, IssuerUrl, Nonce, PkceCodeChallenge,
    PkceCodeVerifier, RedirectUrl, TokenResponse,
    core::{CoreAuthenticationFlow, CoreClient, CoreProviderMetadata},
    reqwest,
};
use sha2::{Digest, Sha256};
use std::{
    net::SocketAddr,
    sync::{
        Arc,
        atomic::{AtomicU8, Ordering},
    },
};

const INVALID: &str =
    "Check the HTTPS issuer, client credentials and unique subject mappings to existing teams.";
const NOT_READY: &str =
    "OpenID Connect needs secure cookies, a matching HTTPS origin and an installation key.";
const FAILED: &str = "Could not sign in with OpenID Connect. Check the provider configuration and your assigned team.";
const PENDING: Duration = Duration::from_secs(300);
#[derive(Clone, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Settings {
    minutes: u64,
    editing: bool,
    exec: bool,
    attach: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    oidc: Option<Identity>,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            minutes: SESSION_TTL.as_secs() / 60,
            editing: true,
            exec: true,
            attach: true,
            oidc: None,
        }
    }
}
#[derive(Clone)]
pub(crate) struct Switches(Arc<AtomicU8>);
impl Switches {
    pub(super) fn new(s: &Settings) -> Self {
        let state = Self(Arc::new(AtomicU8::new(0)));
        state.update(s);
        state
    }
    pub(super) fn update(&self, s: &Settings) {
        self.0.store(
            (s.editing as u8) | ((s.exec as u8) << 1) | ((s.attach as u8) << 2),
            Ordering::Release,
        )
    }
    pub(crate) fn editing(&self) -> bool {
        self.0.load(Ordering::Acquire) & 1 != 0
    }
    fn interactive(&self, attach: bool) -> bool {
        self.0.load(Ordering::Acquire) & if attach { 4 } else { 2 } != 0
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Mapping {
    subject: String,
    username: String,
    team: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Identity {
    issuer: String,
    origin: String,
    client: String,
    secret: String,
    version: String,
    members: Vec<Mapping>,
}
pub(super) struct Pending {
    issued: Instant,
    version: String,
    state: String,
    nonce: Nonce,
    pkce: PkceCodeVerifier,
}
fn https(url: &str) -> bool {
    !url.contains(['\\', '?', '#'])
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
        && url.len() <= 1024
        && reqwest::Url::parse(url).is_ok_and(|v| {
            v.scheme() == "https"
                && v.host().is_some()
                && v.username().is_empty()
                && v.password().is_none()
        })
}
fn matches_host(headers: &HeaderMap, origin: &str) -> bool {
    headers.get_all(header::HOST).iter().count() == 1
        && headers
            .get(header::HOST)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|host| origin == format!("https://{host}"))
}
fn provider(issuer: &str, subject: &str) -> String {
    let digest = Sha256::digest(format!("{issuer}\0{subject}"));
    format!("oidc.{digest:x}")
}
// A local identity provider may have its own issuer CA. Trust the operator's
// certificate for this client only. Never accept certificates from the UI.
fn issuer_client() -> Result<reqwest::Client, String> {
    use std::{io::Read, os::unix::fs::OpenOptionsExt};
    let mut client = reqwest::ClientBuilder::new()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10));
    if let Some(path) = std::env::var_os("ZENTAURI_OIDC_CA_FILE").filter(|p| !p.is_empty()) {
        let path = Path::new(&path);
        if !path.is_absolute() {
            return Err(FAILED.into());
        }
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(nix::libc::O_NONBLOCK | nix::libc::O_NOFOLLOW)
            .open(path)
            .map_err(|_| FAILED)?;
        if !file.metadata().map_err(|_| FAILED)?.is_file() {
            return Err(FAILED.into());
        }
        let mut pem = Vec::new();
        file.take(131073)
            .read_to_end(&mut pem)
            .map_err(|_| FAILED)?;
        if pem.len() > 131072 {
            return Err(FAILED.into());
        }
        client =
            client.add_root_certificate(reqwest::Certificate::from_pem(&pem).map_err(|_| FAILED)?);
    }
    client.build().map_err(|_| FAILED.into())
}
impl Settings {
    pub(super) fn validate(&self, directory: &Directory) -> Result<(), String> {
        if !(5..=10080).contains(&self.minutes) {
            return Err("Use a session duration of 5 to 10,080 minutes.".into());
        }
        let Some(c) = &self.oidc else { return Ok(()) };
        if !https(&c.issuer)
            || !https(&c.origin)
            || reqwest::Url::parse(&c.origin)
                .map_or(true, |v| v.origin().ascii_serialization() != c.origin)
            || c.members.is_empty()
            || c.members.len() > 512
            || c.client.is_empty()
            || c.client.len() > 512
            || c.client.chars().any(char::is_control)
            || c.secret.is_empty()
            || c.secret.len() > 48000
            || Uuid::parse_str(&c.version).is_err()
        {
            return Err(INVALID.into());
        }
        let mut names = BTreeSet::new();
        let mut subjects = BTreeSet::new();
        for m in &c.members {
            if !subjects.insert(&m.subject)
                || m.subject.is_empty()
                || m.subject.len() > 255
                || m.subject.chars().any(char::is_control)
                || !names.insert(m.username.to_ascii_lowercase())
                || validate_name(&m.username, false).is_err()
                || !directory.teams.iter().any(|t| t.name == m.team)
            {
                return Err(INVALID.into());
            }
            let identity = provider(&c.issuer, &m.subject);
            if directory.users.iter().any(|u| {
                (u.profile.name.eq_ignore_ascii_case(&m.username)
                    || u.profile.provider.as_deref() == Some(&identity))
                    && (u.profile.name != m.username
                        || u.profile.provider.as_deref() != Some(&identity))
            }) {
                return Err(
                    "This username or subject already belongs to a different identity.".into(),
                );
            }
        }
        Ok(())
    }
}
impl Identity {
    fn public(&self) -> Value {
        json!({"issuer":self.issuer,"client":self.client,"origin":self.origin,"version":self.version,"members":self.members})
    }
    fn prepare(args: &Value) -> Result<Self, String> {
        let mut config = Self {
            issuer: field(args, "issuer").to_owned(),
            origin: field(args, "origin").to_owned(),
            client: field(args, "client").to_owned(),
            version: Uuid::new_v4().to_string(),
            members: serde_json::from_value(args["members"].clone()).map_err(|_| INVALID)?,
            secret: String::new(),
        };
        let secret = field(args, "secret");
        if secret.is_empty() || secret.len() > 16384 || secret.chars().any(char::is_control) {
            return Err(INVALID.into());
        }
        let data = serde_json::to_vec(&(&config.issuer, &config.origin, &config.client, secret))
            .map_err(|_| INVALID)?;
        config.secret = STANDARD.encode(vault::seal(&data)?);
        Ok(config)
    }
    fn open(&self) -> Result<ClientSecret, String> {
        let blob = STANDARD.decode(&self.secret).map_err(|_| FAILED)?;
        let raw = vault::open(&blob).map_err(|_| FAILED)?;
        if blob == raw {
            return Err(FAILED.into());
        }
        let (issuer, origin, client, password): (String, String, String, String) =
            serde_json::from_slice(&raw).map_err(|_| FAILED)?;
        if self.issuer != issuer || self.origin != origin || self.client != client {
            return Err(FAILED.into());
        }
        Ok(ClientSecret::new(password))
    }
    async fn discover(
        &self,
    ) -> Result<
        (
            CoreProviderMetadata,
            reqwest::Client,
            ClientSecret,
            RedirectUrl,
        ),
        String,
    > {
        let secret = self.open()?;
        let http = issuer_client()?;
        let meta = CoreProviderMetadata::discover_async(
            IssuerUrl::new(self.issuer.clone()).map_err(|_| FAILED)?,
            &http,
        )
        .await
        .map_err(|_| FAILED)?;
        if meta.authorization_endpoint().url().scheme() != "https"
            || meta
                .token_endpoint()
                .is_none_or(|v| v.url().scheme() != "https")
        {
            return Err(FAILED.into());
        }
        let redirect =
            RedirectUrl::new(format!("{}/api/oauth/callback", self.origin)).map_err(|_| FAILED)?;
        Ok((meta, http, secret, redirect))
    }
    async fn begin(&self) -> Result<(String, Pending), String> {
        let (meta, _, secret, redirect) = self.discover().await?;
        let client = CoreClient::from_provider_metadata(
            meta,
            ClientId::new(self.client.clone()),
            Some(secret),
        )
        .set_redirect_uri(redirect);
        let (challenge, pkce) = PkceCodeChallenge::new_random_sha256();
        let (url, state, nonce) = client
            .authorize_url(
                CoreAuthenticationFlow::AuthorizationCode,
                CsrfToken::new_random,
                Nonce::new_random,
            )
            .set_pkce_challenge(challenge)
            .url();
        Ok((
            url.to_string(),
            Pending {
                issued: Instant::now(),
                state: state.secret().clone(),
                version: self.version.clone(),
                nonce,
                pkce,
            },
        ))
    }
    async fn subject(&self, p: Pending, code: String) -> Option<String> {
        let (meta, http, secret, redirect) = self.discover().await.ok()?;
        let client = CoreClient::from_provider_metadata(
            meta,
            ClientId::new(self.client.clone()),
            Some(secret),
        )
        .set_redirect_uri(redirect);
        let response = client
            .exchange_code(AuthorizationCode::new(code))
            .ok()?
            .set_pkce_verifier(p.pkce)
            .request_async(&http)
            .await
            .ok()?;
        let id = response.id_token()?;
        let claims = id.claims(&client.id_token_verifier(), &p.nonce).ok()?;
        if claims
            .authorized_party()
            .is_some_and(|v| v.as_str() != self.client)
        {
            return None;
        }
        Some(claims.subject().as_str().to_owned())
    }
}
impl Access {
    pub(crate) fn session_seconds(&self) -> u64 {
        self.directory.security.minutes * 60
    }
    fn status(&self, user: &Value, browser: bool, secure: bool) -> Value {
        let settings = &self.directory.security;
        let mut data = json!({"local":user["provider"].is_null(),"browser":browser,"minutes":settings.minutes,"secure":secure,"vault":vault::enabled()});
        if user["admin"] == true {
            data["oauth"] = settings
                .oidc
                .as_ref()
                .map(Identity::public)
                .unwrap_or_default();
            data["teams"] = json!(
                self.directory
                    .teams
                    .iter()
                    .map(|t| &t.name)
                    .collect::<Vec<_>>()
            );
            data["exec"] = json!(settings.exec);
            data["attach"] = json!(settings.attach);
            data["editing"] = json!(settings.editing);
        }
        data
    }
    fn security(
        &mut self,
        session: &str,
        secure: bool,
        ip: &str,
        op: &str,
        args: &Value,
    ) -> Result<Value, String> {
        let user = self.user(session).ok_or(AUTH_ERROR)?;
        let browser = !session.starts_with("sso_");
        let name = field(&user, "name");
        let mut next = self.directory.clone();
        let settings = &mut next.security;
        match op {
            "account.status" => (),
            "account.password" if browser && user["provider"].is_null() => {
                let current = field(args, "current");
                let password = field(args, "password");
                self.verify(name, current, ip)?;
                if current == password {
                    return Err("Choose a different password.".into());
                }
                next.users
                    .iter_mut()
                    .find(|u| u.profile.name == name)
                    .ok_or(AUTH_ERROR)?
                    .phc = Some(password_hash(password)?);
                next.api_keys.retain(|k| k.owner != name);
                self.commit(next)?;
                self.sessions.retain(|_, s| s.name != name);
                return Ok(json!({}));
            }
            "account.settings" if user["admin"] == true => {
                settings.minutes = args["minutes"]
                    .as_u64()
                    .ok_or("Enter a session duration in minutes.")?;
                settings.exec = args["exec"].as_bool().ok_or(INVALID)?;
                settings.attach = args["attach"].as_bool().ok_or(INVALID)?;
                settings.editing = args["editing"].as_bool().ok_or(INVALID)?;
                self.commit(next)?;
                let limit = Duration::from_secs(self.session_seconds());
                self.sessions.retain(|_, s| {
                    s.lifetime = s.lifetime.min(limit);
                    s.issued.elapsed() < s.lifetime
                });
            }
            "account.oauth" if user["admin"] == true => {
                if args["version"].as_str()
                    != Some(settings.oidc.as_ref().map_or("", |c| c.version.as_str()))
                {
                    return Err("OpenID settings changed. Refresh first.".into());
                }
                settings.oidc = if args["disable"] == true {
                    None
                } else {
                    Some(Identity::prepare(args)?)
                };
                let names: BTreeSet<_> = next
                    .users
                    .iter()
                    .filter(|u| {
                        u.profile
                            .provider
                            .as_deref()
                            .is_some_and(|p| p.starts_with("oidc."))
                    })
                    .map(|u| u.profile.name.clone())
                    .collect();
                for team in &mut next.teams {
                    team.members.retain(|n| !names.contains(n));
                }
                self.commit(next)?;
                self.pending.clear();
                self.sessions.retain(|_, s| !names.contains(&s.name));
            }
            _ => return Err(AUTH_ERROR.into()),
        }
        Ok(self.status(&user, browser, secure))
    }
    fn challenge(&mut self, browser: &str, state: &str) -> Option<(Identity, Pending)> {
        let c = self.directory.security.oidc.as_ref()?;
        let p = self.pending.remove(browser)?;
        (p.version == c.version && p.issued.elapsed() < PENDING && state == p.state)
            .then(|| (c.clone(), p))
    }
    fn complete(&mut self, version: &str, subject: &str) -> Option<(String, u64, String)> {
        let c = self.directory.security.oidc.as_ref()?;
        if version != c.version {
            return None;
        }
        let m = c.members.iter().find(|m| m.subject == subject)?.clone();
        let id = provider(&c.issuer, subject);
        let session = self.sync_external(&id, &m.username, &[m.team]).ok()?;
        Some((session, self.session_seconds(), m.username))
    }
}
impl App {
    pub(crate) fn interactive(&self, attach: bool) -> bool {
        !self.maintenance
            && !self.git_only
            && self.switches.interactive(attach)
            && matches!(flag("ZENTAURI_RESTRICT_COMPOSE"), Ok(false))
    }
    pub(crate) async fn security_action(
        &self,
        r: &Request,
        headers: &HeaderMap,
        ip: &str,
    ) -> Result<Value, String> {
        if r.op == "account.oauth"
            && r.args["disable"] != true
            && (!self.secure
                || !vault::enabled()
                || !matches_host(headers, field(&r.args, "origin")))
        {
            return Err(NOT_READY.into());
        }
        let (session, secure, ip, op, args) = (
            token(headers),
            self.secure,
            ip.to_owned(),
            r.op.clone(),
            r.args.clone(),
        );
        self.access(move |a| a.security(&session, secure, &ip, &op, &args))
            .await
    }
    fn oidc_ready(&self) -> bool {
        self.secure && !self.maintenance && vault::enabled()
    }
}
pub(crate) async fn status(State(app): State<Shared>, headers: HeaderMap) -> Json<Value> {
    let enabled = app.oidc_ready()
        && app
            .access(move |a| {
                a.directory
                    .security
                    .oidc
                    .as_ref()
                    .is_some_and(|c| matches_host(&headers, &c.origin))
            })
            .await;
    Json(json!({"enabled":enabled}))
}
pub(crate) async fn start(State(app): State<Shared>, headers: HeaderMap) -> Response {
    if !trusted(&headers) || !app.oidc_ready() {
        return crate::denied();
    }
    let Some(c) = app.access(|a| a.directory.security.oidc.clone()).await else {
        return crate::denied();
    };
    if !matches_host(&headers, &c.origin)
        || headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) != Some(c.origin.as_str())
    {
        return crate::denied();
    }
    let Ok((url, p)) = c.begin().await else {
        return crate::fail(axum::http::StatusCode::BAD_GATEWAY, FAILED);
    };
    let browser = Alphanumeric.sample_string(&mut OsRng, 48);
    let key = browser.clone();
    if !app
        .access(move |a| {
            a.pending.retain(|_, v| v.issued.elapsed() < PENDING);
            if a.pending.len() >= 128
                || a.directory
                    .security
                    .oidc
                    .as_ref()
                    .is_none_or(|c| c.version != p.version)
            {
                return false;
            }
            a.pending.insert(key, p);
            true
        })
        .await
    {
        return crate::denied();
    }
    (
        [(
            header::SET_COOKIE,
            format!(
                "__Host-zta_oidc={browser}; Path=/; Max-Age=300; HttpOnly; Secure; SameSite=Lax"
            ),
        )],
        Json(json!({"url":url})),
    )
        .into_response()
}
#[derive(Deserialize)]
pub(crate) struct Callback {
    state: Option<String>,
    code: Option<String>,
    iss: Option<String>,
}
async fn finish(app: &App, headers: &HeaderMap, q: Callback) -> Option<(String, u64, String)> {
    if !app.oidc_ready() {
        return None;
    }
    let code = q.code.filter(|v| !v.is_empty() && v.len() <= 8192)?;
    let state = q.state?;
    let browser = headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|p| p.trim().strip_prefix("__Host-zta_oidc="))?
        .to_owned();
    let (c, p) = app.access(move |a| a.challenge(&browser, &state)).await?;
    if !matches_host(headers, &c.origin) || q.iss.is_some_and(|v| v != c.issuer) {
        return None;
    }
    let subject = c.subject(p, code).await?;
    app.access(move |a| a.complete(&c.version, &subject)).await
}
pub(crate) async fn callback(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(query): Query<Callback>,
) -> Response {
    if !app.oidc_ready() {
        return crate::denied();
    }
    let result = finish(&app, &headers, query).await;
    if let Some((token,_,_))=&result{
        let token=token.clone();
        let agent=headers.get(header::USER_AGENT).and_then(|v|v.to_str().ok()).unwrap_or_default().to_owned();
        app.access(move|a|a.describe_device(&token,&agent)).await;
    }
    let actor = result.as_ref().map_or("anonymous", |v| v.2.as_str());
    app.log(
        actor,
        "auth.oidc",
        "",
        "",
        result.is_some(),
        &addr.ip().to_string(),
    )
    .await;
    let mut response = if let Some((session, seconds, _)) = result {
        ([(header::SET_COOKIE,format!("zentauri={session}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age={seconds}"))],Redirect::to("/")).into_response()
    } else {
        crate::fail(axum::http::StatusCode::FORBIDDEN, FAILED)
    };
    response.headers_mut().append(
        header::SET_COOKIE,
        axum::http::HeaderValue::from_static(
            "__Host-zta_oidc=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax",
        ),
    );
    response
}
