use crate::{access, field};
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, sync::Semaphore, time::timeout};

const FILE: &str = "automation.json";
static JOBS: Semaphore = Semaphore::const_new(4);
pub async fn run(op: &str, args: Value) -> Result<Value, String> {
    let _slot = JOBS
        .try_acquire()
        .map_err(|_| "Connectors are busy. Try again shortly.")?;
    let error = if op == "registry" {
        "Unable to browse this registry. Check credentials, TLS and repository path. The registry must support the v2 catalog or tags endpoint."
    } else {
        "Notification delivery failed. Check the provider settings."
    };
    let task = async {
        let mut child = Command::new("python3")
            .args([
                "-I",
                "-B",
                "-c",
                include_str!("../scripts/connectors.py"),
                op,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| "Python 3 is required for connectors.")?;
        child
            .stdin
            .take()
            .unwrap()
            .write_all(args.to_string().as_bytes())
            .await
            .map_err(|_| error)?;
        let result = child.wait_with_output().await.map_err(|_| error)?;
        if !result.status.success() {
            return Err(error.to_string());
        }
        serde_json::from_slice(&result.stdout).map_err(|_| error.into())
    };
    timeout(Duration::from_secs(65), task)
        .await
        .map_err(|_| "Connector timed out.")?
}
fn config(root: &Path) -> Result<Value, String> {
    Ok(access::read_json(root, FILE)?.unwrap_or_else(|| json!({})))
}
fn validate(kind: &str, a: &Value) -> Result<Value, String> {
    let invalid = "Check the channel address and credentials.";
    let mut profile = json!({});
    let keys = match kind {
        "discord" => {
            let link = field(a, "webhook")
                .strip_prefix("https://discord.com/api/webhooks/")
                .ok_or(invalid)?;
            if !link.contains('/')
                || !link
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"/_-.".contains(&b))
            {
                return Err(invalid.into());
            }
            vec!["webhook"]
        }
        "telegram" => {
            let token = field(a, "token");
            if !token.contains(':')
                || !token
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b":_-".contains(&b))
            {
                return Err(invalid.into());
            }
            vec!["token", "chat"]
        }
        "gotify" | "ntfy" => {
            let uri = field(a, "endpoint")
                .parse::<axum::http::Uri>()
                .map_err(|_| invalid)?;
            if uri.scheme_str() != Some("https")
                || uri.host().is_none()
                || uri.authority().is_none_or(|v| v.as_str().contains('@'))
                || uri.query().is_some()
                || uri.path().contains("//")
            {
                return Err(invalid.into());
            }
            if kind == "ntfy" {
                let topic = field(a, "topic");
                if topic.len() > 64
                    || !topic
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
                {
                    return Err(invalid.into());
                }
                let mut keys = vec!["endpoint", "topic"];
                if !field(a, "token").is_empty() {
                    keys.push("token")
                }
                keys
            } else {
                vec!["endpoint", "token"]
            }
        }
        "email" => {
            if !crate::engine::valid_registry(field(a, "host"))
                || !matches!(field(a, "port"), "465" | "587" | "25" | "2525")
                || !field(a, "sender").contains('@')
                || !field(a, "recipient").contains('@')
            {
                return Err(invalid.into());
            }
            let mut keys = vec!["host", "port", "sender", "recipient"];
            if !field(a, "user").is_empty() {
                keys.extend(["user", "password"])
            }
            keys
        }
        _ => return Err("Select a delivery channel.".into()),
    };
    for key in keys {
        let value = field(a, key);
        if value.is_empty() || value.len() > 2048 || value.chars().any(char::is_control) {
            return Err(invalid.into());
        }
        profile[key] = json!(value);
    }
    Ok(profile)
}
async fn deliver(channels: Value, message: &str) -> Result<(), String> {
    let result = run("notify", json!({"channels":channels,"message":message})).await?;
    if result["failed"] != json!([]) {
        return Err(format!("Delivery failed for {}.", result["failed"]));
    }
    Ok(())
}
pub(crate) async fn discord_only(root: &Path, message: &str) -> Result<(), String> {
    let channels = config(root)?;
    let channel = channels
        .get("discord")
        .ok_or("Configure Discord notifications first.")?;
    deliver(json!({"discord":channel}), message).await
}
pub(crate) async fn notify_discord(root: &Path, message: &str) {
    if let Ok(channels) = config(root)
        && let Some(channel) = channels.get("discord")
        && deliver(json!({"discord":channel}), message).await.is_err()
    {
        eprintln!("Game notification delivery failed.")
    }
}
pub async fn send_alert(root: &Path, message: &str) -> Result<(), String> {
    let channels = config(root)?;
    if !channels.as_object().is_some_and(|o| !o.is_empty()) {
        return Err("Configure a notification channel first.".into());
    }
    deliver(channels, message).await
}
pub async fn notify(root: &Path, message: &str) {
    if let Ok(channels) = config(root)
        && channels.as_object().is_some_and(|o| !o.is_empty())
        && let Err(e) = deliver(channels, message).await
    {
        eprintln!("Zentauri notification: {e}")
    }
}
pub async fn action(root: &Path, op: &str, a: &Value) -> Result<Value, String> {
    let mut settings = config(root)?;
    let name = field(a, "name");
    match op {
        "notify.status" => {
            return Ok(json!(
                settings
                    .as_object()
                    .ok_or("Invalid channel configuration.")?
                    .keys()
                    .collect::<Vec<_>>()
            ));
        }
        "notify.test" if settings.get(name).is_some() => {
            deliver(
                json!({name:settings[name]}),
                "Zentauri test notification. Your Docker alerts are connected.",
            )
            .await?
        }
        "notify.save" => {
            settings[name] = validate(name, a)?;
            access::save_json(root, FILE, &settings)?;
        }
        "notify.disconnect" => {
            settings
                .as_object_mut()
                .ok_or("Invalid configuration.")?
                .remove(name);
            access::save_json(root, FILE, &settings)?;
        }
        _ => return Err("Choose a configured channel.".into()),
    }
    Ok(json!({}))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn secrets_are_not_returned() {
        assert!(
            validate(
                "discord",
                &json!({"webhook":"https://discord.com.other/webhooks/123/token"})
            )
            .is_err()
        );
        assert!(validate("telegram", &json!({"token":"123:xyz","chat":"456"})).is_ok());
        assert!(
            validate(
                "email",
                &json!({"host":"smtp.local","port":"25","sender":"a@b","recipient":"bad\nr@b"})
            )
            .is_err()
        );
    }
}
