//! Browser-only bridge to the optional local HTTPS controller. The socket,
//! command names and request fields never come from Docker context metadata.
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    time::timeout,
};

const LIMIT: usize = 128 * 1024;
const DEADLINE: Duration = Duration::from_secs(20);
const UNAVAILABLE: &str =
    "The home access service is unavailable. Check the local service and its control socket.";
const INVALID: &str = "Check the home access settings and refresh the current configuration.";
const PROTOCOL: &str = "The home access service returned an invalid response.";
const TIMEOUT: &str = "The home access service timed out. Refresh the status before trying again.";

pub(super) fn known(op: &str) -> bool {
    matches!(op, "home.status" | "home.scan" | "home.save" | "home.renew")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Settings {
    enabled: bool,
    interface: String,
    network_id: String,
    port: u16,
    hostname: String,
    revision: String,
}

fn identifier(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn hostname(value: &str) -> bool {
    value.strip_suffix(".local").is_some_and(|label| {
        (1..=63).contains(&label.len())
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

fn request(op: &str, args: &Value) -> Result<Vec<u8>, String> {
    let empty = json!({});
    let args = if op == "home.status" && args.is_null() {
        &empty
    } else {
        args
    };
    let fields = args.as_object().ok_or(INVALID)?;
    match op {
        "home.status" | "home.scan" if fields.is_empty() => (),
        "home.renew" if fields.len() == 1 && args["revision"].as_str().is_some_and(identifier) => {
            ()
        }
        "home.save" => {
            let settings: Settings = serde_json::from_value(args.clone()).map_err(|_| INVALID)?;
            if !identifier(&settings.revision)
                || !(identifier(&settings.network_id)
                    || !settings.enabled && settings.network_id.is_empty())
                || settings.enabled && settings.interface.is_empty()
                || settings.interface.len() > 15
                || matches!(settings.interface.as_str(), "." | "..")
                || !settings
                    .interface
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
            {
                return Err(INVALID.into());
            }
            if settings.port < 1024 || settings.port == 7878 {
                return Err("Choose a port from 1024 to 65535 other than 7878.".into());
            }
            if !hostname(&settings.hostname) {
                return Err("Use a lowercase local hostname such as zentauri.local.".into());
            }
        }
        _ => return Err(INVALID.into()),
    }
    let mut line = serde_json::to_vec(&json!({"op":op,"args":args})).map_err(|_| INVALID)?;
    line.push(b'\n');
    Ok(line)
}

// Unit and router tests always use isolated socket pairs, even on an
// installation which is already running a real home access service.
#[cfg(test)]
tokio::task_local! {
    pub(super) static TEST_CONNECTION: std::cell::RefCell<Option<UnixStream>>;
}

#[cfg(test)]
fn test_stream() -> Option<UnixStream> {
    TEST_CONNECTION
        .try_with(|slot| slot.borrow_mut().take())
        .ok()
        .flatten()
}

async fn connect() -> Result<UnixStream, &'static str> {
    #[cfg(test)]
    {
        test_stream().ok_or(UNAVAILABLE)
    }
    #[cfg(not(test))]
    {
        UnixStream::connect("/run/zentauri-home/control.sock")
            .await
            .map_err(|_| UNAVAILABLE)
    }
}

fn managed() -> bool {
    !cfg!(test) && std::env::var("ZENTAURI_MANAGE_HOME").as_deref() == Ok("1")
}

// Only this fixed local helper sees the engine socket. Never forward a
// browser-selected Docker context, command, image or host path.
async fn local(line: &[u8]) -> Result<Value, &'static str> {
    use std::process::Stdio;
    let mut child = tokio::process::Command::new("python3")
        .args(["-B", "/app/lifecycle.py"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    child
        .stdin
        .take()
        .ok_or(UNAVAILABLE)?
        .write_all(line)
        .await
        .map_err(|_| UNAVAILABLE)?;
    let output = child.wait_with_output().await.map_err(|_| UNAVAILABLE)?;
    if !output.status.success() || output.stdout.len() > LIMIT {
        return Err(UNAVAILABLE);
    }
    parse(&output.stdout)
}

pub(super) async fn sync(event: &'static str) {
    if managed() {
        let line = json!({"op":event}).to_string();
        match timeout(DEADLINE, local(line.as_bytes())).await {
            Ok(Ok(reply)) if reply.get("error").is_none() => (),
            _ => eprintln!("Home access {event} failed. Check Network access in Settings."),
        }
    }
}

async fn exchange(line: &[u8]) -> Result<Value, &'static str> {
    if managed() {
        return local(line).await;
    }
    let mut socket = connect().await?;
    socket.write_all(line).await.map_err(|_| UNAVAILABLE)?;
    let mut reply = Vec::new();
    let mut reader = BufReader::new(socket.take((LIMIT + 1) as u64));
    reader
        .read_until(b'\n', &mut reply)
        .await
        .map_err(|_| UNAVAILABLE)?;
    if reply.pop() != Some(b'\n') {
        return Err(PROTOCOL);
    }
    parse(&reply)
}

fn parse(reply: &[u8]) -> Result<Value, &'static str> {
    let value: Value = serde_json::from_slice(reply).map_err(|_| PROTOCOL)?;
    if !value.is_object() {
        return Err(PROTOCOL);
    }
    Ok(value)
}

pub(super) async fn action(op: &str, args: &Value) -> Result<Value, String> {
    let line = request(op, args)?;
    let result = timeout(DEADLINE, exchange(&line))
        .await
        .unwrap_or(Err(TIMEOUT));
    match result {
        Err(reason) if op == "home.status" => Ok(json!({"available":false,"reason":reason})),
        Err(reason) => Err(reason.into()),
        Ok(value) if value.get("error").is_some() => {
            let message = value["error"]
                .as_str()
                .filter(|s| {
                    !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
                })
                .unwrap_or(PROTOCOL);
            Err(message.into())
        }
        Ok(value) if op != "home.status" && value["available"] == false => Err(UNAVAILABLE.into()),
        Ok(value) => Ok(value),
    }
}

// Changing or disabling the LAN listener can close this very HTTP request.
// Finish the bounded controller exchange and record the outcome independently.
pub(super) fn commit(
    app: super::Shared,
    command: super::Request,
    actor: String,
    ip: String,
) -> tokio::task::JoinHandle<Result<Value, String>> {
    let task = async move {
        let result = action(&command.op, &command.args).await;
        app.log(&actor, &command.op, "", "", result.is_ok(), &ip)
            .await;
        result
    };
    #[cfg(test)]
    let task = TEST_CONNECTION.scope(std::cell::RefCell::new(test_stream()), task);
    tokio::spawn(task)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    fn settings() -> Value {
        json!({
            "enabled":true, "interface":"wlan0", "networkId":"ab".repeat(16),
            "port":8443, "hostname":"zentauri-1.local", "revision":"e0".repeat(16),
        })
    }

    #[test]
    fn exact_requests_only() {
        let config = settings();
        for (op, args) in [
            ("home.status", json!({})),
            ("home.renew", json!({"revision":config["revision"]})),
            ("home.save", config.clone()),
        ] {
            let bytes = request(op, &args).unwrap();
            assert_eq!(bytes.last(), Some(&b'\n'));
            assert_eq!(
                serde_json::from_slice::<Value>(&bytes).unwrap(),
                json!({"op":op,"args":args})
            );
        }
        assert!(request("home.unknown", &json!({})).is_err());
        assert!(request("home.status", &config).is_err());
        assert!(request("home.scan", &config).is_err());
        assert!(request("home.renew", &config).is_err());
        assert!(request("home.renew", &json!({"revision":"0".repeat(31)})).is_err());
        for field in config.as_object().unwrap().keys() {
            let mut missing = config.clone();
            missing.as_object_mut().unwrap().remove(field);
            assert!(request("home.save", &missing).is_err());
        }
    }

    #[test]
    fn validate_network_and_hostname_before_contacting_the_controller() {
        for (key, bad) in [
            ("extra", json!(false)),
            ("interface", json!("")),
            ("interface", json!("wlan0/1")),
            ("interface", json!(".")),
            ("interface", json!("..")),
            ("interface", json!("x".repeat(16))),
            ("networkId", json!("")),
            ("networkId", json!("A".repeat(32))),
            ("revision", json!("g".repeat(32))),
            ("enabled", json!(1)),
            ("port", json!(7878)),
            ("port", json!(1023)),
            ("port", json!(65536)),
            ("port", json!(8443.5)),
            ("port", json!("8443")),
            ("hostname", json!("A.local")),
            ("hostname", json!("name.local.")),
            ("hostname", json!(".local")),
            ("hostname", json!("-a.local")),
            ("hostname", json!("a-.local")),
            ("hostname", json!("a.b.local")),
            ("hostname", json!(format!("{}.local", "a".repeat(64)))),
        ] {
            let mut args = settings();
            args[key] = bad;
            assert!(request("home.save", &args).is_err(), "{key}");
        }
        let mut args = settings();
        args["enabled"] = json!(false);
        args["networkId"] = json!("");
        args["interface"] = json!("");
        args["hostname"] = json!(format!("{}.local", "a".repeat(63)));
        for port in [1024, 65535] {
            args["port"] = json!(port);
            assert!(request("home.save", &args).is_ok());
        }
    }

    async fn reply(bytes: &[u8]) -> Result<Value, String> {
        let (client, mut server) = UnixStream::pair().unwrap();
        let daemon = async {
            let mut line = String::new();
            BufReader::new(&mut server)
                .read_line(&mut line)
                .await
                .unwrap();
            assert_eq!(line.as_bytes(), request("home.status", &json!({})).unwrap());
            let _ = server.write_all(bytes).await;
            let _ = server.shutdown().await;
        };
        let args = Value::Null;
        let request =
            TEST_CONNECTION.scope(RefCell::new(Some(client)), action("home.status", &args));
        let (_, result) = tokio::join!(daemon, request);
        result
    }

    #[tokio::test]
    async fn bounded_newline_protocol_and_safe_failures() {
        assert_eq!(
            reply(b"{\"available\":true}\n").await.unwrap(),
            json!({"available":true})
        );
        assert_eq!(
            reply(b"{\"error\":\"Refresh the configuration.\"}\n")
                .await
                .unwrap_err(),
            "Refresh the configuration."
        );
        for bad in [b"{}".as_slice(), b"broken\n", b"[]\n", b"{}{}\n"] {
            assert_eq!(reply(bad).await.unwrap()["available"], false);
        }
        let huge = format!("{{\"message\":\"{}\"}}\n", "x".repeat(LIMIT));
        assert_eq!(reply(huge.as_bytes()).await.unwrap()["available"], false);
        assert_eq!(
            action("home.status", &json!({})).await.unwrap()["available"],
            false
        );
        assert!(action("home.save", &settings()).await.is_err());
    }
}
