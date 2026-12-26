//! Optional, operator-owned Omni catalog. Only a three-resource creation plan
//! can pass review. Omni sync is an upsert, so writes also require an external
//! create-only boundary. A local mutex cannot exclude other Omni clients.
use crate::policy::Policy;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    env, fs,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::{io::AsyncReadExt, process::Command, sync::Semaphore, time::timeout};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "Invalid Omni template. Check its filename, versions and machine classes.";
const CONFIG: &str = "Check the trusted Omni CLI, endpoint, service key and template directory.";
const UNSAFE: &str = "Cannot prove a creation-only plan for this cluster. No sync was submitted.";
const EXPIRED: &str =
    "This review expired, was already used or changed. Review the template again.";
const MAX_OUTPUT: u64 = 2 * 1024 * 1024;
static RUNNING: Semaphore = Semaphore::const_new(1);
static REVIEWS: Mutex<VecDeque<Review>> = Mutex::new(VecDeque::new());

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pool {
    name: String,
    size: u16,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Template {
    name: String,
    talos: String,
    kubernetes: String,
    control_plane: Pool,
    workers: Pool,
}

fn label(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 63
        && !name.starts_with('-')
        && !name.ends_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn version(text: &str) -> bool {
    text.strip_prefix('v').is_some_and(|s| {
        s.split('.').count() == 3
            && s.split('.').all(|part| {
                !part.is_empty() && part.len() <= 4 && part.bytes().all(|c| c.is_ascii_digit())
            })
    })
}

impl Template {
    fn parse(name: &str, data: &[u8]) -> Result<Self> {
        let t: Self = serde_json::from_slice(data).map_err(|_| INVALID)?;
        if !label(name)
            || t.name != name
            || !version(&t.talos)
            || !version(&t.kubernetes)
            || !label(&t.control_plane.name)
            || !label(&t.workers.name)
            || !matches!(t.control_plane.size, 1 | 3 | 5 | 7)
            || !(1..=1000).contains(&t.workers.size)
        {
            return Err(INVALID.into());
        }
        Ok(t)
    }

    fn render(&self) -> String {
        // JSON documents are also YAML. Strings remain quoted even when a
        // machine class name looks like a number, boolean or null.
        let cluster = json!({
            "kind": "Cluster", "name": self.name, "talos": {"version": self.talos},
            "kubernetes": {"version": self.kubernetes}
        });
        let control = json!({"kind":"ControlPlane", "machineClass": self.control_plane});
        let workers = json!({"kind":"Workers", "machineClass": self.workers});
        format!("{cluster}\n---\n{control}\n---\n{workers}\n")
    }
}

fn plain_file(path: &Path) -> bool {
    path.is_absolute() && fs::symlink_metadata(path).is_ok_and(|m| m.is_file())
}

fn read_file(path: &Path) -> Result<Vec<u8>> {
    if !plain_file(path) {
        return Err(CONFIG.into());
    }
    let mut bytes = vec![];
    fs::File::open(path)
        .map_err(|_| CONFIG)?
        .take(65_537)
        .read_to_end(&mut bytes)
        .map_err(|_| CONFIG)?;
    if bytes.is_empty() || bytes.len() > 65_536 {
        return Err(CONFIG.into());
    }
    Ok(bytes)
}

struct Client {
    endpoint: String,
    key: String,
    binary: PathBuf,
    catalog: PathBuf,
    home: PathBuf,
    writable: bool,
}

impl Drop for Client {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.home);
    }
}

impl Client {
    fn configured() -> Result<Option<Self>> {
        let Some(catalog) = env::var_os("ZENTAURI_OMNI_TEMPLATES").map(PathBuf::from) else {
            return Ok(None);
        };
        let binary = PathBuf::from(env::var_os("ZENTAURI_OMNI_CLI").ok_or(CONFIG)?);
        let keyfile = PathBuf::from(env::var_os("ZENTAURI_OMNI_KEY_FILE").ok_or(CONFIG)?);
        let key = String::from_utf8(read_file(&keyfile)?)
            .map_err(|_| CONFIG)?
            .trim()
            .to_owned();
        let endpoint = env::var("ZENTAURI_OMNI_ENDPOINT").map_err(|_| CONFIG)?;
        let uri = endpoint.parse::<axum::http::Uri>().map_err(|_| CONFIG)?;
        if uri.scheme_str() != Some("https")
            || uri.host().is_none()
            || endpoint.contains('@')
            || uri.path() != "/"
            || uri.query().is_some()
            || !plain_file(&binary)
            || !catalog.is_absolute()
            || !fs::symlink_metadata(&catalog).is_ok_and(|m| m.is_dir())
            || key.is_empty()
            || key.chars().any(|c| c.is_control() || c.is_whitespace())
        {
            return Err(CONFIG.into());
        }
        let writable = env::var("ZENTAURI_OMNI_CREATE_ONLY").as_deref() == Ok("1")
            && env::var("ZENTAURI_GIT_ONLY").as_deref() != Ok("1")
            && env::var("ZENTAURI_MAINTENANCE").as_deref() != Ok("1")
            && !Policy::from_env()?.active();
        let home = env::temp_dir().join(format!("zentauri-omni-{}", Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder
            .create(&home)
            .map_err(|_| "Omni requires a private temporary directory.")?;
        Ok(Some(Self {
            endpoint,
            key,
            binary,
            catalog,
            home,
            writable,
        }))
    }

    fn catalog(&self) -> Result<Vec<String>> {
        let mut names = vec![];
        for entry in fs::read_dir(&self.catalog).map_err(|_| CONFIG)? {
            let item = entry.map_err(|_| CONFIG)?;
            let filename = item.file_name();
            if let Some(name) = filename.to_str().and_then(|s| s.strip_suffix(".json"))
                && label(name)
                && plain_file(&item.path())
            {
                names.push(name.to_owned());
            }
        }
        names.sort();
        Ok(names)
    }

    async fn exec(&self, args: &[&str], err: &'static str) -> Result<String> {
        let mut child = Command::new(&self.binary)
            .current_dir(&self.home)
            .env_clear()
            .env("HOME", &self.home)
            .env("OMNI_ENDPOINT", &self.endpoint)
            .env("OMNI_SERVICE_ACCOUNT_KEY", &self.key)
            .env("NO_COLOR", "1")
            .args(args)
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| CONFIG)?;
        timeout(Duration::from_secs(45), async {
            let mut out = vec![];
            child
                .stdout
                .take()
                .ok_or(err)?
                .take(MAX_OUTPUT + 1)
                .read_to_end(&mut out)
                .await
                .map_err(|_| err)?;
            if out.len() as u64 > MAX_OUTPUT || !child.wait().await.is_ok_and(|s| s.success()) {
                return Err(err.to_owned());
            }
            String::from_utf8(out).map_err(|_| err.to_owned())
        })
        .await
        .map_err(|_| err.to_owned())?
    }

    async fn clusters(&self) -> Result<Vec<String>> {
        let raw = self
            .exec(
                &["get", "clusters", "-o", "json"],
                "Omni cluster inventory failed. Check service access.",
            )
            .await?;
        cluster_names(&raw)
    }

    async fn plan(&self, name: &str) -> Result<()> {
        self.exec(
            &["cluster", "template", "validate", "--file", "cluster.yaml"],
            "Omni rejected this template or the installed CLI lacks validation support.",
        )
        .await?;
        if self.clusters().await?.iter().any(|id| id == name) {
            return Err(
                "This cluster already exists. Existing clusters cannot be changed here.".into(),
            );
        }
        let output = self
            .exec(
                &[
                    "cluster",
                    "template",
                    "sync",
                    "--file",
                    "cluster.yaml",
                    "--dry-run",
                ],
                UNSAFE,
            )
            .await?;
        verify_plan(name, &output)
    }
}

fn cluster_names(raw: &str) -> Result<Vec<String>> {
    let mut ids = vec![];
    for value in serde_json::Deserializer::from_str(raw).into_iter::<Value>() {
        let value = value.map_err(|_| UNSAFE)?;
        let records = value
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(&value));
        for record in records {
            let meta = &record["metadata"];
            if meta["type"] != "Clusters.omni.sidero.dev" || meta["namespace"] != "default" {
                return Err(UNSAFE.into());
            }
            let id = meta["id"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 255 && !s.chars().any(char::is_control))
                .ok_or(UNSAFE)?;
            ids.push(id.to_owned());
        }
    }
    ids.sort();
    Ok(ids)
}

// Do not infer safety from a successful exit code, absent cluster alone or
// substrings. Unknown output, duplicate actions and unexpected targets fail closed.
fn verify_plan(name: &str, text: &str) -> Result<()> {
    let mut expected = vec![
        format!("Clusters.omni.sidero.dev({name})"),
        format!("MachineSets.omni.sidero.dev({name}-control-planes)"),
        format!("MachineSets.omni.sidero.dev({name}-workers)"),
    ];
    for line in text.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let action = line
            .strip_prefix("* creating ")
            .or_else(|| line.strip_prefix("* would create "))
            .ok_or(UNSAFE)?;
        let title = action.replace("(default/", "(");
        let position = expected.iter().position(|v| v == &title).ok_or(UNSAFE)?;
        expected.remove(position);
    }
    if expected.is_empty() {
        Ok(())
    } else {
        Err(UNSAFE.into())
    }
}

struct Review {
    id: String,
    fingerprint: [u8; 32],
    issued: Instant,
}

pub async fn action(op: &str, args: &Value) -> Result<Value> {
    let allowed: &[&str] = match op {
        "omni.list" => &[],
        "omni.review" => &["name"],
        "omni.create" => &["name", "review", "confirm"],
        _ => return Err("Unsupported Omni operation.".into()),
    };
    if !(args.is_null() && allowed.is_empty())
        && !args.as_object().is_some_and(|obj| {
            obj.len() == allowed.len()
                && allowed
                    .iter()
                    .all(|key| obj.get(*key).is_some_and(Value::is_string))
        })
    {
        return Err("Invalid Omni request.".into());
    }
    let _permit = RUNNING
        .try_acquire()
        .map_err(|_| "Another Omni operation is underway.")?;
    let Some(client) = Client::configured()? else {
        return if op == "omni.list" {
            Ok(json!({"configured":false, "writable":false, "templates":[], "clusters":[]}))
        } else {
            Err("Omni is disabled on this server.".into())
        };
    };
    if op == "omni.list" {
        return Ok(json!({
            "configured":true, "writable":client.writable,
            "templates":client.catalog()?, "clusters":client.clusters().await?
        }));
    }
    let name = args["name"].as_str().filter(|n| label(n)).ok_or(INVALID)?;
    let create = op == "omni.create";
    if create && (!client.writable || args["confirm"] != name) {
        return Err(
            "Creation requires an enabled create-only endpoint and the exact cluster name.".into(),
        );
    }
    let data = read_file(&client.catalog.join(format!("{name}.json"))).map_err(|_| INVALID)?;
    let template = Template::parse(name, &data)?;
    let rendered = template.render();
    let digest = format!("{:x}", Sha256::digest(&data));
    let fingerprint: [u8; 32] = Sha256::new()
        .chain_update(client.endpoint.as_bytes())
        .chain_update([0])
        .chain_update(client.key.as_bytes())
        .chain_update([0])
        .chain_update(digest.as_bytes())
        .chain_update(rendered.as_bytes())
        .finalize()
        .into();
    if create {
        let mut reviews = REVIEWS.lock().map_err(|_| EXPIRED)?;
        let index = reviews
            .iter()
            .position(|review| {
                review.id == args["review"]
                    && review.fingerprint == fingerprint
                    && review.issued.elapsed() < Duration::from_secs(300)
            })
            .ok_or(EXPIRED)?;
        reviews.remove(index);
    }
    fs::write(client.home.join("cluster.yaml"), rendered).map_err(|_| CONFIG)?;
    client.plan(name).await?;
    if create {
        client.exec(&["cluster", "template", "sync", "--file", "cluster.yaml"],
            "Unconfirmed provisioning result. Inspect Omni for partial changes before retrying.").await?;
        return Ok(json!({"name":name}));
    }
    let id = Uuid::new_v4().simple().to_string();
    let mut reviews = REVIEWS.lock().map_err(|_| EXPIRED)?;
    if client.writable {
        reviews.push_front(Review {
            id: id.clone(),
            fingerprint,
            issued: Instant::now(),
        });
        reviews.truncate(128);
    }
    Ok(json!({"template":template, "digest":digest, "review":client.writable.then_some(id)}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_creation_plan_only() {
        let plan = "* creating Clusters.omni.sidero.dev(default/dev)\n* creating MachineSets.omni.sidero.dev(dev-control-planes)\n* creating MachineSets.omni.sidero.dev(dev-workers)";
        assert!(verify_plan("dev", plan).is_ok());
        for invalid in [
            String::new(),
            plan.replace("creating", "updating"),
            plan.replace("dev-workers", "prod-workers"),
            format!("{plan}\n* deleting Clusters.omni.sidero.dev(dev)"),
            format!("{plan}\n{plan}"),
        ] {
            assert!(verify_plan("dev", &invalid).is_err());
        }
    }

    #[test]
    fn strict_input_and_projected_inventory() {
        for name in ["..", "-f", "name/file", "dev.yaml", "a\nkind: Cluster"] {
            assert!(!label(name));
        }
        let raw = r#"{"metadata":{"namespace":"default","type":"Clusters.omni.sidero.dev","id":"dev"},"spec":{"data":"private"}}"#;
        assert_eq!(cluster_names(raw).unwrap(), ["dev"]);
        assert!(cluster_names("{}").is_err());
        assert!(!version("v1.2.3\n---"));
    }
}
