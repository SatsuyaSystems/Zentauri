//! Opt-in, global-administrator adapter for operator-managed kubeconfigs and charts.
//! All commands use explicit contexts, selected resources and bounded, private I/O.
use crate::policy::Policy;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    env, fs,
    path::PathBuf,
    process::Stdio,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
const OUTPUT_LIMIT: u64 = 12 * 1024 * 1024;
static PROCESSES: Semaphore = Semaphore::const_new(6);
static CHANGES: Semaphore = Semaphore::const_new(1);
struct Review {
    token: String,
    digest: String,
    issued: Instant,
}
static REVIEWS: Mutex<VecDeque<Review>> = Mutex::new(VecDeque::new());
const CLI_ERROR: &str = "The cluster command failed. Check access, resource names and configuration. Sensitive diagnostics are hidden.";

fn value<'a>(input: &'a Value, key: &str) -> &'a str {
    input[key].as_str().unwrap_or_default()
}
fn dns_label(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 63
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}
fn resource(name: &str) -> Result<&str> {
    if name.len() > 253 || !name.split('.').all(dns_label) {
        return Err("Use a valid Kubernetes resource name.".into());
    }
    Ok(name)
}
fn config() -> Result<Option<PathBuf>> {
    let Some(path) = env::var_os("ZENTAURI_KUBECONFIG").map(PathBuf::from) else {
        return Ok(None);
    };
    if !path.is_absolute() || !path.is_file() {
        return Err("ZENTAURI_KUBECONFIG must point to a trusted absolute file.".into());
    }
    Ok(Some(path))
}

struct Client<'a> {
    file: PathBuf,
    cluster: &'a str,
    ns: &'a str,
    home: PathBuf,
}

impl Drop for Client<'_> {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.home);
    }
}

impl<'a> Client<'a> {
    fn new(file: PathBuf, cluster: &'a str, ns: &'a str) -> Result<Self> {
        let home = env::temp_dir().join(format!("zentauri-kube-{}", Uuid::new_v4()));
        let mut dir = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        dir.create(&home)
            .map_err(|_| "Kubernetes needs a private writable temporary directory.")?;
        Ok(Self {
            file,
            cluster,
            ns,
            home,
        })
    }

    async fn exec(&self, helm: bool, args: &[&str], input: Option<&str>) -> Result<String> {
        let tool = if helm { "helm" } else { "kubectl" };
        let mut cmd = Command::new(tool);
        cmd.env_clear()
            .env("HOME", &self.home)
            .env("KUBERC", "off")
            .env("HELM_NO_PLUGINS", "1")
            .current_dir(&self.home)
            .kill_on_drop(true)
            .args(args)
            .arg("--kubeconfig")
            .arg(&self.file)
            .stdin(if input.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(path) = env::var_os("PATH") {
            cmd.env("PATH", path);
        }
        if !helm {
            cmd.arg("--request-timeout=30s");
        }
        if args[0] != "config" {
            cmd.args([
                if helm { "--kube-context" } else { "--context" },
                self.cluster,
            ]);
            if !self.ns.is_empty() {
                cmd.args(["--namespace", self.ns]);
            }
        }
        timeout(Duration::from_secs(if helm { 190 } else { 60 }), async {
            let _permit = PROCESSES.acquire().await.map_err(|_| CLI_ERROR)?;
            let mut child = cmd
                .spawn()
                .map_err(|_| format!("Cannot run {tool}. Check the server installation."))?;
            let stdin = child.stdin.take();
            let stdout = child.stdout.take().ok_or(CLI_ERROR)?;
            let writer = async move {
                if let (Some(mut pipe), Some(data)) = (stdin, input) {
                    pipe.write_all(data.as_bytes())
                        .await
                        .map_err(|_| CLI_ERROR.to_owned())?;
                }
                Ok::<_, String>(())
            };
            let reader = async move {
                let mut buffer = Vec::new();
                stdout
                    .take(OUTPUT_LIMIT + 1)
                    .read_to_end(&mut buffer)
                    .await
                    .map_err(|_| CLI_ERROR)?;
                if buffer.len() as u64 > OUTPUT_LIMIT {
                    return Err("Cluster response exceeds 12 MiB. Narrow the request.".to_owned());
                }
                Ok(String::from_utf8_lossy(&buffer).into_owned())
            };
            let ((), out, status) = tokio::try_join!(writer, reader, async {
                child.wait().await.map_err(|_| CLI_ERROR.to_owned())
            })?;
            if !status.success() {
                return Err(CLI_ERROR.to_owned());
            }
            Ok(out)
        })
        .await
        .map_err(|_| format!("{tool} timed out. Refresh to check the cluster state."))?
    }

    async fn get(&self, kind: &str) -> Result<Value> {
        let raw = self.exec(false, &["get", kind, "-o", "json"], None).await?;
        serde_json::from_str(&raw).map_err(|_| "Unexpected Kubernetes response.".into())
    }

    async fn contexts(&self) -> Result<Vec<String>> {
        let names = self
            .exec(false, &["config", "get-contexts", "-o", "name"], None)
            .await?;
        Ok(names
            .lines()
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 255
                    && !s.starts_with('-')
                    && !s.chars().any(char::is_control)
            })
            .map(str::to_owned)
            .collect())
    }
}

fn items(list: &Value) -> Result<&Vec<Value>> {
    list["items"]
        .as_array()
        .ok_or_else(|| "Expected a list of Kubernetes resources.".into())
}
fn security(ns: &Value) -> &str {
    value(
        &ns["metadata"]["labels"],
        "pod-security.kubernetes.io/enforce",
    )
}
fn number(v: &Value, key: &str) -> u64 {
    v[key].as_u64().unwrap_or_default()
}
fn containers(v: &Value) -> Vec<Value> {
    v["containers"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| json!({"name":c["name"],"image":c["image"]}))
        .collect()
}

// Projection is explicit. Never forward a raw resource, annotations, environment,
// Helm values, pod command lines or event messages to the browser.
fn project(item: &Value) -> Option<Value> {
    let kind = value(item, "kind");
    let meta = &item["metadata"];
    let spec = &item["spec"];
    let status = &item["status"];
    let mut row = json!({"name":meta["name"],"kind":kind,"created":meta["creationTimestamp"]});
    let details = match kind {
        "Deployment" | "StatefulSet" | "DaemonSet" => {
            let (ready, replicas) = if kind == "DaemonSet" {
                (
                    number(status, "numberReady"),
                    number(status, "desiredNumberScheduled"),
                )
            } else {
                (number(status, "readyReplicas"), number(spec, "replicas"))
            };
            json!({
                "ready": ready,
                "replicas": replicas,
                "containers": containers(&spec["template"]["spec"])
            })
        }
        "Pod" => {
            let restarts = status["containerStatuses"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|v| number(v, "restartCount"))
                .sum::<u64>();
            json!({
                "state": status["phase"],
                "node": spec["nodeName"],
                "containers": containers(spec),
                "restarts": restarts
            })
        }
        "Service" => {
            let ports: Vec<_> = spec["ports"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|p| format!("{}/{}", p["port"], value(p, "protocol")))
                .collect();
            json!({"type": spec["type"], "address": spec["clusterIP"], "ports": ports})
        }
        "Ingress" => {
            let hosts: Vec<_> = spec["rules"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s["host"].as_str())
                .collect();
            json!({"type": spec["ingressClassName"], "address": hosts.join(", ")})
        }
        "NetworkPolicy" => {
            let types: Vec<_> = spec["policyTypes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            json!({"type": types.join(", ")})
        }
        "PersistentVolumeClaim" => json!({
            "state": status["phase"],
            "storage": spec["resources"]["requests"]["storage"],
            "class": spec["storageClassName"]
        }),
        "ResourceQuota" => json!({"hard": spec["hard"], "used": status["used"]}),
        "Event" => {
            let latest = item["series"]["lastObservedTime"]
                .as_str()
                .or_else(|| item["lastTimestamp"].as_str())
                .or_else(|| item["eventTime"].as_str())
                .or_else(|| meta["creationTimestamp"].as_str());
            let object = item["involvedObject"]["name"]
                .as_str()
                .or_else(|| item["regarding"]["name"].as_str());
            let count = item["series"]["count"]
                .as_u64()
                .or_else(|| item["count"].as_u64())
                .or_else(|| item["deprecatedCount"].as_u64());
            json!({
                "type": item["type"],
                "reason": item["reason"],
                "object": object,
                "count": count,
                "created": latest
            })
        }
        _ => return None,
    };
    row.as_object_mut()?.extend(details.as_object()?.clone());
    Some(row)
}

async fn inventory(client: &Client<'_>, group: &str) -> Result<Value> {
    let kinds = match group {
        "workloads" => "deployments.apps,statefulsets.apps,daemonsets.apps",
        "pods" => "pods",
        "network" => "services,ingresses.networking.k8s.io,networkpolicies.networking.k8s.io",
        "storage" => "persistentvolumeclaims",
        "quotas" => "resourcequotas",
        "events" => "events",
        "helm" => return helm_list(client, None).await,
        _ => return Err("Choose a Kubernetes resource group.".into()),
    };
    let result = client.get(kinds).await?;
    let mut rows: Vec<_> = items(&result)?
        .iter()
        .filter(|item| item["metadata"]["namespace"] == client.ns)
        .filter_map(project)
        .collect();
    if group == "events" {
        rows.sort_by(|a, b| value(b, "created").cmp(value(a, "created")));
        rows.truncate(100);
    }
    Ok(json!({"rows":rows}))
}

fn bundle(raw: &str, ns: &str) -> Result<(String, Vec<String>)> {
    let mut documents = vec![];
    let mut targets = vec![];
    for result in serde_json::Deserializer::from_str(raw).into_iter::<Value>() {
        let list = result.map_err(|_| "kubectl could not parse those documents.")?;
        let parts = if list["kind"] == "List" {
            items(&list)?.as_slice()
        } else {
            std::slice::from_ref(&list)
        };
        for doc in parts {
            if documents.len() >= 50 {
                return Err("Review at most 50 resources at a time.".into());
            }
            let kind = value(doc, "kind");
            if !matches!(
                (value(doc, "apiVersion"), kind),
                ("apps/v1", "Deployment" | "StatefulSet" | "DaemonSet")
                    | (
                        "v1",
                        "Service" | "PersistentVolumeClaim" | "ResourceQuota" | "ConfigMap"
                    )
                    | ("networking.k8s.io/v1", "Ingress" | "NetworkPolicy")
                    | ("batch/v1", "Job" | "CronJob")
            ) {
                return Err(
                    "Only supported namespaced application resources can be applied.".into(),
                );
            }
            let meta = &doc["metadata"];
            let name = resource(value(meta, "name"))?;
            if !meta["namespace"].is_null() && meta["namespace"] != ns {
                return Err("All documents must use the selected namespace.".into());
            }
            let target = format!("{kind}/{name}");
            if targets.contains(&target) {
                return Err("Remove duplicate resources before applying.".into());
            }
            targets.push(target);
            let mut doc = doc.clone();
            doc["metadata"]["namespace"] = json!(ns);
            documents.push(doc);
        }
    }
    if documents.is_empty() {
        return Err("Enter at least one resource.".into());
    }
    Ok((
        json!({"apiVersion":"v1","kind":"List","items":documents}).to_string(),
        targets,
    ))
}

async fn manifest(client: &Client<'_>, args: &Value, apply: bool) -> Result<Value> {
    let yaml = value(args, "yaml");
    if yaml.trim().is_empty() || yaml.len() > 524288 || args["name"] != client.ns {
        return Err("Supply up to 512 KiB of YAML for this namespace.".into());
    }
    let raw = client
        .exec(
            false,
            &[
                "create",
                "--dry-run=client",
                "--validate=strict",
                "-f",
                "-",
                "-o",
                "json",
            ],
            Some(yaml),
        )
        .await
        .map_err(|_| "Manifest validation failed. Check the YAML, API versions and namespace.")?;
    let (input, targets) = bundle(&raw, client.ns)?;
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(format!(
            "{}\0{}\0{}\0{}",
            client.cluster, client.ns, yaml, input
        ))
    );
    if apply {
        let mut queue = REVIEWS
            .lock()
            .map_err(|_| "Review storage is unavailable.")?;
        let Some(index) = queue.iter().position(|entry| {
            entry.token == args["review"]
                && entry.digest == fingerprint
                && entry.issued.elapsed() < Duration::from_secs(600)
        }) else {
            return Err(
                "The manifest changed or its review expired. Run the dry run again.".into(),
            );
        };
        queue.remove(index);
    }
    let mut cmd = vec![
        "apply",
        "--server-side",
        "--field-manager=zentauri",
        "--validate=strict",
        "-f",
        "-",
        "-o",
        "name",
        "--dry-run=server",
    ];
    client.exec(false, &cmd, Some(&input)).await.map_err(|_| {
        "Server dry run failed. Check permissions, admission policies, quotas and field conflicts."
    })?;
    if apply {
        cmd.pop();
        client.exec(false, &cmd, Some(&input)).await.map_err(
            |_| "Apply failed. Some resources may already have changed. Refresh before retrying.",
        )?;
        return Ok(json!({"targets":targets}));
    }
    let token = Uuid::new_v4().simple().to_string();
    let mut queue = REVIEWS
        .lock()
        .map_err(|_| "Review storage is unavailable.")?;
    queue.push_front(Review {
        token: token.clone(),
        digest: fingerprint,
        issued: Instant::now(),
    });
    queue.truncate(128);
    Ok(json!({"review":token,"targets":targets}))
}

fn chart_dir() -> Result<Option<PathBuf>> {
    let Some(dir) = env::var_os("ZENTAURI_HELM_CHARTS").map(PathBuf::from) else {
        return Ok(None);
    };
    if !dir.is_absolute() || !dir.is_dir() {
        return Err("ZENTAURI_HELM_CHARTS must point to a trusted absolute directory.".into());
    }
    Ok(Some(dir))
}
fn chart_name(file: &str) -> bool {
    file.ends_with(".tgz")
        && file.len() <= 255
        && file
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && file
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
}
fn charts() -> Result<Vec<String>> {
    let Some(dir) = chart_dir()? else {
        return Ok(vec![]);
    };
    let mut names: Vec<_> = fs::read_dir(dir)
        .map_err(|_| "Cannot read chart catalog.")?
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|file| chart_name(file))
        .collect();
    names.sort();
    Ok(names)
}
fn chart_path(file: &str) -> Result<PathBuf> {
    if !chart_name(file) {
        return Err("Select a trusted local packaged chart.".into());
    }
    let path = chart_dir()?
        .ok_or("The server has no trusted chart directory.")?
        .join(file);
    if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file()) {
        return Err("Chart package is unavailable.".into());
    }
    Ok(path)
}

async fn helm_list(client: &Client<'_>, release: Option<&str>) -> Result<Value> {
    let args = match release {
        Some(name) => vec!["history", name, "-o", "json", "--max", "100"],
        None => vec!["list", "--max", "500", "-o", "json"],
    };
    let raw = client.exec(true, &args, None).await?;
    let records: Vec<Value> =
        serde_json::from_str(&raw).map_err(|_| "Unexpected Helm release list.")?;
    let catalog = charts()?;
    let rows: Vec<_> = records
        .iter()
        // Helm history omits namespace, while list includes it on every record.
        .filter(|entry| {
            entry["namespace"] == client.ns
                || (release.is_some() && entry.get("namespace").is_none())
        })
        .map(|entry| {
            let revision = entry["revision"]
                .as_u64()
                .or_else(|| value(entry, "revision").parse().ok());
            let rollback = !catalog.is_empty()
                && release
                    .zip(revision)
                    .is_some_and(|(name, rev)| receipt(client, name, rev).is_file());
            json!({
                "name": release.unwrap_or(value(entry, "name")),
                "kind": "Release",
                "chart": entry["chart"],
                "revision": revision,
                "state": entry["status"],
                "created": entry["updated"],
                "rollback": rollback
            })
        })
        .collect();
    Ok(json!({"rows":rows,"charts":catalog}))
}

// Pin rollbacks to manifests previously submitted by this server. Never store
// Helm secrets, values or templates alongside the receipt.
fn receipt(client: &Client<'_>, name: &str, revision: u64) -> PathBuf {
    let id = format!(
        "{:x}",
        Sha256::digest(format!(
            "{}\0{}\0{}\0{revision}",
            client.cluster, client.ns, name
        ))
    );
    env::var_os("ZENTAURI_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| ".zentauri".into())
        .join("helm")
        .join(id)
}

async fn helm_change(client: &Client<'_>, op: &str, args: &Value, name: &str) -> Result<Value> {
    if name.len() > 53 || !dns_label(name) {
        return Err("Use a valid Helm release name.".into());
    }
    let mut cmd = vec![];
    let input = value(args, "values");
    if input.len() > 262144 {
        return Err("Values exceed 256 KiB.".into());
    }
    if op == "kube.rollback" {
        if charts()?.is_empty() {
            return Err("Helm writes require a trusted chart catalog.".into());
        }
        let revision = args["revision"]
            .as_u64()
            .filter(|r| *r > 0)
            .ok_or("Select a release revision.")?;
        let expected = fs::read_to_string(receipt(client, name, revision)).map_err(
            |_| "Only revisions recorded by this Zentauri installation can be restored.",
        )?;
        let raw = client
            .exec(
                true,
                &["get", "manifest", name, "--revision", &revision.to_string()],
                None,
            )
            .await?;
        if expected != format!("{:x}", Sha256::digest(raw.trim().as_bytes())) {
            return Err("The historical manifest no longer matches its trusted revision.".into());
        }
        client
            .exec(
                true,
                &[
                    "rollback",
                    name,
                    &revision.to_string(),
                    "--no-hooks",
                    "--timeout",
                    "150s",
                ],
                None,
            )
            .await?;
        return Ok(json!({}));
    }
    let file = chart_path(value(args, "chart"))?;
    let archive = file.to_str().ok_or("Invalid chart path.")?;
    if op == "kube.install" {
        cmd.extend(["install", name, archive, "--skip-crds"]);
    } else {
        cmd.extend(["upgrade", name, archive, "--reset-values"]);
    }
    cmd.extend(["--no-hooks", "--timeout", "150s", "-o", "json"]);
    if !input.trim().is_empty() {
        cmd.extend(["--values", "-"]);
    }
    let raw = client
        .exec(
            true,
            &cmd,
            if input.trim().is_empty() {
                None
            } else {
                Some(input)
            },
        )
        .await?;
    let err = "Helm accepted the change but rollback tracking failed. Refresh the release history.";
    let result: Value = serde_json::from_str(&raw).map_err(|_| err)?;
    let revision = result["version"].as_u64().ok_or(err)?;
    let manifest = result["manifest"].as_str().ok_or(err)?;
    let path = receipt(client, name, revision);
    fs::create_dir_all(path.parent().ok_or(err)?).map_err(|_| err)?;
    fs::write(
        path,
        format!("{:x}", Sha256::digest(manifest.trim().as_bytes())),
    )
    .map_err(|_| err)?;
    Ok(json!({"revision":revision}))
}

fn workload(op: &str, args: &Value, name: &str) -> Result<Vec<String>> {
    let kind = match value(args, "kind") {
        "Deployment" => "deployment",
        "StatefulSet" => "statefulset",
        "DaemonSet" if op == "kube.restart" => "daemonset",
        _ => return Err("Select a supported workload.".into()),
    };
    let target = format!("{kind}/{name}");
    if op == "kube.restart" {
        return Ok(vec!["rollout".into(), "restart".into(), target]);
    }
    let replicas = args["replicas"]
        .as_u64()
        .filter(|n| *n <= 10_000)
        .ok_or("Use a whole number between 0 and 10,000.")?;
    let current = args["current"]
        .as_u64()
        .ok_or("Refresh the current replica count.")?;
    Ok(vec![
        "scale".into(),
        target,
        format!("--replicas={replicas}"),
        format!("--current-replicas={current}"),
    ])
}

pub async fn action(op: &str, args: &Value) -> Result<Value> {
    let write = match op {
        "kube.contexts" | "kube.namespaces" | "kube.list" | "kube.history" | "kube.logs" => false,
        "kube.review" | "kube.apply" | "kube.security" | "kube.scale" | "kube.restart"
        | "kube.install" | "kube.upgrade" | "kube.rollback" => true,
        _ => return Err("Unsupported Kubernetes action.".into()),
    };
    if write
        && (env::var("ZENTAURI_GIT_ONLY").as_deref() == Ok("1") || Policy::from_env()?.active())
    {
        return Err("Kubernetes changes are disabled by server policy.".into());
    }
    let Some(path) = config()? else {
        if op == "kube.contexts" {
            return Ok(json!({"configured":false,"contexts":[]}));
        }
        return Err("Kubernetes is disabled on this server.".into());
    };
    let cluster = value(args, "cluster");
    let ns = value(args, "namespace");
    let client = Client::new(path, cluster, ns)?;
    let contexts = client.contexts().await?;
    if op == "kube.contexts" {
        return Ok(json!({"configured":true,"contexts":contexts}));
    }
    if !contexts.iter().any(|c| c == cluster) {
        return Err("Select a configured kubeconfig context.".into());
    }
    if op == "kube.namespaces" {
        if !ns.is_empty() {
            return Err("Namespace inventory is cluster-scoped.".into());
        }
        let list = client.get("namespaces").await?;
        let namespaces: Vec<_> = items(&list)?
            .iter()
            .filter(|item| item["status"]["phase"] == "Active")
            .map(|item| json!({"name":item["metadata"]["name"],"security":security(item)}))
            .collect();
        return Ok(json!({"namespaces":namespaces}));
    }
    if !dns_label(ns) {
        return Err("Choose a valid namespace.".into());
    }
    if op == "kube.list" {
        return inventory(&client, value(args, "group")).await;
    }
    let name = resource(value(args, "name"))?;
    match op {
        "kube.history" => return helm_list(&client, Some(name)).await,
        "kube.logs" => {
            let container = value(args, "container");
            if !dns_label(container) {
                return Err("Select a container.".into());
            }
            let text = client
                .exec(
                    false,
                    &[
                        "logs",
                        name,
                        "--container",
                        container,
                        "--timestamps",
                        "--limit-bytes=262144",
                        "--tail=300",
                    ],
                    None,
                )
                .await?;
            return Ok(json!({"text":text}));
        }
        "kube.review" => return manifest(&client, args, false).await,
        _ => (),
    }
    if args["confirm"] != name {
        return Err("Type the exact target name to confirm.".into());
    }
    let _slot = CHANGES
        .try_acquire()
        .map_err(|_| "Another Kubernetes change is in progress. Try again shortly.")?;
    match op {
        "kube.apply" => return manifest(&client, args, true).await,
        "kube.install" | "kube.upgrade" | "kube.rollback" => {
            return helm_change(&client, op, args, name).await;
        }
        "kube.security" => {
            let level = value(args, "level");
            if name != ns || !matches!(level, "baseline" | "restricted") {
                return Err("Choose baseline or restricted for the selected namespace.".into());
            }
            let labels = ["enforce", "audit", "warn"]
                .map(|key| format!("pod-security.kubernetes.io/{key}={level}"));
            client
                .exec(
                    false,
                    &[
                        "label",
                        "namespace",
                        ns,
                        &labels[0],
                        &labels[1],
                        &labels[2],
                        "--overwrite",
                    ],
                    None,
                )
                .await?;
        }
        "kube.scale" | "kube.restart" => {
            let cmd = workload(op, args, name)?;
            client
                .exec(
                    false,
                    &cmd.iter().map(String::as_str).collect::<Vec<_>>(),
                    None,
                )
                .await?;
        }
        _ => return Err("Unsupported change.".into()),
    }
    Ok(json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_review_validates_each_document() {
        let service = json!({"apiVersion":"v1","kind":"Service","metadata":{"name":"api"}});
        let quota = json!({"apiVersion":"v1","kind":"ResourceQuota","metadata":{"namespace":"dev","name":"budget"}});
        let (input, targets) = bundle(&format!("{service}\n{quota}"), "dev").unwrap();
        assert_eq!(targets, ["Service/api", "ResourceQuota/budget"]);
        let list: Value = serde_json::from_str(&input).unwrap();
        assert_eq!(list["items"][0]["metadata"]["namespace"], "dev");
        assert!(bundle(&input, "prod").is_err());
        assert!(bundle(&format!("{service}\n{service}"), "dev").is_err());
        for kind in [
            "Secret",
            "Namespace",
            "CustomResourceDefinition",
            "ClusterRole",
            "ServiceAccount",
            "RoleBinding",
        ] {
            let mut item = service.clone();
            item["kind"] = json!(kind);
            assert!(bundle(&item.to_string(), "dev").is_err());
        }
    }
    #[test]
    fn projected_workloads_and_events_redact_sensitive_data() {
        let workload = json!({"metadata":{"name":"app","annotations":{"note":"sensitive"}},"kind":"Deployment","spec":{"replicas":3,"template":{"spec":{"containers":[{"name":"web","image":"nginx","env":[{"value":"sensitive"}]}]}}}});
        let row = project(&workload).unwrap();
        assert_eq!(row["replicas"], 3);
        assert!(!row.to_string().contains("sensitive"));
        assert!(
            !project(&json!({"kind":"Event","message":"sensitive"}))
                .unwrap()
                .to_string()
                .contains("sensitive")
        );
        assert!(project(&json!({"kind":"Secret"})).is_none());
    }
    #[test]
    fn typed_targets_and_local_packages_only() {
        for name in [
            "..",
            "dir/pkg.tgz",
            "--flag.tgz",
            "https://example.org/a.tgz",
            "oci://pkg",
            "name",
            "a b.tgz",
        ] {
            assert!(!chart_name(name));
        }
        assert!(chart_name("web-1.0.2.tgz"));
        for name in ["-a", "a/b", "a..c", "--all", "*", "/tmp/x"] {
            assert!(resource(name).is_err());
        }
        let args = json!({"kind":"StatefulSet","replicas":2,"current":1});
        assert_eq!(
            workload("kube.scale", &args, "cache").unwrap(),
            [
                "scale",
                "statefulset/cache",
                "--replicas=2",
                "--current-replicas=1"
            ]
        );
        assert!(
            workload(
                "kube.scale",
                &json!({"kind":"DaemonSet","replicas":1,"current":2}),
                "cache"
            )
            .is_err()
        );
    }
}
