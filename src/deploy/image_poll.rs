//! Image-only automation for a local, explicitly opted-in editor deployment.
//! Never wake stopped workloads, retry partially failed projects, or repair
//! unrelated Compose drift during a scheduled image refresh.
use super::*;
use std::collections::BTreeSet;

const REFUSED: &str = "Image polling requires 1–24 tagged services, no builds or providers, and a running, unchanged project without one-offs. Review the project before retrying.";
const UNAVAILABLE: &str = "Cannot verify every image digest. Check local tags, Buildx and registry access, or disable scheduled image checks.";

fn tags(model: &Value) -> Result<BTreeSet<String>> {
    let specs = model["services"]
        .as_object()
        .filter(|s| !s.is_empty() && s.len() <= 24)
        .ok_or(REFUSED)?;
    let mut output = BTreeSet::new();
    for spec in specs.values() {
        if !spec["build"].is_null() || !spec["provider"].is_null() {
            return Err(REFUSED.into());
        }
        let image = spec["image"].as_str().ok_or(REFUSED)?;
        if image.contains('@') {
            continue;
        }
        let tag = if image
            .rsplit('/')
            .next()
            .is_some_and(|last| last.contains(':'))
        {
            image.to_string()
        } else {
            format!("{image}:latest")
        };
        crate::engine::tag_parts(&tag).map_err(|_| REFUSED)?;
        crate::policy::image_registry(&tag).map_err(|_| REFUSED)?;
        output.insert(tag);
    }
    if output.is_empty() {
        return Err(REFUSED.into());
    }
    Ok(output)
}

async fn changed(root: &std::path::Path, context: &str, tags: BTreeSet<String>) -> Result<bool> {
    let mut any = false;
    for tag in tags {
        let result = crate::engine::check_image(context, &tag)
            .await
            .map_err(|_| UNAVAILABLE)?;
        if context == "default" && result["update"] == true {
            crate::infra6::gate(root, &tag, result["remote"].as_str().unwrap_or_default())?;
        }
        any |= result["update"].as_bool().ok_or(UNAVAILABLE)?;
    }
    Ok(any)
}

impl Project {
    pub(super) async fn poll_tags(&self, root: &Path, r: &Revision) -> Result<BTreeSet<String>> {
        if self.context != "default" {
            return Err("Scheduled editor updates require the local default context.".into());
        }
        let mut cmd = self.compose(root, r)?;
        let bytes = execute(
            cmd.args(["config", "--format", "json"]),
            Duration::from_secs(30),
            8 * 1024 * 1024,
            REFUSED,
        )
        .await?;
        tags(&serde_json::from_slice(&bytes).map_err(|_| REFUSED)?)
    }
}
impl Deploy {
    pub(super) async fn editor_poll(&mut self, mut p: Project) -> Result<bool> {
        let r = p.latest().clone();
        r.settings.check_policy()?;
        if p.pending.is_some() || p.imported.is_some() || !r.settings.image_updates {
            return Err(REFUSED.into());
        }
        let members = review::members(&p, true).await?;
        if members.is_empty()
            || members
                .iter()
                .any(|m| m.job() || m.state != "running" || m.health == "unhealthy")
        {
            return Err(REFUSED.into());
        }
        let ids = json!(members.iter().map(|m| &m.id).collect::<Vec<_>>());
        external::verify(&self.root, &p, &r, &ids, &self.policy).await?;
        let refs = p.poll_tags(&self.root, &r).await?;
        let root = self.root.parent().ok_or(STORAGE)?;
        if p.context == "default" && r.settings.force && crate::infra6::release_active(root)? {
            return Err("Update lab requires registry checks. Disable forced polls.".into());
        }
        if !r.settings.force {
            let config = crate::access::registry_config(
                self.root.parent().ok_or(STORAGE)?,
                &r.settings.registry_account,
            )?;
            let scan = changed(root, &p.context, refs);
            let fresh = async {
                if let Some(config) = config {
                    crate::access::accounts::CONFIG.scope(config, scan).await
                } else {
                    scan.await
                }
            };
            if !timeout(Duration::from_secs(120), fresh)
                .await
                .map_err(|_| UNAVAILABLE)??
            {
                p.checked = Timestamp::now().as_second();
                p.message.clear();
                self.save(&p)?;
                return Ok(false);
            }
        }
        self.apply(
            p,
            Target::Existing(r),
            Trigger::ImagePoll(&members),
            true,
            None,
        )
        .await?;
        Ok(true)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[tokio::test]
    async fn scheduled_apply_requires_running_unchanged_services_and_rechecks_after_validation() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let mut store = Deploy::open(&root).unwrap();
        let folder = "c".repeat(32);
        let dir = store.root.join(&folder);
        fs::create_dir(&dir).unwrap();
        let args = json!({"source":"editor","yaml":"services: {}","imageUpdates":true,"force":true,"interval":60});
        let revision = Revision::stage(&dir, folder, Source::parse(&args).unwrap(), &args)
            .await
            .unwrap();
        let project = Project {
            context: "default".into(),
            name: "sample".into(),
            history: vec![revision],
            ..Project::default()
        };
        let cli = root.join("fixture");
        let id = "b".repeat(64);
        let hash = "a".repeat(64);
        let row = json!({"id":id,"name":"sample-web-1","image":"nginx:stable","project":"sample","service":"web","state":"running","protected":"","oneoff":"False","hash":hash});
        let model = json!({"name":"sample","services":{"web":{"image":"nginx:stable"}}});
        let inspect =
            json!({"id":id,"paths":[],"health":"healthy","started":"2026-03-12T10:00:00Z"});
        fs::write(&cli,format!(r#"#!/bin/sh
cd "$(dirname "$0")" || exit 1
case "$*" in
  "--context default ps --all "*) cat state ;;
  "--context default container inspect "*) echo '{inspect}' ;;
  "--context default compose --project-name sample --file "*/compose.yaml" config --format json") echo '{model}' ;;
  "--context default compose --project-name sample --file "*/compose.yaml" config --quiet") cp after state ;;
  "--context default compose --project-name sample --file "*/compose.yaml" config --hash *") echo 'web {hash}' ;;
  "--context default container ls --all "*) cat inventory ;;
  "--context default compose --project-name sample --file "*/compose.yaml" up --detach --pull always") echo applied >> changes ;;
  *) exit 1 ;;
esac
"#)).unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        TEST_CLI
            .scope(cli.to_str().unwrap().to_owned().leak(), async {
                let mut stopped = row.clone();
                stopped["state"] = json!("exited");
                let mut drifted = row.clone();
                drifted["hash"] = json!("d".repeat(64));
                for (before, after) in [
                    (&stopped, &row),
                    (&drifted, &row),
                    (&row, &stopped),
                    (&row, &row),
                ] {
                    fs::write(root.join("state"), before.to_string()).unwrap();
                    fs::write(root.join("after"), after.to_string()).unwrap();
                    let mut inventory = before.clone();
                    inventory.as_object_mut().unwrap().remove("name");
                    fs::write(root.join("inventory"), inventory.to_string()).unwrap();
                    store.save(&project).unwrap();
                    let attempts = store.poll().await;
                    assert_eq!(attempts.len(), 1);
                    let expected = before == &row && after == &row;
                    assert_eq!(attempts[0].2.is_ok(), expected, "{attempts:?}");
                    assert_eq!(root.join("changes").exists(), expected);
                    assert!(store.poll().await.is_empty());
                }
                assert_eq!(
                    fs::read_to_string(root.join("changes")).unwrap(),
                    "applied\n"
                );
            })
            .await;
    }

    #[test]
    fn only_mutable_image_refs_are_checked() {
        let model = json!({"services":{"a":{"image":"app"},"b":{"image":"app:latest"},"c":{"image":"r.example.org:8000/image:1"},"d":{"image":"pinned@sha256:abc"}}});
        assert_eq!(
            tags(&model).unwrap().into_iter().collect::<Vec<_>>(),
            ["app:latest", "r.example.org:8000/image:1"]
        );
        for entry in [
            json!({"build":"."}),
            json!({"image":"x:tag","provider":{}}),
            json!({"image":"--option"}),
        ] {
            assert!(tags(&json!({"services":{"x":entry}})).is_err());
        }
    }
    #[test]
    fn scheduled_editor_changes_require_explicit_consent() {
        let mut value = json!({"source":"editor","yaml":"services: {}","interval":5});
        assert_eq!(Source::parse(&value).unwrap().interval, 0);
        value["imageUpdates"] = json!(true);
        assert_eq!(Source::parse(&value).unwrap().interval, 5);
        for bad in [
            json!({"interval":0}),
            json!({"interval":10081}),
            json!({"pull":"never"}),
            json!({"window":"whatever"}),
        ] {
            let mut candidate = value.clone();
            for (k, v) in bad.as_object().unwrap() {
                candidate[k] = v.clone();
            }
            assert!(Source::parse(&candidate).is_err());
        }
    }
}
