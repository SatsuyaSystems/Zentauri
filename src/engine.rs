//! Docker CLI adapter for local and named Docker contexts.
//! Keep the command vocabulary here, never pass through arbitrary CLI flags.

use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    ffi::OsStr,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};

type Result<T> = std::result::Result<T, String>;
const READ_TIMEOUT: u64 = 20;
const MUTATION_TIMEOUT: u64 = 90;
const PULL_TIMEOUT: u64 = 600;
static PROCESSES: Semaphore = Semaphore::const_new(24);

pub(crate) fn valid_name(s: &str) -> bool {
    s.len() <= 255
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn text<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    args[key]
        .as_str()
        .filter(|s| !s.is_empty() && !s.contains('\0'))
        .ok_or_else(|| format!("Missing or invalid {key}."))
}

pub(crate) fn name<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    let s = text(args, key)?;
    if !valid_name(s) {
        return Err(format!(
            "Invalid {key}. Use letters, numbers, underscores, dots or hyphens."
        ));
    }
    Ok(s)
}

async fn capture(stream: impl AsyncRead + Unpin, limit: u64) -> Result<String> {
    let mut buffer = vec![];
    stream
        .take(limit + 1)
        .read_to_end(&mut buffer)
        .await
        .map_err(|e| e.to_string())?;
    if buffer.len() as u64 > limit {
        return Err("Docker output exceeded the size limit.".into());
    }
    Ok(String::from_utf8_lossy(&buffer).into_owned())
}

// Bound both the runtime and memory consumed by each command, including logs.
// Secrets (registry passwords and container environment) only travel over stdin.
pub(crate) async fn run(
    context: Option<&str>,
    args: &[impl AsRef<OsStr>],
    input: Option<&str>,
    seconds: u64,
) -> Result<(String, String)> {
    let mut command = Command::new("docker");
    crate::access::accounts::configure(&mut command);
    if let Some(context) = context {
        if !valid_name(context) {
            return Err("Invalid Docker context.".into());
        }
        command.args(["--context", context]);
    }
    command
        .args(args)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    timeout(Duration::from_secs(seconds), async {
        let _slot = PROCESSES.acquire().await.map_err(|e| e.to_string())?;
        let mut child = command
            .spawn()
            .map_err(|e| format!("Cannot start Docker CLI: {e}"))?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let write_input = async move {
            if let (Some(mut pipe), Some(value)) = (stdin, input) {
                pipe.write_all(value.as_bytes())
                    .await
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        };
        let (out, err, status, ()) = tokio::try_join!(
            capture(stdout, 16 * 1024 * 1024),
            capture(stderr, 4 * 1024 * 1024),
            async { child.wait().await.map_err(|e| e.to_string()) },
            write_input,
        )?;
        if !status.success() {
            let detail: String = err.trim().chars().take(2048).collect();
            return Err(if detail.is_empty() {
                format!("Docker exited with {status}.")
            } else {
                detail
            });
        }
        Ok((out, err))
    })
    .await
    .map_err(|_| "Docker timed out. Refresh to check the current state.".to_owned())?
}

pub(crate) async fn read(context: &str, args: &[&str]) -> Result<String> {
    Ok(run(Some(context), args, None, READ_TIMEOUT).await?.0)
}

pub async fn contexts() -> Result<Vec<String>> {
    let (list, _) = run(None, &["context", "ls", "--quiet"], None, READ_TIMEOUT).await?;
    Ok(list
        .lines()
        .filter(|s| valid_name(s))
        .map(str::to_owned)
        .collect())
}

fn field<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

fn parse_json(raw: &str) -> Result<Value> {
    serde_json::from_str(raw).map_err(|e| format!("Unexpected response from Docker: {e}"))
}

pub(crate) async fn rows(context: &str, args: &[&str]) -> Result<Vec<Value>> {
    read(context, args)
        .await?
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(parse_json)
        .collect()
}

// The CLI renders image sizes using powers of 1000 and memory using powers of 1024.
pub(crate) fn bytes(raw: &str) -> u64 {
    let raw = raw.trim();
    let (value, units) = raw.split_at(
        raw.find(|c: char| !c.is_ascii_digit() && c != '.')
            .unwrap_or(raw.len()),
    );
    let exponent = match units.trim().to_ascii_lowercase().as_str() {
        "b" | "" => 0,
        "kb" | "kib" => 1,
        "mb" | "mib" => 2,
        "gb" | "gib" => 3,
        "tb" | "tib" => 4,
        "pb" | "pib" => 5,
        _ => return 0,
    };
    let base: f64 = if units.contains(['i', 'I']) {
        1024.0
    } else {
        1000.0
    };
    (value.parse::<f64>().unwrap_or_default() * base.powi(exponent)).round() as u64
}

fn created(raw: &str) -> i64 {
    // Go's time.String appends the timezone name after the offset.
    let date = raw.split_whitespace().take(3).collect::<Vec<_>>().join(" ");
    raw.parse::<jiff::Timestamp>()
        .or_else(|_| jiff::Timestamp::strptime("%Y-%m-%d %H:%M:%S%.f %z", &date))
        .map(|date| date.as_second())
        .unwrap_or_default()
}

fn ports(raw: &str) -> String {
    let mut list = Vec::new();
    for pair in raw.split(", ") {
        // Collapse the duplicate IPv4/IPv6 mapping emitted by docker ps.
        if let Some((host, target)) = pair.split_once("->") {
            let host = host
                .strip_prefix("0.0.0.0:")
                .or_else(|| host.strip_prefix("[::]:"))
                .or_else(|| host.strip_prefix(":::"))
                .unwrap_or(host);
            let mapping = format!("{host}:{}", target.strip_suffix("/tcp").unwrap_or(target));
            if !list.contains(&mapping) {
                list.push(mapping);
            }
        }
    }
    list.join(", ")
}

fn one_off(entry: &Value) -> bool {
    let value = field(entry, "OneOff");
    value.eq_ignore_ascii_case("true") || value == "1"
}

fn container(entry: &Value, stats: &Value) -> Value {
    let cpu = field(stats, "CPUPerc")
        .trim_end_matches('%')
        .parse::<f64>()
        .unwrap_or_default();
    let (rx, tx) = field(stats, "NetIO").split_once('/').unwrap_or_default();
    let memory = bytes(
        field(stats, "MemUsage")
            .split('/')
            .next()
            .unwrap_or_default(),
    );
    json!({
        "id": entry["ID"], "name": entry["Names"], "image": entry["Image"],
        "protected": entry["Protected"]=="true" || crate::workloads::reserved_container(field(entry, "Names")),
        "state": entry["State"], "status": entry["Status"],
        "stack": field(entry, "Stack"), "service": field(entry, "Service"),
        "oneOff": one_off(entry), "zentauri": entry["Managed"] == "true",
        "swarmStack": field(entry, "SwarmStack"), "swarmService": field(entry, "SwarmService"),
        "ports": ports(field(entry,"Ports")), "created": created(field(entry,"CreatedAt")),
        "metricsAvailable": !stats.is_null(), "cpu": cpu, "memory": memory, "rx": bytes(rx), "tx": bytes(tx)
    })
}

pub(crate) fn image(entry: &Value) -> Value {
    let repo = field(entry, "Repository");
    let tag = field(entry, "Tag");
    let name = match (repo, tag) {
        ("<none>" | "", _) => field(entry, "ID").to_string(),
        (_, "<none>" | "") => format!("{}@{}", repo, field(entry, "Digest")),
        _ => format!("{repo}:{tag}"),
    };
    json!({"id":entry["ID"],"name":name,"size":bytes(field(entry,"Size")),"created":created(field(entry,"CreatedAt"))})
}

const JSON: &str = "{{json .}}";
// Request only the individual labels we use. Compose paths, environment
// metadata and arbitrary user labels must never be part of this projection.
const CONTAINER_FORMAT: &str = concat!(
    r#"{"ID":{{json .ID}},"Names":{{json .Names}},"Image":{{json .Image}},"#,
    r#""State":{{json .State}},"Status":{{json .Status}},"Ports":{{json .Ports}},"CreatedAt":{{json .CreatedAt}},"#,
    r#""Stack":{{json (.Label "com.docker.compose.project")}},"#,
    r#""Service":{{json (.Label "com.docker.compose.service")}},"#,
    r#""OneOff":{{json (.Label "com.docker.compose.oneoff")}},"#,
    r#""SwarmStack":{{json (.Label "com.docker.stack.namespace")}},"#,
    r#""SwarmService":{{json (.Label "com.docker.swarm.service.name")}},"#,
    r#""Managed":{{json (.Label "io.zentauri.managed")}},"#,
    r#""Protected":{{json (.Label "io.zentauri.protected")}}}"#,
);

async fn inventory(context: &str, kind: &str) -> Result<Vec<Value>> {
    let names = read(context, &[kind, "ls", "--quiet"]).await?;
    let ids: Vec<_> = names.lines().filter(|line| valid_name(line)).collect();
    let format = match kind {
        "network" => {
            r#"{"id":{{json .Id}},"name":{{json .Name}},"driver":{{json .Driver}},"scope":{{json .Scope}},"ipam":{{json .IPAM.Config}}}"#
        }
        "volume" => {
            r#"{"name":{{json .Name}},"driver":{{json .Driver}},"mountpoint":{{json .Mountpoint}},"created":{{json .CreatedAt}},"protected":{{if .Labels}}{{json (eq (index .Labels "io.zentauri.protected") "true")}}{{else}}false{{end}}}"#
        }
        _ => unreachable!(),
    };
    let mut result = Vec::new();
    for chunk in ids.chunks(100) {
        let mut args = vec![kind, "inspect", "--format", format];
        args.extend_from_slice(chunk);
        for mut item in rows(context, &args).await? {
            if kind == "network" {
                item["subnet"] = json!(field(&item["ipam"][0], "Subnet"));
                item["gateway"] = json!(field(&item["ipam"][0], "Gateway"));
            } else {
                item["created"] = json!(created(field(&item, "created")));
            }
            result.push(item);
        }
    }
    Ok(result)
}

fn docker_hub(host: &str) -> bool {
    matches!(
        host,
        "https://index.docker.io/v1/" | "index.docker.io" | "docker.io"
    )
}

fn registries(config: &Value) -> Vec<Value> {
    // Never pass the config, or even a value from the auth map, to the caller.
    let mut hosts = std::collections::BTreeSet::new();
    for key in ["auths", "credHelpers"] {
        if let Some(entries) = config[key].as_object() {
            for host in entries.keys() {
                let host = if docker_hub(host) {
                    "docker.io"
                } else {
                    host.as_str()
                };
                if valid_registry(host) {
                    hosts.insert(host);
                }
            }
        }
    }
    hosts.into_iter().map(|name| json!({"name":name})).collect()
}

async fn configured_registries() -> Result<Vec<Value>> {
    use std::{env, path::PathBuf};
    let dir = env::var_os("DOCKER_CONFIG")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|p| PathBuf::from(p).join(".docker")))
        .ok_or("Docker config directory not found.")?;
    match tokio::fs::read_to_string(dir.join("config.json")).await {
        Ok(config) => Ok(registries(&parse_json(&config)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(format!("Cannot read Docker config: {e}")),
    }
}

fn optional<T: Default>(warnings: &mut Vec<String>, kind: &str, response: Result<T>) -> T {
    response.unwrap_or_else(|e| {
        warnings.push(format!("{kind}: {e}"));
        T::default()
    })
}

// Only extract the exit code. Entire actor attributes can contain credentials
// and arbitrary user data. Resolve display names using the inventory instead.
const EVENT_FORMAT: &str = r#"{"type":{{json .Type}},"action":{{json .Action}},"id":{{json .Actor.ID}},"exit":{{if .Actor.Attributes}}{{json (index .Actor.Attributes "exitCode")}}{{else}}""{{end}},"time":{{json .Time}},"nano":{{json .TimeNano}}}"#;
const EVENT_WINDOW: i64 = 24 * 60 * 60;

async fn event_log(context: &str, now: i64) -> Result<Vec<Value>> {
    let since = (now - EVENT_WINDOW).to_string();
    let until = now.to_string();
    let mut args = vec![
        "events",
        "--since",
        &since,
        "--until",
        &until,
        "--format",
        EVENT_FORMAT,
    ];
    for filter in [
        "type=container",
        "type=image",
        "type=network",
        "type=volume",
        "event=start",
        "event=stop",
        "event=create",
        "event=destroy",
        "event=remove",
        "event=restart",
        "event=pause",
        "event=unpause",
        "event=die",
        "event=kill",
        "event=oom",
        "event=health_status",
        "event=rename",
        "event=pull",
        "event=delete",
    ] {
        args.extend(["--filter", filter]);
    }
    rows(context, &args).await
}

fn recent_events(
    context: &str,
    mut entries: Vec<Value>,
    containers: &[Value],
    networks: &[Value],
    now: i64,
) -> Vec<Value> {
    let stopped: HashSet<_> = entries
        .iter()
        .filter(|e| field(e, "action") == "stop")
        .map(|r| {
            (
                field(r, "id").to_owned(),
                r["time"].as_i64().unwrap_or_default(),
            )
        })
        .collect();
    let names: HashMap<_, _> = containers
        .iter()
        .chain(networks)
        .map(|item| (field(item, "id"), field(item, "name")))
        .collect();
    // Docker reports events in chronological order. Break ties in favor of the
    // most recent entry even when a daemon omits nanosecond precision.
    entries.reverse();
    entries.sort_by_key(|row| std::cmp::Reverse((row["time"].as_i64(), row["nano"].as_i64())));
    entries
        .iter()
        .filter_map(|row| {
            let time = row["time"].as_i64()?;
            if !(now - EVENT_WINDOW..=now).contains(&time) {
                return None;
            }
            let kind = field(row, "type");
            let action = match (kind, field(row, "action")) {
                ("container" | "network" | "volume", "destroy" | "remove")
                | ("image", "delete") => "remove",
                ("container" | "network" | "volume", "create") => "create",
                (
                    "container",
                    action @ ("start" | "stop" | "restart" | "pause" | "unpause" | "die" | "kill"
                    | "oom" | "rename"),
                ) => action,
                ("container","health_status: unhealthy")=>"unhealthy",
                ("container","health_status: healthy")=>"healthy",
                ("container","health_status: starting")=>"starting",
                ("image", "pull") => "pull",
                _ => return None,
            };
            let id = field(row, "id");
            let target = match kind {
                "image" => {
                    let repo = match id.split_once('@') {
                        Some((repo, digest)) if is_digest(digest) => repo,
                        Some(_) => return None,
                        None => id,
                    };
                    image_ref(repo).ok()?;
                    id
                }
                "container" | "network" if valid_name(id) => {
                    names.get(id).copied().unwrap_or_else(|| {
                        if id.len() == 64 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
                            &id[..12]
                        } else {
                            id
                        }
                    })
                }
                "volume" if valid_name(id) => id,
                _ => return None,
            };
            let planned=action=="die"&&stopped.iter().any(|(target,at)|target==id&&time.abs_diff(*at)<=2);
            let code=field(row,"exit").parse::<i32>().ok();
            let failed=matches!(action,"oom"|"unhealthy")||(action=="die"&&!planned&&code.is_some_and(|v|v!=0));
            Some(json!({
                "time":time,"atMicros":row["nano"].as_i64().filter(|n| n / 1_000_000_000 == time)
                    .map(|n| n / 1000).unwrap_or_else(|| time.saturating_mul(1_000_000)),
                "user":"Docker","op":format!("{kind}.{action}"),"context":context,
                "target":target,"resourceId":id,"success":!failed,"exitCode":code,"planned":planned,"ip":""
            }))
        })
        .take(100)
        .collect()
}

pub async fn snapshot(context: &str) -> Result<Value> {
    let now = jiff::Timestamp::now().as_second();
    let (containers, stats, images, networks, volumes, host, registries, events) = tokio::join!(
        rows(
            context,
            &[
                "container",
                "ls",
                "--all",
                "--no-trunc",
                "--format",
                CONTAINER_FORMAT
            ]
        ),
        rows(
            context,
            &["stats", "--no-stream", "--no-trunc", "--format", JSON]
        ),
        rows(
            context,
            &["image", "ls", "--no-trunc", "--digests", "--format", JSON]
        ),
        inventory(context, "network"),
        inventory(context, "volume"),
        read(context, &["info", "--format", JSON]),
        configured_registries(),
        event_log(context, now),
    );
    let containers = containers?;
    let mut warnings = Vec::new();
    // Capture only safe resource links. Docker ps can show the same tag for different running images.
    let mut links = HashMap::new();
    let mut disappeared = std::collections::HashSet::new();
    for group in containers.chunks(100) {
        let mut args = vec![
            "container",
            "inspect",
            "--format",
            r#"{"id":{{json .Id}},"imageId":{{json .Image}},"bindings":{{json .HostConfig.PortBindings}},"published":{{json .NetworkSettings.Ports}},"imageRef":{{json .Config.Image}},"startedAt":{{json .State.StartedAt}},"restartCount":{{.RestartCount}},"volumes":[{{range .Mounts}}{{if eq .Type "volume"}}{{json .Name}},{{end}}{{end}}null],"networks":[{{range $name,$net := .NetworkSettings.Networks}}{{json $name}},{{end}}null]}"#,
        ];
        args.extend(
            group
                .iter()
                .map(|c| field(c, "ID"))
                .filter(|id| full_id(id)),
        );
        if args.len() == 4 {
            continue;
        }
        let mut batch = rows(context, &args).await;
        // A short-lived job can disappear between ps and inspect. Retry once
        // with only original full IDs that still exist, without following names.
        if batch
            .as_ref()
            .is_err_and(|e| e.to_lowercase().contains("no such"))
            && let Ok(actual) = read(context, &["ps", "--all", "--quiet", "--no-trunc"]).await
        {
            let live = actual.lines().collect::<std::collections::HashSet<_>>();
            let mut filtered = args[..4].to_vec();
            for id in &args[4..] {
                if live.contains(id) {
                    filtered.push(*id)
                } else {
                    disappeared.insert(id.to_string());
                }
            }
            batch = if filtered.len() > 4 {
                rows(context, &filtered).await
            } else {
                Ok(vec![])
            };
        }
        for item in optional(&mut warnings, "Resource links", batch) {
            links.insert(field(&item, "id").to_owned(), item);
        }
    }
    // Stats and ps are concurrent. A short-lived job that disappeared
    // must not suppress all other containers' aggregate history. Retry a
    // partial metrics read once. Never substitute zero for missing usage.
    let complete = |values: &[Value]| {
        let ids = values
            .iter()
            .map(|s| field(s, "ID"))
            .collect::<std::collections::HashSet<_>>();
        containers.iter().all(|c| {
            let id = field(c, "ID");
            field(c, "State") != "running" || disappeared.contains(id) || ids.contains(id)
        })
    };
    let mut stats = stats;
    if !stats.as_ref().is_ok_and(|v| complete(v)) {
        let retry = rows(
            context,
            &["stats", "--no-stream", "--no-trunc", "--format", JSON],
        )
        .await;
        if retry.is_ok() {
            stats = retry;
        }
    }
    let stats = optional(&mut warnings, "Metrics", stats);
    if !complete(&stats) && !warnings.iter().any(|w| w.starts_with("Metrics:")) {
        warnings.push(
            "Metrics: Some running containers did not report usage. Refresh to retry.".to_owned(),
        );
    }
    let stats: HashMap<_, _> = stats.iter().map(|s| (field(s, "ID"), s)).collect();
    let containers: Vec<_> = containers
        .iter()
        .filter(|c| !disappeared.contains(field(c, "ID")))
        .map(|c| {
            let mut item = container(
                c,
                stats.get(field(c, "ID")).copied().unwrap_or(&Value::Null),
            );
            if let Some(info) = links.get(field(c, "ID")) {
                item["imageId"] = info["imageId"].clone();
                for k in ["bindings", "published"] {
                    item[k] = info[k].clone();
                }
                item["imageRef"] = info["imageRef"].clone();
                item["startedAt"] = info["startedAt"].clone();
                item["restartCount"] = info["restartCount"].clone();
                for key in ["volumes", "networks"] {
                    item[key] = Value::Array(
                        info[key]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter(|v| v.is_string())
                            .cloned()
                            .collect(),
                    );
                }
            }
            item
        })
        .collect();
    let host = optional(
        &mut warnings,
        "Host information",
        host.and_then(|out| parse_json(&out)),
    );
    let images: Vec<_> = optional(&mut warnings, "Images", images)
        .iter()
        .map(image)
        .collect();
    let networks = optional(&mut warnings, "Networks", networks);
    let volumes = optional(&mut warnings, "Volumes", volumes);
    let registries = optional(&mut warnings, "Registries", registries);
    let events = recent_events(
        context,
        optional(&mut warnings, "Docker events", events),
        &containers,
        &networks,
        now,
    );
    Ok(json!({
        "host": {
            "name":field(&host,"Name"), "version":field(&host,"ServerVersion"),
            "nvidiaRuntime":host["Runtimes"].get("nvidia").is_some(), "kernel":host["KernelVersion"],"root":host["DockerRootDir"],"driver":host["Driver"],"logging":host["LoggingDriver"],
            "plugins":projected(&host["Plugins"],&["Network","Volume","Log"]),
            "os":field(&host,"OperatingSystem"), "arch":field(&host,"Architecture"),
            "cpus":host["NCPU"].as_u64().unwrap_or_default(), "memory":host["MemTotal"].as_u64().unwrap_or_default()
        },
        "containers":containers, "images":images, "networks":networks,
        "volumes":volumes, "registries":registries, "warnings":warnings, "dockerEvents":events,
    }))
}

fn valid_port(value: &str) -> bool {
    value.bytes().all(|b| b.is_ascii_digit()) && value.parse::<u16>().is_ok_and(|n| n > 0)
}

pub(crate) fn valid_registry(value: &str) -> bool {
    if value.starts_with('[') {
        return value.parse::<std::net::SocketAddrV6>().is_ok()
            || value
                .strip_prefix('[')
                .and_then(|host| host.strip_suffix(']'))
                .is_some_and(|host| host.parse::<std::net::Ipv6Addr>().is_ok());
    }
    let host = match value.split_once(':') {
        Some((host, port)) if valid_port(port) => host,
        Some(_) => return false,
        None => value,
    };
    host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
}

pub(crate) fn image_ref(value: &str) -> Result<&str> {
    if value.len() > 512
        || !value
            .as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'[')
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-:/@[]".contains(&b))
    {
        return Err("Invalid image reference.".into());
    }
    Ok(value)
}

pub(crate) fn tag_parts(reference: &str) -> Result<(&str, &str)> {
    let message = "Select an existing repository:tag, excluding image IDs and pinned digests.";
    let (repo, tag) = image_ref(reference)?.rsplit_once(':').ok_or(message)?;
    if repo == "sha256"
        || repo.contains('@')
        || repo.split('/').any(|part| matches!(part, "" | "." | ".."))
        || tag.len() > 128
        || tag.starts_with(['.', '-'])
        || tag.is_empty()
        || !tag
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-._".contains(&c))
    {
        return Err(message.into());
    }
    Ok((repo, tag))
}

fn is_digest(value: &str) -> bool {
    value.strip_prefix("sha256:").is_some_and(|hex| {
        hex.len() == 64
            && hex
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
}

// Use the same Docker-formatted repository and tag seen by the user. An image ID
// is a different object from a repository digest and cannot be substituted.
fn local_digest<'a>(entries: &'a [Value], repo: &str, tag: &str) -> Result<&'a str> {
    let mut found = None;
    for row in entries {
        if field(row, "Repository") != repo || field(row, "Tag") != tag {
            continue;
        }
        let digest = field(row, "Digest");
        if !is_digest(digest) {
            continue;
        }
        if found.is_some_and(|previous| previous != digest) {
            return Err(
                "Docker lists multiple digests for this tag. Cannot determine its current digest."
                    .into(),
            );
        }
        found = Some(digest);
    }
    found.ok_or_else(|| {
        "No local registry digest for this tag. Select a tagged image pulled from a registry."
            .into()
    })
}

fn compare_manifest(local: &str, manifest: &Value) -> Result<Value> {
    let root = field(manifest, "digest");
    if !is_digest(root) {
        return Err("Buildx did not return a valid SHA-256 manifest digest.".into());
    }
    // Docker may have stored the platform manifest rather than the index digest.
    let child_matches = manifest["manifests"]
        .as_array()
        .is_some_and(|items| items.iter().any(|entry| field(entry, "digest") == local));
    let remote = if child_matches { local } else { root };
    Ok(json!({"update":local != remote,"local":local,"remote":remote}))
}

pub(crate) async fn check_image(context: &str, reference: &str) -> Result<Value> {
    let (repo, tag) = tag_parts(reference)?;
    let entries = rows(
        context,
        &[
            "image",
            "ls",
            "--no-trunc",
            "--digests",
            "--format",
            JSON,
            reference,
        ],
    )
    .await?;
    let local = local_digest(&entries, repo, tag)?;
    // No registry lookup occurs until Docker confirms an existing, digest-backed tag.
    let response = read(
        context,
        &[
            "buildx",
            "imagetools",
            "inspect",
            "--format",
            "{{json .Manifest}}",
            reference,
        ],
    )
    .await
    .map_err(|error| {
        format!("Cannot check tag. Verify Docker Buildx and registry access. {error}")
    })?;
    compare_manifest(local, &parse_json(&response)?)
}

pub(crate) fn valid_mapping(mapping: &str) -> bool {
    let ports = match mapping.split_once('/') {
        Some((ports, "tcp" | "udp")) => ports,
        Some(_) => return false,
        None => mapping,
    };
    match ports.split(':').collect::<Vec<_>>().as_slice() {
        [host, target] => valid_port(host) && valid_port(target),
        [addr, host, target] => {
            addr.parse::<std::net::Ipv4Addr>().is_ok() && valid_port(host) && valid_port(target)
        }
        _ => false,
    }
}

fn valid_env(input: &str) -> bool {
    input.len() <= 65536
        && !input.contains('\0')
        && input.lines().filter(|s| !s.trim().is_empty()).all(|line| {
            let Some((key, value)) = line.split_once('=') else {
                return false;
            };
            key.as_bytes()
                .first()
                .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
                && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                && !value.contains('\r')
        })
}

#[derive(Default, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Create {
    #[serde(rename = "imageId")]
    image_id: Option<String>,
    name: String,
    image: String,
    ports: String,
    env: String,
    volume: String,
    network: String,
    restart: String,
    cpus: String,
    memory: String,
}

impl Create {
    fn arguments(&self) -> Result<Vec<String>> {
        if !valid_name(&self.name) {
            return Err("Invalid container name.".into());
        }
        let mut cmd = vec![
            "container".into(),
            "run".into(),
            "--detach".into(),
            "--name".into(),
            self.name.clone(),
            "--label".into(),
            "io.zentauri.managed=true".into(),
        ];
        for port in self.ports.lines().map(str::trim).filter(|s| !s.is_empty()) {
            if !valid_mapping(port) {
                return Err("Enter one host:container port mapping per line, optionally suffixed /tcp or /udp.".into());
            }
            cmd.extend(["--publish".into(), port.into()]);
        }
        if !self.env.is_empty() {
            if !valid_env(&self.env) {
                return Err("Use one KEY=value per line (64 KiB maximum).".into());
            }
            cmd.extend(["--env-file".into(), "/dev/stdin".into()]);
        }
        if !self.volume.is_empty() {
            let (src, dst) = self
                .volume
                .split_once(':')
                .ok_or("Use volume-name:/absolute/path.")?;
            if !valid_name(src)
                || !dst.starts_with('/')
                || dst.len() < 2
                || dst.contains([',', '"', ':'])
                || dst.chars().any(char::is_control)
                || dst.split('/').any(|p| p == ".." || p == ".")
            {
                return Err(
                    "Only a named volume with an absolute container path is supported.".into(),
                );
            }
            cmd.extend([
                "--mount".into(),
                format!("type=volume,source={src},target={dst}"),
            ]);
        }
        if !self.network.is_empty() {
            if !valid_name(&self.network) {
                return Err("Invalid network name.".into());
            }
            cmd.extend(["--network".into(), self.network.clone()]);
        }
        if !self.restart.is_empty() {
            if !matches!(
                self.restart.as_str(),
                "always" | "unless-stopped" | "on-failure" | "no"
            ) && !self
                .restart
                .strip_prefix("on-failure:")
                .is_some_and(|count| count.parse::<u32>().is_ok())
            {
                return Err("Invalid Docker restart policy.".into());
            }
            cmd.extend(["--restart".into(), self.restart.clone()]);
        }
        if !self.cpus.is_empty() {
            if !self.cpus.bytes().all(|b| b.is_ascii_digit() || b == b'.')
                || !self
                    .cpus
                    .parse::<f64>()
                    .is_ok_and(|n| n.is_finite() && n > 0.0)
            {
                return Err("CPU limit must be a positive number of CPU cores.".into());
            }
            cmd.extend(["--cpus".into(), self.cpus.clone()]);
        }
        if !self.memory.is_empty() {
            let mb = self
                .memory
                .parse::<u64>()
                .ok()
                .filter(|&n| n > 0)
                .ok_or("Memory must be a positive number of MiB.")?;
            cmd.extend(["--memory".into(), format!("{mb}m")]);
        }
        cmd.push(image_ref(&self.image)?.into());
        Ok(cmd)
    }
}

// Use an allow-list. Raw inspect can expose credentials in environment values,
// arguments, health checks, labels, log driver options and other nested fields.
fn projected(source: &Value, fields: &[&str]) -> Value {
    Value::Object(
        fields
            .iter()
            .filter_map(|&key| source.get(key).map(|v| (key.to_string(), v.clone())))
            .collect(),
    )
}

fn redacted(container: &Value) -> Value {
    let mut result = projected(
        container,
        &[
            "Id",
            "Name",
            "Created",
            "Image",
            "Platform",
            "RestartCount",
            "Driver",
        ],
    );
    result["State"] = projected(
        &container["State"],
        &[
            "Status",
            "Running",
            "Paused",
            "Restarting",
            "OOMKilled",
            "Dead",
            "Pid",
            "ExitCode",
            "StartedAt",
            "FinishedAt",
        ],
    );
    if let Some(health) = container["State"].get("Health") {
        result["State"]["Health"] = projected(health, &["Status", "FailingStreak"]);
        result["State"]["Health"]["Log"] = Value::Array(
            health["Log"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|check| projected(check, &["Start", "End", "ExitCode"]))
                .collect(),
        );
    }
    result["Config"] = projected(
        &container["Config"],
        &[
            "Image",
            "User",
            "Hostname",
            "ExposedPorts",
            "Tty",
            "OpenStdin",
            "StdinOnce",
            "AttachStdout",
            "AttachStdin",
            "AttachStderr",
            "StopSignal",
            "StopTimeout",
            "Domainname",
            "WorkingDir",
        ],
    );
    if let Some(labels) = container["Config"]["Labels"].as_object() {
        result["Config"]["Labels"] = Value::Array(labels.keys().map(|k| json!(k)).collect());
    }
    result["Config"]["Healthcheck"] = projected(
        &container["Config"]["Healthcheck"],
        &[
            "Interval",
            "Timeout",
            "Retries",
            "StartPeriod",
            "StartInterval",
        ],
    );
    if let Some(env) = container["Config"]["Env"].as_array() {
        result["Config"]["Env"] = Value::Array(
            env.iter()
                .filter_map(|item| {
                    item.as_str()?
                        .split_once('=')
                        .map(|(key, _)| json!(format!("{key}=[redacted]")))
                })
                .collect(),
        );
    }
    result["HostConfig"] = projected(
        &container["HostConfig"],
        &[
            "NetworkMode",
            "PortBindings",
            "Privileged",
            "ReadonlyRootfs",
            "RestartPolicy",
            "Memory",
            "NanoCpus",
            "CpuShares",
            "PidsLimit",
            "CpuPeriod",
            "CpuQuota",
            "CpusetCpus",
            "CpusetMems",
            "MemoryReservation",
            "MemorySwap",
            "ShmSize",
            "Runtime",
            "AutoRemove",
            "IpcMode",
            "PidMode",
            "UTSMode",
            "Init",
            "CapAdd",
            "CapDrop",
            "Dns",
            "DnsSearch",
            "OomKillDisable",
            "OomScoreAdj",
            "CgroupnsMode",
            "Ulimits",
        ],
    );
    result["HostConfig"]["LogConfig"] = projected(&container["HostConfig"]["LogConfig"], &["Type"]);
    result["HostConfig"]["Devices"] = Value::Array(
        container["HostConfig"]["Devices"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|m| projected(m, &["PathInContainer", "CgroupPermissions"]))
            .collect(),
    );
    result["HostConfig"]["DeviceRequests"] = Value::Array(
        container["HostConfig"]["DeviceRequests"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|m| projected(m, &["Driver", "Count", "Capabilities", "DeviceIDs"]))
            .collect(),
    );
    result["NetworkSettings"] = projected(
        &container["NetworkSettings"],
        &["Ports", "IPAddress", "Gateway", "MacAddress"],
    );
    if let Some(networks) = container["NetworkSettings"]["Networks"].as_object() {
        result["NetworkSettings"]["Networks"] = Value::Object(
            networks
                .iter()
                .map(|(name, n)| {
                    (
                        name.clone(),
                        projected(
                            n,
                            &[
                                "IPAddress",
                                "IPPrefixLen",
                                "Gateway",
                                "MacAddress",
                                "NetworkID",
                                "GlobalIPv6Address",
                                "GlobalIPv6PrefixLen",
                                "IPv6Gateway",
                                "Aliases",
                                "DNSNames",
                                "EndpointID",
                            ],
                        ),
                    )
                })
                .collect(),
        );
    }
    if let Some(mounts) = container["Mounts"].as_array() {
        result["Mounts"] = Value::Array(
            mounts
                .iter()
                .map(|m| {
                    projected(
                        m,
                        &[
                            "Type",
                            "Name",
                            "Destination",
                            "RW",
                            "Driver",
                            "Mode",
                            "Propagation",
                        ],
                    )
                })
                .collect(),
        );
    }
    result
}

async fn inspect(context: &str, id: &str) -> Result<Value> {
    let raw = read(context, &["container", "inspect", "--format", JSON, id]).await?;
    let text =
        serde_json::to_string_pretty(&redacted(&parse_json(&raw)?)).map_err(|e| e.to_string())?;
    Ok(json!({"text":text}))
}

async fn stats_for(context: &str, id: &str) -> Result<Value> {
    if !full_id(id) {
        return Err("Use the full container ID.".into());
    }
    let stats_args = ["stats", "--no-stream", "--no-trunc", "--format", JSON, id];
    let top_args = ["top", id, "-eo", "pid,ppid,user,pcpu,pmem,etime,comm"];
    let (stats, processes) = tokio::join!(rows(context, &stats_args), read(context, &top_args));
    let samples = stats?;
    let sample = samples
        .iter()
        .find(|r| field(r, "ID") == id)
        .ok_or("Usage unavailable. Is the container running?")?;
    let mut data = container(&Value::Null, sample);
    let (read, write) = field(sample, "BlockIO").split_once('/').unwrap_or_default();
    data["read"] = json!(bytes(read));
    data["write"] = json!(bytes(write));
    data["limit"] = json!(bytes(
        field(sample, "MemUsage")
            .split_once('/')
            .unwrap_or_default()
            .1
    ));
    data["pids"] = sample["PIDs"].clone();
    data["time"] = json!(jiff::Timestamp::now().as_millisecond());
    // comm excludes command arguments, which can include passwords.
    data["processes"] = json!(processes.ok().map(|text| {
        text.lines()
            .skip(1)
            .take(500)
            .map(|s| s.split_whitespace().map(str::to_owned).collect::<Vec<_>>())
            .collect::<Vec<_>>()
    }));
    Ok(data)
}
async fn logs(context: &str, id: &str, args: &Value) -> Result<Value> {
    let limit = &args["tail"];
    let tail = match limit.as_u64() {
        Some(100) => "100",
        Some(1000) => "1000",
        _ if limit.is_null() || limit == 300 => "300",
        _ => return Err("Select 100, 300 or 1000 log lines.".into()),
    };
    let mut cmd = vec!["container", "logs", "--timestamps", "--tail", tail];
    for (flag, k) in [("--since", "since"), ("--until", "until")] {
        if let Some(v) = args.get(k) {
            let t = v.as_str().ok_or("Invalid log time.")?;
            t.parse::<jiff::Timestamp>()
                .map_err(|_| "Invalid log time.")?;
            cmd.extend([flag, t]);
        }
    }
    cmd.push(id);
    let (stdout, stderr) = run(Some(context), &cmd, None, READ_TIMEOUT).await?;
    // Docker uses UTC timestamps with fixed nanosecond precision on both streams.
    let mut lines: Vec<_> = match field(args, "stream") {
        "stdout" => stdout.lines().collect(),
        "stderr" => stderr.lines().collect(),
        "both" | "" => stdout.lines().chain(stderr.lines()).collect(),
        _ => return Err("Select stdout, stderr or both.".into()),
    };
    lines.sort_by_key(|line| line.split_once(' ').map(|(date, _)| date));
    Ok(json!({"text":lines.join("\n")}))
}

pub(crate) fn full_id(id: &str) -> bool {
    id.len() == 64 && id.bytes().all(|c| c.is_ascii_hexdigit())
}

// Resolve targets before making changes. Never send a mutable container name
// back to Docker after checking its protection label.
pub(crate) async fn mutable_ids(context: &str, ids: &[&str]) -> Result<Vec<String>> {
    let mut resolved = Vec::new();
    for chunk in ids.chunks(100) {
        let mut args = vec![
            "container",
            "inspect",
            "--format",
            r#"{"id":{{json .Id}},"name":{{json .Name}},"protected":{{if .Config.Labels}}{{json (index .Config.Labels "io.zentauri.protected")}}{{else}}""{{end}}}"#,
        ];
        args.extend_from_slice(chunk);
        let entries = rows(context, &args).await?;
        if entries.len() != chunk.len() {
            return Err("The container list changed. Refresh and retry.".into());
        }
        for item in entries {
            let id = field(&item, "id");
            if !full_id(id) {
                return Err("Invalid Docker container ID.".into());
            }
            if item["protected"] == "true" {
                return Err("This container is protected. Manage it directly on the host.".into());
            }
            if crate::workloads::reserved_container(field(&item, "name")) {
                return Err(
                    "This recovery container is protected. Use Recovery points to retire it."
                        .into(),
                );
            }
            resolved.push(id.to_owned());
        }
    }
    crate::workloads::ensure_mutable(context, &resolved)?;
    Ok(resolved)
}

pub(crate) async fn check_volume(context: &str, volume: &str) -> Result<()> {
    let labels = read(
        context,
        &[
            "volume",
            "inspect",
            "--format",
            r#"{{if .Labels}}{{index .Labels "io.zentauri.protected"}}{{end}}"#,
            volume,
        ],
    )
    .await
    .map_err(|_| "Cannot verify the volume. Select an existing volume or create it first.")?;
    if labels.trim() == "true" {
        return Err("This volume is protected. Manage it directly on the host.".into());
    }
    Ok(())
}

struct StackSelection<'a> {
    project: &'a str,
    service: Option<&'a str>,
    expected: Option<HashSet<&'a str>>,
}

const STALE_STACK: &str = "The Compose container list changed. Refresh the project and retry.";

impl<'a> StackSelection<'a> {
    fn parse(args: &'a Value) -> Result<Self> {
        let project = name(args, "name")?;
        let service = args
            .get("service")
            .map(|_| name(args, "service"))
            .transpose()?;
        let expected = if let Some(raw) = args.get("ids") {
            let list = raw
                .as_array()
                .filter(|v| !v.is_empty())
                .ok_or(STALE_STACK)?;
            let mut ids = HashSet::new();
            for value in list {
                let id = value.as_str().filter(|id| full_id(id)).ok_or(STALE_STACK)?;
                if !ids.insert(id) {
                    return Err(STALE_STACK.into());
                }
            }
            Some(ids)
        } else {
            None
        };
        Ok(Self {
            project,
            service,
            expected,
        })
    }

    fn targets<'b>(&self, verb: &str, entries: &'b [Value]) -> Result<Vec<&'b str>> {
        let mut members = HashSet::new();
        let mut targets = Vec::new();
        let mut paused = false;
        let mut protected = false;
        for item in entries {
            if item["Stack"] != self.project
                || self.service.is_some_and(|s| item["Service"] != s)
                || one_off(item)
            {
                continue;
            }
            let id = field(item, "ID");
            if !full_id(id) || !members.insert(id) {
                return Err(STALE_STACK.into());
            }
            protected |= item["Protected"] == "true";
            let state = field(item, "State");
            paused |= state == "paused";
            if matches!(
                (verb, state),
                ("start", "exited" | "created")
                    | ("stop", "running" | "restarting")
                    | ("restart", "running")
            ) {
                targets.push(id);
            }
        }
        // Compare membership before filtering by lifecycle state. A stopped
        // replica still belongs to the reviewed service during a restart.
        if self
            .expected
            .as_ref()
            .is_some_and(|expected| expected != &members)
        {
            return Err(STALE_STACK.into());
        }
        if members.is_empty() {
            return Err("No matching Compose containers found. One-off jobs are excluded.".into());
        }
        if protected {
            return Err(
                "This selection includes a protected container. No containers were changed.".into(),
            );
        }
        if targets.is_empty() {
            return Err(if paused {
                format!(
                    "No containers eligible for {verb}. Unpause paused replicas individually first."
                )
            } else {
                format!("No Compose containers are eligible for {verb} in their current state.")
            });
        }
        Ok(targets)
    }
}

async fn stack(context: &str, verb: &str, args: &Value) -> Result<()> {
    let selection = StackSelection::parse(args)?;
    let filter = format!("label=com.docker.compose.project={}", selection.project);
    let list = rows(
        context,
        &[
            "container",
            "ls",
            "--all",
            "--no-trunc",
            "--filter",
            &filter,
            "--format",
            CONTAINER_FORMAT,
        ],
    )
    .await?;
    let ids = selection.targets(verb, &list)?;
    let resolved = mutable_ids(context, &ids).await?;
    if resolved != ids {
        return Err(STALE_STACK.into());
    }
    if matches!(verb, "start" | "restart" | "unpause") {
        crate::resilience::verify(context, &json!({"ids":ids})).await?;
    }
    let mut cmd = vec!["container", verb];
    cmd.extend(ids);
    run(Some(context), &cmd, None, MUTATION_TIMEOUT).await?;
    Ok(())
}

async fn registry(context: &str, verb: &str, args: &Value) -> Result<()> {
    // All contexts share this server user's Docker CLI config file.
    static CONFIG_WRITER: Semaphore = Semaphore::const_new(1);
    let host = text(args, "name")?;
    let mut cmd = vec![verb];
    let input = if verb == "login" {
        let user = text(args, "username")?;
        let password = text(args, "password")?;
        if user.len() > 512
            || user.starts_with('-')
            || user.chars().any(char::is_control)
            || password.len() > 65536
            || password.contains(['\n', '\r'])
        {
            return Err("Invalid registry credentials.".into());
        }
        cmd.extend(["--username", user, "--password-stdin"]);
        Some(password)
    } else {
        None
    };
    if !docker_hub(host) {
        if !valid_registry(host) {
            return Err("Use a registry hostname with optional port, such as ghcr.io.".into());
        }
        cmd.push(host);
    }
    let _slot = CONFIG_WRITER.acquire().await.map_err(|e| e.to_string())?;
    run(Some(context), &cmd, input, MUTATION_TIMEOUT)
        .await
        .map_err(|error| {
            if let Some(secret) = input {
                error.replace(secret, "[redacted]")
            } else {
                error
            }
        })?;
    Ok(())
}

pub async fn action(context: &str, op: &str, args: &Value) -> Result<Value> {
    let (kind, verb) = op.split_once('.').ok_or("Invalid Docker operation.")?;
    match (kind, verb) {
        ("host", "usage") => {
            let df = rows(context, &["system", "df", "--format", JSON]).await?;
            return Ok(Value::Array(
                df.iter()
                    .map(|r| projected(r, &["Type", "Size", "TotalCount", "Active", "Reclaimable"]))
                    .collect(),
            ));
        }
        ("container", "configuration") => {
            let id = name(args, "id")?;
            if !full_id(id) || mutable_ids(context, &[id]).await? != [id] {
                return Err("Use a current, unprotected container.".into());
            }
            let raw = read(context, &["container", "inspect", "--format", JSON, id]).await?;
            let details = parse_json(&raw)?;
            if details["Id"] != id
                || field(&details, "Name").trim_start_matches('/') != name(args, "confirm")?
            {
                return Err("Confirm the exact current container name.".into());
            }
            return Ok(json!({"text":raw}));
        }
        ("container", "stats") => return stats_for(context, name(args, "id")?).await,
        ("container", "logs") => return logs(context, name(args, "id")?, args).await,
        ("container", "inspect") => return inspect(context, name(args, "id")?).await,
        ("container", "create") => {
            let request: Create = serde_json::from_value(args.clone())
                .map_err(|_| "Invalid container parameters.")?;
            let mut cmd = request.arguments()?;
            if let Some(expected) = &request.image_id {
                let id = read(
                    context,
                    &["image", "inspect", "--format", "{{.Id}}", &request.image],
                )
                .await?;
                if !id.trim().starts_with("sha256:") || id.trim() != expected {
                    return Err("The selected local image has changed.".into());
                }
                cmd.pop();
                cmd.extend(["--pull=never".into(), id.trim().to_owned()]);
            }
            if let Some((volume, _)) = request.volume.split_once(':') {
                if volume.starts_with('/') {
                    crate::resilience::verify(context, &json!({"paths":[volume]})).await?;
                }
                check_volume(context, volume).await?;
            }
            let env = (!request.env.is_empty()).then_some(request.env.as_str());
            run(Some(context), &cmd, env, PULL_TIMEOUT).await?;
        }
        ("container", "start" | "stop" | "restart" | "pause" | "unpause" | "remove") => {
            let verb = if verb == "remove" { "rm" } else { verb };
            let ids = mutable_ids(context, &[name(args, "id")?]).await?;
            let current = read(
                context,
                &[
                    "container",
                    "inspect",
                    "--format",
                    "{{.State.Status}}",
                    &ids[0],
                ],
            )
            .await?;
            if !matches!(
                (verb, current.trim()),
                ("start", "exited" | "created")
                    | ("stop", "running" | "restarting")
                    | ("restart" | "pause", "running")
                    | ("unpause", "paused")
                    | ("rm", "dead" | "created" | "exited")
            ) {
                return Err("The current container state does not allow this action. Refresh to see its status.".into());
            }
            if matches!(verb, "start" | "restart" | "unpause") {
                crate::resilience::verify(context, &json!({"ids":ids})).await?;
            }
            run(
                Some(context),
                &[kind, verb, ids[0].as_str()],
                None,
                MUTATION_TIMEOUT,
            )
            .await?;
        }
        ("image", "check") => return check_image(context, text(args, "name")?).await,
        ("image", "pull" | "remove") => {
            let image = image_ref(text(args, "name")?)?;
            let (verb, seconds) = if verb == "remove" {
                ("rm", MUTATION_TIMEOUT)
            } else {
                ("pull", PULL_TIMEOUT)
            };
            if verb == "rm" {
                let id = read(context, &["image", "inspect", "--format", "{{.Id}}", image]).await?;
                if id.trim().is_empty() || id.trim() != field(args, "identity") {
                    return Err("The image tag changed. Refresh and review it again.".into());
                }
            }
            run(Some(context), &[kind, verb, image], None, seconds).await?;
        }
        ("volume", "create" | "remove") | ("network", "remove") => {
            let resource = name(args, "name")?;
            if kind == "volume" && verb == "remove" {
                check_volume(context, resource).await?;
            }
            if kind == "network" && matches!(resource, "host" | "bridge" | "none") {
                return Err("Cannot remove a built-in Docker network.".into());
            }
            let resource = if verb == "remove" {
                let identity = field(args, "identity");
                let live = inventory(context, kind)
                    .await?
                    .into_iter()
                    .find(|r| r["name"] == resource)
                    .ok_or("Resource no longer exists.")?;
                if kind == "network" {
                    if !full_id(identity) || live["id"] != identity {
                        return Err("Network changed. Refresh and review it again.".into());
                    }
                    identity
                } else {
                    if live["protected"] == true
                        || live["created"].as_i64().unwrap_or_default() <= 0
                        || identity.parse::<i64>().ok() != live["created"].as_i64()
                    {
                        return Err("Volume identity changed or could not be verified.".into());
                    }
                    resource
                }
            } else {
                resource
            };
            let verb = if verb == "remove" { "rm" } else { verb };
            run(
                Some(context),
                &[kind, verb, resource],
                None,
                MUTATION_TIMEOUT,
            )
            .await?;
        }
        ("network", "create") => {
            let driver = match field(args, "driver") {
                "bridge" | "" => "bridge",
                "overlay" => "overlay",
                _ => return Err("Supported drivers are bridge and overlay.".into()),
            };
            run(
                Some(context),
                &[kind, verb, "--driver", driver, name(args, "name")?],
                None,
                MUTATION_TIMEOUT,
            )
            .await?;
        }
        ("registry", "login" | "logout") => registry(context, verb, args).await?,
        ("stack", "start" | "stop" | "restart") => stack(context, verb, args).await?,
        _ => return Err("Unsupported Docker operation.".into()),
    }
    Ok(json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn event_projection_uses_inventory_names_and_drops_unexpected_data() {
        let now = 100_000;
        let events = recent_events(
            "staging",
            vec![
                json!({"time":now, "id":"a1","type":"container","action":"exec_create: secret"}),
                json!({"time":now-86401, "id":"a1","type":"container","action":"die"}),
                json!({"time":now+1,"id":"a1","type":"container","action":"die"}),
                json!({"time":now, "id":"a1","type":"network","action":"stop"}),
                json!({"time":now-2,"id":"data","type":"volume","action":"destroy"}),
                json!({"time":now-1,"id":"nginx:stable","type":"image","action":"pull"}),
                json!({"time":now,"nano":101,"id":"b2","type":"network","action":"create"}),
                json!({"time":now,"nano":102,"id":"a1","type":"container","action":"start",
                "Actor":{"Attributes":{"token":"secret"}},"labels":"secret"}),
            ],
            &[json!({"id":"a1","name":"api"})],
            &[json!({"id":"b2","name":"edge"})],
            now,
        );
        assert_eq!(events.len(), 4);
        assert_eq!(
            events[0],
            json!({"time":now,"atMicros":now*1_000_000,"op":"container.start","ip":"","user":"Docker","context":"staging","success":true,"target":"api","resourceId":"a1","exitCode":null,"planned":false})
        );
        assert_eq!(events[1]["target"], "edge");
        assert_eq!(events[2]["op"], "image.pull");
        assert_eq!(events[3]["op"], "volume.remove");
        assert!(!json!(events).to_string().contains("secret"));
        assert!(!EVENT_FORMAT.contains("json .Actor.Attributes"));
    }

    #[test]
    fn event_projection_keeps_the_latest_hundred_matching_events() {
        let entries = (1..=200)
            .map(|time| {
                json!({
                    "time":time,"type":"container","action":"destroy","id":"a".repeat(64)
                })
            })
            .collect();
        let events = recent_events("default", entries, &[], &[], 200);
        assert_eq!(events.len(), 100);
        assert_eq!(events[0]["target"], "a".repeat(12));
        assert_eq!(events[0]["time"], 200);
        assert_eq!(events[99]["time"], 101);
    }

    #[test]
    fn image_checks_require_the_exact_local_tag_and_digest() {
        for reference in [
            "app",
            "repo@sha256:abc",
            "sha256:abc",
            "<none>:<none>",
            "--help",
            "registry:5000/app",
            "app:",
            "repo/:main",
            "repo/app:--help",
        ] {
            assert!(tag_parts(reference).is_err(), "{reference}");
        }
        let (repo, tag) = tag_parts("registry:5000/team/app:stable").unwrap();
        let local = format!("sha256:{}", "a".repeat(64));
        let mut rows = vec![
            json!({"Repository": repo, "Tag":"latest", "Digest":local}),
            json!({"Repository":"elsewhere/app","Tag":tag,"Digest":local}),
            json!({"Repository":repo,"Tag":tag,"Digest":"<none>","ID":local}),
        ];
        assert!(local_digest(&rows, repo, tag).is_err());
        rows.push(json!({"Repository":repo,"Tag":tag,"Digest":local}));
        assert_eq!(local_digest(&rows, repo, tag).unwrap(), local);
        rows.push(
            json!({"Repository":repo,"Tag":tag,"Digest": format!("sha256:{}","b".repeat(64))}),
        );
        assert!(local_digest(&rows, repo, tag).is_err());
    }

    #[test]
    fn image_checks_distinguish_manifest_changes_from_platform_matches() {
        let old = format!("sha256:{}", "1".repeat(64));
        let new = format!("sha256:{}", "2".repeat(64));
        assert_eq!(
            compare_manifest(&old, &json!({"digest":new})).unwrap(),
            json!({"update":true,"local":old,"remote":new})
        );
        for manifest in [
            json!({"digest":old}),
            json!({"digest":new,"manifests":[{"digest":old}]}),
        ] {
            assert_eq!(
                compare_manifest(&old, &manifest).unwrap(),
                json!({"update":false,"local":old,"remote":old})
            );
        }
        assert!(compare_manifest(&old, &json!({"digest":"sha256:bad"})).is_err());
        assert!(compare_manifest(&old, &json!({"manifests":[{"digest":old}]})).is_err());
    }

    #[test]
    fn cli_snapshot_values() {
        let c = container(
            &json!({
                "ID":"a1","Names":"api","Image":"nginx:latest","Stack":"website","State":"running",
                "Status":"Up 12 hours","CreatedAt":"2024-01-24 07:50:23 +0100 CET",
                "Ports":"0.0.0.0:8080->80/tcp, [::]:8080->80/tcp, 127.0.0.1:53->53/udp, 8443/tcp"
            }),
            &json!({"CPUPerc":"143.05%","MemUsage":"1.5GiB / 4GiB","NetIO":"1.23kB / 2.35MB"}),
        );
        assert_eq!(c["ports"], "8080:80, 127.0.0.1:53:53/udp");
        assert_eq!(c["cpu"], 143.05);
        assert_eq!(c["memory"], 1_610_612_736_u64);
        assert_eq!(c["rx"], 1230);
        assert_eq!(c["tx"], 2_350_000);
        assert_eq!(c["created"], 1706079023);
        assert_eq!(created("2024-01-24T06:50:23Z"), 1706079023);
        let i = image(&json!({"Repository":"ghcr.io/acme/api","Tag":"v1","Size":"23.1MB"}));
        assert_eq!(i["size"], 23100000);
        assert_eq!(i["name"], "ghcr.io/acme/api:v1");
    }

    #[test]
    fn container_origin_uses_only_selected_labels() {
        let external = container(
            &json!({"Names":"zentauri-example","Labels":{"secret":"private"}}),
            &Value::Null,
        );
        for key in ["stack", "service", "swarmStack", "swarmService"] {
            assert_eq!(external[key], "");
        }
        assert_eq!(external["oneOff"], false);
        assert_eq!(external["zentauri"], false);
        assert!(!external.to_string().contains("private"));
        let compose = container(
            &json!({
                "Stack":"app_v2", "Service":"api.v1", "OneOff":"True",
                "SwarmStack":"frontend", "SwarmService":"frontend_api",
                "Protected":"true"
            }),
            &Value::Null,
        );
        assert_eq!(compose["stack"], "app_v2");
        assert_eq!(compose["service"], "api.v1");
        assert_eq!(compose["oneOff"], true);
        assert_eq!(compose["swarmStack"], "frontend");
        assert_eq!(compose["swarmService"], "frontend_api");
        assert_eq!(compose["zentauri"], false);
        let standalone = container(&json!({"Managed":"true","OneOff":"False"}), &Value::Null);
        assert_eq!(standalone["zentauri"], true);
        assert_eq!(standalone["oneOff"], false);
        assert!(!CONTAINER_FORMAT.contains(".Labels"));
        assert!(!CONTAINER_FORMAT.contains("config_files"));
    }

    fn replica(letter: &str, state: &str) -> Value {
        json!({"ID":letter.repeat(64), "State":state, "Stack":"shop", "Service":"api",
               "OneOff":"False", "Protected":""})
    }

    #[test]
    fn compose_lifecycle_selects_only_eligible_exact_replicas() {
        let mut rows = vec![
            replica("a", "running"),
            replica("b", "created"),
            replica("c", "exited"),
            replica("d", "restarting"),
            replica("e", "paused"),
            replica("f", "running"),
            replica("1", "running"),
            replica("2", "running"),
            replica("3", "running"),
        ];
        rows[5]["Service"] = json!("api-worker");
        rows[6]["Stack"] = json!("shop-old");
        rows[7]["OneOff"] = json!("TRUE");
        rows[7]["Protected"] = json!("true");
        rows[8]["Stack"] = json!("");
        rows[8]["SwarmStack"] = json!("shop");
        let all_args = json!({"name":"shop"});
        let project = StackSelection::parse(&all_args).unwrap();
        assert_eq!(
            project.targets("restart", &rows).unwrap(),
            ["a".repeat(64), "f".repeat(64)]
        );
        let ids: Vec<_> = rows[..5].iter().rev().map(|r| &r["ID"]).collect();
        let args = json!({"name":"shop","service":"api","ids":ids});
        let selection = StackSelection::parse(&args).unwrap();
        assert_eq!(
            selection.targets("start", &rows).unwrap(),
            ["b".repeat(64), "c".repeat(64)]
        );
        assert_eq!(
            selection.targets("stop", &rows).unwrap(),
            ["a".repeat(64), "d".repeat(64)]
        );
        assert_eq!(
            selection.targets("restart", &rows).unwrap(),
            ["a".repeat(64)]
        );
        assert_eq!(
            selection.targets("restart", &rows[1..]).unwrap_err(),
            STALE_STACK
        );
        rows[0]["ID"] = json!("4".repeat(64));
        assert_eq!(selection.targets("start", &rows).unwrap_err(), STALE_STACK);
        rows.push(replica("5", "exited"));
        assert_eq!(selection.targets("stop", &rows).unwrap_err(), STALE_STACK);
    }

    #[test]
    fn compose_refuses_unsafe_or_empty_selections() {
        let args = json!({"name":"shop"});
        let selection = StackSelection::parse(&args).unwrap();
        let paused = replica("1", "paused");
        let running = replica("2", "running");
        let mut stopped = replica("3", "exited");
        assert!(
            selection
                .targets("stop", &[paused])
                .unwrap_err()
                .contains("paused")
        );
        assert!(
            selection
                .targets("restart", std::slice::from_ref(&stopped))
                .unwrap_err()
                .contains("eligible")
        );
        stopped["Protected"] = json!("true");
        assert!(
            selection
                .targets("stop", &[running.clone(), stopped])
                .unwrap_err()
                .contains("protected")
        );
        assert!(
            selection
                .targets("stop", &[running.clone(), running])
                .is_err()
        );
        assert!(selection.targets("stop", &[]).is_err());
        assert!(
            selection
                .targets("stop", &[replica("x", "running")])
                .is_err()
        );
        for value in [
            json!({"name":"shop","service":""}),
            json!({"name":"shop","service":false}),
            json!({"name":"shop","service":"--all"}),
            json!({"name":"shop","ids":null}),
            json!({"name":"shop","ids":[]}),
            json!({"name":"shop","ids":["abc123"]}),
            json!({"name":"shop","ids":["1".repeat(64),"1".repeat(64)]}),
        ] {
            assert!(StackSelection::parse(&value).is_err());
        }
    }

    #[test]
    fn running_container_arguments_do_not_expose_env() {
        let request: Create = serde_json::from_value(json!({
            "name":"api","image":"localhost:5000/api:test","ports":"127.0.0.1:8000:80\n53:53/udp",
            "env":"TOKEN=sample==\nDEBUG=0","volume":"data:/var/app","network":"edge",
            "restart":"unless-stopped","cpus":"0.5","memory":"128"
        }))
        .unwrap();
        let cmd = request.arguments().unwrap();
        assert_eq!(
            cmd,
            [
                "container",
                "run",
                "--detach",
                "--name",
                "api",
                "--label",
                "io.zentauri.managed=true",
                "--publish",
                "127.0.0.1:8000:80",
                "--publish",
                "53:53/udp",
                "--env-file",
                "/dev/stdin",
                "--mount",
                "type=volume,source=data,target=/var/app",
                "--network",
                "edge",
                "--restart",
                "unless-stopped",
                "--cpus",
                "0.5",
                "--memory",
                "128m",
                "localhost:5000/api:test"
            ]
        );
    }

    #[test]
    fn reject_unsafe_arguments_and_implicit_environment() {
        for (key, bad) in [
            ("name", "--privileged"),
            ("image", "--help"),
            ("image", "nginx sh"),
            ("ports", "0:8080"),
            ("ports", "8080:65536"),
            ("ports", "8000:80\n--privileged"),
            ("env", "TOKEN"),
            ("env", "X=1\nHOME"),
            ("env", "X=1\0"),
            ("memory", "10m"),
            ("cpus", "NaN"),
            ("volume", "/etc:/config"),
            ("volume", "app:/tmp,type=bind"),
            ("volume", "app:/../host"),
            ("network", "container:abc"),
            ("restart", "on-failure:xyz"),
        ] {
            let mut input = json!({"name":"api","image":"nginx:latest"});
            input[key] = json!(bad);
            let request: Create = serde_json::from_value(input).unwrap();
            assert!(request.arguments().is_err(), "{key}={bad}");
        }
        assert!(serde_json::from_value::<Create>(json!({"privileged":true})).is_err());
    }

    #[test]
    fn inspect_does_not_leak_nested_secrets() {
        let raw = json!({
            "Args":["--key=secret"],"Config":{"Image":"nginx","Env":["TOKEN=secret","DEBUG=1"],
                "Labels":{"env":"secret"},"Healthcheck":{"Test":["secret"]}},
            "State":{"Health":{"Status":"healthy","Log":[{"Output":"secret"}]}},
            "HostConfig":{"LogConfig":{"Config":{"password":"secret"}}},
            "Mounts":[{"Source":"/secret","Destination":"/config"}]
        });
        let result = redacted(&raw);
        assert!(!result.to_string().contains("secret"));
        assert_eq!(result["Config"]["Env"][0], "TOKEN=[redacted]");
        assert_eq!(result["State"]["Health"]["Status"], "healthy");
        assert_eq!(result["Mounts"][0]["Destination"], "/config");
    }

    #[test]
    fn registry_inventory_exposes_only_valid_hosts() {
        let config = json!({
            "auths":{"https://index.docker.io/v1/":{"auth":"secret"},"local:5050":{},"not@host/path":{}},
            "credHelpers":{"local:5050":"secret","ghcr.io":"secret"},
            "credsStore":"secret"
        });
        assert_eq!(
            registries(&config),
            vec![
                json!({"name":"docker.io"}),
                json!({"name":"ghcr.io"}),
                json!({"name":"local:5050"})
            ]
        );
        assert!(!valid_registry("--help"));
        assert!(!valid_registry("localhost:65536"));
        assert!(valid_registry("[::1]:5000"));
    }

    #[tokio::test]
    async fn unsupported_actions_fail_before_starting_a_process() {
        for (op, args) in [
            ("container.exec", json!({"id":"abc"})),
            ("container.start", json!({"id":"--help"})),
            ("network.remove", json!({"name":"bridge"})),
            ("image.remove", json!({"name":"--force"})),
            ("stack.start", json!({"name":" project"})),
            ("registry.logout", json!({"name":"host/path"})),
        ] {
            assert!(action("--invalid", op, &args).await.is_err());
        }
        assert!(capture(&b"abcdef"[..], 5).await.is_err());
    }
}
