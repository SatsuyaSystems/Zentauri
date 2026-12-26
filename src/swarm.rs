//! Manager-only Swarm inventory and explicitly confirmed service changes.
use crate::{engine, policy::Policy};
use serde_json::{Value, json};
type Result<T> = std::result::Result<T, String>;

const INFO: &str =
    r#"{"state":{{json .Swarm.LocalNodeState}},"manager":{{json .Swarm.ControlAvailable}}}"#;
const NODE: &str = r#"{"id":{{json .ID}},"name":{{json .Hostname}},"state":{{json .Status}},"availability":{{json .Availability}},"manager":{{json .ManagerStatus}},"version":{{json .EngineVersion}}}"#;
const SERVICE: &str = r#"{"id":{{json .ID}},"name":{{json .Name}},"mode":{{json .Mode}},"replicas":{{json .Replicas}},"image":{{json .Image}},"ports":{{json .Ports}}}"#;
// In particular, never return task errors, labels, secrets or the full service spec.
const TASK: &str = r#"{"id":{{json .ID}},"name":{{json .Name}},"node":{{json .Node}},"desired":{{json .DesiredState}},"current":{{json .CurrentState}},"image":{{json .Image}}}"#;

const IDENTITY: &str = concat!(
    r#"{"id":{{json .ID}},"name":{{json .Spec.Name}},"#,
    r#""protected":{{if .Spec.Labels}}{{json (index .Spec.Labels "io.zentauri.protected")}}{{else}}""{{end}},"#,
    r#""stack":{{if .Spec.Labels}}{{json (index .Spec.Labels "com.docker.stack.namespace")}}{{else}}""{{end}},"#,
    r#""taskProtected":{{with .Spec.TaskTemplate.ContainerSpec}}{{if .Labels}}{{json (index .Labels "io.zentauri.protected")}}{{else}}""{{end}}{{else}}""{{end}}}"#
);
const STALE: &str = "The service has been replaced. Refresh before continuing.";

fn image(args: &Value) -> Result<&str> {
    let image = engine::image_ref(args["image"].as_str().unwrap_or_default())?;
    if let Some((repo, digest)) = image.split_once("@sha256:") {
        if repo.is_empty()
            || repo.contains('@')
            || digest.len() != 64
            || !digest
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err("Supply a valid SHA-256 image digest.".into());
        }
    } else {
        engine::tag_parts(image)?;
    }
    Ok(image)
}

fn create(args: &Value, services: &[Value]) -> Result<Vec<String>> {
    let name = engine::name(args, "name")?;
    if args["confirm"] != name || name.len() > 63 {
        return Err("Confirm the service name of up to 63 characters.".into());
    }
    if services.iter().any(|item| item["name"] == name) {
        return Err("This service already exists.".into());
    }
    let count = args["replicas"]
        .as_u64()
        .filter(|v| (1..=100).contains(v))
        .ok_or("Choose 1 to 100 replicas.")?;
    let mut cmd = vec![
        "service".into(),
        "create".into(),
        "--detach".into(),
        "--name".into(),
        name.into(),
        "--replicas".into(),
        count.to_string(),
    ];
    if let Some(value) = args.get("cpus") {
        let cpus = value
            .as_f64()
            .filter(|v| (0.01..=256.).contains(v))
            .ok_or("Use 0.01 to 256 CPUs per replica.")?;
        cmd.extend(["--limit-cpu".into(), cpus.to_string()]);
    }
    if let Some(value) = args.get("memory") {
        let memory = value
            .as_u64()
            .filter(|v| (6..=1048576).contains(v))
            .ok_or("Use 6 to 1048576 MiB per replica.")?;
        cmd.extend(["--limit-memory".into(), format!("{memory}m")]);
    }
    if args.get("published").is_some() || args.get("target").is_some() {
        let port = |key: &str| {
            args[key]
                .as_u64()
                .filter(|v| (1..=65535).contains(v))
                .ok_or("Provide both TCP ports from 1 to 65535.")
        };
        cmd.extend([
            "--publish".into(),
            format!(
                "published={},target={},protocol=tcp,mode=ingress",
                port("published")?,
                port("target")?
            ),
        ]);
    }
    cmd.push(image(args)?.into());
    Ok(cmd)
}

fn writable(identity: &Value, op: &str) -> Result<()> {
    for label in ["protected", "taskProtected"] {
        if !matches!(identity[label].as_str(), Some("" | "false")) {
            return Err("This service or its containers are protected.".into());
        }
    }
    if matches!(op, "swarm.remove" | "swarm.image") && identity["stack"] != "" {
        return Err("Use the owning Swarm stack to manage this service.".into());
    }
    Ok(())
}

fn tail(args: &Value) -> Result<&'static str> {
    match args.get("tail") {
        None => Ok("300"),
        Some(value) => match value.as_u64() {
            Some(100) => Ok("100"),
            Some(300) => Ok("300"),
            Some(1000) => Ok("1000"),
            _ => Err("Select 100, 300 or 1000 log lines.".into()),
        },
    }
}

fn manager(info: &Value) -> bool {
    info["state"] == "active" && info["manager"] == true
}

fn restricted(git_only: bool, policy: &Policy) -> bool {
    git_only || policy.active()
}

fn service<'a>(services: &'a [Value], args: &Value) -> Result<&'a Value> {
    let name = engine::name(args, "name")?;
    let item = services
        .iter()
        .find(|s| s["name"] == name)
        .ok_or("Service no longer exists. Refresh the Swarm inventory.")?;
    if !args["id"].is_null() && args["id"] != item["id"] {
        return Err("The service has been replaced. Refresh before continuing.".into());
    }
    Ok(item)
}

fn verify_id(item: &Value, id: &str) -> Result<()> {
    if !id.starts_with(engine::name(item, "id")?) || !id.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return Err("The service has been replaced. Refresh before continuing.".into());
    }
    Ok(())
}

fn change(op: &str, args: &Value, item: &Value, id: &str) -> Result<Vec<String>> {
    verify_id(item, id)?;
    if args["confirm"] != item["name"] || args["id"] != item["id"] {
        return Err("Confirm the exact name and ID of the current service.".into());
    }
    let mut cmd = vec!["service".to_owned()];
    match op {
        "swarm.scale" => {
            if item["mode"] != "replicated" {
                return Err("Only replicated services can be scaled.".into());
            }
            let count = args["replicas"]
                .as_u64()
                .filter(|n| *n <= 10_000)
                .ok_or("Use a whole number between 0 and 10,000 replicas.")?;
            cmd.extend(["scale".into(), "--detach".into(), format!("{id}={count}")]);
        }
        "swarm.image" | "swarm.remove" => {
            if !matches!(item["mode"].as_str(), Some("replicated" | "global")) {
                return Err("Swarm jobs are read-only.".into());
            }
            if op == "swarm.image" {
                cmd.extend([
                    "update".into(),
                    "--detach".into(),
                    "--image".into(),
                    image(args)?.into(),
                    id.into(),
                ]);
            } else {
                cmd.extend(["rm".into(), id.into()]);
            }
        }
        "swarm.update" | "swarm.rollback" => {
            if !matches!(item["mode"].as_str(), Some("replicated" | "global")) {
                return Err("Swarm jobs are read-only.".into());
            }
            if op == "swarm.update" {
                cmd.extend(
                    ["update", "--force", "--no-resolve-image", "--detach"].map(str::to_string),
                );
            } else {
                cmd.extend(["rollback".into(), "--detach".into()]);
            }
            cmd.push(id.into());
        }
        _ => return Err("Unsupported Swarm operation.".into()),
    }
    Ok(cmd)
}

pub async fn action(context: &str, op: &str, args: &Value) -> Result<Value> {
    match op {
        "swarm.list" | "swarm.tasks" | "swarm.logs" => (),
        "swarm.scale" | "swarm.update" | "swarm.rollback" | "swarm.image" | "swarm.remove"
        | "swarm.create" => {
            if restricted(
                std::env::var("ZENTAURI_GIT_ONLY").as_deref() == Ok("1"),
                &Policy::from_env()?,
            ) {
                return Err("Swarm is read-only under the current deployment policy.".into());
            }
        }
        _ => return Err("Unsupported Swarm operation.".into()),
    }
    let raw = engine::read(context, &["info", "--format", INFO]).await?;
    let info: Value = serde_json::from_str(&raw).map_err(|_| "Cannot read Swarm state.")?;
    if !manager(&info) {
        if op != "swarm.list" {
            return Err("Select a Docker context connected to an active Swarm manager.".into());
        }
        return Ok(json!({"state":info["state"],"manager":false,"services":[],"nodes":[]}));
    }
    let inventory = engine::rows(context, &["service", "ls", "--format", SERVICE]);
    if op == "swarm.list" {
        let (services, nodes) = tokio::try_join!(
            inventory,
            engine::rows(context, &["node", "ls", "--format", NODE])
        )?;
        return Ok(json!({"state":"active","manager":true,"services":services,"nodes":nodes}));
    }
    let items = inventory.await?;
    if matches!(op, "swarm.create" | "swarm.image" | "swarm.remove")
        && engine::rows(context, &["node", "ls", "--format", NODE])
            .await?
            .len()
            != 1
    {
        return Err("This operation requires a single-node Swarm manager.".into());
    }
    if op == "swarm.create" {
        let cmd = create(args, &items)?;
        engine::run(Some(context), &cmd, None, 90).await?;
        return Ok(json!({"accepted":true}));
    }
    let item = service(&items, args)?;
    // Service ls prints an abbreviated ID. Resolve the name to the full ID to
    // avoid targeting a different service whose name happens to match the prefix.
    let full = engine::read(
        context,
        &[
            "service",
            "inspect",
            "--format",
            IDENTITY,
            engine::name(item, "name")?,
        ],
    )
    .await?;
    let identity: Value = serde_json::from_str(&full).map_err(|_| STALE)?;
    let id = identity["id"].as_str().ok_or(STALE)?;
    if item["name"] != identity["name"] {
        return Err(STALE.into());
    }
    verify_id(item, id)?;
    if op == "swarm.logs" {
        if args["id"] != item["id"] {
            return Err(STALE.into());
        }
        let (output, errors) = engine::run(
            Some(context),
            &["service", "logs", "--timestamps", "--tail", tail(args)?, id],
            None,
            25,
        )
        .await
        .map_err(
            |_| "Could not load service logs. Check the logging driver or choose a smaller tail.",
        )?;
        return Ok(json!({"text":format!("{output}{errors}")}));
    }
    if op == "swarm.tasks" {
        let tasks = engine::rows(context, &["service", "ps", "--format", TASK, id]).await?;
        return Ok(json!({"tasks":tasks}));
    }
    writable(&identity, op)?;
    let cmd = change(op, args, item, id)?;
    engine::run(Some(context), &cmd, None, 90).await?;
    Ok(json!({"accepted":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manager_access_and_policy() {
        assert!(manager(&json!({"state":"active","manager":true})));
        for info in [
            json!({"state":"inactive"}),
            json!({"state":"active","manager":false}),
            json!({"state":"pending","manager":true}),
        ] {
            assert!(!manager(&info));
        }
        assert!(!restricted(false, &Policy::default()));
        assert!(restricted(true, &Policy::default()));
        for policy in [
            Policy::new(true, false, ""),
            Policy::new(false, true, ""),
            Policy::new(false, false, "ghcr.io"),
        ] {
            assert!(restricted(false, &policy.unwrap()));
        }
    }

    #[test]
    fn commands_target_confirmed_ids_from_mock_inventory_only() {
        let items = [json!({"name":"edge_api","id":"abc123","mode":"replicated"})];
        let mut args = json!({"name":"edge_api","id":"abc123","confirm":"edge_api","replicas":0});
        let item = service(&items, &args).unwrap();
        let id = "abc123456";
        assert!(change("swarm.update", &args, item, "different123").is_err());
        assert_eq!(
            change("swarm.scale", &args, item, id).unwrap(),
            ["service", "scale", "--detach", "abc123456=0"]
        );
        assert_eq!(
            change("swarm.update", &args, item, id).unwrap(),
            [
                "service",
                "update",
                "--force",
                "--no-resolve-image",
                "--detach",
                id
            ]
        );
        assert_eq!(
            change("swarm.rollback", &args, item, id).unwrap(),
            ["service", "rollback", "--detach", id]
        );
        for mode in ["global", "replicated-job", "global-job"] {
            let mut other = item.clone();
            other["mode"] = json!(mode);
            assert!(change("swarm.scale", &args, &other, id).is_err());
            if mode != "global" {
                assert!(change("swarm.update", &args, &other, id).is_err());
            }
        }
        for count in [json!(-1), json!(1.5), json!("2"), json!(10001)] {
            args["replicas"] = count;
            assert!(change("swarm.scale", &args, item, id).is_err());
        }
        args["confirm"] = json!("another");
        assert!(change("swarm.update", &args, item, id).is_err());
        args["id"] = json!("old");
        assert!(service(&items, &args).is_err());
        assert!(service(&items, &json!({"name":"--help"})).is_err());
    }

    #[test]
    fn create_commands_are_bounded_and_never_accept_unreviewed_target_flags() {
        let args = json!({"name":"web","confirm":"web","replicas":1,"cpus":0.5,"memory":128,"target":80,"published":8080,"image":"nginx:stable"});
        assert_eq!(
            create(&args, &[]).unwrap(),
            [
                "service",
                "create",
                "--detach",
                "--name",
                "web",
                "--replicas",
                "1",
                "--limit-cpu",
                "0.5",
                "--limit-memory",
                "128m",
                "--publish",
                "published=8080,target=80,protocol=tcp,mode=ingress",
                "nginx:stable"
            ]
        );
        assert!(create(&args, &[json!({"name":"web"})]).is_err());
        for (field, v) in [
            ("replicas", json!(0)),
            ("cpus", json!(-1)),
            ("published", json!(65536)),
            ("target", Value::Null),
            ("memory", json!(2)),
            ("confirm", json!("other")),
            ("image", json!("--help")),
            ("image", json!("untagged")),
        ] {
            let mut other = args.clone();
            other[field] = v;
            assert!(create(&other, &[]).is_err());
        }
        assert_eq!(tail(&json!({"tail":100})).unwrap(), "100");
        assert!(tail(&json!({"tail":"all"})).is_err());
    }
    #[test]
    fn image_updates_and_removals_reject_drift_jobs_and_protected_labels() {
        let item = json!({"name":"web","id":"abc","mode":"replicated"});
        let args = json!({"name":"web","id":"abc","confirm":"web","image":"nginx:alpine"});
        assert_eq!(
            change("swarm.image", &args, &item, "abc123").unwrap(),
            [
                "service",
                "update",
                "--detach",
                "--image",
                "nginx:alpine",
                "abc123"
            ]
        );
        assert_eq!(
            change("swarm.remove", &args, &item, "abc123").unwrap(),
            ["service", "rm", "abc123"]
        );
        for op in ["swarm.image", "swarm.remove"] {
            let identity = json!({"stack":"","protected":"","taskProtected":""});
            writable(&identity, op).unwrap();
            for label in ["stack", "protected", "taskProtected"] {
                let mut other = identity.clone();
                other[label] = json!("true");
                assert!(writable(&other, op).is_err());
            }
            assert!(change(op, &args, &item, "replaced").is_err());
            let mut job = item.clone();
            job["mode"] = json!("replicated-job");
            assert!(change(op, &args, &job, "abc123").is_err());
        }
    }
}
