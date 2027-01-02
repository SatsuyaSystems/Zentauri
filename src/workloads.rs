//! Advanced standalone container management for trusted global administrators.
//! Configuration containing credentials is passed to the Docker API over stdin.
//! Recovery points are real, stopped Docker containers identified by full ID.
use crate::{access, engine, policy::Policy};
mod advanced;
mod settings;
pub(crate) mod stack_transfer;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    path::Path,
    process::Stdio,
    sync::OnceLock,
    time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::{sleep, timeout},
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
const FILE: &str = "workloads.json";
const BACKUP: &str = "zentauri-rollback-";
const STAGE: &str = "zentauri-stage-";
const DIRECT: &str = "nvidia-direct";
const DIRECT_LABEL: &str = "io.zentauri.nvidia-direct";
pub(crate) const DIRECT_NODES: [&str; 3] = ["/dev/nvidia0", "/dev/nvidiactl", "/dev/nvidia-uvm"];
pub(crate) const DIRECT_FILES: [&str; 4] = [
    "/usr/bin/nvidia-smi",
    "/usr/lib/x86_64-linux-gnu/libcuda.so.1",
    "/usr/lib/x86_64-linux-gnu/libnvidia-ml.so.1",
    "/usr/lib/x86_64-linux-gnu/libnvidia-ptxjitcompiler.so.1",
];
const DIRECT_FAILED: &str = "Docker rejected the NVIDIA direct configuration. Check GPU 0, host device permissions, the four driver file paths and the container settings.";
const DIRECT_CONFLICT: &str = "NVIDIA direct conflicts with an existing mount, device or GPU request. Review these settings before enabling the preset.";
const GPU_UNAVAILABLE: &str = "Docker could not allocate a GPU. Check the engine’s GPU runtime and CDI device configuration, or clear GPU access and retry.";
const STALE: &str = "The selected container changed or disappeared. Refresh and retry.";
const STATE: &str = "Cannot verify the private workload records. Check workloads.json.";
const INVALID: &str = "Invalid container settings.";
const HOOK: &str = "This container webhook is invalid or no longer active.";
const BLOCKED: &str = "Advanced container changes are disabled by server policy.";
const FAILED: &str = "Docker rejected the container configuration. Check images, ports, mounts, networks and device access.";
static CHANGES: Semaphore = Semaphore::const_new(1);

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn hash(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn unique(prefix: &str) -> String {
    format!("{prefix}{}", Uuid::new_v4().simple())
}
fn clean_name(name: &str) -> bool {
    engine::valid_name(name) && !reserved_container(name)
}
pub(crate) fn reserved_container(name: &str) -> bool {
    let name = name.trim_start_matches('/');
    name.starts_with(BACKUP) || name.starts_with(STAGE)
}

// An externally renamed recovery point remains protected by ID. The
// ordinary Docker adapter has no access to the application state object.
pub(crate) fn ensure_mutable(context: &str, ids: &[String]) -> Result<()> {
    let root = env::var_os("ZENTAURI_DATA").unwrap_or_else(|| ".zentauri".into());
    let store = Store::load(Path::new(&root))?;
    for id in ids {
        store.ensure_independent(context, id)?;
    }
    Ok(())
}
fn full(id: &str) -> bool {
    engine::full_id(id) && !id.bytes().any(|b| b.is_ascii_uppercase())
}
fn id_arg(v: &Value) -> Result<&str> {
    v["id"]
        .as_str()
        .filter(|s| full(s))
        .ok_or_else(|| STALE.into())
}
fn ids_arg(args: &Value, max: usize) -> Result<Vec<&str>> {
    let v = list(&args["ids"]);
    if v.is_empty() || v.len() > max {
        return Err(format!("Select between 1 and {max} containers."));
    }
    let mut ids = Vec::new();
    for item in v {
        let id = item.as_str().filter(|s| full(s)).ok_or(STALE)?;
        if ids.contains(&id) {
            return Err("Select each container only once.".into());
        }
        ids.push(id);
    }
    Ok(ids)
}
fn permitted() -> Result<()> {
    if env::var("ZENTAURI_GIT_ONLY").as_deref() == Ok("1")
        || env::var("ZENTAURI_MAINTENANCE").as_deref() == Ok("1")
        || env::var_os("ZENTAURI_CHANGE_FILE").is_some()
        || Policy::from_env()?.active()
    {
        return Err(BLOCKED.into());
    }
    Ok(())
}
fn confirm(args: &Value, expected: &str) -> Result<()> {
    if expected.is_empty() || args["confirm"] != expected {
        return Err("Type the requested confirmation exactly.".into());
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Recovery {
    id: String,
    name: String,
    restart: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Link {
    context: String,
    id: String,
    backup: Option<Recovery>,
    #[serde(default)]
    older: Vec<Recovery>,
    hook: Option<String>,
    #[serde(default)]
    pull: bool,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Store {
    records: Vec<Link>,
}
impl Store {
    fn load(root: &Path) -> Result<Self> {
        let path = root.join(FILE);
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) if m.is_file() && m.len() < 8 * 1024 * 1024 => m,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            _ => return Err(STATE.into()),
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.nlink() != 1 || meta.mode() & 0o077 != 0 {
                return Err(STATE.into());
            }
        }
        let bytes = fs::read(path).map_err(|_| STATE)?;
        let store: Self = serde_json::from_slice(&bytes).map_err(|_| STATE)?;
        let mut unique = HashSet::new();
        let mut hooks = HashSet::new();
        if store.records.len() > 8192
            || store.records.iter().any(|r| {
                !engine::valid_name(&r.context)
                    || !full(&r.id)
                    || !unique.insert((&r.context, &r.id))
                    || r.hook
                        .as_ref()
                        .is_some_and(|h| !full(h) || !hooks.insert(h))
                    || r.backup.iter().chain(&r.older).any(|b| {
                        !full(&b.id)
                            || !unique.insert((&r.context, &b.id))
                            || !engine::valid_name(&b.name)
                            || !b.name.starts_with(BACKUP)
                            || !valid_restart(&b.restart)
                    })
            })
        {
            return Err(STATE.into());
        }
        Ok(store)
    }
    fn save(&mut self, root: &Path) -> Result<()> {
        self.records
            .retain(|r| r.backup.is_some() || r.hook.is_some());
        if self
            .records
            .iter()
            .map(|r| 1 + r.older.len())
            .sum::<usize>()
            > 8192
        {
            return Err("Workload history is at capacity.".into());
        }
        access::save_json(root, FILE, self)
    }
    fn find(&self, ctx: &str, id: &str) -> Option<&Link> {
        self.records.iter().find(|r| r.context == ctx && r.id == id)
    }
    fn entry(&mut self, ctx: &str, id: &str) -> &mut Link {
        if let Some(i) = self
            .records
            .iter()
            .position(|r| r.context == ctx && r.id == id)
        {
            return &mut self.records[i];
        }
        self.records.push(Link {
            context: ctx.into(),
            id: id.into(),
            backup: None,
            older: vec![],
            hook: None,
            pull: true,
        });
        self.records.last_mut().unwrap()
    }
    fn ensure_independent(&self, ctx: &str, id: &str) -> Result<()> {
        if self
            .records
            .iter()
            .any(|r| r.context == ctx && r.backup.iter().chain(&r.older).any(|b| b.id == id))
        {
            return Err("This ID is reserved as another container’s rollback point.".into());
        }
        Ok(())
    }
    fn backup(&self, ctx: &str, id: &str) -> Result<&Recovery> {
        self.find(ctx, id)
            .and_then(|r| r.backup.as_ref())
            .ok_or_else(|| "A selected container has no rollback point.".into())
    }
}

async fn inspect(ctx: &str, id: &str) -> Result<Value> {
    if !full(id) {
        return Err(STALE.into());
    }
    let raw = engine::read(ctx, &["container", "inspect", "--format", "{{json .}}", id])
        .await
        .map_err(|_| STALE)?;
    let v: Value = serde_json::from_str(&raw).map_err(|_| STALE)?;
    if v["Id"] != id || !v["Config"].is_object() || !v["HostConfig"].is_object() {
        return Err(STALE.into());
    }
    if v["Config"]["Labels"]["io.zentauri.protected"] == "true" {
        return Err("This container is protected.".into());
    }
    Ok(v)
}
fn cname(v: &Value) -> &str {
    text(v, "Name").trim_start_matches('/')
}
fn running(v: &Value) -> bool {
    v["State"]["Status"] == "running"
}
fn standalone(v: &Value) -> Result<()> {
    let labels = &v["Config"]["Labels"];
    if !clean_name(cname(v))
        || !text(labels, "com.docker.compose.project").is_empty()
        || !text(labels, "com.docker.swarm.service.id").is_empty()
        || !text(labels, "com.docker.swarm.service.name").is_empty()
    {
        return Err(
            "Manage Compose, Swarm and recovery containers through their owning project.".into(),
        );
    }
    if v["Platform"] != "linux"
        || v["HostConfig"]["AutoRemove"] != false
        || !matches!(
            text(&v["State"], "Status"),
            "running" | "created" | "exited"
        )
    {
        return Err(
            "Choose a running or stopped Linux container without automatic removal.".into(),
        );
    }
    Ok(())
}

fn proof(v: &Value) -> String {
    static NONCE: OnceLock<Uuid> = OnceLock::new();
    let mut h = Sha256::new();
    h.update(NONCE.get_or_init(Uuid::new_v4).as_bytes());
    for key in ["Id", "Name", "Config", "HostConfig", "NetworkSettings"] {
        h.update(v[key].to_string().as_bytes());
    }
    // Docker reconstructs the top-level mount list from a map on each
    // inspect. Preserve each complete record but ignore its position.
    let mut mounts = list(&v["Mounts"]).iter().collect::<Vec<_>>();
    mounts.sort_unstable_by(|a, b| text(a, "Destination").cmp(text(b, "Destination")));
    h.update(serde_json::to_vec(&mounts).expect("serializable Docker mounts"));
    h.update(text(&v["State"], "Status"));
    h.update(text(&v["State"], "StartedAt"));
    format!("{:x}", h.finalize())
}
fn valid_restart(policy: &str) -> bool {
    matches!(policy, "no" | "always" | "unless-stopped" | "on-failure")
        || policy
            .strip_prefix("on-failure:")
            .is_some_and(|v| v.parse::<u32>().is_ok())
}
fn restart(v: &Value) -> String {
    let policy = &v["HostConfig"]["RestartPolicy"];
    let count = policy["MaximumRetryCount"].as_u64().unwrap_or_default();
    match text(policy, "Name") {
        "" => "no".into(),
        "on-failure" if count > 0 => format!("on-failure:{count}"),
        name => name.into(),
    }
}
async fn command(ctx: &str, cmd: &[&str]) -> Result<()> {
    engine::run(Some(ctx), cmd, None, 120)
        .await
        .map(|_| ())
        .map_err(|reason| {
            let msg = reason.to_ascii_lowercase();
            if msg.contains("/dev/nvidia")
                || msg.contains("libnvidia-")
                || msg.contains("libcuda.so")
            {
                DIRECT_FAILED.into()
            } else if msg.contains("gpu") || msg.contains("cdi device") {
                GPU_UNAVAILABLE.into()
            } else {
                FAILED.into()
            }
        })
}
async fn image_info(ctx: &str, image: &str) -> Result<Value> {
    engine::image_ref(image)?;
    let raw = engine::read(
        ctx,
        &["image", "inspect", "--format", "{{json .Config}}", image],
    )
    .await
    .map_err(|_| "Image not present. Enable image pull or choose a local image.")?;
    serde_json::from_str(&raw).map_err(|_| INVALID.into())
}
async fn pull(ctx: &str, image: &str) -> Result<()> {
    engine::image_ref(image)?;
    engine::run(Some(ctx), &["image", "pull", image], None, 600)
        .await
        .map_err(|_| "Image pull failed. Check the registry and credentials.")?;
    Ok(())
}

// A daemon may split a create response (for example one with warnings)
// across HTTP chunks. Wait for the complete payload before parsing the ID.
fn chunks(mut input: &[u8]) -> Result<Option<Vec<u8>>> {
    let mut body = Vec::new();
    loop {
        let Some(end) = input.windows(2).position(|w| w == b"\r\n") else {
            return Ok(None);
        };
        let line = std::str::from_utf8(&input[..end]).map_err(|_| FAILED)?;
        let size = usize::from_str_radix(line.split(';').next().unwrap_or_default(), 16)
            .map_err(|_| FAILED)?;
        if size == 0 {
            return Ok(Some(body));
        }
        if size > 1024 * 1024 {
            return Err(FAILED.into());
        }
        input = &input[end + 2..];
        if input.len() < size + 2 {
            return Ok(None);
        }
        if &input[size..size + 2] != b"\r\n" {
            return Err(FAILED.into());
        }
        body.extend_from_slice(&input[..size]);
        input = &input[size + 2..];
    }
}

// The context-aware Docker CLI owns transport and authentication. Only this
// fixed Engine route is accepted. A JSON body preserves argv, mounts, devices,
// endpoint configuration and secrets without shell or command-line expansion.
async fn create(ctx: &str, name: &str, model: &Value) -> Result<String> {
    if !engine::valid_name(ctx) || !engine::valid_name(name) {
        return Err(INVALID.into());
    }
    let host = &model["HostConfig"];
    let paths = list(&host["Binds"])
        .iter()
        .filter_map(Value::as_str)
        .filter_map(|s| s.split(':').next())
        .filter(|s| s.starts_with('/'))
        .chain(
            list(&host["Mounts"])
                .iter()
                .filter(|v| v["Type"] == "bind")
                .filter_map(|v| v["Source"].as_str()),
        )
        .collect::<Vec<_>>();
    crate::resilience::verify(ctx, &json!({"paths":paths})).await?;
    let body = serde_json::to_vec(model).map_err(|_| INVALID)?;
    if body.len() > 4 * 1024 * 1024 {
        return Err("Container settings exceed 4 MiB.".into());
    }
    let header = format!(
        "POST /v1.47/containers/create?name={name} HTTP/1.1\r\nHost: docker\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let mut child = Command::new("docker")
        .args(["--context", ctx, "system", "dial-stdio"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| FAILED)?;
    timeout(Duration::from_secs(60), async {
        let mut input = child.stdin.take().ok_or(FAILED)?;
        let mut output = child.stdout.take().ok_or(FAILED)?;
        input
            .write_all(header.as_bytes())
            .await
            .map_err(|_| FAILED)?;
        input.write_all(&body).await.map_err(|_| FAILED)?;
        let mut response = Vec::new();
        let mut part = [0u8; 8192];
        loop {
            let count = output.read(&mut part).await.map_err(|_| FAILED)?;
            if count == 0 || response.len() > 1024 * 1024 {
                return Err(FAILED.to_owned());
            }
            response.extend_from_slice(&part[..count]);
            let Some(split) = response.windows(4).position(|w| w == b"\r\n\r\n") else {
                continue;
            };
            let head = String::from_utf8_lossy(&response[..split]);
            if !head.starts_with("HTTP/1.1 201 ") {
                if direct_enabled(model, &model["HostConfig"]) {
                    return Err(DIRECT_FAILED.to_owned());
                }
                let gpu = list(&model["HostConfig"]["DeviceRequests"]).iter().any(|r| r["Capabilities"].to_string().contains("gpu"));
                return Err(if gpu { "Docker rejected the settings, including a GPU request. Check the GPU runtime, CDI configuration and other container settings." } else { FAILED }.to_owned());
            }
            let raw = &response[split + 4..];
            let chunked;
            let body = if head
                .to_ascii_lowercase()
                .contains("transfer-encoding: chunked")
            {
                let Some(decoded) = chunks(raw)? else {
                    continue;
                };
                chunked = decoded;
                chunked.as_slice()
            } else {
                raw
            };
            if let Ok(result) = serde_json::from_slice::<Value>(body) {
                let id = text(&result, "Id");
                if full(id) {
                    return Ok(id.to_owned());
                }
                return Err(FAILED.into());
            }
        }
    })
    .await
    .map_err(|_| "Docker create timed out. Check for an unstarted container.")?
}

fn port_lines(host: &Value) -> String {
    let mut result = vec![];
    if let Some(ports) = host["PortBindings"].as_object() {
        for (port, bindings) in ports {
            for b in list(bindings) {
                let ip = text(b, "HostIp");
                let prefix = if ip.is_empty() {
                    String::new()
                } else {
                    format!("{ip}:")
                };
                result.push(format!("{prefix}{}:{port}", text(b, "HostPort")));
            }
        }
    }
    result.join("\n")
}
fn mount_lines(v: &Value, direct: bool) -> String {
    list(&v["Mounts"])
        .iter()
        .filter(|m| !direct || !DIRECT_FILES.contains(&text(m, "Destination")))
        .filter_map(|m| {
            let src = match text(m, "Type") {
                "volume" => text(m, "Name"),
                "bind" => text(m, "Source"),
                _ => return None,
            };
            Some(format!(
                "{src}:{}:{}",
                text(m, "Destination"),
                if m["RW"] == true { "rw" } else { "ro" }
            ))
        })
        .collect::<Vec<_>>()
        .join("\n")
}
fn device_lines(host: &Value, direct: bool) -> Vec<String> {
    list(&host["Devices"])
        .iter()
        .filter(|d| !direct || !direct_node(d))
        .map(|d| {
            format!(
                "{}:{}:{}",
                text(d, "PathOnHost"),
                text(d, "PathInContainer"),
                text(d, "CgroupPermissions")
            )
        })
        .collect()
}
fn gpu_setting(host: &Value) -> String {
    let Some(req) = list(&host["DeviceRequests"])
        .iter()
        .find(|r| gpu_request(r))
    else {
        return String::new();
    };
    if req["Count"] == -1 {
        return "all".into();
    }
    let ids = list(&req["DeviceIDs"])
        .iter()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>();
    if ids.is_empty() {
        req["Count"].to_string()
    } else {
        format!("device={}", ids.join(","))
    }
}
fn details(v: &Value, link: Option<&Link>) -> Value {
    let c = &v["Config"];
    let host = &v["HostConfig"];
    let direct = direct_enabled(c, host);
    let network = settings::network_name(v);
    let ipam = &v["NetworkSettings"]["Networks"][network]["IPAMConfig"];
    let keys = list(&c["Env"])
        .iter()
        .filter_map(|s| s.as_str()?.split_once('=').map(|p| p.0))
        .collect::<Vec<_>>();
    let labels = c["Labels"]
        .as_object()
        .into_iter()
        .flat_map(|m| m.keys())
        .filter(|k| !reserved(k))
        .collect::<Vec<_>>();
    let number = |key: &str, unit: f64| {
        host[key]
            .as_u64()
            .filter(|n| *n > 0)
            .map(|n| (n as f64 / unit).to_string())
            .unwrap_or_default()
    };
    let mut result = json!({
        "name":cname(v),"proof":proof(v),"running":running(v),"envKeys":keys,"labelKeys":labels,
        "volumes":volume_names(v).collect::<std::collections::BTreeSet<_>>(),
        "hasWebhook":link.is_some_and(|r|r.hook.is_some()),"hasRollback":link.is_some_and(|r|r.backup.is_some()),
        "spec":{
            "image":c["Image"],"restart":restart(v),"network":network,
            "dns":list(&host["Dns"]).iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "),
            "ipv4":text(ipam,"IPv4Address"),"ipv6":text(ipam,"IPv6Address"),
            "logDriver":text(&host["LogConfig"],"Type"),"logOptions":settings::logging(host),
            "healthInterval":settings::seconds(c,"Interval"),"healthTimeout":settings::seconds(c,"Timeout"),
            "healthStart":settings::seconds(c,"StartPeriod"),
            "healthRetries":c["Healthcheck"]["Retries"].as_u64().map(|n|n.to_string()).unwrap_or_default(),
            "hostname":hostname(v),"workdir":text(c,"WorkingDir"),"user":text(c,"User"),
            "cpus":number("NanoCpus",1e9),"memory":number("Memory",1_048_576.0),
            "ports":port_lines(host),"mounts":mount_lines(v,direct),"devices":device_lines(host,direct).join("\n"),
            "gpu":if direct { DIRECT.to_owned() } else { gpu_setting(host) },"readOnly":host["ReadonlyRootfs"]==true,"tty":c["Tty"]==true,
            "init":host["Init"]==true,"interactive":c["OpenStdin"]==true,
            "capAdd":list(&host["CapAdd"]).iter().filter_map(Value::as_str).collect::<Vec<_>>().join(","),
            "capDrop":list(&host["CapDrop"]).iter().filter_map(Value::as_str).collect::<Vec<_>>().join(",")
        }
    });
    advanced::describe(host, &mut result["spec"]);
    result
}
fn hostname(v: &Value) -> &str {
    let value = text(&v["Config"], "Hostname");
    if text(v, "Id").get(..12) == Some(value) {
        ""
    } else {
        value
    }
}
fn reserved(k: &str) -> bool {
    k.starts_with("io.zentauri.") || k.starts_with("com.docker.")
}
fn valid_key(k: &str) -> bool {
    k.len() <= 255
        && k.as_bytes()
            .first()
            .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
        && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
fn path(s: &str) -> bool {
    s.starts_with('/')
        && !s.chars().any(char::is_control)
        && !s.split('/').any(|p| p == ".." || p == ".")
}
fn patch_vars(model: &mut Value, changes: &str, labels: bool) -> Result<()> {
    for line in changes.lines().filter(|s| !s.is_empty()) {
        let (key, value) = if let Some(key) = line.strip_prefix('-') {
            (key, None)
        } else if let Some((key, value)) = line.split_once('=') {
            (key, Some(value))
        } else {
            return Err("Use KEY=value or -KEY on separate lines.".into());
        };
        if labels {
            if !engine::valid_name(key) || reserved(key) {
                return Err("Use a non-reserved label name.".into());
            }
            let map = model["Labels"].as_object_mut().ok_or(INVALID)?;
            if let Some(value) = value {
                map.insert(key.into(), json!(value));
            } else {
                map.remove(key);
            }
        } else {
            if !valid_key(key) {
                return Err("Invalid environment variable name.".into());
            }
            if model["Env"].is_null() {
                model["Env"] = json!([]);
            }
            let vars = model["Env"].as_array_mut().ok_or(INVALID)?;
            vars.retain(|v| {
                v.as_str()
                    .and_then(|s| s.split_once('='))
                    .is_none_or(|(k, _)| k != key)
            });
            if let Some(value) = value {
                vars.push(json!(format!("{key}={value}")));
            }
        }
    }
    Ok(())
}
fn ports(model: &mut Value, raw: &str) -> Result<()> {
    let mut bindings = json!({});
    if model["ExposedPorts"].is_null() {
        model["ExposedPorts"] = json!({});
    }
    for line in raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let (source, target) = line.rsplit_once(':').ok_or(INVALID)?;
        let (ip, published) = source.rsplit_once(':').unwrap_or(("", source));
        let ip = ip
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(ip);
        if !ip.is_empty() && ip.parse::<std::net::IpAddr>().is_err()
            || !engine::valid_mapping(&format!(
                "{}:{target}",
                if published.is_empty() { "1" } else { published }
            ))
        {
            return Err("Use a valid host IP and port, container port and TCP or UDP.".into());
        }
        let target = if target.contains('/') {
            target.to_owned()
        } else {
            format!("{target}/tcp")
        };
        model["ExposedPorts"][&target] = json!({});
        if bindings[&target].is_null() {
            bindings[&target] = json!([]);
        }
        bindings[&target]
            .as_array_mut()
            .unwrap()
            .push(json!({"HostIp":ip,"HostPort":published}));
    }
    model["HostConfig"]["PortBindings"] = bindings;
    model["HostConfig"]["PublishAllPorts"] = json!(false);
    Ok(())
}
fn mounts(raw: &str) -> Result<Value> {
    let mut result = vec![];
    let mut targets = HashSet::new();
    for line in raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let parts = line.split(':').collect::<Vec<_>>();
        let [source, target, rest @ ..] = parts.as_slice() else {
            return Err("Use source:/target[:ro] for each mount.".into());
        };
        if !path(target)
            || *target == "/"
            || !targets.insert(*target)
            || !matches!(rest, [] | ["rw"] | ["ro"])
        {
            return Err("Each mount needs a unique absolute target and ro or rw mode.".into());
        }
        let kind = if path(source) && *source != "/" {
            "bind"
        } else if engine::valid_name(source) {
            "volume"
        } else {
            return Err("Use a named volume or absolute Docker host path.".into());
        };
        result.push(json!({"Type":kind,"Source":source,"Target":target,"ReadOnly":rest==["ro"]}));
    }
    Ok(json!(result))
}
fn devices(raw: &str) -> Result<Value> {
    let mut result = vec![];
    for line in raw.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let parts = line.split(':').collect::<Vec<_>>();
        let (src, dst, mode) = match parts.as_slice() {
            [s] => (*s, *s, "rwm"),
            [s, d] => (*s, *d, "rwm"),
            [s, d, m] => (*s, *d, *m),
            _ => return Err(INVALID.into()),
        };
        if ![src, dst]
            .iter()
            .all(|s| path(s) && s.starts_with("/dev/") && s.len() > 5)
            || mode.is_empty()
            || !mode.bytes().all(|c| b"rwm".contains(&c))
        {
            return Err("Use /dev/source:/dev/target:rwm device mappings.".into());
        }
        result.push(json!({"PathOnHost":src,"PathInContainer":dst,"CgroupPermissions":mode}));
    }
    Ok(json!(result))
}
fn gpu(raw: &str) -> Result<Value> {
    if raw.is_empty() {
        return Ok(json!([]));
    }
    let mut req = json!({"Driver":"","Count":-1,"Capabilities":[["gpu"]],"Options":{}});
    if let Some(ids) = raw.strip_prefix("device=") {
        let ids = ids.split(',').collect::<Vec<_>>();
        if !ids.iter().all(|s| engine::valid_name(s)) {
            return Err("Invalid GPU IDs.".into());
        }
        req["Count"] = json!(0);
        req["DeviceIDs"] = json!(ids);
    } else if raw != "all" {
        req["Count"] = json!(
            raw.parse::<u16>()
                .ok()
                .filter(|n| *n > 0)
                .ok_or("GPU selection must be all, a count or device=0,1.")?
        );
    }
    Ok(json!([req]))
}

// Never infer ownership from a device path or an externally supplied label
// alone. Only an intact, versioned preset is hidden from the editable lists.
fn direct_node(d: &Value) -> bool {
    DIRECT_NODES.contains(&text(d, "PathOnHost"))
        && d["PathOnHost"] == d["PathInContainer"]
        && d["CgroupPermissions"] == "rwm"
}
fn direct_file(m: &Value) -> bool {
    m["Type"] == "bind"
        && DIRECT_FILES.contains(&text(m, "Source"))
        && m["Source"] == m["Target"]
        && m["ReadOnly"] == true
        && m["BindOptions"]["CreateMountpoint"] != true
}
fn direct_enabled(config: &Value, host: &Value) -> bool {
    config["Labels"][DIRECT_LABEL] == "v1"
        && DIRECT_NODES.iter().all(|p| {
            list(&host["Devices"])
                .iter()
                .any(|d| d["PathOnHost"] == *p && direct_node(d))
        })
        && DIRECT_FILES.iter().all(|p| {
            list(&host["Mounts"])
                .iter()
                .any(|m| m["Target"] == *p && direct_file(m))
        })
}
fn gpu_request(req: &Value) -> bool {
    req["Driver"] == "nvidia"
        || list(&req["DeviceIDs"])
            .iter()
            .filter_map(Value::as_str)
            .any(|id| id.starts_with("nvidia.com/gpu="))
        || list(&req["Capabilities"])
            .iter()
            .any(|row| list(row).iter().any(|item| item == "gpu"))
}
fn conflicts_with_direct(target: &str) -> bool {
    let path = Path::new(target);
    path.is_absolute()
        && DIRECT_NODES.iter().chain(&DIRECT_FILES).any(|p| {
            let required = Path::new(p);
            path.starts_with(required) || required.starts_with(path)
        })
}
fn conflicts_with_volumes(volumes: &Value) -> bool {
    volumes
        .as_object()
        .is_some_and(|map| map.keys().any(|key| conflicts_with_direct(key)))
}
fn append_entry(entries: &mut Value, entry: Value) -> Result<()> {
    if entries.is_null() {
        *entries = json!([]);
    }
    entries.as_array_mut().ok_or(INVALID)?.push(entry);
    Ok(())
}
fn attach_direct(model: &mut Value) -> Result<()> {
    if conflicts_with_volumes(&model["Volumes"]) {
        return Err(DIRECT_CONFLICT.into());
    }
    let host = &mut model["HostConfig"];
    if list(&host["Devices"]).iter().any(|d| {
        conflicts_with_direct(text(d, "PathInContainer"))
            || conflicts_with_direct(text(d, "PathOnHost"))
    }) || list(&host["Mounts"])
        .iter()
        .any(|m| conflicts_with_direct(text(m, "Target")))
        || list(&host["Binds"])
            .iter()
            .filter_map(Value::as_str)
            .any(|bind| {
                bind.rsplit(':')
                    .find(|s| s.starts_with('/'))
                    .is_some_and(conflicts_with_direct)
            })
        || conflicts_with_volumes(&host["Tmpfs"])
        || host["Runtime"] == "nvidia"
        || host["Privileged"] == true
    {
        return Err(DIRECT_CONFLICT.into());
    }
    // A deliberate switch from a simple --gpus request is supported.
    // Never discard mixed CDI requests, custom options or unrelated devices.
    if let Some(requests) = host["DeviceRequests"].as_array_mut() {
        let mut gpu = requests.iter().filter(|r| gpu_request(r));
        if let Some(req) = gpu.next()
            && (gpu.next().is_some()
                || !advanced::simple_gpu(req)
                || req["Options"]
                    .as_object()
                    .is_some_and(|opts| !opts.is_empty()))
        {
            return Err(DIRECT_CONFLICT.into());
        }
        requests.retain(|r| !gpu_request(r));
    }
    for path in DIRECT_NODES {
        append_entry(
            &mut host["Devices"],
            json!({
                "PathOnHost":path, "PathInContainer":path, "CgroupPermissions":"rwm"
            }),
        )?;
    }
    for path in DIRECT_FILES {
        append_entry(
            &mut host["Mounts"],
            json!({
                "Type":"bind", "Source":path, "Target":path, "ReadOnly":true,
                "BindOptions":{"CreateMountpoint":false}
            }),
        )?;
    }
    model["Labels"][DIRECT_LABEL] = json!("v1");
    Ok(())
}
async fn verify_direct_platform(ctx: &str, image: &str) -> Result<()> {
    const REQUIRED: &str =
        "NVIDIA direct requires a Linux x86_64 Docker host and a Linux amd64 image.";
    let version = ["version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"];
    let inspect = [
        "image",
        "inspect",
        "--format",
        "{{.Os}}/{{.Architecture}}",
        image,
    ];
    let (server, platform) =
        tokio::try_join!(engine::read(ctx, &version), engine::read(ctx, &inspect))
            .map_err(|_| REQUIRED)?;
    if server.trim() != "linux/amd64" || platform.trim() != "linux/amd64" {
        return Err(REQUIRED.into());
    }
    Ok(())
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct Settings {
    image: Option<String>,
    env: String,
    labels: String,
    command: Option<String>,
    entrypoint: Option<String>,
    workdir: Option<String>,
    user: Option<String>,
    hostname: Option<String>,
    health: Option<String>,
    health_interval: Option<String>,
    health_timeout: Option<String>,
    health_start: Option<String>,
    health_retries: Option<String>,
    dns: Option<String>,
    ipv4: Option<String>,
    ipv6: Option<String>,
    log_driver: Option<String>,
    log_options: Option<String>,
    restart: Option<String>,
    ports: Option<String>,
    mounts: Option<String>,
    network: Option<String>,
    devices: Option<String>,
    gpu: Option<String>,
    cpus: Option<String>,
    memory: Option<String>,
    memory_reservation: Option<String>,
    shm_size: Option<String>,
    extra_hosts: Option<String>,
    runtime: Option<String>,
    privileged: Option<bool>,
    no_new_privileges: Option<bool>,
    sysctls: Option<String>,
    gpu_capabilities: Option<String>,
    cap_add: Option<String>,
    cap_drop: Option<String>,
    read_only: Option<bool>,
    tty: Option<bool>,
    interactive: Option<bool>,
    init: Option<bool>,
}
impl Settings {
    fn parse(v: &Value) -> Result<Self> {
        if v.to_string().contains("\\u0000") {
            return Err(INVALID.into());
        }
        serde_json::from_value(v.clone()).map_err(|_| INVALID.into())
    }
    fn apply(&self, model: &mut Value) -> Result<()> {
        if !model["Labels"].is_object() {
            model["Labels"] = json!({});
        }
        model["Labels"]["io.zentauri.managed"] = json!("true");
        patch_vars(model, &self.env, false)?;
        patch_vars(model, &self.labels, true)?;
        for (key, s) in [("Cmd", &self.command), ("Entrypoint", &self.entrypoint)] {
            if let Some(raw) = s {
                let argv: Vec<String> = serde_json::from_str(raw)
                    .map_err(|_| "Use a JSON array of strings for command and entrypoint.")?;
                model[key] = json!(argv);
            }
        }
        for (key, s) in [
            ("Hostname", &self.hostname),
            ("User", &self.user),
            ("WorkingDir", &self.workdir),
        ] {
            if let Some(raw) = s {
                model[key] = json!(raw);
            }
        }
        self.apply_health(model)?;
        if let Some(v) = self.tty {
            model["Tty"] = json!(v);
        }
        if let Some(v) = self.interactive {
            model["OpenStdin"] = json!(v);
        }
        if let Some(raw) = &self.ports {
            ports(model, raw)?;
        }
        self.apply_network(model)?;
        self.apply_logging(&mut model["HostConfig"])?;
        let was_direct = direct_enabled(model, &model["HostConfig"]);
        let direct = self.gpu.as_deref().map_or(was_direct, |raw| raw == DIRECT);
        let changing_devices =
            self.gpu.is_some() || self.mounts.is_some() || self.devices.is_some();
        if was_direct && changing_devices {
            model["Labels"]
                .as_object_mut()
                .ok_or(INVALID)?
                .remove(DIRECT_LABEL);
            let host = &mut model["HostConfig"];
            host["Mounts"]
                .as_array_mut()
                .ok_or(INVALID)?
                .retain(|m| !direct_file(m));
            host["Devices"]
                .as_array_mut()
                .ok_or(INVALID)?
                .retain(|d| !direct_node(d));
        }
        let host = &mut model["HostConfig"];
        if let Some(raw) = &self.mounts {
            let mut updated = mounts(raw)?;
            for item in list(&host["Mounts"]) {
                if !matches!(text(item, "Type"), "volume" | "bind") {
                    updated.as_array_mut().ok_or(INVALID)?.push(item.clone());
                }
            }
            host["Mounts"] = updated;
            host["Binds"] = Value::Null;
        }
        if let Some(raw) = &self.devices {
            host["Devices"] = devices(raw)?;
        }
        if !direct {
            self.apply_gpu(host)?;
        } else if self
            .gpu_capabilities
            .as_deref()
            .is_some_and(|v| !v.is_empty())
        {
            return Err(
                "NVIDIA direct shares fixed driver files and cannot set GPU capabilities.".into(),
            );
        }
        if let Some(v) = self.read_only {
            host["ReadonlyRootfs"] = json!(v);
        }
        if let Some(v) = self.init {
            host["Init"] = json!(v);
        }
        if let Some(raw) = &self.restart {
            if !valid_restart(raw) {
                return Err("Invalid Docker restart policy.".into());
            }
            let (strategy, retries) = raw.split_once(':').unwrap_or((raw, "0"));
            host["RestartPolicy"] = json!({"Name":strategy,"MaximumRetryCount":retries.parse::<u32>().unwrap_or_default()});
        }
        if let Some(raw) = &self.cpus {
            let count = if raw.is_empty() {
                0.0
            } else {
                raw.parse::<f64>()
                    .ok()
                    .filter(|v| v.is_finite() && *v >= 0.001 && *v <= 65536.0)
                    .ok_or("Use a positive CPU limit.")?
            };
            host["NanoCpus"] = json!((count * 1e9).round() as u64);
            host["CpuPeriod"] = json!(0);
            host["CpuQuota"] = json!(0);
        }
        if let Some(raw) = &self.memory {
            let mib = if raw.is_empty() {
                0
            } else {
                raw.parse::<u64>()
                    .ok()
                    .filter(|v| (6..=16_777_216).contains(v))
                    .ok_or("Use a memory limit of at least 6 MiB.")?
            };
            host["Memory"] = json!(mib * 1_048_576);
            host["MemorySwap"] = json!(0);
        }
        for (name, raw) in [("CapAdd", &self.cap_add), ("CapDrop", &self.cap_drop)] {
            if let Some(raw) = raw {
                let caps = raw
                    .split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>();
                if !caps
                    .iter()
                    .all(|s| s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'))
                {
                    return Err("Invalid Linux capability.".into());
                }
                host[name] = json!(caps);
            }
        }
        self.apply_advanced(host)?;
        if direct && (host["Privileged"] == true || host["Runtime"] == "nvidia") {
            return Err(DIRECT_CONFLICT.into());
        }
        if direct && changing_devices {
            attach_direct(model)?;
        }
        Ok(())
    }
}

fn network_settings(v: &Value, duplicate: bool) -> Value {
    let mut networks = json!({});
    if let Some(items) = v["NetworkSettings"]["Networks"].as_object() {
        for (name, original) in items {
            let mut cfg = json!({});
            for key in ["Links", "DriverOpts", "GwPriority"] {
                if !original[key].is_null() {
                    cfg[key] = original[key].clone();
                }
            }
            if !duplicate {
                if !original["IPAMConfig"].is_null() {
                    cfg["IPAMConfig"] = original["IPAMConfig"].clone();
                }
                let aliases = list(&original["Aliases"])
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|s| *s != cname(v) && !text(v, "Id").starts_with(*s))
                    .collect::<Vec<_>>();
                if !aliases.is_empty() {
                    cfg["Aliases"] = json!(aliases);
                }
            }
            networks[name] = cfg;
        }
    }
    json!({"EndpointsConfig":networks})
}

// Docker's inspect output lists both explicit and image-created anonymous
// volumes. Reattach each original volume rather than silently mounting an
// empty one when the replacement image declares the same path.
fn preserve_volumes(v: &Value, host: &mut Value) -> Result<()> {
    for mount in list(&v["Mounts"]).iter().filter(|m| m["Type"] == "volume") {
        let source = text(mount, "Name");
        let target = text(mount, "Destination");
        if !engine::valid_name(source) || !path(target) {
            return Err("Cannot verify a mounted volume.".into());
        }
        if list(&host["Binds"])
            .iter()
            .filter_map(Value::as_str)
            .any(|b| b.split(':').nth(1) == Some(target))
        {
            continue;
        }
        if host["Mounts"].is_null() {
            host["Mounts"] = json!([]);
        }
        let mounts = host["Mounts"].as_array_mut().ok_or(INVALID)?;
        if let Some(found) = mounts.iter_mut().find(|m| m["Target"] == target) {
            found["Source"] = json!(source);
        } else {
            mounts.push(json!({"Type":"volume","Source":source,"Target":target,"ReadOnly":mount["RW"]==false}));
        }
    }
    Ok(())
}

fn inherited(model: &mut Value, old: &Value) {
    // Let new image defaults take effect without discarding user overrides.
    for key in [
        "Cmd",
        "Entrypoint",
        "Healthcheck",
        "WorkingDir",
        "User",
        "StopSignal",
        "Shell",
    ] {
        if old.get(key).is_some() && model[key] == old[key] {
            model.as_object_mut().unwrap().remove(key);
        }
    }
    if let Some(vars) = model["Env"].as_array_mut() {
        vars.retain(|v| !list(&old["Env"]).contains(v));
    }
    if let Some(map) = model["Labels"].as_object_mut() {
        map.retain(|k, v| old["Labels"][k] != *v);
    }
}

async fn build(
    ctx: &str,
    original: Option<&Value>,
    spec: &Settings,
    duplicate: bool,
    should_pull: bool,
) -> Result<Value> {
    let image = spec
        .image
        .as_deref()
        .or_else(|| original.and_then(|v| v["Config"]["Image"].as_str()))
        .ok_or("Choose a Docker image.")?;
    engine::image_ref(image)?;
    let mut model = json!({"HostConfig":{},"NetworkingConfig":{}});
    if let Some(v) = original {
        let host = &v["HostConfig"];
        if !list(&host["VolumesFrom"]).is_empty()
            || ["NetworkMode", "PidMode", "IpcMode", "UTSMode"]
                .iter()
                .any(|k| text(host, k).starts_with("container:"))
        {
            return Err("Containers sharing another container’s namespace or volumes require manual recreation.".into());
        }
        model = v["Config"].clone();
        model["Hostname"] = json!(hostname(v));
        model["HostConfig"] = host.clone();
        model["NetworkingConfig"] = network_settings(v, duplicate);
        if spec.network.is_some() || spec.ipv4.is_some() || spec.ipv6.is_some() {
            model["HostConfig"]["NetworkMode"] = json!(settings::network_name(v));
        }
        if spec.mounts.is_none() {
            for m in list(&v["Mounts"]).iter().filter(|m| m["Type"] == "volume") {
                engine::check_volume(ctx, text(m, "Name")).await?;
            }
            preserve_volumes(v, &mut model["HostConfig"])?;
        }
        if let Ok(old) = image_info(ctx, text(v, "Image")).await {
            inherited(&mut model, &old);
        }
    }
    model["Image"] = json!(image);
    spec.apply(&mut model)?;
    for item in list(&model["HostConfig"]["Mounts"]) {
        if item["Type"] == "volume" {
            engine::check_volume(ctx, text(item, "Source")).await?;
        }
    }
    if should_pull {
        pull(ctx, image).await?;
    }
    let img = image_info(ctx, image).await?;
    if direct_enabled(&model, &model["HostConfig"]) {
        if conflicts_with_volumes(&img["Volumes"]) {
            return Err(DIRECT_CONFLICT.into());
        }
        verify_direct_platform(ctx, image).await?;
    }
    if img["Labels"]["io.zentauri.protected"] == "true"
        || [
            "com.docker.compose.project",
            "com.docker.swarm.service.id",
            "com.docker.swarm.service.name",
        ]
        .iter()
        .any(|k| !text(&img["Labels"], k).is_empty())
    {
        return Err("Protected or orchestrator-managed images cannot be created here.".into());
    }
    Ok(model)
}

async fn ready(ctx: &str, id: &str) -> Result<()> {
    let since = Instant::now();
    loop {
        sleep(Duration::from_millis(500)).await;
        let v = inspect(ctx, id).await?;
        if !running(&v) || v["RestartCount"].as_u64().unwrap_or_default() > 0 {
            return Err("The replacement exited or restarted during startup.".into());
        }
        match text(&v["State"]["Health"], "Status") {
            "unhealthy" => return Err("The container health check failed.".into()),
            "healthy" => return Ok(()),
            "" | "none" if since.elapsed() >= Duration::from_secs(2) => return Ok(()),
            _ => (),
        }
        if since.elapsed() >= Duration::from_secs(90) {
            return Err("The container did not become healthy in 90 seconds.".into());
        }
    }
}
async fn launch(ctx: &str, id: &str) -> Result<()> {
    crate::resilience::verify(ctx, &json!({"ids":[id]})).await?;
    command(ctx, &["container", "start", id]).await?;
    ready(ctx, id).await
}
async fn policy(ctx: &str, id: &str, name: &str) -> Result<()> {
    if !valid_restart(name) {
        return Err(INVALID.into());
    }
    command(ctx, &["container", "update", "--restart", name, id]).await
}
async fn rename(ctx: &str, id: &str, name: &str) -> Result<()> {
    if !engine::valid_name(name) {
        return Err(INVALID.into());
    }
    command(ctx, &["container", "rename", id, name]).await
}

struct Swap {
    old: String,
    name: String,
    old_restart: String,
    revision: String,
    running: bool,
    candidate: String,
    from: String,
    backup: String,
    previous_policy: Option<String>,
    touched: bool,
}
impl Swap {
    async fn stage(ctx: &str, v: &Value, mode: Mode<'_>) -> Result<Self> {
        let (candidate, from, previous_policy) = match mode {
            Mode::Replace(body) => {
                let from = unique(STAGE);
                (create(ctx, &from, body).await?, from, None)
            }
            Mode::Rollback(point) => {
                let saved = inspect(ctx, &point.id).await?;
                if cname(&saved) != point.name
                    || !matches!(text(&saved["State"], "Status"), "created" | "exited")
                    || restart(&saved) != "no"
                {
                    return Err(
                        "Rollback point changed. Check its name, restart policy and state.".into(),
                    );
                }
                (
                    point.id.clone(),
                    point.name.clone(),
                    Some(point.restart.clone()),
                )
            }
        };
        Ok(Self {
            old: text(v, "Id").into(),
            name: cname(v).into(),
            old_restart: restart(v),
            revision: proof(v),
            running: running(v),
            candidate,
            from,
            backup: unique(BACKUP),
            previous_policy,
            touched: false,
        })
    }

    async fn execute(&mut self, ctx: &str) -> Result<()> {
        let original = inspect(ctx, &self.old).await?;
        let candidate = inspect(ctx, &self.candidate).await?;
        if proof(&original) != self.revision
            || cname(&candidate) != self.from
            || !matches!(text(&candidate["State"], "Status"), "created" | "exited")
        {
            return Err(STALE.into());
        }
        self.touched = true;
        if self.running {
            command(ctx, &["container", "stop", &self.old]).await?;
        }
        if self.old_restart != "no" {
            policy(ctx, &self.old, "no").await?;
        }
        rename(ctx, &self.old, &self.backup).await?;
        rename(ctx, &self.candidate, &self.name).await?;
        if let Some(p) = &self.previous_policy
            && p != "no"
        {
            policy(ctx, &self.candidate, p).await?;
        }
        if self.running {
            launch(ctx, &self.candidate).await?;
        }
        Ok(())
    }

    async fn undo_candidate(&self, ctx: &str) -> Result<()> {
        if !self.touched && self.previous_policy.is_some() {
            return Ok(());
        }
        let v = inspect(ctx, &self.candidate).await?;
        if cname(&v) != self.from && cname(&v) != self.name {
            return Err(STALE.into());
        }
        if self.previous_policy.is_none() {
            if v["Config"]["Labels"]["io.zentauri.managed"] != "true" {
                return Err(STALE.into());
            }
            return command(ctx, &["container", "rm", "--force", &self.candidate]).await;
        }
        if running(&v) || v["State"]["Restarting"] == true {
            command(ctx, &["container", "stop", &self.candidate]).await?;
        }
        if restart(&v) != "no" {
            policy(ctx, &self.candidate, "no").await?;
        }
        if cname(&v) != self.from {
            rename(ctx, &self.candidate, &self.from).await?;
        }
        Ok(())
    }

    async fn restore_original(&self, ctx: &str) -> Result<()> {
        if !self.touched {
            return Ok(());
        }
        let old = inspect(ctx, &self.old).await?;
        if cname(&old) == self.backup {
            rename(ctx, &self.old, &self.name).await?;
        } else if cname(&old) != self.name {
            return Err(STALE.into());
        }
        if restart(&old) != self.old_restart {
            policy(ctx, &self.old, &self.old_restart).await?;
        }
        if self.running && !running(&old) {
            crate::resilience::verify(ctx, &json!({"ids":[&self.old]})).await?;
            command(ctx, &["container", "start", &self.old]).await?;
        }
        Ok(())
    }
}
enum Mode<'a> {
    Replace(&'a Value),
    Rollback(&'a Recovery),
}

async fn switch(
    ctx: &str,
    root: &Path,
    mut store: Store,
    targets: Vec<(Value, Option<Value>)>,
    expected_image: Option<&str>,
) -> Result<Value> {
    let mut steps = Vec::new();
    let result: Result<Value> = async {
        // Create every candidate before taking the first workload offline.
        for (v, body) in &targets {
            let mode = if let Some(spec) = body {
                Mode::Replace(spec)
            } else {
                Mode::Rollback(store.backup(ctx, text(v, "Id"))?)
            };
            steps.push(Swap::stage(ctx, v, mode).await?);
        }
        let mut changed = vec![];
        for step in &mut steps {
            if let Some(expected) = expected_image
                && inspect(ctx, &step.candidate).await?["Image"] != expected
            {
                return Err("The approved image changed. Run a fresh update test.".into());
            }
            step.execute(ctx).await?;
            let entry = store.entry(ctx, &step.old);
            entry.id = step.candidate.clone();
            if let Some(previous) = entry.backup.take()
                && previous.id != step.candidate
            {
                entry.older.push(previous);
            }
            entry.backup = Some(Recovery {
                id: step.old.clone(),
                name: step.backup.clone(),
                restart: step.old_restart.clone(),
            });
            changed.push(json!({"id":step.candidate,"name":step.name,"previous":step.old}));
        }
        store.save(root)?;
        Ok(json!({"changed":changed}))
    }
    .await;
    if let Err(error) = result {
        let mut incomplete = false;
        for step in steps.iter().rev() {
            incomplete |= step.undo_candidate(ctx).await.is_err();
            incomplete |= step.restore_original(ctx).await.is_err();
        }
        let status = if incomplete {
            "Recovery is incomplete. Check the original and recovery containers immediately."
        } else if steps.iter().any(|s| s.touched) {
            "The original containers were restored."
        } else {
            "No original containers were stopped."
        };
        return Err(format!("{error} {status}"));
    }
    result
}

fn literal(s: &str) -> String {
    s.replace('$', "$$")
}
fn placeholder(index: usize, kind: &str, key: &str) -> String {
    format!("${{ZENTAURI_{index}_{kind}_{key}:?Provide {kind} for service {index}}}")
}
fn yaml_group(name: &str, entries: &BTreeMap<String, Value>, output: &mut String) {
    if entries.is_empty() {
        return;
    }
    output.push_str(&format!("{name}:\n"));
    for (key, value) in entries {
        output.push_str(&format!("  {}:\n", json!(key)));
        for (field, v) in value.as_object().unwrap() {
            output.push_str(&format!("    {field}: {v}\n"));
        }
    }
}

#[derive(Default)]
struct Compose {
    volumes: BTreeMap<String, Value>,
    networks: BTreeMap<String, Value>,
    services: BTreeMap<String, Value>,
}
impl Compose {
    fn item(&mut self, v: &Value, defaults: &Value) -> Result<()> {
        let name = cname(v);
        if !engine::valid_name(name) || self.services.contains_key(name) {
            return Err(STALE.into());
        }
        let mut config = v["Config"].clone();
        inherited(&mut config, defaults);
        let host = &v["HostConfig"];
        let index = self.services.len() + 1;
        let mut service = json!({"image":config["Image"],"restart":restart(v)});
        for (field, source) in [
            ("user", "User"),
            ("working_dir", "WorkingDir"),
            ("domainname", "Domainname"),
            ("stop_signal", "StopSignal"),
        ] {
            let value = text(&config, source);
            if !value.is_empty() {
                service[field] = json!(literal(value));
            }
        }
        if !hostname(v).is_empty() {
            service["hostname"] = json!(literal(hostname(v)));
        }
        for (field, flag) in [
            ("read_only", &host["ReadonlyRootfs"]),
            ("init", &host["Init"]),
            ("tty", &config["Tty"]),
            ("stdin_open", &config["OpenStdin"]),
            ("privileged", &host["Privileged"]),
        ] {
            if flag == true {
                service[field] = json!(true);
            }
        }
        for (field, key) in [
            ("cap_add", "CapAdd"),
            ("cap_drop", "CapDrop"),
            ("dns", "Dns"),
            ("extra_hosts", "ExtraHosts"),
        ] {
            if !list(&host[key]).is_empty() {
                let items = list(&host[key])
                    .iter()
                    .filter_map(Value::as_str)
                    .map(literal)
                    .collect::<Vec<_>>();
                service[field] = json!(items);
            }
        }
        if list(&host["SecurityOpt"]).iter().any(|s| {
            matches!(
                s.as_str(),
                Some("no-new-privileges" | "no-new-privileges:true")
            )
        }) {
            service["security_opt"] = json!(["no-new-privileges:true"]);
        }
        advanced::compose(host, &mut service);
        if let Some(mem) = host["Memory"].as_u64().filter(|n| *n > 0) {
            service["mem_limit"] = json!(mem.to_string());
        }
        if let Some(cpu) = host["NanoCpus"].as_u64().filter(|n| *n > 0) {
            service["cpus"] = json!(cpu as f64 / 1e9);
        }
        let mut vars = BTreeMap::new();
        for var in list(&config["Env"]).iter().filter_map(Value::as_str) {
            if let Some((key, _)) = var.split_once('=')
                && valid_key(key)
            {
                vars.insert(key, placeholder(index, "ENV", key));
            }
        }
        if !vars.is_empty() {
            service["environment"] = json!(vars);
        }
        for (key, field) in [("Cmd", "command"), ("Entrypoint", "entrypoint")] {
            let argv = list(&config[key]);
            if !argv.is_empty() {
                service[field] = json!(
                    (0..argv.len())
                        .map(|n| placeholder(index, field, &n.to_string()))
                        .collect::<Vec<_>>()
                );
            }
        }
        if config["Healthcheck"].is_object() {
            let test = list(&config["Healthcheck"]["Test"]);
            service["healthcheck"] = if test.first().is_some_and(|s| s == "NONE") {
                json!({"disable":true})
            } else {
                json!({"test":["CMD-SHELL",placeholder(index,"HEALTH","CHECK")]})
            };
        }
        let mut ports = Vec::new();
        if let Some(bindings) = host["PortBindings"].as_object() {
            for (key, values) in bindings {
                let (port, protocol) = key.split_once('/').ok_or(INVALID)?;
                let target = port.parse::<u16>().map_err(|_| INVALID)?;
                for binding in list(values) {
                    let mut item = json!({"target":target, "protocol":protocol});
                    if !text(binding, "HostIp").is_empty() {
                        item["host_ip"] = binding["HostIp"].clone();
                    }
                    if !text(binding, "HostPort").is_empty() {
                        item["published"] = binding["HostPort"].clone();
                    }
                    ports.push(item);
                }
            }
        }
        if !ports.is_empty() {
            service["ports"] = json!(ports);
        }
        let mut mounts = vec![];
        for m in list(&v["Mounts"]) {
            let mut item = json!({"type":m["Type"],"target":literal(text(m,"Destination")),"read_only":m["RW"]==false});
            match text(m, "Type") {
                "volume" => {
                    let key = text(m, "Name");
                    if !engine::valid_name(key) {
                        return Err("Unsupported volume name in Compose export.".into());
                    }
                    self.volumes
                        .insert(key.into(), json!({"external":true,"name":key}));
                    item["source"] = json!(key);
                }
                "bind" => {
                    item["source"] = json!(literal(text(m, "Source")));
                    item["bind"] = json!({"create_host_path":false});
                }
                "tmpfs" => (),
                _ => return Err("Unsupported mount type in Compose export.".into()),
            }
            mounts.push(item);
        }
        if !mounts.is_empty() {
            service["volumes"] = json!(mounts);
        }
        let mode = text(host, "NetworkMode");
        if matches!(mode, "bridge" | "default" | "none" | "host") {
            service["network_mode"] = json!(if mode == "default" { "bridge" } else { mode });
        } else if let Some(net) = v["NetworkSettings"]["Networks"].as_object() {
            let mut attached = json!({});
            for (key, endpoint) in net {
                if !engine::valid_name(key) {
                    return Err("Unsupported network name in Compose export.".into());
                }
                self.networks
                    .insert(key.clone(), json!({"external":true,"name":key}));
                let aliases = list(&endpoint["Aliases"])
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|a| engine::valid_name(a))
                    .collect::<Vec<_>>();
                attached[key] = if aliases.is_empty() {
                    json!({})
                } else {
                    json!({"aliases":aliases})
                };
            }
            if !net.is_empty() {
                service["networks"] = attached;
            }
        }
        // Export explicit host mappings, including the direct preset.
        let devices = device_lines(host, false);
        if !devices.is_empty() {
            service["devices"] = json!(devices);
        }
        let mut gpus = vec![];
        for r in list(&host["DeviceRequests"]) {
            let mut req = json!({"capabilities":["gpu"]});
            if advanced::simple_gpu(r) {
                req["capabilities"] = r["Capabilities"][0].clone();
            }
            if !text(r, "Driver").is_empty() {
                req["driver"] = r["Driver"].clone();
            }
            if !list(&r["DeviceIDs"]).is_empty() {
                req["device_ids"] = r["DeviceIDs"].clone();
            } else {
                req["count"] = if r["Count"] == -1 {
                    json!("all")
                } else {
                    r["Count"].clone()
                };
            }
            gpus.push(req);
        }
        if !gpus.is_empty() {
            service["deploy"] = json!({"resources":{"reservations":{"devices":gpus}}});
        }
        self.services.insert(name.into(), service);
        Ok(())
    }
    fn yaml(&self) -> String {
        let mut out = String::from(
            "# Review host paths, shared volumes and published ports before use.\n# Supply required variables separately. Container labels are omitted.\n",
        );
        yaml_group("services", &self.services, &mut out);
        yaml_group("networks", &self.networks, &mut out);
        yaml_group("volumes", &self.volumes, &mut out);
        out
    }
}

fn volume_names(v: &Value) -> impl Iterator<Item = &str> {
    list(&v["Mounts"])
        .iter()
        .filter(|m| m["Type"] == "volume")
        .map(|m| text(m, "Name"))
}

async fn update(
    ctx: &str,
    root: &Path,
    store: Store,
    ids: &[&str],
    rollback: bool,
    should_pull: bool,
    protection: (bool, Option<&str>),
) -> Result<Value> {
    let (backup_volumes, expected_image) = protection;
    crate::resilience::verify(ctx, &json!({"ids":ids})).await?;
    let mut targets = vec![];
    for id in ids {
        store.ensure_independent(ctx, id)?;
        let v = inspect(ctx, id).await?;
        standalone(&v)?;
        if rollback {
            store.backup(ctx, id)?;
        }
        targets.push((v, None));
    }
    if !rollback && backup_volumes {
        // Inspect every target first. Never accept volume names from the browser,
        // and take only one snapshot when containers share the same mount.
        let names = targets
            .iter()
            .flat_map(|(v, _)| volume_names(v))
            .collect::<std::collections::BTreeSet<_>>();
        for name in names {
            crate::storage::action(ctx, "storage.backup", &json!({"name":name}), root)
                .await
                .map_err(|e| {
                    format!("Backup failed for {name}. No containers were replaced. {e}")
                })?;
        }
    }
    if !rollback {
        let mut images = HashSet::new();
        for (v, body) in &mut targets {
            let pull = should_pull && images.insert(text(&v["Config"], "Image").to_owned());
            *body = Some(build(ctx, Some(v), &Settings::default(), false, pull).await?);
        }
    }
    switch(ctx, root, store, targets, expected_image).await
}

fn commit_options(v: &Value, args: &Value) -> Result<Vec<String>> {
    let labels = &v["Config"]["Labels"];
    if !clean_name(cname(v))
        || !matches!(
            text(&v["State"], "Status"),
            "running" | "exited" | "created"
        )
        || labels["io.zentauri.protected"] == "true"
        || !text(labels, "com.docker.swarm.service.id").is_empty()
        || !text(labels, "com.docker.swarm.service.name").is_empty()
    {
        return Err("Choose an unprotected, running or stopped container outside Swarm.".into());
    }
    confirm(args, cname(v))?;
    let reference = text(args, "name");
    engine::tag_parts(reference)?;
    crate::policy::check_image(reference)?;
    let mut cmd = vec![
        "container".to_owned(),
        "commit".into(),
        "--pause=true".into(),
    ];
    // Docker copies container labels into the committed image. Clear the
    // management labels so a later run cannot join the original project.
    for label in labels.as_object().into_iter().flat_map(|map| map.keys()) {
        if label.starts_with("com.docker.compose.") || label.starts_with("io.zentauri.") {
            if !engine::valid_name(label) {
                return Err("Cannot safely clear an ownership label.".into());
            }
            cmd.extend(["--change".into(), format!("LABEL {label}=\"\"")]);
        }
    }
    cmd.extend([text(v, "Id").to_owned(), reference.to_owned()]);
    Ok(cmd)
}

async fn change(ctx: &str, op: &str, args: &Value, root: &Path) -> Result<Value> {
    permitted()?;
    let _guard = CHANGES
        .try_acquire()
        .map_err(|_| "Another workload operation is in progress.")?;
    let mut store = Store::load(root)?;
    if op == "workload.commit" {
        let id = id_arg(args)?;
        store.ensure_independent(ctx, id)?;
        let cmd = commit_options(&inspect(ctx, id).await?, args)?;
        let reference = text(args, "name");
        if !engine::read(ctx, &["image", "ls", "--quiet", reference])
            .await?
            .trim()
            .is_empty()
        {
            return Err("The tag already exists. Choose a new tag for this image.".into());
        }
        let parts = cmd.iter().map(String::as_str).collect::<Vec<_>>();
        engine::run(Some(ctx), &parts, None, 600).await.map_err(
            |_| "Image capture failed. Check the container state, disk space and image reference.",
        )?;
        // Some CLI versions print warnings alongside the image ID.
        let output =
            engine::read(ctx, &["image", "inspect", "--format", "{{.Id}}", reference]).await?;
        let id = output.trim();
        if !id.strip_prefix("sha256:").is_some_and(full) {
            return Err("The capture finished. Refresh Images to verify its ID.".into());
        }
        return Ok(json!({"id":id, "name":reference}));
    }
    if op == "workload.discard" {
        let id = id_arg(args)?;
        let link = store
            .records
            .iter_mut()
            .find(|r| r.context == ctx && r.id == args["owner"])
            .ok_or(STALE)?;
        let point = link
            .backup
            .iter()
            .chain(&link.older)
            .find(|b| b.id == id)
            .ok_or(STALE)?;
        confirm(args, &point.name)?;
        let filter = format!("id={id}");
        let live = engine::read(
            ctx,
            &[
                "container",
                "ls",
                "--all",
                "--quiet",
                "--no-trunc",
                "--filter",
                &filter,
            ],
        )
        .await
        .map_err(|_| STALE)?;
        if !live.trim().is_empty() {
            let saved = inspect(ctx, id).await?;
            if live.trim() != id
                || cname(&saved) != point.name
                || restart(&saved) != "no"
                || !matches!(text(&saved["State"], "Status"), "created" | "exited")
            {
                return Err("Only the recorded, stopped rollback container can be retired.".into());
            }
            // Never force removal and never request deletion of any volumes.
            command(ctx, &["container", "rm", id]).await?;
        }
        if link.backup.as_ref().is_some_and(|b| b.id == id) {
            link.backup = link.older.pop();
        } else {
            link.older.retain(|b| b.id != id);
        }
        store.save(root)?;
        return Ok(json!({}));
    }
    if matches!(op, "workload.update" | "workload.rollback") {
        let rollback = op == "workload.rollback";
        confirm(args, if rollback { "ROLLBACK" } else { "UPDATE" })?;
        let ids = ids_arg(args, 8)?;
        return update(
            ctx,
            root,
            store,
            &ids,
            rollback,
            args["pull"] != false,
            (
                args["backupVolumes"] == true,
                args["expectedImage"].as_str(),
            ),
        )
        .await;
    }
    let source = if op == "workload.create" {
        None
    } else {
        let id = id_arg(args)?;
        store.ensure_independent(ctx, id)?;
        let v = inspect(ctx, id).await?;
        standalone(&v)?;
        if op == "workload.webhook" {
            confirm(args, cname(&v))?;
            let entry = store.entry(ctx, id);
            let token = match text(args, "mode") {
                "rotate" => {
                    let token = unique(&unique(""));
                    entry.hook = Some(hash(&token));
                    entry.pull = args["pull"] != false;
                    Some(token)
                }
                "revoke" => {
                    entry.hook = None;
                    None
                }
                _ => return Err("Choose rotate or revoke.".into()),
            };
            store.save(root)?;
            return Ok(json!({"token":token}));
        }
        if args["proof"] != proof(&v) {
            return Err(STALE.into());
        }
        Some(v)
    };
    let name = engine::name(args, "name")?;
    if !clean_name(name) {
        return Err("Choose a non-reserved container name.".into());
    }
    confirm(args, name)?;
    if op == "workload.rename" {
        rename(ctx, id_arg(args)?, name).await?;
        return Ok(json!({"id":args["id"],"name":name}));
    }
    if op == "workload.live" {
        if source.as_ref().is_none_or(|v| cname(v) != name) {
            return Err(STALE.into());
        }
        let id = id_arg(args)?;
        crate::resilience::verify(ctx, &json!({"ids":[id]})).await?;
        let cmd = settings::live_args(&args["spec"], id)?;
        let parts = cmd.iter().map(String::as_str).collect::<Vec<_>>();
        command(ctx, &parts).await?;
        return Ok(json!({"id":id,"name":name}));
    }
    let edit = op == "workload.edit";
    if edit && source.as_ref().is_none_or(|v| cname(v) != name) {
        return Err("Use Rename to change the container name.".into());
    }
    let spec = Settings::parse(&args["spec"])?;
    advanced::approve(args, source.as_ref(), &spec)?;
    let body = build(
        ctx,
        source.as_ref(),
        &spec,
        op == "workload.duplicate",
        args["pull"] == true,
    )
    .await?;
    if edit {
        return switch(
            ctx,
            root,
            store,
            vec![(source.ok_or(STALE)?, Some(body))],
            None,
        )
        .await;
    }
    let id = create(ctx, name, &body).await?;
    if args["start"] != false
        && let Err(error) = launch(ctx, &id).await
    {
        let removed = command(ctx, &["container", "rm", "--force", &id])
            .await
            .is_ok();
        return Err(format!(
            "{error} {}",
            if removed {
                "The new container was removed."
            } else {
                "Check the new container manually."
            }
        ));
    }
    Ok(json!({"id":id,"name":name}))
}

pub async fn action(context: &str, op: &str, args: &Value, root: &Path) -> Result<Value> {
    if !engine::valid_name(context) {
        return Err("Select a Docker environment.".into());
    }
    match op {
        "workload.history" => {
            let store = Store::load(root)?;
            let mut rows = vec![];
            for entry in store.records.iter().filter(|r| r.context == context) {
                for (i, p) in entry
                    .backup
                    .iter()
                    .chain(entry.older.iter().rev())
                    .enumerate()
                {
                    rows.push(json!({"owner":entry.id,"id":p.id,"name":p.name,"latest":i==0}));
                }
            }
            Ok(json!({"points":rows}))
        }
        "workload.inspect" => {
            let id = id_arg(args)?;
            let v = inspect(context, id).await?;
            standalone(&v)?;
            let store = Store::load(root)?;
            store.ensure_independent(context, id)?;
            Ok(details(&v, store.find(context, id)))
        }
        "workload.compose" => {
            let mut compose = Compose::default();
            for id in ids_arg(args, 32)? {
                let v = inspect(context, id).await?;
                let defaults = image_info(context, text(&v, "Image"))
                    .await
                    .unwrap_or_default();
                compose.item(&v, &defaults)?;
            }
            Ok(json!({"yaml":compose.yaml()}))
        }
        "workload.create" | "workload.edit" | "workload.duplicate" | "workload.rename"
        | "workload.commit" | "workload.live" | "workload.update" | "workload.rollback"
        | "workload.webhook" | "workload.discard" => {
            // A disconnected browser must not cancel the transaction halfway.
            let (ctx, op, args, root) = (
                context.to_owned(),
                op.to_owned(),
                args.clone(),
                root.to_owned(),
            );
            tokio::spawn(async move { change(&ctx, &op, &args, &root).await })
                .await
                .map_err(|_| "Workload operation interrupted. Check the environment.")?
        }
        _ => Err("Unknown workload action.".into()),
    }
}
pub async fn webhook(root: &Path, token: &str) -> Result<(String, String)> {
    permitted()?;
    if !full(token) {
        return Err(HOOK.into());
    }
    let digest = hash(token);
    let root = root.to_owned();
    tokio::spawn(async move {
        let _guard = CHANGES.try_acquire().map_err(|_| HOOK)?;
        let store = Store::load(&root)?;
        let link = store
            .records
            .iter()
            .find(|r| {
                r.hook
                    .as_ref()
                    .is_some_and(|d| bool::from(d.as_bytes().ct_eq(digest.as_bytes())))
            })
            .ok_or(HOOK)?;
        let (ctx, id, pull) = (link.context.clone(), link.id.clone(), link.pull);
        let result = update(&ctx, &root, store, &[&id], false, pull, (false, None)).await?;
        Ok((ctx, text(&result["changed"][0], "name").to_owned()))
    })
    .await
    .map_err(|_| HOOK)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    fn fixture() -> Value {
        json!({
            "Id":"a".repeat(64),"Name":"/test","Platform":"linux","State":{"Status":"running"},
            "Config":{"Image":"example:v1","User":"1000:1000","Env":["TOKEN=private","KEEP=yes"],
                "Labels":{"host":"private"},"Cmd":["password=private"],"Entrypoint":["private"],
                "Healthcheck":{"Test":["CMD-SHELL","private"]}},
            "HostConfig":{"AutoRemove":false,"NetworkMode":"custom","SecurityOpt":["seccomp=private"],
                "RestartPolicy":{"Name":"unless-stopped"},"Memory":134217728,"NanoCpus":500000000,
                "PortBindings":{"80/tcp":[{"HostIp":"::1","HostPort":"8080"}]}},
            "NetworkSettings":{"Networks":{"custom":{"Aliases":["test","worker"],"IPAMConfig":{"IPv4Address":"10.0.0.3"}}}},
            "Mounts":[{"Type":"volume","Name":"test-data","Destination":"/data","RW":true}]
        })
    }

    #[test]
    fn image_capture_is_pinned_and_clears_ownership_labels() {
        let mut v = fixture();
        v["Config"]["Labels"]["com.docker.compose.project"] = json!("web");
        let mut args = json!({"name":"local/web:v1","confirm":"test"});
        let cmd = commit_options(&v, &args).unwrap();
        assert_eq!(
            &cmd[cmd.len() - 2..],
            ["a".repeat(64), "local/web:v1".to_owned()]
        );
        assert!(cmd.iter().any(|a| a == "--pause=true"));
        assert!(
            cmd.iter()
                .any(|a| a == "LABEL com.docker.compose.project=\"\"")
        );
        assert!(!cmd.join(" ").contains("private"));
        args["confirm"] = json!("other");
        assert!(commit_options(&v, &args).is_err());
        args["confirm"] = json!("test");
        args["name"] = json!("--help");
        assert!(commit_options(&v, &args).is_err());
        args["name"] = json!("local/web:v1");
        v["Config"]["Labels"]["io.zentauri.protected"] = json!("true");
        assert!(commit_options(&v, &args).is_err());
    }

    #[test]
    fn settings_patch_preserves_hidden_values_and_supports_devices() {
        let v = fixture();
        let mut model = v["Config"].clone();
        model["HostConfig"] = v["HostConfig"].clone();
        let spec = Settings::parse(&json!({
            "env":"-KEEP\nMODE=testing","devices":"/dev/video0:/dev/cam:rw","gpu":"device=1,3",
            "mounts":"/srv/readonly:/config:ro\ndata:/data",
            "ports":"127.0.0.1:8888:80\n5053:53/udp","restart":"on-failure:5","interactive":true,
            "capDrop":"ALL","cpus":"0.25","memory":"64","labels":"zone=test"
        }))
        .unwrap();
        spec.apply(&mut model).unwrap();
        assert_eq!(model["Env"], json!(["TOKEN=private", "MODE=testing"]));
        assert_eq!(model["Cmd"], v["Config"]["Cmd"]);
        assert_eq!(model["Labels"]["host"], "private");
        assert_eq!(model["Labels"]["io.zentauri.managed"], "true");
        let host = &model["HostConfig"];
        assert_eq!(host["NanoCpus"], 250000000);
        assert_eq!(host["Memory"], 67108864);
        assert_eq!(host["DeviceRequests"][0]["DeviceIDs"], json!(["1", "3"]));
        assert_eq!(host["Devices"][0]["PathInContainer"], "/dev/cam");
        assert_eq!(host["Mounts"][0]["ReadOnly"], true);
        assert_eq!(host["Mounts"][1]["Type"], "volume");
        assert_eq!(host["PortBindings"]["80/tcp"][0]["HostIp"], "127.0.0.1");
        assert_eq!(host["RestartPolicy"]["MaximumRetryCount"], 5);
        assert_eq!(
            network_settings(&v, false)["EndpointsConfig"]["custom"]["Aliases"],
            json!(["worker"])
        );
        assert!(network_settings(&v, true)["EndpointsConfig"]["custom"]["IPAMConfig"].is_null());
    }

    #[test]
    fn direct_gpu_can_be_edited_and_removed_independently() {
        let other = json!({"Driver":"vendor","Capabilities":[["fpga"]],"Count":1});
        let mut model = json!({
            "HostConfig":{"DeviceRequests":[other],"Binds":["/srv/logs:/logs:ro"]},
            "Labels":{"host":"keep"}
        });
        let patch = |model: &mut Value, args: Value| {
            Settings::parse(&args).unwrap().apply(model).unwrap();
        };
        patch(
            &mut model,
            json!({"gpu":"all","devices":"/dev/video0:/dev/cam:rw"}),
        );
        assert_eq!(gpu_setting(&model["HostConfig"]), "all");
        patch(&mut model, json!({"gpu":DIRECT}));
        let host = model["HostConfig"].clone();
        assert!(direct_enabled(&model, &host));
        assert_eq!(list(&host["Devices"]).len(), 4);
        assert_eq!(list(&host["Mounts"]).len(), 4);
        for mount in list(&host["Mounts"]) {
            assert!(direct_file(mount));
            assert_eq!(mount["BindOptions"]["CreateMountpoint"], false);
        }
        assert_eq!(host["Binds"], json!(["/srv/logs:/logs:ro"]));
        assert_eq!(host["DeviceRequests"], json!([other]));
        patch(&mut model, json!({"env":"APP=test"}));
        assert_eq!(model["HostConfig"], host);
        patch(
            &mut model,
            json!({"mounts":"data:/data\n/srv/config:/config:ro"}),
        );
        patch(&mut model, json!({"gpu":DIRECT}));
        let host = &model["HostConfig"];
        assert!(direct_enabled(&model, host));
        assert_eq!(list(&host["Mounts"]).len(), 6);
        assert_eq!(list(&host["Devices"]).len(), 4);
        patch(&mut model, json!({"gpu":""}));
        assert!(model["Labels"][DIRECT_LABEL].is_null());
        assert_eq!(model["Labels"]["host"], "keep");
        let host = &model["HostConfig"];
        assert_eq!(host["DeviceRequests"], json!([other]));
        assert_eq!(host["Devices"], devices("/dev/video0:/dev/cam:rw").unwrap());
        assert_eq!(
            host["Mounts"],
            mounts("data:/data\n/srv/config:/config:ro").unwrap()
        );
        patch(&mut model, json!({"gpu":DIRECT}));
        patch(&mut model, json!({"gpu":"device=1,3"}));
        assert_eq!(gpu_setting(&model["HostConfig"]), "device=1,3");
        assert_eq!(list(&model["HostConfig"]["Mounts"]).len(), 2);
        assert_eq!(list(&model["HostConfig"]["Devices"]).len(), 1);
    }

    #[test]
    fn revision_is_stable_across_unordered_docker_mounts() {
        let mut container = json!({"Mounts": [
            {"Destination":"/model", "Source":"model", "RW":false},
            {"Destination":"/data", "Source":"cache", "RW":true}
        ]});
        let before = proof(&container);
        container["Mounts"].as_array_mut().unwrap().reverse();
        assert_eq!(before, proof(&container));
        container["Mounts"][0]["RW"] = json!(false);
        assert_ne!(before, proof(&container));
    }

    #[test]
    fn direct_gpu_rejects_conflicting_resources() {
        let spec = Settings::parse(&json!({"gpu":DIRECT})).unwrap();
        for host in [
            json!({"Mounts":mounts("/srv/lib:/usr/lib:ro").unwrap()}),
            json!({"Binds":["/srv/other:/usr/bin/nvidia-smi:ro"]}),
            json!({"Tmpfs":{"/usr/bin":"rw"}}),
            json!({"Devices":devices("/dev/video0:/dev/nvidia0").unwrap()}),
            json!({"Devices":devices("/dev/nvidia0:/dev/other").unwrap()}),
            json!({"Runtime":"nvidia"}),
            json!({"Privileged":true}),
            json!({"DeviceRequests":[{"Driver":"cdi","DeviceIDs":["nvidia.com/gpu=all","vendor.com/fpga=1"]}]}),
            json!({"DeviceRequests":[{"Driver":"nvidia","Capabilities":[["gpu"]],"Options":{"custom":"true"}}]}),
        ] {
            let mut model = json!({"HostConfig":host});
            assert_eq!(spec.apply(&mut model).unwrap_err(), DIRECT_CONFLICT);
        }
        let mut model = json!({"HostConfig":{},"Volumes":{"/dev":{}}});
        assert_eq!(spec.apply(&mut model).unwrap_err(), DIRECT_CONFLICT);
    }

    #[test]
    fn direct_gpu_is_compact_in_editor_and_explicit_in_compose() {
        let mut v = fixture();
        let mut model = v["Config"].clone();
        model["HostConfig"] = v["HostConfig"].clone();
        Settings::parse(&json!({"gpu":DIRECT,"devices":"/dev/video0:/dev/cam:rw"}))
            .unwrap()
            .apply(&mut model)
            .unwrap();
        v["HostConfig"] = model.as_object_mut().unwrap().remove("HostConfig").unwrap();
        v["Config"] = model;
        for path in DIRECT_FILES {
            v["Mounts"].as_array_mut().unwrap().push(json!({
                "Type":"bind","Source":path,"Destination":path,"RW":false
            }));
        }
        let view = details(&v, None);
        assert_eq!(view["spec"]["gpu"], DIRECT);
        assert_eq!(view["spec"]["mounts"], "test-data:/data:rw");
        assert_eq!(view["spec"]["devices"], "/dev/video0:/dev/cam:rw");
        let mut compose = Compose::default();
        compose.item(&v, &Value::Null).unwrap();
        let service = &compose.services["test"];
        assert!(service["deploy"].is_null());
        assert_eq!(list(&service["devices"]).len(), 4);
        for path in DIRECT_FILES {
            let mount = list(&service["volumes"])
                .iter()
                .find(|m| m["source"] == path)
                .unwrap();
            assert_eq!(mount["target"], path);
            assert_eq!(mount["read_only"], true);
            assert_eq!(mount["bind"]["create_host_path"], false);
        }
        v["HostConfig"]["Mounts"][0]["ReadOnly"] = json!(false);
        let view = details(&v, None);
        assert_eq!(view["spec"]["gpu"], "");
        assert!(text(&view["spec"], "devices").contains("/dev/nvidia0"));
    }

    #[test]
    fn rejects_invalid_settings_and_reserved_labels() {
        for bad in [
            json!({"env":"SECRET"}),
            json!({"labels":"io.zentauri.managed=false"}),
            json!({"labels":"io.zentauri.nvidia-direct=v1"}),
            json!({"labels":"com.docker.compose.project=forge"}),
            json!({"network":"container:other"}),
            json!({"command":"echo unsafe"}),
            json!({"mounts":"./relative:/path"}),
            json!({"mounts":"/srv/../etc:/path"}),
            json!({"devices":"/etc/passwd"}),
            json!({"gpu":"-3"}),
            json!({"restart":"always --extra"}),
            json!({"ports":"0:80"}),
            json!({"cpus":"NaN"}),
            json!({"memory":"-2"}),
            json!({"HostConfig":{"Privileged":true}}),
        ] {
            let mut model = json!({"HostConfig":{}});
            assert!(
                Settings::parse(&bad)
                    .and_then(|spec| spec.apply(&mut model))
                    .is_err(),
                "{bad}"
            );
        }
        let v = fixture();
        assert!(standalone(&v).is_ok());
        let mut other = v.clone();
        other["Config"]["Labels"]["com.docker.compose.project"] = json!("existing");
        assert!(standalone(&other).is_err());
        assert_ne!(proof(&other), proof(&v));
        let id = "f".repeat(64);
        assert!(ids_arg(&json!({"ids":[id,id]}), 8).is_err());
        assert!(ids_arg(&json!({"ids":["short"]}), 8).is_err());
    }

    #[test]
    fn compose_and_editor_never_disclose_stored_secrets() {
        let v = fixture();
        let mut compose = Compose::default();
        compose.item(&v, &Value::Null).unwrap();
        let yaml = compose.yaml();
        assert!(!yaml.contains("private"));
        assert!(!details(&v, None).to_string().contains("private"));
        for field in [
            "services:",
            "networks:",
            "volumes:",
            "ZENTAURI_1_ENV_TOKEN",
            "test-data",
            "::1",
            "8080",
        ] {
            assert!(yaml.contains(field), "{field}");
        }
        assert!(compose.item(&v, &Value::Null).is_err());
        let mut host = json!({});
        preserve_volumes(&v, &mut host).unwrap();
        assert_eq!(host["Mounts"][0]["Source"], "test-data");
    }

    #[test]
    fn chunked_and_partial_docker_responses() {
        assert_eq!(chunks(b"3\r\nabc\r\n4\r\ndef").unwrap(), None);
        assert_eq!(
            chunks(b"3\r\nabc\r\n4\r\ndefg\r\n0\r\n\r\n")
                .unwrap()
                .unwrap(),
            b"abcdefg"
        );
        assert!(chunks(b"invalid\r\n").is_err());
    }

    #[test]
    fn recovery_points_cannot_be_targets_or_share_a_hook() {
        let dir = tempdir().unwrap();
        let mut state = Store::default();
        let id = "a".repeat(64);
        let point = "b".repeat(64);
        let entry = state.entry("default", &id);
        entry.backup = Some(Recovery {
            id: point.clone(),
            name: unique(BACKUP),
            restart: "no".into(),
        });
        entry.hook = Some(hash("private"));
        state.save(dir.path()).unwrap();
        let mut state = Store::load(dir.path()).unwrap();
        assert!(state.ensure_independent("default", &point).is_err());
        assert!(state.ensure_independent("other", &point).is_ok());
        assert!(
            !fs::read_to_string(dir.path().join(FILE))
                .unwrap()
                .contains("private")
        );
        state.entry("other", &id).hook = Some(hash("private"));
        state.save(dir.path()).unwrap();
        assert!(Store::load(dir.path()).is_err());
    }
}
