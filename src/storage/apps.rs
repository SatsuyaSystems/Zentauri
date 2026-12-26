//! Match an App Store recipe to the saved revision and the stopped Docker
//! container. No operation accepts mount paths or volume names from a client.
use super::{BUSY, LOCK, Result, engine, purge, volume};
use crate::{App, access::save_json, workloads};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::Path};

const CHANGED: &str = "The app or its storage changed. Review the installation again.";
const SHARED: &str = "Another container uses the app storage or belongs to this project. Check stopped containers too.";
const UNSAFE: &str =
    "The app has custom or unverified resources. Review its configuration in Stacks.";
const BASE: &str = "/srv/zentauri/apps/";

#[derive(Serialize, Debug)]
struct Store {
    target: String,
    source: String,
    bind: bool,
}
struct Recipe<'a> {
    app: &'static str,
    service: &'static str,
    image: &'a str,
    stores: Vec<Store>,
}

pub(super) fn valid_folder(path: &str) -> bool {
    let Some((parent, leaf)) = path.rsplit_once('/') else {
        return false;
    };
    if !matches!(leaf, "data" | "config") {
        return false;
    }
    if let Some(name) = parent.strip_prefix(BASE) {
        return engine::valid_name(name);
    }
    !Path::new(path).starts_with("/srv/zentauri")
        && super::valid_game_folder(parent)
        && super::valid_game_folder(path)
}

// Older generated templates predate x-zentauri-app. Their JSON structure,
// service, image, mount destinations and generated names must match too.
fn recipe<'a>(name: &str, model: &'a Value) -> Option<Recipe<'a>> {
    let services = model["services"].as_object()?;
    if services.len() != 1 {
        return None;
    }
    let (key, spec) = services.iter().next()?;
    let image = spec["image"].as_str()?;
    let (app, service, path) = match image.split_once(':')?.0 {
        "nginx" => ("Nginx", "web", "/usr/share/nginx/html"),
        "redis" => ("Redis", "cache", "/data"),
        "ollama/ollama" => ("Ollama", "inference", "/root/.ollama"),
        "postgres" => ("PostgreSQL", "db", "/var/lib/postgresql/data"),
        "mongo" => ("MongoDB", "db", "/data/db"),
        "mariadb" => ("MariaDB", "db", "/var/lib/mysql"),
        "valkey/valkey" => ("Valkey", "cache", "/data"),
        "grafana/grafana" => ("Grafana", "dashboard", "/var/lib/grafana"),
        "louislam/uptime-kuma" => ("Uptime Kuma", "monitor", "/app/data"),
        _ => return None,
    };
    if key != service
        || model.get("x-zentauri-app").is_some_and(|v| v != app)
        || spec["ports"].as_array()?.len() != 1
        || spec.get("restart").is_none()
    {
        return None;
    }
    let mut targets = vec![("data", path)];
    if app == "MongoDB" {
        targets.push(("config", "/data/configdb"));
    }
    let mounts = spec["volumes"].as_array()?;
    if targets.len() != mounts.len() {
        return None;
    }
    let mut stores = Vec::new();
    let mut group = None;
    for (leaf, target) in targets {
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

pub(crate) async fn action(app: &App, context: &str, op: &str, args: &Value) -> Result<Value> {
    let mut deploy = app.deploy.lock().await;
    if op == "storage.appList" {
        let apps: Vec<Value> = deploy
            .app_specs(context)
            .filter_map(|(name, model)| {
                let spec = recipe(name, &model)?;
                Some(json!({"name":name,"app":spec.app,"image":spec.image}))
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
    if apply && args["confirm"] != stack {
        return Err("Type the exact stack name to confirm.".into());
    }
    let mut records = purge::inventory(context).await?;
    let current = records.remove(id).ok_or(CHANGED)?;
    let container = current["name"]
        .as_str()
        .ok_or(CHANGED)?
        .trim_start_matches('/');
    if !matches!(current["state"].as_str(), Some("exited" | "created")) {
        return Err("Stop the app before reviewing removal.".into());
    }
    if current["project"] != stack
        || current["service"] != spec.service
        || current["image"] != spec.image
        || workloads::reserved_container(container)
        || !matches!(current["protected"].as_str(), None | Some("" | "false"))
    {
        return Err(UNSAFE.into());
    }
    workloads::ensure_mutable(context, &[id.to_owned()])?;
    let project = deploy
        .single_stack(
            context,
            stack,
            id,
            current["work"].as_str().ok_or(CHANGED)?,
            true,
        )
        .await?;
    let mounts = current["mounts"].as_array().ok_or(CHANGED)?;
    if project.is_null()
        || mounts.len() != spec.stores.len()
        || current["configured"].as_array().is_some_and(|ms| {
            ms.iter().any(|m| {
                m["VolumeOptions"]["Subpath"]
                    .as_str()
                    .is_some_and(|path| !path.is_empty())
            })
        })
    {
        return Err(UNSAFE.into());
    }
    exclusive(&records, context, stack, &spec.stores, mounts)?;
    let networks = purge::owned_networks(context, stack, &records, &current["networks"]).await?;
    if networks.len() != 1 || current["networks"].as_object().is_none_or(|m| m.len() != 1) {
        return Err(UNSAFE.into());
    }
    let mut identities = Vec::new();
    for s in &spec.stores {
        let m = mounts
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
    let default = spec.stores[0].source.starts_with(BASE);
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
    let mut plan = json!({"name":stack,"app":spec.app,"container":container,"image":spec.image,
        "stores":spec.stores,"revisions":project["revisions"],"schedules":count,
        "network":networks.values().next(),"defaultFolder":default});
    let digest = Sha256::digest(
        serde_json::to_vec(&(context, id, &project, &networks, &identities, &plan))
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
    engine::read(context, &["container", "rm", id])
        .await
        .map_err(|_| CHANGED)?;
    let finish = async {
        let records = purge::inventory(context).await?;
        exclusive(&records, context, stack, &spec.stores, mounts)?;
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
        app.enrollment
            .lock()
            .await
            .forget_service(context, id, stack)?;
        Ok::<_, String>(json!({}))
    }
    .await;
    finish.map_err(|e|format!("Container removed. Cleanup incomplete. Check the storage, network and stack for {stack}. {e}"))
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
}
