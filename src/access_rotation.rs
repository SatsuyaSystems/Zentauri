//! Exact environment matches only. Vault and Docker values stay on the controller.
use super::*;
use crate::{Shared, engine, field, portal, workloads};
use sha2::{Digest, Sha256};
const ERR: &str = "Could not verify every container. Refresh the environment and review again.";
const LIVE: &str = "default";
const CHANGED: &str = "The secret or its consumers changed. Review again.";
static ROTATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn matches(v: &Value, value: &str) -> Vec<String> {
    v["Config"]["Env"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|line| {
            let (key, actual) = line.as_str()?.split_once('=')?;
            (value == actual).then(|| key.to_owned())
        })
        .collect()
}
async fn find(dir: &Path, secret: &str) -> Result<Vec<Value>, String> {
    let ids = engine::read(LIVE, &["container", "ls", "-aq", "--no-trunc"])
        .await
        .map_err(|_| ERR)?;
    let mut ids = ids.lines().collect::<Vec<_>>();
    ids.sort_unstable();
    if ids.len() > 512 || !ids.iter().all(|id| engine::full_id(id)) {
        return Err("Review supports up to 512 containers on default.".into());
    }
    let mut rows = vec![];
    for chunk in ids.chunks(8) {
        let mut args = vec!["container", "inspect"];
        args.extend_from_slice(chunk);
        let containers: Vec<Value> =
            serde_json::from_str(&engine::read(LIVE, &args).await.map_err(|_| ERR)?)
                .map_err(|_| ERR)?;
        if containers.len() != chunk.len() {
            return Err(ERR.into());
        }
        for v in containers {
            let keys = matches(&v, secret);
            if keys.is_empty() {
                continue;
            }
            let id = field(&v, "Id");
            let name = field(&v, "Name").trim_start_matches('/');
            let stack = field(&v["Config"]["Labels"], "com.docker.compose.project");
            let model = workloads::action(LIVE, "workload.inspect", &json!({"id":id}), dir)
                .await
                .unwrap_or_default();
            let running = model["running"] == true;
            let good_keys = keys.iter().all(|k| {
                !k.is_empty()
                    && !k.starts_with('-')
                    && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    && model["envKeys"].as_array().is_some_and(|values| {
                        values.iter().filter(|v| *v == k.as_str()).count() == 1
                    })
            });
            let tagged = field(&v["Config"], "Image");
            let eligible = running
                && stack.is_empty()
                && v["HostConfig"]["Privileged"] == false
                && good_keys
                && !tagged.starts_with('-')
                && engine::read(LIVE, &["image", "inspect", "--format", "{{.Id}}", tagged])
                    .await
                    .is_ok_and(|image| image.trim() == field(&v, "Image"));
            rows.push(json!({"name":name,"id":id,"stack":stack,"keys":keys,"eligible":eligible,"proof":model["proof"],"health":v["State"]["Health"].is_object()}));
        }
    }
    Ok(rows)
}

pub(crate) async fn run(
    app: &Shared,
    session: String,
    args: &Value,
    ip: &str,
) -> Result<Value, String> {
    let _guard = ROTATE
        .try_lock()
        .map_err(|_| "Another review or rotation is running.")?;
    let label = field(args, "label").to_owned();
    let read = json!({"method":"device.secretRead","password":args["password"],"label":label});
    let (key, client) = (session.clone(), ip.to_owned());
    let (value, _) = app
        .access(move |a| a.devices(read, &key, &client, "", ""))
        .await?;
    let old = field(&value, "value").to_owned();
    let rows = find(app.root(), &old).await?;
    let proof = format!("{:x}", Sha256::digest(json!([label, rows]).to_string()));
    if args["method"] == "references" {
        return Ok(json!({"rows":rows,"proof":proof}));
    }
    if args["proof"] != proof || args["confirm"] != label {
        return Err(CHANGED.into());
    }
    let new = field(args, "newValue");
    if new.len() > 4096
        || new.trim() != new
        || new.is_empty()
        || new.chars().any(char::is_control)
        || new == old
    {
        return Err(
            "Choose a different single-line secret up to 4 KiB without surrounding whitespace."
                .into(),
        );
    }
    let ids = args["ids"]
        .as_array()
        .filter(|l| !l.is_empty() && l.len() <= 8)
        .ok_or("Select one to eight running standalone services.")?;
    let selected = rows
        .iter()
        .filter(|r| r["eligible"] == true && ids.contains(&r["id"]))
        .collect::<Vec<_>>();
    if selected.len() != ids.len() {
        return Err(CHANGED.into());
    }
    let mut changed = vec![];
    let encrypted = portal::seal(new)?;
    let result=async{
        for row in selected{
            let vars=row["keys"].as_array().ok_or(ERR)?.iter().filter_map(Value::as_str).map(|k|format!("{k}={new}")).collect::<Vec<_>>().join("\n");
            let patch=json!({"id":row["id"],"name":row["name"],"confirm":row["name"],"proof":row["proof"],"spec":{"env":vars},"pull":false});
            let edited=workloads::action(LIVE,"workload.edit",&patch,app.root()).await.map_err(|_|ERR)?;
            changed.push(edited["changed"][0]["id"].clone());
        }
        app.access(move|a|{
            if !a.user(&session).is_some_and(|u|u["admin"]==true){return Err(CHANGED.into())}
            let file="secrets.json";
            let mut store:BTreeMap<String,String>=read_json(&a.dir,file)?.ok_or(CHANGED)?;
            if portal::unseal(store.get(&label).ok_or(CHANGED)?)?!=old{return Err(CHANGED.into())}
            store.insert(label,encrypted);
            save_json(&a.dir,file,&store)
        }).await
    }.await;
    if result.is_err() {
        if !changed.is_empty() {
            changed.reverse();
            if workloads::action(
                LIVE,
                "workload.rollback",
                &json!({"ids":changed,"confirm":"ROLLBACK"}),
                app.root(),
            )
            .await
            .is_err()
            {
                return Err("Rotation failed. Vault unchanged. Rollback incomplete. Check container history immediately.".into());
            }
        }
        return Err("Rotation failed. Vault unchanged. Check startup, health and container history before retrying.".into());
    }
    Ok(json!({"updated":changed.len()}))
}
#[cfg(test)]
mod tests {
    #[test]
    fn exact_environment_only() {
        let data = serde_json::json!({"Config":{"Env":["TARGET=value==","SKIP=url://value==","SKIP2=value"]}});
        assert_eq!(super::matches(&data, "value=="), vec!["TARGET"]);
    }
}
