//! Opt-in guarded updates for existing editor stacks. Never roll back application data.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

const UNSUPPORTED: &str = "Safe update requires the same services, one healthy or running container per service and a saved local editor revision. Resolve pending edits or switch off safe update.";
const CHECK: &str = "Cannot verify services for safe update.";
const WAIT: [&str; 3] = ["--wait", "--wait-timeout", "120"];

async fn services(p: &Project, root: &Path, r: &Revision) -> Result<BTreeSet<String>> {
    let mut cmd = p.compose(root, r)?;
    let raw = execute(
        cmd.args(["config", "--services"]),
        Duration::from_secs(30),
        65536,
        CHECK,
    )
    .await?;
    Ok(std::str::from_utf8(&raw)
        .map_err(|_| CHECK)?
        .lines()
        .map(str::to_owned)
        .collect())
}

pub(super) struct Restore {
    _dir: tempfile::TempDir,
    cmd: Prepared,
    images: BTreeMap<String, String>,
}

async fn inspect(ctx: &str, m: &review::Member) -> Result<Value> {
    let info = crate::engine::read(
        ctx,
        &[
            "container",
            "inspect",
            "--format",
            r#"{"image":{{json .Image}},"mounts":{{json .Mounts}}}"#,
            &m.id,
        ],
    )
    .await
    .map_err(|_| CHECK)?;
    serde_json::from_str(&info).map_err(|_| CHECK.into())
}

pub(super) async fn prepare(
    store: &Deploy,
    p: &Project,
    next: &Revision,
    live: &[review::Member],
    cmd: &mut Prepared,
) -> Result<Option<Restore>> {
    if !next.settings.safe_update {
        return Ok(None);
    }
    if p.context != "default"
        || next.settings.source != "editor"
        || store.approvals.is_some()
        || store.policy.active()
    {
        return Err("Safe update needs an unrestricted local editor stack.".into());
    }
    cmd.args(WAIT);
    let Some(previous) = p.history.first() else {
        return Ok(None);
    };
    if previous.settings.source != "editor"
        || p.pending.is_some()
        || live.is_empty()
        || live.len() > 32
        || live.iter().any(|m| {
            m.protected()
                || m.job()
                || m.state != "running"
                || !matches!(m.health.as_str(), "" | "healthy" | "none")
        })
    {
        return Err(UNSUPPORTED.into());
    }
    let names = live
        .iter()
        .map(|m| m.service.clone())
        .collect::<BTreeSet<_>>();
    if names.len() != live.len()
        || services(p, &store.root, next).await? != names
        || services(p, &store.root, previous).await? != names
    {
        return Err(UNSUPPORTED.into());
    }
    super::verify_storage(&p.context, &mut p.compose(&store.root, previous)?).await?;
    p.check_binds(&store.root, previous).await?;
    let mut rollback = p.compose(&store.root, previous)?;
    let mut images = BTreeMap::new();
    let mut patch = json!({"services":{}});
    let mut volumes = BTreeSet::new();
    for m in live {
        let v = inspect(&p.context, m).await?;
        let image = v["image"]
            .as_str()
            .filter(|s| {
                s.strip_prefix("sha256:")
                    .is_some_and(crate::engine::full_id)
            })
            .ok_or(CHECK)?;
        images.insert(m.service.clone(), image.to_owned());
        patch["services"][&m.service] = json!({"image":image,"pull_policy":"never"});
        for mount in v["mounts"].as_array().into_iter().flatten() {
            if mount["Type"] == "volume" && mount["RW"] == true {
                volumes.insert(mount["Name"].as_str().ok_or(CHECK)?.to_owned());
            }
        }
    }
    let dir = tempfile::Builder::new()
        .prefix("zt-restore-")
        .tempdir()
        .map_err(|_| STORAGE)?;
    let file = dir.path().join("restore.json");
    write_private(&file, &serde_json::to_vec(&patch).map_err(|_| STORAGE)?)?;
    rollback.arg("--file").arg(file);
    validate_compose(&mut rollback, &store.policy).await?;
    let mut rollback = p.compose(&store.root, previous)?;
    rollback
        .arg("--file")
        .arg(dir.path().join("restore.json"))
        .args(["up", "--detach", "--no-build", "--pull", "never"])
        .args(WAIT);
    for name in volumes {
        crate::progress::phase("Backing up writable Docker volumes");
        crate::storage::action(
            &p.context,
            "storage.backup",
            &json!({"name":name}),
            store.root.parent().ok_or(STORAGE)?,
        )
        .await
        .map_err(|_| "Volume backup failed. No services have been replaced.")?;
    }
    if review::members(p, true).await? != live {
        return Err(CHECK.into());
    }
    Ok(Some(Restore {
        _dir: dir,
        cmd: rollback,
        images,
    }))
}

impl Restore {
    pub(super) async fn restore(&mut self, p: &Project) -> Result<()> {
        crate::progress::phase("Restoring previous stack images");
        if review::members(p, true)
            .await?
            .iter()
            .any(|m| m.protected() || m.job() || !self.images.contains_key(&m.service))
        {
            return Err(CHECK.into());
        }
        run(&mut self.cmd, 240, CHECK).await?;
        let members = review::members(p, true).await?;
        let mut active = BTreeMap::new();
        for m in members {
            let info = inspect(&p.context, &m).await?;
            active.insert(m.service, info["image"].as_str().ok_or(CHECK)?.to_owned());
        }
        if active != self.images {
            return Err(CHECK.into());
        }
        Ok(())
    }
}
