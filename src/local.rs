//! Admin-only standalone Docker tools. Resolve mutable targets before each change.
use crate::{
    engine::{self, name, read, rows, run},
    field, policy,
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
mod cleanup;
mod hardware;
mod images;
mod registry;
mod scanner;
pub use cleanup::tick;
type Result<T> = std::result::Result<T, String>;

fn address(s: &str) -> Result<()> {
    s.parse::<std::net::IpAddr>()
        .map(|_| ())
        .map_err(|_| format!("Invalid IP address: {s}"))
}
mod resources;
#[cfg(test)]
use resources::network_args;
async fn network_map(ctx: &str) -> Result<Value> {
    let ids = read(ctx, &["network", "ls", "--no-trunc", "--quiet"]).await?;
    let ids = ids
        .lines()
        .filter(|s| engine::valid_name(s))
        .collect::<Vec<_>>();
    let mut map = Vec::new();
    for chunk in ids.chunks(64) {
        let mut cmd = vec![
            "network",
            "inspect",
            "--format",
            r#"{"id":{{json .Id}},"name":{{json .Name}},"members":{{json .Containers}},"subnet":{{json .IPAM.Config}},"internal":{{json .Internal}},"driver":{{json .Driver}}}"#,
        ];
        cmd.extend_from_slice(chunk);
        for mut net in rows(ctx, &cmd).await? {
            let mut members=net["members"].as_object().into_iter().flatten().map(|(id,v)|json!({"id":id,"name":v["Name"],"ip":v["IPv4Address"],"ipv6":v["IPv6Address"]})).collect::<Vec<_>>();
            members.sort_by_key(|v| field(v, "name").to_owned());
            net["members"] = json!(members);
            map.push(net);
        }
    }
    map.sort_by_key(|n| field(n, "name").to_owned());
    Ok(json!(map))
}

pub(crate) async fn unused(ctx: &str) -> Result<Vec<Value>> {
    let ids = read(ctx, &["ps", "-aq", "--no-trunc"]).await?;
    let mut used = HashSet::new();
    for chunk in ids.lines().collect::<Vec<_>>().chunks(100) {
        let mut cmd = vec!["container", "inspect", "--format", "{{.Image}}"];
        cmd.extend_from_slice(chunk);
        used.extend(read(ctx, &cmd).await?.lines().map(str::to_owned));
    }
    let mut images = BTreeMap::new();
    for row in rows(
        ctx,
        &[
            "image",
            "ls",
            "--digests",
            "--no-trunc",
            "--format",
            "{{json .}}",
        ],
    )
    .await?
    {
        let image = engine::image(&row);
        let id = field(&image, "id");
        if used.contains(id) || !id.starts_with("sha256:") {
            continue;
        }
        let item = images.entry(id.to_owned()).or_insert_with(
            || json!({"id":id,"size":image["size"],"names":[],"created":image["created"]}),
        );
        item["names"]
            .as_array_mut()
            .unwrap()
            .push(image["name"].clone());
    }
    let dangling = read(
        ctx,
        &[
            "image",
            "ls",
            "--no-trunc",
            "--quiet",
            "--filter",
            "dangling=true",
        ],
    )
    .await?;
    let dangling = dangling.lines().collect::<HashSet<_>>();
    let ids = images.keys().cloned().collect::<Vec<_>>();
    for chunk in ids.chunks(64) {
        let mut args = vec![
            "image",
            "inspect",
            "--format",
            r#"{"id":{{json .Id}},"created":{{json .Created}},"digests":{{json .RepoDigests}},"labels":{{with index .Config "Labels"}}{"protected":{{json (index . "io.zentauri.protected")}},"automatic":{{json (index . "io.zentauri.cleanup")}}}{{else}}null{{end}}}"#,
        ];
        args.extend(chunk.iter().map(String::as_str));
        for row in rows(ctx, &args).await? {
            let id = field(&row, "id");
            if row["labels"]["protected"] == "true" {
                images.remove(id);
                continue;
            }
            if let Some(item) = images.get_mut(id) {
                item["dangling"] = json!(dangling.contains(id));
                item["automatic"] = json!(row["labels"]["automatic"] == "true");
                item["local"] = json!(row["digests"].as_array().is_none_or(Vec::is_empty));
                item["created"] = json!(
                    field(&row, "created")
                        .parse::<jiff::Timestamp>()
                        .map(|t| t.as_second())
                        .unwrap_or_default()
                );
            }
        }
    }
    images.retain(|_, item| item["dangling"].is_boolean());
    for item in images.values_mut() {
        let names = item["names"].as_array_mut().unwrap();
        names.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
        names.dedup();
    }
    Ok(images.into_values().collect())
}

pub async fn action(ctx: &str, op: &str, a: &Value, root: &std::path::Path) -> Result<Value> {
    match op {
        "local.map" => return network_map(ctx).await,
        "local.scanImage" | "local.scannerStatus" => {
            return scanner::action(ctx, op, a, root).await;
        }
        "local.explore" => return images::explore(ctx, a).await,
        "local.remoteBuild" => return images::remote(ctx, a).await,
        "local.hardware" | "local.gpus" | "local.gpuTest" | "local.gpuStop" => {
            return hardware::action(ctx, op, a).await;
        }
        "local.network" | "local.volume" => {
            return resources::create(ctx, a, op == "local.volume").await;
        }
        "local.connect" | "local.disconnect" => {
            let network = name(a, "network")?;
            if !engine::full_id(network) || !engine::full_id(name(a, "id")?) {
                return Err("Refresh the network and container list.".into());
            }
            let ids = engine::mutable_ids(ctx, &[field(a, "id")]).await?;
            let mut cmd = vec![
                "network",
                if op == "local.connect" {
                    "connect"
                } else {
                    "disconnect"
                },
            ];
            if op == "local.connect" {
                let ip = field(a, "ip");
                if !ip.is_empty() {
                    address(ip)?;
                    cmd.extend([if ip.contains(':') { "--ip6" } else { "--ip" }, ip])
                }
                if !field(a, "alias").is_empty() {
                    cmd.extend(["--alias", name(a, "alias")?])
                }
            }
            cmd.extend([network, &ids[0]]);
            run(Some(ctx), &cmd, None, 90).await?;
        }
        "local.unused" => {
            let pins = crate::clean6::pins(root, ctx)?;
            return Ok(json!(
                unused(ctx)
                    .await?
                    .into_iter()
                    .filter(|v| !pins.contains(field(v, "id")))
                    .collect::<Vec<_>>()
            ));
        }
        "local.cleanup"
        | "local.cleanupStatus"
        | "local.cleanupCache"
        | "local.cleanupSchedule" => return cleanup::action(ctx, op, a, root).await,
        "local.build" | "local.tag" | "local.push" => {
            let reference = engine::image_ref(field(a, "name"))?;
            engine::tag_parts(reference)?;
            policy::check_image(reference)?;
            let (out, err) = match op {
                "local.build" => {
                    let file = field(a, "dockerfile");
                    if file.trim().is_empty() || file.len() > 1024 * 1024 {
                        return Err("Enter a Dockerfile up to 1 MiB.".into());
                    }
                    run(
                        Some(ctx),
                        &["build", "--tag", reference, "-"],
                        Some(file),
                        1200,
                    )
                    .await?
                }
                "local.tag" => {
                    let source = engine::image_ref(field(a, "source"))?;
                    if read(ctx, &["image", "inspect", reference]).await.is_ok()
                        && a["replace"] != true
                    {
                        return Err("The target tag exists. Confirm replacement.".into());
                    }
                    run(Some(ctx), &["image", "tag", source, reference], None, 90).await?
                }
                _ => {
                    if a["confirm"] != reference {
                        return Err("Confirm the exact tag to publish.".into());
                    }
                    run(Some(ctx), &["image", "push", reference], None, 1200).await?
                }
            };
            return Ok(
                json!({"text":format!("{out}{err}").chars().take(64000).collect::<String>()}),
            );
        }
        "local.registry"
        | "local.registryTest"
        | "local.registryTag"
        | "local.registryReview"
        | "local.registryRemove"
        | "local.registryRename" => {
            let host = field(a, "name");
            let repo = field(a, "repo");
            if !engine::valid_registry(host)
                || host.starts_with('-')
                || repo.len() > 256
                || (!repo.is_empty() && !repo.split('/').all(engine::valid_name))
            {
                return Err("Enter a registry host and valid repository path.".into());
            }
            policy::check_image(&format!("{host}/sample:latest"))?;
            if matches!(
                op,
                "local.registryReview" | "local.registryRemove" | "local.registryRename"
            ) {
                return registry::execute(ctx, op, a).await;
            }
            let last = field(a, "last");
            if last.len() > 512
                || !last
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"/_-.".contains(&c))
            {
                return Err("Invalid registry page cursor.".into());
            }
            let source = field(a, "source");
            let target = field(a, "target");
            if op == "local.registryTag" {
                let expected = format!("{host}/{repo}:{target}");
                if repo.is_empty()
                    || source == target
                    || a["confirm"] != expected
                    || [source, target].iter().any(|tag| {
                        tag.contains(':') || engine::tag_parts(&format!("image:{tag}")).is_err()
                    })
                {
                    return Err("Confirm a different, new remote image tag.".into());
                }
            }
            let result=crate::integrations::run("registry", json!({"host":host,"repo":repo,"last":last,"source":source,"target":target,"mode":op})).await?;
            if result["exists"] == true {
                return Err("The remote tag already exists. Choose a new tag.".into());
            }
            if op == "local.registryTag" && result["created"] != true {
                return Err(
                    "The registry did not confirm the remote tag. Refresh before retrying.".into(),
                );
            }
            if result.get("status").is_some() && op != "local.registryTest" {
                return Err(result["status"]
                    .as_str()
                    .unwrap_or("Registry request failed.")
                    .to_owned());
            }
            return Ok(result);
        }
        "local.objects" => {
            let mut result = json!({});
            for kind in ["config", "secret"] {
                result[kind] = json!(rows(ctx, &[kind, "ls", "--format", "{{json .}}"]).await?);
            }
            return Ok(result);
        }
        "local.objectCreate" | "local.objectRemove" => {
            let kind = field(a, "kind");
            if !matches!(kind, "secret" | "config") {
                return Err("Unknown object type.".into());
            }
            let key = name(a, "name")?;
            if op == "local.objectCreate" {
                let text = field(a, "value");
                if text.is_empty() || text.len() > 500_000 {
                    return Err("Provide up to 500 KB of text.".into());
                }
                run(Some(ctx), &[kind, "create", key, "-"], Some(text), 90).await?;
            } else {
                let id = name(a, "id")?;
                let full = read(ctx, &[kind, "inspect", "--format", "{{.ID}}", key]).await?;
                if !full.trim().starts_with(id) || a["confirm"] != key {
                    return Err("Object changed or name not confirmed.".into());
                }
                run(Some(ctx), &[kind, "rm", full.trim()], None, 90).await?;
            }
        }
        _ => return Err("Unknown Docker tool.".into()),
    }
    Ok(json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_network_options() {
        assert!(network_args(&json!({"name":"z","driver":"ipvlan","parent":"parent=ens0","subnet":"10.12.0.0/16"})).is_ok());
        for v in ["--host", "127.0.0.1/86", "10.0.0.0/-1"] {
            assert!(network_args(&json!({"name":"z","driver":"bridge","subnet":v})).is_err())
        }
    }
}
