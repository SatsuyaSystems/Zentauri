//! One-use, short-lived approvals for a single OCI tag and manifest revision.
//! The preview never contains a credential or the manifest body.
use super::*;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use uuid::Uuid;

const TTL: u64 = 120;
const STALE: &str = "The tag preview expired or changed. Preview the operation again.";
static PENDING: Mutex<Vec<Preview>> = Mutex::new(Vec::new());

#[derive(PartialEq, Debug)]
struct Change {
    context: String,
    host: String,
    repo: String,
    source: String,
    target: String,
    action: String,
}

struct Preview {
    proof: String,
    change: Change,
    digest: String,
    issued: Instant,
}

fn tag(value: &str) -> bool {
    !value.contains(':')
        && !engine::full_id(value)
        && engine::tag_parts(&format!("image:{value}")).is_ok()
}

impl Change {
    fn parse(ctx: &str, op: &str, args: &Value) -> Result<Self> {
        let host = field(args, "name");
        let repo = field(args, "repo");
        let source = field(args, "source");
        let target = field(args, "target");
        let action = field(args, "action");
        if !engine::valid_name(ctx)
            || !engine::valid_registry(host)
            || repo.is_empty()
            || repo.len() > 256
            || !repo.split('/').all(engine::valid_name)
            || !tag(source)
            || !matches!(
                (op, action),
                ("local.registryReview", "remove" | "rename")
                    | ("local.registryRemove", "remove")
                    | ("local.registryRename", "rename")
            )
            || (action == "remove" && !target.is_empty())
            || (action == "rename" && (!tag(target) || source == target))
        {
            return Err(
                "Choose a single repository and a valid tag. Digests cannot be removed.".into(),
            );
        }
        if op != "local.registryReview" && args["confirm"] != format!("{host}/{repo}:{source}") {
            return Err("Confirm the complete original remote tag.".into());
        }
        Ok(Self {
            context: ctx.into(),
            host: host.into(),
            repo: repo.into(),
            source: source.into(),
            target: target.into(),
            action: action.into(),
        })
    }
    fn issue(self, digest: &str) -> Result<Value> {
        if !digest.strip_prefix("sha256:").is_some_and(engine::full_id) {
            return Err("The registry did not provide a verified image digest.".into());
        }
        let mut pending = PENDING.lock().map_err(|_| STALE)?;
        pending.retain(|p| p.issued.elapsed() < Duration::from_secs(TTL));
        if pending.len() >= 128 {
            return Err("Too many active tag previews. Retry in two minutes.".into());
        }
        let proof = Uuid::new_v4().to_string();
        pending.push(Preview {
            change: self,
            digest: digest.into(),
            issued: Instant::now(),
            proof: proof.clone(),
        });
        Ok(
            json!({"proof":proof,"digest":digest,"expires":jiff::Timestamp::now().as_second()+TTL as i64}),
        )
    }
    fn consume(&self, proof: &str) -> Result<String> {
        let mut pending = PENDING.lock().map_err(|_| STALE)?;
        let idx = pending.iter().position(|p| p.proof == proof).ok_or(STALE)?;
        let preview = pending.swap_remove(idx);
        if preview.issued.elapsed() >= Duration::from_secs(TTL) || preview.change != *self {
            return Err(STALE.into());
        }
        Ok(preview.digest)
    }
}

pub(super) async fn execute(ctx: &str, op: &str, a: &Value) -> Result<Value> {
    let change = Change::parse(ctx, op, a)?;
    let preview = op == "local.registryReview";
    let digest = if preview {
        String::new()
    } else {
        change.consume(field(a, "proof"))?
    };
    let request = json!({"host":change.host,"repo":change.repo,"source":change.source,"target":change.target,
        "mode":op,"action":change.action,"digest":digest});
    let response = crate::integrations::run("registry", request)
        .await
        .map_err(|_| {
            if preview {
                "Could not verify tag deletion support. Check registry access and TLS."
            } else {
                "The registry operation was interrupted. Check both tags before retrying."
            }
        })?;
    if let Some(message) = response["status"].as_str() {
        return Err(message.into());
    }
    if preview {
        return change.issue(field(&response, "digest"));
    }
    if response["removed"] != true || response["digest"] != digest {
        return Err("Registry change unconfirmed. Refresh the tag list before retrying.".into());
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn previews_are_pinned_to_operation_and_cannot_be_reused() {
        let mut args = json!({"name":"localhost:5000","repo":"team/name","source":"sample","target":"new","action":"rename"});
        let preview = || Change::parse("default", "local.registryReview", &args).unwrap();
        let digest = format!("sha256:{}", "1".repeat(64));
        let p = preview().issue(&digest).unwrap();
        assert_eq!(preview().consume(field(&p, "proof")).unwrap(), digest);
        assert!(preview().consume(field(&p, "proof")).is_err());
        let p = preview().issue(&digest).unwrap();
        assert!(
            Change::parse("other", "local.registryReview", &args)
                .unwrap()
                .consume(field(&p, "proof"))
                .is_err()
        );
        let p = preview().issue(&digest).unwrap();
        args["confirm"] = json!("localhost:5000/team/name:sample");
        args["target"] = json!("different");
        assert!(
            Change::parse("default", "local.registryRename", &args)
                .unwrap()
                .consume(field(&p, "proof"))
                .is_err()
        );
        assert!(Change::parse("default", "local.registryRemove", &args).is_err());
        args["source"] = json!(digest);
        assert!(Change::parse("default", "local.registryReview", &args).is_err());
    }
}
