//! Match an App Store recipe to the saved revision and the stopped Docker
//! containers. No operation accepts mount paths or volume names from a client.
use super::{BUSY, LOCK, Result, engine, purge, volume};
use crate::{App, access::save_json, workloads};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path};
#[path = "apps_database.rs"]
mod database;

const CHANGED: &str = "The app or its storage changed. Review the installation again.";
const SHARED: &str = "Another container uses the app storage or belongs to this project. Check stopped containers too.";
const UNSAFE: &str =
    "The app has custom or unverified resources. Review its configuration in Stacks.";
const BASE: &str = "/srv/zentauri/apps/";

#[derive(Serialize, Debug)]
struct Store {
    service: String,
    target: String,
    source: String,
    bind: bool,
}
struct Recipe<'a> {
    app: &'static str,
    service: &'static str,
    image: &'a str,
    services: Vec<(&'static str, &'a str)>,
    stores: Vec<Store>,
    shared: bool,
}

pub(super) fn valid_folder(path: &str) -> bool {
    let Some((parent, leaf)) = path.rsplit_once('/') else {
        return false;
    };
    if !matches!(
        leaf,
        "data" | "config" | "media" | "cache" | "database" | "queue" | "models"
    ) {
        return false;
    }
    if let Some(name) = parent.strip_prefix(BASE) {
        return engine::valid_name(name);
    }
    !Path::new(path).starts_with("/srv/zentauri")
        && super::valid_game_folder(parent)
        && super::valid_game_folder(path)
}

// Only shipped recipes can confer removal eligibility. Imported catalogs cannot
// supply mount destinations or image repository allowlists.
#[derive(serde::Deserialize)]
struct CatalogEntry {
    name: String,
    image: String,
    paths: Vec<String>,
    project: String,
}

fn recipes() -> &'static [CatalogEntry] {
    static RECIPES: std::sync::LazyLock<Vec<CatalogEntry>> = std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("app_recipes.json")).expect("invalid bundled app catalog")
    });
    &RECIPES
}

pub(crate) fn release_project(name: &str) -> Option<&'static str> {
    Some(match name {
        "Jellyfin" => "jellyfin/jellyfin",
        "Vaultwarden" => "dani-garcia/vaultwarden",
        "Home Assistant" => "home-assistant/core",
        "Nextcloud" => "nextcloud/server",
        "Immich" => "immich-app/immich",
        "Ollama" => "ollama/ollama",
        "Grafana" => "grafana/grafana",
        "Uptime Kuma" => "louislam/uptime-kuma",
        "Nginx" => "nginx/nginx",
        "PostgreSQL" => "postgres/postgres",
        "MongoDB" => "mongodb/mongo",
        "MariaDB" => "MariaDB/server",
        "Valkey" => "valkey-io/valkey",
        "Redis" => "redis/redis",
        _ => recipes().iter().find(|r| r.name == name)?.project.as_str(),
    })
}

// Older generated templates predate x-zentauri-app. Their JSON structure,
// service, image, mount destinations and generated names must match too.
fn recipe<'a>(name: &str, model: &'a Value) -> Option<Recipe<'a>> {
    let services = model["services"].as_object()?;
    let key = match model.get("x-zentauri-app").and_then(Value::as_str) {
        Some("Immich") => "immich-server",
        Some("Nextcloud" | "WordPress") => "app",
        _ if services.len() == 1 => services.keys().next()?.as_str(),
        _ => return None,
    };
    let spec = services.get(key)?;
    let image = spec["image"].as_str()?;
    let (repo, tag) = engine::tag_parts(image).ok()?;
    let catalog_entry = recipes().iter().find(|r| {
        r.image
            .split_once(':')
            .is_some_and(|(image, _)| image == repo)
    });
    let (app, service, path) = match repo {
        "ghcr.io/immich-app/immich-server" => ("Immich", "immich-server", "/data"),
        "nextcloud" => ("Nextcloud", "app", "/var/www/html"),
        "jellyfin/jellyfin" => ("Jellyfin", "jellyfin", "/config"),
        "ghcr.io/home-assistant/home-assistant" => ("Home Assistant", "homeassistant", "/config"),
        "vaultwarden/server" => ("Vaultwarden", "vault", "/data"),
        "nginx" => ("Nginx", "web", "/usr/share/nginx/html"),
        "redis" => ("Redis", "cache", "/data"),
        "ollama/ollama" => ("Ollama", "inference", "/root/.ollama"),
        "postgres" => ("PostgreSQL", "db", "/var/lib/postgresql/data"),
        "mongo" => ("MongoDB", "db", "/data/db"),
        "mariadb" => ("MariaDB", "db", "/var/lib/mysql"),
        "valkey/valkey" => ("Valkey", "cache", "/data"),
        "grafana/grafana" => ("Grafana", "dashboard", "/var/lib/grafana"),
        "louislam/uptime-kuma" => ("Uptime Kuma", "monitor", "/app/data"),
        _ => {
            let item = catalog_entry?;
            if model["x-zentauri-app"] != item.name || item.paths.len() > 4 {
                return None;
            }
            (item.name.as_str(), "app", "")
        }
    };
    let shared = model["x-zentauri-shared-database"] == true;
    if shared && !matches!(app, "WordPress" | "Nextcloud" | "Grafana" | "Gitea") {
        return None;
    }
    if key != service
        || (matches!(
            app,
            "Jellyfin" | "Immich" | "Nextcloud" | "Vaultwarden" | "Home Assistant"
        ) && model["x-zentauri-app"] != app)
        || model.get("x-zentauri-app").is_some_and(|v| v != app)
        || spec["ports"].as_array()?.len() != 1
        || spec.get("restart").is_none()
    {
        return None;
    }
    let mut targets = if let Some(item) = catalog_entry {
        item.paths
            .iter()
            .zip(["data", "config", "media", "cache"])
            .map(|(path, leaf)| (service, leaf, path.as_str()))
            .collect()
    } else {
        vec![(service, "data", path)]
    };
    let mut expected = vec![(service, image)];
    match app {
        "MongoDB" => targets.push((service, "config", "/data/configdb")),
        "Jellyfin" => {
            targets.push((service, "media", "/media"));
            targets.push((service, "cache", "/cache"));
        }
        "WordPress" if !shared => {
            let database = services.get("database")?;
            let reference = database["image"].as_str()?;
            if engine::tag_parts(reference).ok()?.0 != "mariadb"
                || database.get("ports").is_some()
                || database.get("restart").is_none()
            {
                return None;
            }
            expected.push(("database", reference));
            targets.push(("database", "database", "/var/lib/mysql"));
        }
        "Nextcloud" | "Immich" => {
            let immich = app == "Immich";
            for (name, repository, leaf, target) in [
                (
                    "database",
                    if immich {
                        "ghcr.io/immich-app/postgres"
                    } else {
                        "mariadb"
                    },
                    "database",
                    if immich {
                        "/var/lib/postgresql"
                    } else {
                        "/var/lib/mysql"
                    },
                ),
                (
                    "redis",
                    if immich { "valkey/valkey" } else { "redis" },
                    "queue",
                    "/data",
                ),
                (
                    "immich-machine-learning",
                    "ghcr.io/immich-app/immich-machine-learning",
                    "models",
                    "/cache",
                ),
            ] {
                if (shared && name == "database") || (!immich && name == "immich-machine-learning")
                {
                    continue;
                }
                let companion = services.get(name)?;
                let reference = companion["image"].as_str()?;
                let (repo, version) = engine::tag_parts(reference).ok()?;
                if repo != repository
                    || (name == "immich-machine-learning" && tag != version)
                    || companion.get("ports").is_some()
                    || companion.get("restart").is_none()
                {
                    return None;
                }
                expected.push((name, reference));
                targets.push((name, leaf, target));
            }
            if immich {
                targets.push((service, "cache", "/cache"));
            }
        }
        _ => {}
    }
    if services.len() != expected.len()
        || expected.iter().any(|(name, _)| {
            let expected = targets.iter().filter(|(svc, _, _)| svc == name).count();
            match services[*name].get("volumes") {
                None => expected != 0,
                Some(volumes) => volumes.as_array().is_none_or(|v| v.len() != expected),
            }
        })
    {
        return None;
    }
    let mut stores = Vec::new();
    let mut group = None;
    for (owner, leaf, target) in targets {
        let mounts = services[owner]["volumes"].as_array()?;
        let mount = mounts.iter().find(|m| m["target"] == target)?;
        let src = mount["source"].as_str()?;
        let (bind, source, identity) = match mount["type"].as_str()? {
            "bind" => {
                let parent = src.strip_suffix(&format!("/{leaf}"))?;
                if !valid_folder(src)
                    || (parent.starts_with(BASE) && parent != format!("{BASE}{name}"))
                    || mount["bind"]["create_host_path"] != false
                {
                    return None;
                }
                (true, src.to_owned(), parent)
            }
            "volume" => {
                let suffix = src.strip_prefix(&format!("{leaf}_"))?;
                if suffix.len() != 16
                    || !suffix.bytes().all(|c| c.is_ascii_hexdigit())
                    || model["volumes"][src] != json!({})
                {
                    return None;
                }
                (false, format!("{name}_{src}"), suffix)
            }
            _ => return None,
        };
        if group
            .replace((bind, identity))
            .is_some_and(|old| old != (bind, identity))
        {
            return None;
        }
        stores.push(Store {
            service: owner.to_owned(),
            target: target.into(),
            source,
            bind,
        });
    }
    if model["volumes"].as_object().map_or(0, |v| v.len())
        != stores.iter().filter(|s| !s.bind).count()
    {
        return None;
    }
    Some(Recipe {
        app,
        service,
        image,
        services: expected,
        shared,
        stores,
    })
}

fn overlaps(a: &str, b: &str) -> bool {
    !a.is_empty() && !b.is_empty() && (Path::new(a).starts_with(b) || Path::new(b).starts_with(a))
}

fn exclusive(
    others: &BTreeMap<String, Value>,
    context: &str,
    stack: &str,
    stores: &[Store],
    mounts: &[Value],
) -> Result<()> {
    let hostname = std::env::var("HOSTNAME").unwrap_or_default();
    for (id, other) in others {
        if other["project"] == stack {
            return Err(SHARED.into());
        }
        let controller = context == "default" && hostname.len() >= 12 && id.starts_with(&hostname);
        for m in other["mounts"].as_array().ok_or(CHANGED)? {
            let path = m["Source"].as_str().unwrap_or_default();
            if controller
                && matches!(
                    (path, m["Destination"].as_str()),
                    ("/srv/zentauri", Some("/data")) | ("/srv/zentauri/apps", Some("/data/apps"))
                )
            {
                continue;
            }
            if stores.iter().any(|s| !s.bind && m["Name"] == s.source)
                || mounts
                    .iter()
                    .any(|target| overlaps(path, target["Source"].as_str().unwrap_or_default()))
            {
                return Err(SHARED.into());
            }
        }
    }
    Ok(())
}

async fn volume_created(context: &str, stack: &str, name: &str) -> Result<String> {
    let created = volume::inspect_game(context, name).await?;
    let labels = engine::rows(
        context,
        &["volume", "inspect", "--format", "{{json .Labels}}", name],
    )
    .await?
    .pop()
    .ok_or(CHANGED)?;
    if created.is_empty()
        || labels["com.docker.compose.project"] != stack
        || labels["com.docker.compose.volume"]
            != name.strip_prefix(&format!("{stack}_")).ok_or(UNSAFE)?
    {
        return Err(UNSAFE.into());
    }
    Ok(created)
}

// A short-lived, read-only helper uses the controller's current image ID, with
// no mounts or Docker socket. Return only the numbers of local TCP listeners.
async fn host_ports(context: &str) -> Result<Value> {
    const FAILURE: &str = "Host listener check unavailable. Docker bindings are still checked.";
    let controller = std::env::var("HOSTNAME").unwrap_or_default();
    if cfg!(test)
        || context != "default"
        || std::env::var("ZENTAURI_DATA").as_deref() != Ok("/data")
        || controller.len() != 12
        || !controller.bytes().all(|v| v.is_ascii_hexdigit())
    {
        return Err(FAILURE.into());
    }
    const CHECK: &str = r#"
import json,pathlib
ports=set()
for name in ['/proc/net/tcp','/proc/net/tcp6']:
    path = pathlib.Path(name)
    if path.exists():
        for row in path.read_text().splitlines()[1:]:
            fields = row.split()
            if fields[3] == '0A':
                ports.add(int(fields[1].split(':')[1],16))
print(json.dumps(sorted(ports)))
"#;
    async fn local(args: &[&str]) -> Result<Vec<u8>> {
        let out = tokio::time::timeout(
            std::time::Duration::from_secs(12),
            tokio::process::Command::new("docker")
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap_or_default())
                .env("DOCKER_CONFIG", "/run/empty-docker-config")
                .arg("--host=unix:///var/run/docker.sock")
                .args(args)
                .kill_on_drop(true)
                .output(),
        )
        .await
        .map_err(|_| FAILURE)?
        .map_err(|_| FAILURE)?;
        if !out.status.success() {
            return Err(FAILURE.into());
        }
        Ok(out.stdout)
    }
    let raw = local(&[
        "container",
        "inspect",
        "--format",
        "{{.Image}}",
        &controller,
    ])
    .await?;
    let image = std::str::from_utf8(&raw).map_err(|_| FAILURE)?.trim();
    if !image.strip_prefix("sha256:").is_some_and(engine::full_id) {
        return Err(FAILURE.into());
    }
    let output = local(&[
        "run",
        "--rm",
        "--pull=never",
        "--network=host",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true",
        "--pids-limit=16",
        "--memory=96m",
        "--cpus=0.5",
        "--log-driver=none",
        "--no-healthcheck",
        "--entrypoint=python3",
        image,
        "-I",
        "-S",
        "-B",
        "-c",
        CHECK,
    ])
    .await?;
    let ports: Vec<u16> = serde_json::from_slice(&output).map_err(|_| FAILURE)?;
    Ok(json!(ports))
}

pub(crate) async fn action(app: &App, context: &str, op: &str, args: &Value) -> Result<Value> {
    if op == "storage.appPorts" {
        return host_ports(context).await;
    }
    if op == "storage.appDatabase" {
        return database::action(app, context, args).await;
    }
    let mut deploy = app.deploy.lock().await;
    if op == "storage.appList" {
        let apps: Vec<Value> = deploy
            .app_specs(context)
            .filter_map(|(name, model)| {
                let spec = recipe(name, &model)?;
                let mut row =
                    json!({"name":name,"app":spec.app,"image":spec.image,"services":spec.services});
                let main=&model["services"][spec.service];
                row["shared"]=json!(spec.shared);
                row["preset"]=json!({
                    "restart":main["restart"].as_str().filter(|v|matches!(*v,"always"|"unless-stopped"|"on-failure"|"no")),
                    "cpus":main["cpus"].as_str().and_then(|v|v.parse::<f64>().ok()).filter(|v|v.is_finite()&&*v>0.0&&*v<=64.0),
                    "memory":main["mem_limit"].as_str().and_then(|v|v.strip_suffix('m')).and_then(|v|v.parse::<u32>().ok()),
                    "volume":spec.stores.first().is_some_and(|s|!s.bind),
                });
                if args["history"].as_str() == Some(name) {
                    row["history"] =
                        json!(deploy.app_history(context, name, spec.service, spec.image));
                }
                Some(row)
            })
            .collect();
        return Ok(json!(apps));
    }
    let apply = op == "storage.appPurge";
    let _guard = LOCK.try_lock().map_err(|_| BUSY)?;
    let stack = engine::name(args, "name")?;
    let id = args["container"]
        .as_str()
        .filter(|id| engine::full_id(id))
        .ok_or(CHANGED)?;
    let (_, model) = deploy
        .app_specs(context)
        .find(|(name, _)| *name == stack)
        .ok_or(UNSAFE)?;
    let spec = recipe(stack, &model).ok_or(UNSAFE)?;
    if spec.shared {
        return Err(UNSAFE.into());
    }
    if apply && args["confirm"] != stack {
        return Err("Type the exact stack name to confirm.".into());
    }
    let mut records = purge::inventory(context).await?;
    let mut ids = Vec::new();
    let mut names = Vec::new();
    let mut members = BTreeMap::new();
    let mut mounts = Vec::new();
    for (service, image) in &spec.services {
        let cid = records
            .iter()
            .find(|(_, row)| row["project"] == stack && row["service"] == *service)
            .map(|(key, _)| key.clone())
            .ok_or(CHANGED)?;
        let current = records.remove(&cid).ok_or(CHANGED)?;
        let container = current["name"]
            .as_str()
            .ok_or(CHANGED)?
            .trim_start_matches('/');
        if !matches!(current["state"].as_str(), Some("exited" | "created")) {
            return Err("Stop all app services before reviewing removal.".into());
        }
        let attached = current["mounts"].as_array().ok_or(CHANGED)?;
        if (*service == spec.service && cid != id)
            || current["image"] != *image
            || workloads::reserved_container(container)
            || !matches!(current["protected"].as_str(), None | Some("" | "false"))
            || current["networks"].as_object().is_none_or(|m| m.len() != 1)
            || attached.len() != spec.stores.iter().filter(|s| s.service == *service).count()
            || current["configured"].as_array().is_some_and(|ms| {
                ms.iter().any(|m| {
                    m["VolumeOptions"]["Subpath"]
                        .as_str()
                        .is_some_and(|v| !v.is_empty())
                })
            })
        {
            return Err(UNSAFE.into());
        }
        mounts.extend_from_slice(attached);
        names.push(container.to_owned());
        ids.push(cid);
        members.insert(*service, current);
    }
    workloads::ensure_mutable(context, &ids)?;
    let current = &members[spec.service];
    let work = current["work"].as_str().ok_or(CHANGED)?;
    let project = deploy
        .reviewed_stack(context, stack, &ids, work, true)
        .await?;
    if project.is_null() || members.values().any(|m| m["work"] != work) {
        return Err(UNSAFE.into());
    }
    exclusive(&records, context, stack, &spec.stores, &mounts)?;
    let networks = purge::owned_networks(context, stack, &records, &current["networks"]).await?;
    if networks.len() != 1
        || members.values().any(|m| {
            m["networks"][format!("{stack}_default")]["NetworkID"]
                != *networks.keys().next().unwrap()
        })
    {
        return Err(UNSAFE.into());
    }
    let mut identities = Vec::new();
    for s in &spec.stores {
        let m = members[s.service.as_str()]["mounts"]
            .as_array()
            .ok_or(CHANGED)?
            .iter()
            .find(|m| m["Destination"] == s.target)
            .ok_or(UNSAFE)?;
        identities.push(if s.bind {
            if m["Type"] != "bind" || m["Source"] != s.source {
                return Err(UNSAFE.into());
            }
            volume::folder_identity(true, context, &s.source, None).await?
        } else {
            if m["Type"] != "volume" || m["Name"] != s.source {
                return Err(UNSAFE.into());
            }
            volume_created(context, stack, &s.source).await?
        });
    }
    let default = spec
        .stores
        .first()
        .is_some_and(|store| store.source.starts_with(BASE));
    let apps = app.root().join("apps");
    let base = apps.join(stack);
    if default
        && (context != "default"
            || !apps.symlink_metadata().is_ok_and(|m| m.is_dir())
            || !base.symlink_metadata().is_ok_and(|m| m.is_dir())
            || std::fs::read_dir(&base).map_err(|_| UNSAFE)?.count() != spec.stores.len()
            || spec.stores.iter().any(|s| {
                Path::new(&s.source).file_name().is_none_or(|leaf| {
                    !base.join(leaf).symlink_metadata().is_ok_and(|m| m.is_dir())
                })
            }))
    {
        return Err("The app directory has extra files or could not be verified.".into());
    }
    let mut schedules = super::load(app.root())?;
    let previous = schedules.len();
    schedules.retain(|job| {
        job.context != context || !spec.stores.iter().any(|s| !s.bind && s.source == job.name)
    });
    let count = previous - schedules.len();
    let mut plan = json!({"name":stack,"app":spec.app,"container":names[0],"containers":names,"image":spec.image,
        "stores":spec.stores,"revisions":project["revisions"],"schedules":count,
        "network":networks.values().next(),"defaultFolder":default});
    let digest = Sha256::digest(
        serde_json::to_vec(&(context, &ids, &project, &networks, &identities, &plan))
            .map_err(|_| CHANGED)?,
    );
    plan["review"] = json!(format!("{digest:x}"));
    if !apply {
        return Ok(plan);
    }
    if args["eraseData"] != true || args["review"] != plan["review"] {
        return Err(CHANGED.into());
    }
    // Never force-remove a restarted service or let Docker remove anonymous storage.
    let finish = async {
        for cid in &ids {
            engine::read(context, &["container", "rm", cid])
                .await
                .map_err(|_| CHANGED)?;
        }
        let records = purge::inventory(context).await?;
        exclusive(&records, context, stack, &spec.stores, &mounts)?;
        if networks != purge::owned_networks(context, stack, &records, &current["networks"]).await?
        {
            return Err(CHANGED.to_owned());
        }
        for (s, identity) in spec.stores.iter().zip(&identities) {
            if s.bind {
                volume::folder_identity(true, context, &s.source, Some(identity)).await?;
            } else {
                if volume_created(context, stack, &s.source).await? != *identity {
                    return Err(CHANGED.to_owned());
                }
                engine::read(context, &["volume", "rm", &s.source])
                    .await
                    .map_err(|_| "Could not remove the app volume.")?;
            }
        }
        if default {
            std::fs::remove_dir(base).map_err(|_| "Check the remaining app folder.")?;
        }
        if count > 0 {
            save_json(app.root(), super::SCHEDULES, &schedules)?;
        }
        deploy.forget_single_stack(context, stack)?;
        for network in networks.keys() {
            engine::read(context, &["network", "rm", network])
                .await
                .map_err(|_| "Could not remove the app network.")?;
        }
        let mut enrollment = app.enrollment.lock().await;
        for cid in &ids {
            enrollment.forget_service(context, cid, stack)?;
        }
        Ok::<_, String>(json!({}))
    }
    .await;
    finish.map_err(|e|format!("Cleanup incomplete. Check remaining containers. Check the storage, network and stack for {stack}. {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_dedicated_installation_paths() {
        for value in [
            "/srv/zentauri/apps/my-db/data",
            "/mnt/ssd/db/config",
            "/tmp/demo/data",
        ] {
            assert!(valid_folder(value), "{value}");
        }
        for value in [
            "/srv/zentauri/games/minecraft/data",
            "/srv/zentauri/apps/other/../data",
            "/etc/data",
            "/home/user/data",
            "/srv/zentauri/apps/demo",
            "/srv/zentauri/apps/demo/private",
        ] {
            assert!(!valid_folder(value), "{value}");
        }
        assert!(overlaps("/mnt/data/site", "/mnt/data"));
        assert!(!overlaps("/mnt/data/site", "/mnt/data/site2"));
    }
    #[test]
    fn mongo_requires_both_generated_volumes_and_rejects_external_storage() {
        let mut model = json!({"services":{"db":{"image":"mongo:8.0","ports":["27017:27017"],"restart":"always",
            "volumes":[{"type":"volume","target":"/data/db","source":"data_abcde12345678901"},{"type":"volume","target":"/data/configdb","source":"config_abcde12345678901"}]}},
            "volumes":{"data_abcde12345678901":{},"config_abcde12345678901":{}}});
        assert_eq!(recipe("mongo", &model).unwrap().stores.len(), 2);
        model["volumes"]["config_abcde12345678901"] = json!({"external":true});
        assert!(recipe("mongo", &model).is_none());
    }
    #[test]
    fn dependency_storage_must_match_each_named_service() {
        let mount = |leaf: &str, target: &str| {
            json!({
                "type":"bind", "source":format!("/srv/zentauri/apps/cloud/{leaf}"),
                "target":target, "bind":{"create_host_path":false}
            })
        };
        let mut model = json!({"x-zentauri-app":"Nextcloud","services":{
            "app":{"image":"nextcloud:apache","ports":["127.0.0.1:8080:80"],"restart":"always",
            "volumes":[mount("data","/var/www/html")]},
            "database":{"image":"mariadb:11.4","restart":"always","volumes":[mount("database","/var/lib/mysql")]},
            "redis":{"image":"redis:7-alpine","restart":"always","volumes":[mount("queue","/data")]}
        }});
        let spec = recipe("cloud", &model).unwrap();
        assert_eq!(spec.stores.len(), 3);
        assert_eq!(spec.services.len(), 3);
        assert!(recipe("other", &model).is_none());
        for (service, key, value) in [
            ("database", "image", json!("unknown:latest")),
            ("redis", "ports", json!(["6379:6379"])),
            (
                "app",
                "volumes",
                json!([mount("database", "/var/www/html")]),
            ),
            (
                "database",
                "volumes",
                json!([
                    mount("database", "/var/lib/mysql"),
                    mount("media", "/media")
                ]),
            ),
        ] {
            let mut altered = model.clone();
            altered["services"][service][key] = value;
            assert!(recipe("cloud", &altered).is_none());
        }
        model["services"]["other"] = json!({"image":"other:1"});
        assert!(recipe("cloud", &model).is_none());
    }
    #[test]
    fn immich_model_and_server_must_match() {
        let mount = |leaf: &str, target: &str| {
            json!({
                "type":"bind", "source":format!("/srv/zentauri/apps/photos/{leaf}"),
                "target":target, "bind":{"create_host_path":false}
            })
        };
        let mut model = json!({"x-zentauri-app":"Immich","services":{
            "immich-server":{"image":"ghcr.io/immich-app/immich-server:v4.0.1","ports":["127.0.0.1:2283:2283"],"restart":"always",
            "volumes":[mount("data","/data"),mount("cache","/cache")]},
            "database":{"image":"ghcr.io/immich-app/postgres:19-vectorchord1.5.0","restart":"always","volumes":[mount("database","/var/lib/postgresql")]},
            "redis":{"image":"valkey/valkey:9","restart":"always","volumes":[mount("queue","/data")]},
            "immich-machine-learning":{"image":"ghcr.io/immich-app/immich-machine-learning:v4.0.1","restart":"always","volumes":[mount("models","/cache")]}
        }});
        assert_eq!(recipe("photos", &model).unwrap().stores.len(), 5);
        model["services"]["immich-machine-learning"]["image"] =
            json!("ghcr.io/immich-app/immich-machine-learning:v3");
        assert!(recipe("photos", &model).is_none());
    }
    #[test]
    fn extended_recipes_require_exact_image_and_label() {
        let mut names = std::collections::BTreeSet::new();
        for entry in recipes() {
            assert!(names.insert(&entry.name));
            assert!(!entry.project.contains("..") && entry.paths.len() <= 4);
            let mut model = json!({"x-zentauri-app":entry.name,"services":{"app":{"image":entry.image,"restart":"always","ports":["127.0.0.1:8000:80"]}}});
            if !entry.paths.is_empty() {
                model["services"]["app"]["volumes"]=json!(entry.paths.iter().zip(["data","config","media","cache"]).map(|(target,leaf)|json!({
                    "type":"bind","source":format!("/srv/zentauri/apps/demo/{leaf}"),"target":target,"bind":{"create_host_path":false}
                })).collect::<Vec<_>>());
            }
            if entry.name == "WordPress" {
                assert!(recipe("demo", &model).is_none());
                model["x-zentauri-shared-database"] = json!(true);
            }
            assert!(recipe("demo", &model).is_some(), "{}", entry.name);
            model["x-zentauri-app"] = json!("untrusted");
            assert!(recipe("demo", &model).is_none());
        }
        assert!(names.len() >= 37);
    }
}
