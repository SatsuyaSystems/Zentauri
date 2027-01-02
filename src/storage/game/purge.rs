//! Permanent removal is deliberately separate from single-file deletion.
use super::*;
use crate::storage::purge::{inventory, owned_networks};
use crate::{App, storage};
use std::collections::BTreeMap;

const SHARED: &str = "Another container (possibly stopped) uses this storage or belongs to the same stack. Separate the server before removing it.";
const STALE: &str = "The removal plan changed. Review the current server and backups again.";
fn shares(server: &Server, mount: &Value, controller: bool) -> bool {
    if !server.bind {
        return mount["Name"] == server.source;
    }
    let Some(source) = mount["Source"].as_str().filter(|s| !s.is_empty()) else {
        return false;
    };
    if controller && source == "/srv/zentauri" && mount["Destination"] == "/data" {
        return false;
    }
    Path::new(source).starts_with(&server.source) || Path::new(&server.source).starts_with(source)
}

fn check_others(
    records: &BTreeMap<String, Value>,
    server: &Server,
    stack: &str,
    context: &str,
) -> Result<()> {
    let hostname = std::env::var("HOSTNAME").unwrap_or_default();
    for (id, other) in records {
        if id == &server.id {
            continue;
        }
        let controller = context == "default" && hostname.len() >= 12 && id.starts_with(&hostname);
        if (!stack.is_empty() && other["project"] == stack)
            || other["mounts"]
                .as_array()
                .ok_or(CHANGED)?
                .iter()
                .any(|m| shares(server, m, controller))
        {
            return Err(SHARED.into());
        }
    }
    Ok(())
}

pub(crate) async fn remove_server(
    app: &App,
    context: &str,
    args: &Value,
    apply: bool,
) -> Result<Value> {
    let root = app.root();
    let mut deploy = app.deploy.lock().await;
    let _guard = LOCK.try_lock().map_err(|_| BUSY)?;
    let id = args["container"]
        .as_str()
        .filter(|id| engine::full_id(id))
        .ok_or(CHANGED)?;
    let server = Server::inspect(context, id).await?;
    server.check(args)?;
    if server.running || !server.writable {
        return Err(STOP.into());
    }
    if apply {
        server.confirm(args)?;
    }
    let mut records = inventory(context).await?;
    let current = records.remove(id).ok_or(CHANGED)?;
    // Docker templates render absent keys as JSON null when unrelated labels exist.
    let stack = current["project"].as_str().unwrap_or_default();
    let work = current["work"].as_str().unwrap_or_default();
    if current["mounts"].as_array().is_none_or(|m| m.len() != 1) {
        return Err(
            "This server has additional mounts. Review them under Containers before removal."
                .into(),
        );
    }
    check_others(&records, &server, stack, context)?;
    if !server.bind
        && current["mounts"][0]["Source"].as_str().is_some_and(|path| {
            records.values().any(|other| {
                other["mounts"].as_array().into_iter().flatten().any(|m| {
                    m["Type"] == "bind"
                        && m["Source"].as_str().is_some_and(|src| {
                            Path::new(path).starts_with(src) || Path::new(src).starts_with(path)
                        })
                })
            })
        })
    {
        return Err(SHARED.into());
    }
    let project = deploy.single_stack(context, stack, id, work, false).await?;
    let networks = owned_networks(context, stack, &records, &current["networks"]).await?;
    let status = server.status(context, root)?;
    let mut volume_jobs = storage::load(root)?;
    let scheduled = !server.bind
        && volume_jobs
            .iter()
            .any(|j| j.context == context && j.name == server.source);
    let identity = if server.bind {
        volume::folder_identity(false, context, &server.source, None).await?
    } else {
        String::new()
    };
    let mut plan = json!({"server":status,"stack":stack,"managed":!project.is_null(),
        "revisions":project["revisions"],"networks":networks.values().collect::<Vec<_>>(),
        "volumeSchedule":scheduled});
    let digest = Sha256::digest(
        serde_json::to_vec(&(context, id, &plan, &project, &networks, &identity))
            .map_err(|_| STALE)?,
    );
    plan["review"] = json!(format!("{digest:x}"));
    if !apply {
        return Ok(plan);
    }
    if args["review"] != plan["review"] || args["eraseData"] != true {
        return Err(STALE.into());
    }
    crate::resilience::verify(context, &json!({"ids":[id]})).await?;
    // Never force-remove a restarted server. Remove by full ID, then check
    // again for new mounts before touching the world or its backup index.
    engine::read(context, &["container", "rm", id])
        .await
        .map_err(|_| CHANGED)?;
    let finish = async {
        crate::tools::forget_game(app, context, id, &server.key).await?;
        let records = inventory(context).await?;
        check_others(&records, &server, stack, context)?;
        if networks != owned_networks(context, stack, &records, &current["networks"]).await? {
            return Err(STALE.to_owned());
        }
        if server.bind {
            volume::folder_identity(false, context, &server.source, Some(&identity)).await?;
        } else {
            let created = volume::inspect_game(context, &server.source).await?;
            if server.key != server.storage_key(context, &created) {
                return Err(STALE.to_owned());
            }
            engine::read(context, &["volume", "rm", &server.source])
                .await
                .map_err(|_| "Could not remove the game volume.")?;
        }
        if scheduled {
            volume_jobs.retain(|j| j.context != context || j.name != server.source);
            save_json(root, storage::SCHEDULES, &volume_jobs)?;
        }
        if !project.is_null() {
            deploy.forget_single_stack(context, stack)?;
        }
        for network in networks.keys() {
            engine::read(context, &["network", "rm", network])
                .await
                .map_err(|_| "Could not remove the stack network.")?;
        }
        app.enrollment
            .lock()
            .await
            .forget_service(context, id, stack)?;
        if !status["schedule"].is_null() {
            schedule(context, &server, root, &json!({"hours":0}))?;
        }
        if !status["alerts"].is_null() {
            alerts::set(root, context, &server, &json!({"enabled":false}))?;
        }
        if !status["maintenance"].is_null() {
            maintenance::configure(
                root,
                context,
                &server,
                &json!({"hours":0,"notice":0,"beforeDeploy":false,"backup":false}),
            )?;
        }
        if status["commands"]
            .as_array()
            .is_some_and(|tasks| !tasks.is_empty())
        {
            hub::clear(root, context, &server)?;
        }
        let dir = archive::game_folder(root)?;
        for row in status["archives"].as_array().ok_or(CHANGED)? {
            archive::forget(
                &dir,
                context,
                &server.key,
                row["id"].as_str().ok_or(CHANGED)?,
            )?;
        }
        Ok::<_, String>(json!({}))
    }
    .await;
    finish.map_err(|e|format!("Container removed. Cleanup incomplete. Check {} and the stack, network and backups. {e}",server.source))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn read_only_parents_and_stopped_siblings_block_purge() {
        let mut server = Server {
            id: "a".repeat(64),
            name: "game".into(),
            game: "java",
            target: "/data",
            source: "/srv/zentauri/games/world".into(),
            bind: true,
            writable: true,
            running: false,
            key: String::new(),
        };
        let mount = json!({"Source":"/srv/zentauri","Destination":"/data","RW":false});
        assert!(shares(&server, &mount, false));
        assert!(!shares(&server, &mount, true));
        assert!(!shares(
            &server,
            &json!({"Source":"/srv/zentauri/games/world2"}),
            false
        ));
        assert!(shares(
            &server,
            &json!({"Source":"/srv/zentauri/games/world/plugins"}),
            false
        ));
        let others = BTreeMap::from([("b".repeat(64), json!({"project":"game","mounts":[]}))]);
        assert!(check_others(&others, &server, "game", "default").is_err());
        server.bind = false;
        server.source = "example".into();
        assert!(shares(
            &server,
            &json!({"Name":"example","RW":false}),
            false
        ));
    }
}
