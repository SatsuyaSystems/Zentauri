//! Fresh Docker inventory and ownership checks for irreversible removals.
use super::{Result, engine};
use serde_json::Value;
use std::collections::BTreeMap;
const CHANGED: &str = "Docker resources changed. Review the removal again.";
const INVENTORY: &str = concat!(
    r#"{"id":{{json .Id}},"mounts":{{json .Mounts}},"networks":{{json .NetworkSettings.Networks}},"#,
    r#""configured":{{json (index .HostConfig "Mounts")}},"#,
    r#""name":{{json .Name}},"state":{{json .State.Status}},"image":{{json .Config.Image}},"#,
    r#""protected":{{with .Config.Labels}}{{json (index . "io.zentauri.protected")}}{{else}}""{{end}},"#,
    r#""service":{{with .Config.Labels}}{{json (index . "com.docker.compose.service")}}{{else}}""{{end}},"#,
    r#""project":{{with .Config.Labels}}{{json (index . "com.docker.compose.project")}}{{else}}""{{end}},"#,
    r#""work":{{with .Config.Labels}}{{json (index . "com.docker.compose.project.working_dir")}}{{else}}""{{end}}}"#,
);

pub(super) async fn inventory(context: &str) -> Result<BTreeMap<String, Value>> {
    let ids = engine::read(context, &["ps", "--all", "--quiet", "--no-trunc"]).await?;
    let ids: Vec<_> = ids.lines().collect();
    if ids.iter().any(|id| !engine::full_id(id)) {
        return Err(CHANGED.into());
    }
    let mut records = BTreeMap::new();
    for chunk in ids.chunks(64) {
        let mut query = vec!["container", "inspect", "--format", INVENTORY];
        query.extend_from_slice(chunk);
        for row in engine::rows(context, &query).await? {
            let id = row["id"].as_str().ok_or(CHANGED)?.to_owned();
            records.insert(id, row);
        }
    }
    if ids.iter().any(|id| !records.contains_key(*id)) {
        return Err(CHANGED.into());
    }
    Ok(records)
}

pub(super) async fn owned_networks(
    context: &str,
    stack: &str,
    records: &BTreeMap<String, Value>,
    attached: &Value,
) -> Result<BTreeMap<String, String>> {
    let mut result = BTreeMap::new();
    if stack.is_empty() {
        return Ok(result);
    }
    let filter = format!("label=com.docker.compose.project={stack}");
    let ids = engine::read(
        context,
        &[
            "network",
            "ls",
            "--no-trunc",
            "--quiet",
            "--filter",
            &filter,
        ],
    )
    .await?;
    for id in ids.lines() {
        if !engine::full_id(id) {
            return Err(CHANGED.into());
        }
        let net = engine::rows(
            context,
            &["network", "inspect", "--format", "{{json .}}", id],
        )
        .await?
        .pop()
        .ok_or(CHANGED)?;
        let name = net["Name"].as_str().ok_or(CHANGED)?;
        if attached[name]["NetworkID"] != id
            || net["Id"] != id
            || net["Labels"]["com.docker.compose.project"] != stack
            || net["Labels"]["com.docker.compose.network"] != "default"
            || name != format!("{stack}_default")
            || net["Driver"] != "bridge"
            || !matches!(
                net["Labels"]["io.zentauri.protected"].as_str(),
                None | Some("" | "false")
            )
        {
            continue;
        }
        if records
            .values()
            .any(|item| item["networks"].get(name).is_some())
        {
            return Err(
                "The stack network is shared. Disconnect the other containers first.".into(),
            );
        }
        result.insert(id.to_owned(), name.to_owned());
    }
    Ok(result)
}
