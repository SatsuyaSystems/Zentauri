//! Capability-scoped player access. No Docker resources, generic commands, or
//! administrative session are accepted by the player endpoint.
use super::*;
use sha2::{Digest, Sha256};
use storage::game::player_target;
const LINKS: &str = "player-links.json";
const POLICIES: &str = "player-policies.json";
const GONE: &str = "This link is invalid, expired or no longer connected to this server.";
const UNKNOWN: &str = "Player count unavailable.";
static GRANTS: AsyncMutex<()> = AsyncMutex::const_new(());
static POLICY: AsyncMutex<()> = AsyncMutex::const_new(());
type Rows = Vec<Value>;

fn rows(app: &App, file: &str) -> Result<Rows, String> {
    Ok(access::read_json(app.root(), file)?.unwrap_or_default())
}
/// Legacy grants for previous container IDs can refer to the same game data.
pub(crate) async fn forget_game(
    app: &App,
    context: &str,
    id: &str,
    key: &str,
) -> Result<(), String> {
    if context != CTX {
        return Ok(());
    }
    for (lock, file) in [(&GRANTS, LINKS), (&POLICY, POLICIES)] {
        let _guard = lock.lock().await;
        let mut entries = rows(app, file)?;
        let before = entries.len();
        entries.retain(|r| r["id"] != id && r["key"] != key);
        if entries.len() != before {
            access::save_json(app.root(), file, &entries)?;
        }
    }
    Ok(())
}
fn valid_name(s: &str) -> bool {
    (1..=16).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
fn java_count(output: &str) -> Option<usize> {
    let (line, names) = output.trim().split_once(':').unwrap_or((output.trim(), ""));
    let (n, rest) = line.strip_prefix("There are ")?.split_once(' ')?;
    let n: usize = n.parse().ok()?;
    if rest != "players online" {
        let max: usize = rest
            .strip_prefix("of a max of ")?
            .strip_suffix(" players online")?
            .parse()
            .ok()?;
        if max == 0 || n > max {
            return None;
        }
    }
    let names: Vec<_> = names.split(',').map(str::trim).collect();
    if n == 0 {
        return (names == [""]).then_some(0);
    }
    (n == names.len() && names.iter().all(|s| valid_name(s))).then_some(n)
}

async fn observe(app: &App, id: &str, t: &Value) -> Result<Value, String> {
    if t["state"] != "running" || t["health"] == "starting" || t["health"] == "unhealthy" {
        return Err(UNKNOWN.into());
    }
    if t["game"] == "java" {
        let r = storage::action(
            CTX,
            "storage.gameConsole",
            &json!({"container":id,"key":t["key"],"kind":"list"}),
            app.root(),
        )
        .await?;
        let n = java_count(field(&r, "output")).ok_or(UNKNOWN)?;
        return Ok(json!({"count":n,"names":r["players"]}));
    }
    let out = helper("player.count", &json!({"game":t["game"],"id":id})).await?;
    if !out["count"].is_u64() {
        return Err(UNKNOWN.into());
    }
    Ok(out)
}

pub(super) async fn count(app: &App, id: &str) -> Result<u64, String> {
    let target = player_target(CTX, id).await?;
    observe(app, id, &target).await?["count"]
        .as_u64()
        .ok_or_else(|| UNKNOWN.into())
}

fn digest(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}
fn live(r: &Value, t: i64) -> bool {
    r["expires"].as_i64().is_some_and(|e| e > t)
}
fn clean_text(a: &Value, key: &str, max: usize) -> Result<String, String> {
    let v = field(a, key).trim();
    if v.is_empty() || v.len() > max || v.chars().any(|c| c.is_control()) {
        return Err(format!("Check {key}."));
    }
    Ok(v.to_owned())
}
fn snowflake(s: &str) -> bool {
    (17..=20).contains(&s.len())
        && s.bytes().all(|b| b.is_ascii_digit())
        && s.parse::<u64>().is_ok()
}
fn cursor(t: i64) -> u64 {
    ((t as u64 * 1000).saturating_sub(1420070400000)) << 22
}
fn policy(a: &Value, t: &Value) -> Result<Value, String> {
    let channel = field(a, "channel").trim();
    let users: Vec<_> = field(a, "users").split_whitespace().collect();
    if !channel.is_empty()
        && (!snowflake(channel)
            || users.is_empty()
            || users.len() > 25
            || !users.iter().all(|u| snowflake(u)))
    {
        return Err("Supply a Discord channel ID and 1–25 authorized user IDs.".into());
    }
    let quiet = number(a, "quiet", 0, 640, 0)?;
    let busy = number(a, "busy", 0, 640, 0)?;
    if (quiet > 0 || busy > 0) && (quiet < 1 || busy <= quiet) {
        return Err("Set a positive CPU limit and a higher busy limit.".into());
    }
    Ok(
        json!({"id":a["id"],"key":t["key"],"channel":channel,"users":users.join(" "),"botWake":a["botWake"]==true,
        "cursor":cursor(now()+1).to_string(),"history":a["history"]==true,
        "threshold":number(a,"threshold",1,500,1)?,"quiet":quiet,"busy":busy,"samples":[]}),
    )
}

pub(super) async fn admin(app: &App, a: &Value) -> Result<Value, String> {
    let id = field(a, "id");
    let action = field(a, "action");
    let t = player_target(CTX, id).await?;
    if t["key"] != a["key"] {
        return Err(INVALID.into());
    }
    match action {
        "map" | "mods" => {
            let mut out = storage::game::player_files(CTX, id, field(&t, "key"), a).await?;
            out["env"] = helper("player.runtime", &json!({"id":id})).await?["env"].clone();
            return Ok(out);
        }
        "downloads" => return helper("player.downloads", &json!({"hashes":a["hashes"]})).await,
        "policy" => {
            let _guard = POLICY.lock().await;
            let mut ps = rows(app, POLICIES)?;
            let mut p = policy(a, &t)?;
            if p["history"] == true
                && let Some(old) = ps.iter().find(|r| r["id"] == id && r["key"] == t["key"])
            {
                p["samples"] = old["samples"].clone()
            }
            ps.retain(|r| r["id"] != id);
            if p["history"] == true || p["channel"] != "" || p["busy"] != 0 {
                if ps.len() >= 32
                    || (p["channel"] != "" && ps.iter().any(|r| r["channel"] == p["channel"]))
                {
                    return Err("Choose a dedicated channel and at most 32 player policies.".into());
                }
                ps.push(p);
            }
            access::save_json(app.root(), POLICIES, &ps)?;
        }
        _ => (),
    }
    let _guard = GRANTS.lock().await;
    let mut links = rows(app, LINKS)?;
    links.retain(|r| live(r, now()));
    let mut token = String::new();
    if action == "create" {
        if links.len() >= 128 {
            return Err("Revoke an existing link before issuing another.".into());
        }
        token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        links.push(json!({"id":id,"key":t["key"],"digest":digest(&token),"grant":Uuid::new_v4().simple().to_string(),
           "title":clean_text(a,"title",80)?,"address":clean_text(a,"address",255)?,
           "expires":now()+3600*number(a,"hours",1,720,24)?,"wake":a["wake"]==true,
           "whitelist":t["game"]=="java"&&a["whitelist"]==true,"requests":[]}));
    } else if matches!(action, "revoke" | "approve" | "reject") {
        let idx = links
            .iter()
            .position(|r| r["id"] == id && r["grant"] == a["grant"] && r["key"] == t["key"])
            .ok_or(GONE)?;
        if action == "revoke" {
            links.remove(idx);
        } else {
            let requests = links[idx]["requests"].as_array_mut().ok_or(GONE)?;
            let i = requests
                .iter()
                .position(|r| r["player"] == a["player"])
                .ok_or(GONE)?;
            if action == "approve" {
                let result = storage::action(
                    CTX,
                    "storage.gameConsole",
                    &json!({"container":id,"key":t["key"],"kind":"allow","player":a["player"]}),
                    app.root(),
                )
                .await?;
                let output = field(&result, "output").to_lowercase();
                if !output.contains("added") && !output.contains("already") {
                    return Err("Whitelist change unconfirmed. Check RCON before retrying.".into());
                }
            }
            requests.remove(i);
        }
    } else if !matches!(action, "policy" | "list") {
        return Err(INVALID.into());
    }
    if action != "list" {
        access::save_json(app.root(), LINKS, &links)?;
    }
    links.retain(|r| r["id"] == id && r["key"] == t["key"]);
    for r in &mut links {
        r.as_object_mut().unwrap().remove("digest");
    }
    let p = rows(app, POLICIES)?
        .into_iter()
        .find(|r| r["id"] == id && r["key"] == t["key"]);
    Ok(
        json!({"token":token,"links":links,"policy":p,"botAvailable":std::path::Path::new("/run/secrets/zentauri-game-bot").is_file()}),
    )
}

static WAKE: AsyncMutex<std::collections::BTreeMap<String, i64>> =
    AsyncMutex::const_new(std::collections::BTreeMap::new());
async fn wake(app: &App, id: &str, t: &Value, actor: &str) -> Result<(), String> {
    let mut previous = WAKE.lock().await;
    previous.retain(|_, at| *at + 120 > now());
    if !matches!(field(t, "state"), "created" | "exited")
        || previous.contains_key(id)
        || crate::control::maintenance(app.root())
        || !allowed(app)
    {
        return Err("Server is already starting, running or under maintenance.".into());
    }
    let current = player_target(CTX, id).await.map_err(|_| GONE)?;
    if current["key"] != t["key"] || current["state"] != t["state"] {
        return Err(GONE.into());
    }
    previous.insert(id.to_owned(), now());
    let args = json!({"id":id,"ids":[id]});
    let ok = crate::resilience::verify(CTX, &args).await.is_ok()
        && engine::action(CTX, "container.start", &json!({"id":id}))
            .await
            .is_ok();
    app.log(actor, "game.wake", CTX, id, ok, "players").await;
    if ok {
        Ok(())
    } else {
        Err("Start blocked or failed. Contact the administrator.".into())
    }
}

async fn player(app: &App, a: &Value) -> Result<Value, String> {
    let token = field(a, "token");
    if !engine::full_id(token) {
        return Err(GONE.into());
    }
    let hash = digest(token);
    let guard = GRANTS.lock().await;
    let mut links = rows(app, LINKS).map_err(|_| GONE)?;
    let r = links
        .iter_mut()
        .find(|r| r["digest"] == hash && live(r, now()))
        .ok_or(GONE)?;
    let id = field(r, "id").to_owned();
    let t = player_target(CTX, &id).await.map_err(|_| GONE)?;
    if r["key"] != t["key"] || !live(r, now()) {
        return Err(GONE.into());
    }
    match field(a, "action") {
        "request" if r["whitelist"] == true => {
            let name = field(a, "player");
            let requests = r["requests"].as_array_mut().ok_or(GONE)?;
            if !valid_name(name) || requests.len() >= 25 {
                return Err(
                    "Use a Java player name or ask the administrator to review pending requests."
                        .into(),
                );
            }
            if !requests
                .iter()
                .any(|r| field(r, "player").eq_ignore_ascii_case(name))
            {
                requests.push(json!({"player":name,"at":now()}));
                access::save_json(app.root(), LINKS, &links).map_err(|_| GONE)?;
            }
            return Ok(json!({"sent":true}));
        }
        "wake" if r["wake"] == true => {
            wake(app, &id, &t, "Player link").await?;
            return Ok(json!({"started":true}));
        }
        "status" => (),
        _ => return Err(GONE.into()),
    }
    let mut out = json!({"title":r["title"],"address":r["address"],"wake":r["wake"],"whitelist":r["whitelist"],"state":t["state"],"health":t["health"]});
    drop(guard);
    out["count"] = observe(app, &id, &t).await.unwrap_or_default()["count"].clone();
    Ok(out)
}

pub async fn play(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !trusted(&headers)
        || !allowed(&app)
        || app.maintenance
        || app.access(|a| a.setup_required()).await
    {
        return denied();
    }
    {
        static LIMIT: AsyncMutex<std::collections::BTreeMap<std::net::IpAddr, (i64, usize)>> =
            AsyncMutex::const_new(std::collections::BTreeMap::new());
        let mut clients = LIMIT.lock().await;
        clients.retain(|_, (time, _)| *time + 60 > now());
        if clients.len() >= 1024 {
            return denied();
        }
        let slot = clients.entry(addr.ip()).or_insert((now(), 0));
        slot.1 += 1;
        if slot.1 > 40 {
            return fail(
                StatusCode::TOO_MANY_REQUESTS,
                "Wait a minute before retrying.",
            );
        }
    }
    match player(&app, &body).await {
        Ok(value) => Json(value).into_response(),
        Err(e) => fail(StatusCode::BAD_REQUEST, &e),
    }
}

async fn bot(app: &App, p: &mut Value, t: &Value) -> Result<(), String> {
    let id = field(p, "id").to_owned();
    let start = field(p, "cursor")
        .parse::<u64>()
        .unwrap_or_default()
        .max(cursor(now() - 150));
    let out = helper(
        "player.poll",
        &json!({"channel":p["channel"],"cursor":start.to_string()}),
    )
    .await?;
    p["cursor"] = out["cursor"].clone();
    let selected = out["commands"].as_array().and_then(|items| {
        items
            .iter()
            .filter(|m| {
                field(p, "users")
                    .split_whitespace()
                    .any(|u| u == field(m, "user"))
                    && field(m, "cursor").parse::<u64>().is_ok_and(|at| at > start)
                    && (m["action"] == "status" || (m["action"] == "wake" && p["botWake"] == true))
            })
            .max_by_key(|m| field(m, "cursor").parse::<u64>().unwrap_or(0))
    });
    if let Some(cmd) = selected {
        let text = if cmd["action"] == "wake" {
            if wake(app, &id, t, "Discord bot").await.is_ok() {
                "Starting server.".to_owned()
            } else {
                "Start skipped or blocked.".to_owned()
            }
        } else {
            format!(
                "Server {} · players {}",
                field(t, "state"),
                count(app, &id)
                    .await
                    .map(|n| n.to_string())
                    .unwrap_or_else(|_| "unknown".into())
            )
        };
        helper("player.reply", &json!({"channel":p["channel"],"text":text})).await?;
    }
    Ok(())
}

async fn process(app: &App, p: &mut Value) -> Result<&'static str, String> {
    let id = field(p, "id").to_owned();
    let t = player_target(CTX, &id).await?;
    if t["key"] != p["key"] {
        return Err(INVALID.into());
    }
    if p["channel"] != "" {
        p["botState"] = json!(if bot(app, p, &t).await.is_ok() {
            "Connected"
        } else {
            "Check bot permissions, token and channel"
        });
    }
    if t["state"] != "running" {
        return Ok("Waiting for server");
    }
    if p["history"] != true && p["busy"] == 0 {
        return Ok("Listening");
    }
    let mut observation = observe(app, &id, &t).await?;
    let players = observation["count"].as_i64().ok_or(UNKNOWN)?;
    if p["history"] == true {
        observation["at"] = json!(now());
        if let Some(names) = observation["names"].as_array_mut() {
            names.truncate(100)
        }
        let items = p["samples"].as_array_mut().ok_or(INVALID)?;
        items.push(observation);
        if items.len() > 360 {
            items.remove(0);
        }
    }
    if p["busy"] != 0 {
        let v = if players >= p["threshold"].as_i64().ok_or(INVALID)? {
            number(p, "busy", 1, 640, 0)?
        } else {
            number(p, "quiet", 1, 640, 0)?
        };
        let runtime = helper("player.runtime", &json!({"id":id})).await?;
        if runtime["cpus"] != v * 100000000 && !crate::control::maintenance(app.root()) {
            crate::resilience::verify(CTX, &json!({"ids":[id]})).await?;
            let limit = format!("{:.1}", v as f64 / 10.);
            let result = engine::run(
                Some(CTX),
                &["container", "update", "--cpus", &limit, &id],
                None,
                20,
            )
            .await;
            app.log(
                "Player profile",
                "game.cpu",
                CTX,
                &id,
                result.is_ok(),
                "scheduler",
            )
            .await;
            result?;
        }
    }
    Ok("Monitoring")
}

pub(super) async fn tick(app: &App) {
    let Ok(_lock) = POLICY.try_lock() else { return };
    let Ok(mut ps) = rows(app, POLICIES) else {
        return;
    };
    let mut changed = false;
    for p in &mut ps {
        if crate::control::maintenance(app.root()) {
            break;
        }
        if p["at"].as_i64().is_some_and(|last| last + 50 > now()) {
            continue;
        }
        p["state"] = json!(
            process(app, p)
                .await
                .unwrap_or("Unavailable · check target, permissions or player query")
        );
        p["at"] = json!(now());
        changed = true;
    }
    if changed {
        let _ = access::save_json(app.root(), POLICIES, &ps);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn require_exact_idle_response() {
        assert_eq!(
            java_count("There are 0 of a max of 10 players online: "),
            Some(0)
        );
        assert_eq!(
            java_count("There are 1 of a max of 20 players online: Ada"),
            Some(1)
        );
        for s in [
            "Error: There are 0 of a max of 10 players online",
            "There are 0 players online: Ada",
            "There are 0 of a max of ",
            "",
            "There are 0 of a max of 0 players online:",
        ] {
            assert_eq!(java_count(s), None)
        }
    }
    #[test]
    fn expiry_and_bot_validation() {
        assert!(!live(&json!({"expires":29}), 29));
        assert!(live(&json!({"expires":30}), 29));
        assert!(
            policy(
                &json!({"channel":"12345678901234567","users":"*"}),
                &Value::Null
            )
            .is_err()
        );
        assert!(policy(&json!({"quiet":50,"busy":20}), &Value::Null).is_err());
        assert!(!valid_name("A\nop player"));
        assert_ne!(digest("a"), digest("b"));
    }
}
