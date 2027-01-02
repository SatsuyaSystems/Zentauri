//! Explicit Discord opt-in tied to the current storage identity and server name.
use super::*;

const FILE: &str = "game-alerts.json";
#[derive(Serialize, Deserialize)]
struct Rule {
    context: String,
    name: String,
    key: String,
    joins: bool,
    #[serde(default)]
    players: Option<Vec<String>>,
    #[serde(default)]
    last: i64,
}

fn rules(root: &Path) -> Result<Vec<Rule>> {
    Ok(read_json(root, FILE)?.unwrap_or_default())
}

pub(super) fn status(root: &Path, context: &str, server: &Server) -> Result<Value> {
    Ok(rules(root)?
        .into_iter()
        .find(|r| r.context == context && r.key == server.key && r.name == server.name)
        .map_or(Value::Null, |r| json!({"joins":r.joins})))
}

pub(super) fn set(root: &Path, context: &str, server: &Server, args: &Value) -> Result<()> {
    let enabled = args["enabled"].as_bool().ok_or(CHANGED)?;
    let mut list = rules(root)?;
    list.retain(|r| r.context != context || r.key != server.key || r.name != server.name);
    if enabled {
        if list.len() >= 64 {
            return Err("Use up to 64 game alert rules.".into());
        }
        let channels: Value = read_json(root, "automation.json")?.unwrap_or(Value::Null);
        if channels.get("discord").is_none() {
            return Err("Connect Discord under Settings → Alert delivery first.".into());
        }
        list.push(Rule {
            context: context.into(),
            name: server.name.clone(),
            key: server.key.clone(),
            joins: server.game == "java" && args["joins"] == true,
            players: None,
            last: 0,
        });
    }
    save_json(root, FILE, &list)
}

fn send(root: &Path, r: &Rule, message: &str) {
    let text = format!("Zentauri · {} · {}", r.name, message);
    let path = root.to_owned();
    tokio::spawn(async move { crate::integrations::notify_discord(&path, &text).await });
}

pub(super) fn event(root: &Path, context: &str, key: &str, name: &str, message: &str) {
    if let Some(r) = rules(root).ok().and_then(|list| {
        list.into_iter()
            .find(|r| r.context == context && r.key == key && r.name == name)
    }) {
        send(root, &r, message)
    }
}

pub(super) async fn tick(root: &Path) -> Result<()> {
    let mut list = rules(root)?;
    // Bound RCON work per scheduler pass. Never keep raw console responses.
    let mut pending = list
        .iter_mut()
        .filter(|r| r.joins && r.last <= now() - 45)
        .collect::<Vec<_>>();
    if pending.is_empty() {
        return Ok(());
    }
    pending.sort_by_key(|r| r.last);
    for r in pending.into_iter().take(3) {
        r.last = now();
        let sample = async {
            let s = Server::inspect(&r.context, &r.name).await.ok()?;
            if s.key != r.key || s.name != r.name || s.game != "java" || !s.running {
                return None;
            }
            let output = console::send(&r.context, &s, "list").await.ok()?;
            if !output.starts_with("There are ") || !output.contains(" online") {
                return None;
            }
            let names = console::players(&output)
                .into_iter()
                .map(str::to_owned)
                .collect::<Vec<_>>();
            if names.is_empty() && !output.starts_with("There are 0 ") {
                return None;
            }
            Some(names)
        };
        let Ok(Some(players)) = timeout(Duration::from_secs(5), sample).await else {
            continue;
        };
        if let Some(old) = r.players.as_ref() {
            let joined = players
                .iter()
                .filter(|name| !old.contains(name))
                .take(25)
                .cloned()
                .collect::<Vec<_>>();
            if !joined.is_empty() {
                send(root, r, &format!("Players joined · {}", joined.join(", ")))
            }
        }
        r.players = Some(players);
    }
    save_json(root, FILE, &list)
}
