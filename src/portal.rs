//! Separate capability links with no controller session or Docker request forwarding.
use super::{
    App, ConnectInfo, HeaderMap, IntoResponse, Json, Response, Shared, SocketAddr, State,
    StatusCode, Value,
    access::{read_json, rotation, save_json},
    control, denied, engine, fail, field, header, json, token, trusted, vault,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use jiff::Timestamp;
use rand::{
    distributions::{Alphanumeric, DistString},
    rngs::OsRng,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Write,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::sync::Mutex;
use uuid::Uuid;

const LINKS: &str = "portal.json";
const SETTINGS: &str = "home-prefs.json";
const SUBS: &str = "push.json";
const UNAVAILABLE: &str = "The requested page is unavailable or expired.";
const FAILED: &str =
    "Local security helper unavailable. Check the controller installation and key.";
const INVALID: &str = "Check the selected services, addresses, labels and expiry.";
const PREFS: &str = "Check your Home layout and image size.";
static WRITE: Mutex<()> = Mutex::const_new(());
static STATES: Mutex<Option<(Instant, BTreeMap<String, String>)>> = Mutex::const_new(None);

pub(crate) fn helper(input: Value) -> Result<Value, String> {
    let mut child = Command::new("python3")
        .args(["-IB", "/usr/local/lib/zentauri/portal.py"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| FAILED)?;
    let sent = child
        .stdin
        .take()
        .ok_or(FAILED)?
        .write_all(input.to_string().as_bytes());
    let out = child.wait_with_output().map_err(|_| FAILED)?;
    if sent.is_err() || !out.status.success() {
        return Err(FAILED.into());
    }
    serde_json::from_slice(&out.stdout).map_err(|_| FAILED.into())
}
pub(crate) fn seal(value: &str) -> Result<String, String> {
    if value.is_empty() || !vault::enabled() {
        return Err(FAILED.into());
    }
    Ok(B64.encode(vault::seal(value.as_bytes())?))
}
pub(crate) fn unseal(value: &str) -> Result<String, String> {
    let data = B64.decode(value).map_err(|_| FAILED)?;
    if !vault::has_envelope(&data) {
        return Err(FAILED.into());
    }
    String::from_utf8(vault::open(&data)?).map_err(|_| FAILED.into())
}

fn digest(value: &str) -> String {
    B64.encode(Sha256::digest(value))
}
fn valid_url(s: &str) -> bool {
    if s.len() > 1024
        || s.contains(['?', '#', '\\', '@'])
        || s.bytes()
            .any(|b| b.is_ascii_whitespace() || b.is_ascii_control())
    {
        return false;
    }
    s.parse::<axum::http::Uri>().is_ok_and(|uri| {
        matches!(uri.scheme_str(), Some("http" | "https"))
            && uri.host().is_some_and(|h| !h.is_empty())
    })
}
fn label(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 80 && !s.chars().any(char::is_control)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Tile {
    id: String,
    label: String,
    #[serde(default)]
    url: String,
}
#[derive(Serialize, Deserialize)]
struct Share {
    id: String,
    title: String,
    kind: String,
    until: i64,
    hash: String,
    tiles: Vec<Tile>,
}
impl Share {
    fn accepted(&self, token: &str, public: bool, now: i64) -> bool {
        self.until > now
            && if public {
                self.kind == "public"
            } else {
                matches!(self.kind.as_str(), "internal" | "portal")
                    && token.len() == 48
                    && bool::from(digest(token).as_bytes().ct_eq(self.hash.as_bytes()))
            }
    }
    fn view(&self, states: &BTreeMap<String, String>) -> Value {
        let tiles=self.tiles.iter().map(|t|{
            let mut item=json!({"label":t.label,"state":states.get(&t.id).map(String::as_str).unwrap_or("Unknown")});
            if self.kind=="portal"&&valid_url(&t.url)&&states.contains_key(&t.id){item["url"]=json!(t.url)}
            item
        }).collect::<Vec<_>>();
        json!({"title":self.title,"kind":self.kind,"tiles":tiles})
    }
}
async fn states() -> BTreeMap<String, String> {
    let mut cache = STATES.lock().await;
    if let Some((at, data)) = cache.as_ref()
        && at.elapsed() < Duration::from_secs(12)
    {
        return data.clone();
    }
    let mut result = BTreeMap::new();
    if let Ok(raw) = engine::read(
        "default",
        &[
            "container",
            "ls",
            "--all",
            "--no-trunc",
            "--format",
            "{{.ID}} {{.State}} {{.Status}}",
        ],
    )
    .await
    {
        for line in raw.lines() {
            let mut cols = line.splitn(3, ' ');
            if let (Some(id), Some(state), Some(status)) = (cols.next(), cols.next(), cols.next())
                && engine::full_id(id)
            {
                let state = if state != "running" || status.contains("(unhealthy)") {
                    "Down"
                } else if status.contains("health: starting") {
                    "Starting"
                } else {
                    "Running"
                };
                result.insert(id.to_owned(), state.to_owned());
            }
        }
    }
    *cache = Some((Instant::now(), result.clone()));
    result
}
async fn guest(root: &Path, body: &Value) -> Result<Value, String> {
    let links: Vec<Share> = read_json(root, LINKS)?.unwrap_or_default();
    let now = Timestamp::now().as_second();
    let share = links
        .iter()
        .find(|r| r.accepted(field(body, "token"), body["method"] == "status", now))
        .ok_or(UNAVAILABLE)?;
    // The Docker read may overlap revocation, replacement of a public page, or expiry.
    // Revalidate the same grant after waiting and before returning any guest data.
    let data = states().await;
    let _guard = WRITE.lock().await;
    let current: Vec<Share> = read_json(root, LINKS)?.unwrap_or_default();
    let now = Timestamp::now().as_second();
    let entry = current
        .iter()
        .find(|r| {
            r.id == share.id && r.accepted(field(body, "token"), body["method"] == "status", now)
        })
        .ok_or(UNAVAILABLE)?;
    Ok(entry.view(&data))
}
async fn links(root: &Path, body: &Value) -> Result<Value, String> {
    let _guard = WRITE.lock().await;
    let now = Timestamp::now().as_second();
    let mut links: Vec<Share> = read_json(root, LINKS)?.unwrap_or_default();
    links.retain(|l| l.until > now);
    let mut key = String::new();
    if body["method"] == "share" {
        let kind = field(body, "kind");
        let title = field(body, "title");
        let hours = body["hours"]
            .as_i64()
            .filter(|v| (1..=8760).contains(v))
            .ok_or(INVALID)?;
        let tiles: Vec<Tile> =
            serde_json::from_value(body["tiles"].clone()).map_err(|_| INVALID)?;
        if links.len() >= 64
            || !matches!(kind, "portal" | "internal" | "public")
            || !label(title)
            || tiles.is_empty()
            || tiles.len() > 32
        {
            return Err(INVALID.into());
        }
        if kind == "public" && (body["publish"] != true || links.iter().any(|l| l.kind == "public"))
        {
            return Err(
                "Confirm publication. Revoke the current public page before publishing another."
                    .into(),
            );
        }
        let mut ids = BTreeSet::new();
        let data = states().await;
        for t in &tiles {
            if !data.contains_key(&t.id)
                || !ids.insert(&t.id)
                || !label(&t.label)
                || if kind == "portal" {
                    !valid_url(&t.url)
                } else {
                    !t.url.is_empty()
                }
            {
                return Err(INVALID.into());
            }
        }
        if kind != "public" {
            key = Alphanumeric.sample_string(&mut OsRng, 48)
        }
        links.push(Share {
            id: Uuid::new_v4().to_string(),
            kind: kind.into(),
            title: title.into(),
            hash: digest(&key),
            tiles,
            until: now + hours * 3600,
        });
    } else if body["method"] == "revoke" {
        links.retain(|l| body["id"] != l.id);
    }
    if body["method"] != "list" {
        save_json(root, LINKS, &links)?
    }
    let list = links
        .iter()
        .map(|r| json!({"id":r.id,"title":r.title,"kind":r.kind,"until":r.until,"tiles":r.tiles}))
        .collect::<Vec<_>>();
    Ok(json!({"links":list,"token":key,"pushReady":contact().is_some()}))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Layout {
    title: String,
    accent: String,
    image: String,
    games: bool,
    metrics: bool,
    clock: bool,
    start: bool,
    hidden: Vec<String>,
    order: Vec<String>,
    #[serde(default)]
    live: Vec<String>,
    #[serde(default)]
    themes: Vec<Theme>,
    #[serde(default)]
    surface: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Theme {
    name: String,
    accent: String,
    surface: String,
}
fn colors(accent: &str, surface: &str) -> bool {
    accent.starts_with('#')
        && accent.len() == 7
        && accent[1..].bytes().all(|b| b.is_ascii_hexdigit())
        && matches!(surface, "" | "violet" | "ocean" | "ember" | "ink")
}
fn image(s: &str) -> bool {
    s.is_empty()
        || s.len() <= 940_000
            && s.split_once(',').is_some_and(|(header, data)| {
                matches!(
                    header,
                    "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64"
                ) && data
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
            })
}
async fn prefs(root: &Path, user: &str, body: &Value) -> Result<Value, String> {
    let context = field(body, "context");
    if !engine::valid_name(context) {
        return Err(PREFS.into());
    }
    let k = format!("{user}:{context}");
    let _guard = WRITE.lock().await;
    let mut all: BTreeMap<String, Value> = read_json(root, SETTINGS)?.unwrap_or_default();
    let current = all
        .get(&k)
        .cloned()
        .unwrap_or(json!({"revision":"","layout":null}));
    if body["method"] == "load" {
        return Ok(current);
    }
    if body["revision"] != current["revision"] {
        return Err("Home changed on another device. Reload before saving.".into());
    }
    let v: Layout = serde_json::from_value(body["layout"].clone()).map_err(|_| PREFS)?;
    if !colors(&v.accent, &v.surface)
        || v.title.chars().count() > 54
        || !image(&v.image)
        || v.themes.len() > 8
        || v.themes
            .iter()
            .any(|t| !label(&t.name) || !colors(&t.accent, &t.surface))
        || [&v.live, &v.hidden, &v.order]
            .iter()
            .any(|v| v.len() > 1024 || v.iter().any(|s| s.len() > 512))
    {
        return Err(PREFS.into());
    }
    let next = json!({"revision":Uuid::new_v4().to_string(),"layout":v});
    all.insert(k, next.clone());
    if serde_json::to_vec(&all).map_err(|_| PREFS)?.len() > 32 * 1024 * 1024 {
        return Err("Home storage is full. Remove large backgrounds.".into());
    }
    save_json(root, SETTINGS, &all)?;
    Ok(next)
}

#[derive(Default, Serialize, Deserialize)]
struct Subscriptions {
    public: String,
    private: String,
    last: String,
    list: BTreeMap<String, Subscriber>,
}
#[derive(Serialize, Deserialize)]
struct Subscriber {
    owner: String,
    endpoint: String,
}
fn contact() -> Option<String> {
    std::env::var("ZENTAURI_PUSH_CONTACT")
        .ok()
        .filter(|s| vault::enabled() && s.starts_with("mailto:") && s.contains('@'))
}
fn endpoint(s: &str) -> bool {
    s.len() < 2100
        && s.strip_prefix("https://")
            .and_then(|v| v.split_once('/'))
            .is_some_and(|(host, path)| {
                matches!(
                    host,
                    "fcm.googleapis.com"
                        | "updates.push.services.mozilla.com"
                        | "web.push.apple.com"
                ) && path.len() >= 12
                    && path
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"_-:.%+/=".contains(&b))
            })
}
async fn push(root: &Path, owner: &str, body: &Value) -> Result<Value, String> {
    let _guard = WRITE.lock().await;
    let mut store: Subscriptions = read_json(root, SUBS)?.unwrap_or_default();
    let method = field(body, "method");
    if method == "unsubscribe" {
        store.list.retain(|_, s| s.owner != owner);
        save_json(root, SUBS, &store)?;
        return Ok(json!({}));
    }
    if contact().is_none() {
        return Err("Set a VAPID contact address and enable the vault first.".into());
    }
    if store.public.is_empty() {
        let keys = tokio::task::spawn_blocking(|| helper(json!({"op":"key"})))
            .await
            .map_err(|_| FAILED)??;
        store.public = field(&keys, "public").to_owned();
        store.private = seal(field(&keys, "private"))?;
    }
    if method == "subscribe" {
        let url = field(body, "endpoint");
        if !endpoint(url) || body["public"] != store.public {
            return Err("Unsupported push service or changed key.".into());
        }
        store.list.insert(
            digest(url),
            Subscriber {
                owner: owner.to_owned(),
                endpoint: seal(url)?,
            },
        );
        if store.list.len() > 8 {
            return Err("Eight browsers are already subscribed.".into());
        }
    }
    save_json(root, SUBS, &store)?;
    Ok(json!({"public":store.public}))
}

pub(crate) async fn tick(app: &App) {
    if !app.unrestricted() || control::maintenance(app.root()) {
        return;
    }
    let Some(address) = contact() else { return };
    let Ok(_guard) = WRITE.try_lock() else { return };
    let Ok(Some(mut store)) = read_json::<Subscriptions>(app.root(), SUBS) else {
        return;
    };
    if store.list.is_empty() {
        return;
    }
    let Ok(Some(links)) = read_json::<Vec<Share>>(app.root(), LINKS) else {
        return;
    };
    let now = Timestamp::now().as_second();
    let ids = links
        .iter()
        .filter(|l| l.until > now)
        .flat_map(|l| l.tiles.iter().map(|t| &t.id))
        .collect::<BTreeSet<_>>();
    if ids.is_empty() {
        return;
    }
    let data = states().await;
    let signature = digest(
        &serde_json::to_string(&ids.iter().map(|id| (id, data.get(*id))).collect::<Vec<_>>())
            .unwrap_or_default(),
    );
    if signature == store.last {
        return;
    }
    let notify = !store.last.is_empty();
    store.last = signature;
    if save_json(app.root(), SUBS, &store).is_err() || !notify {
        return;
    }
    drop(_guard);
    let Ok(private) = unseal(&store.private) else {
        return;
    };
    for (id, s) in store.list {
        if !app.access(move |a| a.portal_owner(&s.owner)).await {
            continue;
        }
        let Ok(url) = unseal(&s.endpoint) else {
            continue;
        };
        if !endpoint(&url) {
            continue;
        }
        let input = json!({"op":"push","endpoint":url,"public":store.public,"private":private,"contact":address});
        let response = tokio::task::spawn_blocking(move || helper(input)).await;
        if let Ok(Ok(reply)) = response
            && matches!(reply["status"].as_i64(), Some(404 | 410))
        {
            let _guard = WRITE.lock().await;
            if let Ok(Some(mut next)) = read_json::<Subscriptions>(app.root(), SUBS)
                && next.list.get(&id).is_some_and(|v| v.endpoint == s.endpoint)
            {
                next.list.remove(&id);
                let _ = save_json(app.root(), SUBS, &next);
            }
        }
    }
}

pub(crate) async fn handle(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !trusted(&headers)
        || headers.contains_key(header::AUTHORIZATION)
        || control::maintenance(app.root())
        || app.maintenance
        || app.access(|a| a.setup_required()).await
    {
        return denied();
    }
    let method = field(&body, "method").to_owned();
    if matches!(method.as_str(), "view" | "status") {
        if !app.unrestricted() {
            return denied();
        }
        return match guest(app.root(), &body).await {
            Ok(data) => Json(data).into_response(),
            Err(_) => fail(StatusCode::NOT_FOUND, UNAVAILABLE),
        };
    }
    let Some(user) = app.user(&headers).await else {
        return denied();
    };
    let name = field(&user, "name").to_owned();
    let account = name.clone();
    let Some(id) = app.access(move |a| a.user_id(&account)).await else {
        return denied();
    };
    let result = if matches!(method.as_str(), "load" | "save") {
        let context = field(&body, "context");
        if user["admin"] != true && user["grants"][context].is_null() {
            return denied();
        }
        prefs(app.root(), &id, &body).await
    } else {
        if user["admin"] != true || !app.unrestricted() {
            return denied();
        }
        let ip = addr.ip().to_string();
        let session = token(&headers);
        tokio::spawn(async move {
            let result = match method.as_str() {
                "references" | "rotate" => rotation::run(&app, session, &body, &ip).await,
                "list" | "share" | "revoke" => links(app.root(), &body).await,
                "pushKey" | "subscribe" | "unsubscribe" => push(app.root(), &id, &body).await,
                _ => return Err(INVALID.into()),
            };
            if !matches!(method.as_str(), "list" | "pushKey") {
                app.log(
                    &name,
                    &format!("portal.{method}"),
                    "default",
                    "",
                    result.is_ok(),
                    &ip,
                )
                .await;
            }
            result
        })
        .await
        .unwrap_or_else(|_| Err("Operation interrupted. Check the current state.".into()))
    };
    match result {
        Ok(data) => Json(data).into_response(),
        Err(e) => fail(StatusCode::BAD_REQUEST, &e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn guest_scope_expiry_and_redaction() {
        let token = "A".repeat(48);
        let mut grant = Share {
            id: "private-id".into(),
            kind: "internal".into(),
            title: "Services".into(),
            hash: digest(&token),
            until: 11,
            tiles: vec![Tile {
                id: "private-id".into(),
                label: "Music".into(),
                url: "https://music.test/".into(),
            }],
        };
        assert!(grant.accepted(&token, false, 10));
        assert!(!grant.accepted(&token, false, 11));
        assert!(!grant.accepted(&token, true, 10));
        assert!(!grant.accepted(&"B".repeat(48), false, 10));
        let states = BTreeMap::from([
            ("private-id".into(), "Running".into()),
            ("other".into(), "Down".into()),
        ]);
        assert_eq!(
            grant.view(&states),
            json!({"kind":"internal","title":"Services","tiles":[{"label":"Music","state":"Running"}]})
        );
        grant.kind = "portal".into();
        assert_eq!(
            grant.view(&states)["tiles"][0]["url"],
            "https://music.test/"
        );
        assert!(grant.view(&BTreeMap::new())["tiles"][0]["url"].is_null());
        grant.kind = "public".into();
        assert!(grant.accepted("", true, 10));
        assert!(!grant.accepted("", false, 10));
    }
    #[test]
    fn safe_display_options() {
        assert!(!valid_url("javascript:alert(1)"));
        assert!(!valid_url("https://embedded:secret@example.test"));
        assert!(!valid_url("https://example.test/?token=abc"));
        assert!(valid_url("http://[::1]:9090/app"));
        assert!(!image("data:image/svg+xml;base64,YQ=="));
        assert!(!colors("#ff0);", "ocean"));
        assert!(!endpoint("https://example.test/xxxxxxxxxxxxxxxxxxxxxx"));
        assert!(endpoint("https://fcm.googleapis.com/fcm/send/xxxxxxxxxxxx"));
    }
}
