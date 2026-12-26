//! A delegated stack operator can change an intentionally small subset of
//! an existing editor project. No raw YAML, file names or image input.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

const DENIED: &str = "A delegated change requires a healthy managed editor definition and all its existing, unprotected service containers.";
const LIMIT: &str =
    "Choose a service and set CPU (0.01–64), memory (16m–64g) or a standard restart policy.";
const MARKER: &str = "# Zentauri service settings\n";

pub(super) fn check_ids(live: &[review::Member], ids: &Value) -> Result<()> {
    let ids = ids
        .as_array()
        .filter(|v| !v.is_empty() && v.len() == live.len())
        .ok_or(DENIED)?;
    let mut keys = ids
        .iter()
        .map(|id| id.as_str().ok_or(DENIED))
        .collect::<std::result::Result<BTreeSet<_>, _>>()?;
    for member in live {
        if member.job() || member.protected() || !keys.remove(member.id.as_str()) {
            return Err(DENIED.into());
        }
    }
    Ok(())
}
fn settings(fields: &Value, live: &[review::Member]) -> Result<(String, Value)> {
    let service = fields["service"]
        .as_str()
        .filter(|s| crate::engine::valid_name(s) && live.iter().any(|m| m.service == *s))
        .ok_or(LIMIT)?;
    let mut output = json!({});
    for (field, val) in fields.as_object().ok_or(LIMIT)? {
        let text = val.as_str().ok_or(LIMIT)?;
        match field.as_str() {
            "service" => (),
            "cpus"
                if text.bytes().all(|c| c.is_ascii_digit() || c == b'.')
                    && text.len() <= 12
                    && text.parse::<f64>().is_ok_and(|n| (0.01..=64.).contains(&n)) =>
            {
                output["cpus"] = json!(text.parse::<f64>().map_err(|_| LIMIT)?)
            }
            "memory" if text.len() <= 6 && text.ends_with(['m', 'M', 'g', 'G']) => {
                let number = &text[..text.len() - 1];
                let mult = if text.ends_with(['m', 'M']) { 1 } else { 1024 };
                if !number.bytes().all(|c| c.is_ascii_digit())
                    || !number
                        .parse::<u32>()
                        .is_ok_and(|n| (16..=65536).contains(&(n * mult)))
                {
                    return Err(LIMIT.into());
                }
                output["mem_limit"] = json!(text.to_ascii_lowercase())
            }
            "restart" if matches!(text, "no" | "always" | "unless-stopped" | "on-failure") => {
                output["restart"] = val.clone()
            }
            _ => return Err(LIMIT.into()),
        }
    }
    if output == json!({}) {
        return Err(LIMIT.into());
    }
    Ok((service.to_owned(), output))
}
fn merge(args: &mut Value, service: String, values: Value) -> Result<()> {
    let layers = args["overrides"].as_array_mut().ok_or(DENIED)?;
    let mut generated = if let Some(prev) = layers
        .last()
        .and_then(Value::as_str)
        .and_then(|s| s.strip_prefix(MARKER))
    {
        let config = serde_json::from_str::<Value>(prev).map_err(|_| DENIED)?;
        layers.pop();
        config
    } else {
        json!({"services":{}})
    };
    let services = generated["services"].as_object_mut().ok_or(DENIED)?;
    let row = services
        .entry(service)
        .or_insert(json!({}))
        .as_object_mut()
        .ok_or(DENIED)?;
    row.extend(values.as_object().ok_or(DENIED)?.clone());
    layers.push(json!(format!("{MARKER}{generated}")));
    Ok(())
}
pub(super) async fn validate(
    p: &Project,
    root: &Path,
    r: &Revision,
    live: &[review::Member],
    ids: &Value,
) -> Result<()> {
    check_ids(live, ids)?;
    let mut cmd = p.compose(root, r)?;
    let bytes = execute(
        cmd.args(["config", "--format", "json"]),
        Duration::from_secs(30),
        8 * 1024 * 1024,
        DENIED,
    )
    .await?;
    let model: Value = serde_json::from_slice(&bytes).map_err(|_| DENIED)?;
    Policy::new(true, false, "")?.check(&model)?;
    let mut count = BTreeMap::new();
    for row in live {
        *count.entry(&row.service).or_insert(0_u64) += 1;
    }
    for (name, spec) in model["services"].as_object().ok_or(DENIED)? {
        let desired = spec["scale"]
            .as_u64()
            .or_else(|| spec["deploy"]["replicas"].as_u64())
            .unwrap_or(1);
        if count.remove(name) != Some(desired) || !spec["container_name"].is_null() {
            return Err(DENIED.into());
        }
    }
    if !count.is_empty() {
        return Err(DENIED.into());
    }
    for key in ["networks", "volumes"] {
        if let Some(items) = model[key].as_object() {
            for (name, resource) in items {
                if resource["name"] != format!("{}_{}", p.name, name) {
                    return Err(DENIED.into());
                }
            }
        }
    }
    Ok(())
}
impl Deploy {
    pub async fn delegated_sync(
        &mut self,
        context: &str,
        name: &str,
        ids: &Value,
        overrides: &Value,
    ) -> Result<Value> {
        let mut p = self
            .projects
            .iter()
            .find(|p| p.context == context && p.name == name)
            .cloned()
            .ok_or(DENIED)?;
        let r = p.latest().clone();
        if self.approvals.is_some()
            || p.imported.is_some()
            || p.pending.is_some()
            || r.settings.source != "editor"
        {
            return Err(DENIED.into());
        }
        r.settings.check_policy()?;
        let live = review::members(&p, true).await?;
        check_ids(&live, ids)?;
        let mut args = json!(r.settings);
        let target = if overrides.is_null() || overrides == &json!({}) {
            Target::Existing(r)
        } else {
            let (service, values) = settings(overrides, &live)?;
            r.contents(&self.root, &mut args)?;
            merge(&mut args, service, values)?;
            p.token_hash.clear();
            Target::Fresh(Source::parse(&args)?, &args)
        };
        self.apply(p, target, Trigger::Delegated(ids), true, None)
            .await?;
        Ok(json!({}))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn delegated_inputs_only_allow_known_service_limits() {
        let live = vec![review::Member {
            service: "web".into(),
            id: "a".repeat(64),
            ..Default::default()
        }];
        let ids = json!(["a".repeat(64)]);
        check_ids(&live, &ids).unwrap();
        assert!(check_ids(&live, &json!(["b".repeat(64)])).is_err());
        let mut draft = json!({"overrides":["manual YAML"]});
        for fields in [
            json!({"service":"web","memory":"32m"}),
            json!({"service":"web","cpus":"1.0","restart":"always"}),
        ] {
            let (s, v) = settings(&fields, &live).unwrap();
            merge(&mut draft, s, v).unwrap();
        }
        assert_eq!(draft["overrides"].as_array().unwrap().len(), 2);
        assert!(draft["overrides"][1].as_str().unwrap().contains("32m"));
        for bad in [
            json!({"service":"db","cpus":"1"}),
            json!({"service":"web","image":"other"}),
            json!({"service":"web","memory":"0m"}),
            json!({"service":"web","cpus":"NaN"}),
            json!({"service":"web","restart":"always\nx"}),
        ] {
            assert!(settings(&bad, &live).is_err());
        }
    }
}
