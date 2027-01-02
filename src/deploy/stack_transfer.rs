//! A transfer prepares two private editor revisions. Only the new service is
//! created. The original ID remains recoverable until both revisions commit.
use super::*;
use crate::{
    engine,
    workloads::stack_transfer::{self as workload, Transfer},
};
use review::Member;

const MANAGED: &str = "Select a successfully deployed Zentauri editor stack. Imported, Git, pending and automatically updated projects cannot be transferred.";
const STALE: &str = "The selected container, stack or files changed. Review the transfer again.";
const CONFIG: &str = "Compose could not validate the transfer. Check the stack configuration, overrides and variables.";
const DEPENDENT: &str = "This service has dependencies, multiple replicas or shared namespaces. Move these together in the stack editor.";
const UNSAFE: &str = "The transfer would change another service or requires unsupported Compose features. Review the files in the stack editor.";
const FAILED: &str = "Docker could not create the replacement. Check the local image, ports, networks and volume access.";
const RECOVER: &str = "Transfer interrupted. Inspect both projects and container IDs before restarting or removing anything.";
const GENERATED: &str = "x-zentauri-transfers";

// Only edit conventional block mappings and JSON documents. As a second
// independent check, compare every unaffected service after Compose resolves
// all input files. Keep the original .env and relative references unchanged.
fn remove_service(input: &str, key: &str) -> Result<Option<String>> {
    if let Ok(mut model) = serde_json::from_str::<Value>(input) {
        if let Some(services) = model.get_mut("services").and_then(Value::as_object_mut) {
            if services.remove(key).is_none() {
                return Ok(Some(input.to_owned()));
            }
            let empty = services.is_empty();
            if model[GENERATED] == true {
                if let Some(volumes) = model.get_mut("volumes").and_then(Value::as_object_mut) {
                    // Alias keys end with a digest. A service such as "api"
                    // must not remove "api_test" volumes sharing its prefix.
                    volumes.retain(|name, _| {
                        !name
                            .rsplit_once('_')
                            .is_some_and(|(prefix, _)| prefix == format!("zt_{key}"))
                    });
                }
                if empty
                    && model.as_object().is_some_and(|fields| {
                        fields
                            .keys()
                            .all(|k| matches!(k.as_str(), GENERATED | "services" | "volumes"))
                    })
                    && model["volumes"].as_object().is_none_or(|m| m.is_empty())
                {
                    return Ok(None);
                }
            }
            return serde_json::to_string_pretty(&model)
                .map(Some)
                .map_err(|_| CONFIG.into());
        }
        return Ok(Some(input.to_owned()));
    }
    let lines: Vec<_> = input.split_inclusive('\n').collect();
    let mut section = None;
    let mut indent = None;
    let mut begin = None;
    let mut end = lines.len();
    let mut entries = 0;
    for (i, line) in lines.iter().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let width = line.len() - trimmed.len();
        if width == 0 {
            if section.is_some() {
                end = i;
                break;
            }
            if trimmed.split('#').next().unwrap_or("").trim() == "services:" {
                section = Some(i);
            }
            continue;
        }
        if section.is_none() {
            continue;
        }
        if width == *indent.get_or_insert(width) {
            entries += 1;
            if begin.is_some() {
                end = i;
                break;
            }
            let service = trimmed
                .split_once(':')
                .ok_or(UNSAFE)?
                .0
                .trim()
                .trim_matches(['\'', '"']);
            if service == key {
                begin = Some(i);
            }
        }
    }
    let (Some(section), Some(begin)) = (section, begin) else {
        return Ok(Some(input.to_owned()));
    };
    let mut output = String::new();
    for (i, line) in lines.iter().enumerate() {
        if i == section && entries == 1 {
            output.push_str("services: {}\n");
        } else if !(begin..end).contains(&i) {
            output.push_str(line);
        }
    }
    Ok(Some(output))
}

fn remove(args: &mut Value, key: &str) -> Result<()> {
    args["yaml"] = json!(
        remove_service(args["yaml"].as_str().ok_or(CONFIG)?, key)?
            .unwrap_or_else(|| "services: {}\n".into())
    );
    let mut next = vec![];
    for file in args["overrides"].as_array().ok_or(CONFIG)? {
        if let Some(contents) = remove_service(file.as_str().ok_or(CONFIG)?, key)? {
            next.push(contents);
        }
    }
    args["overrides"] = json!(next);
    Ok(())
}

fn append(args: &mut Value, definition: &Value) -> Result<()> {
    let files = args["overrides"].as_array_mut().ok_or(CONFIG)?;
    let mut model = json!({(GENERATED):true});
    if let Some(last) = files.last().and_then(Value::as_str)
        && let Ok(previous) = serde_json::from_str::<Value>(last)
        && previous[GENERATED] == true
    {
        model = previous;
        files.pop();
    }
    for kind in ["services", "volumes"] {
        for (name, item) in definition[kind].as_object().into_iter().flatten() {
            if !model[kind].is_null() && !model[kind].is_object() || !model[kind][name].is_null() {
                return Err(
                    "The destination already uses the generated service or volume name.".into(),
                );
            }
            model[kind][name] = item.clone();
        }
    }
    files.push(json!(
        serde_json::to_string_pretty(&model).map_err(|_| CONFIG)?
    ));
    Ok(())
}

fn independent(model: &Value, key: &str) -> Result<()> {
    let current = &model["services"][key];
    if !current.is_object()
        || current["scale"].as_u64().unwrap_or(1) != 1
        || current["deploy"]["replicas"].as_u64().unwrap_or(1) != 1
        || [
            "depends_on",
            "links",
            "volumes_from",
            "configs",
            "secrets",
            "extends",
            "provider",
            "build",
            "profiles",
            "post_start",
            "pre_stop",
        ]
        .iter()
        .any(|k| !current[*k].is_null())
    {
        return Err(DEPENDENT.into());
    }
    let reference = format!("service:{key}");
    for service in model["services"].as_object().ok_or(CONFIG)?.values() {
        if service["depends_on"].get(key).is_some()
            || ["network_mode", "ipc", "pid"]
                .iter()
                .any(|k| service[*k] == reference)
        {
            return Err(DEPENDENT.into());
        }
    }
    Ok(())
}

async fn render(p: &Project, root: &Path, r: &Revision) -> Result<Value> {
    let mut cmd = p.compose(root, r)?;
    let bytes = execute(
        cmd.args(["config", "--format", "json"]),
        Duration::from_secs(30),
        8 * 1024 * 1024,
        CONFIG,
    )
    .await?;
    let mut model: Value = serde_json::from_slice(&bytes).map_err(|_| CONFIG)?;
    if model["name"] != p.name {
        return Err(CONFIG.into());
    }
    if model["services"].is_null() {
        model["services"] = json!({});
    }
    if !model["services"].is_object() {
        return Err(CONFIG.into());
    }
    Ok(model)
}

struct RevisionChange {
    before: Project,
    members: Vec<Member>,
    revision: Revision,
    draft: Draft,
    fingerprint: String,
    network: Option<String>,
    empty: bool,
}

impl RevisionChange {
    async fn prepare(
        store: &Deploy,
        context: &str,
        name: &str,
        t: &Transfer,
        service: &str,
        adding: bool,
    ) -> Result<Self> {
        let p = store
            .projects
            .iter()
            .find(|p| p.context == context && p.name == name)
            .ok_or(MANAGED)?;
        let current = p.latest();
        if p.pending.is_some()
            || p.imported.is_some()
            || !p.message.is_empty()
            || current.settings.source != "editor"
            || current.settings.image_updates
        {
            return Err(MANAGED.into());
        }
        current.settings.check_policy()?;
        let members = review::members(p, true).await?;
        let model = render(p, &store.root, current).await?;
        let services = model["services"].as_object().ok_or(CONFIG)?;
        if !members.is_empty() {
            let ids = json!(members.iter().map(|m| &m.id).collect::<Vec<_>>());
            external::verify(&store.root, p, current, &ids, &store.policy).await?;
        } else if !services.is_empty() {
            return Err(
                "Restore the missing stack containers before transferring services.".into(),
            );
        }
        if adding {
            if services.contains_key(service) || members.iter().any(|m| m.service == service) {
                return Err("The destination already has a service with this name.".into());
            }
            if t.definition["volumes"]
                .as_object()
                .is_some_and(|v| v.keys().any(|key| model["volumes"].get(key).is_some()))
            {
                return Err("This service would conflict with an existing volume definition. Choose a different service name.".into());
            }
        } else {
            if !members.iter().any(|m| m.service == service && m.id == t.id)
                || members.iter().filter(|m| m.service == service).count() != 1
            {
                return Err(DEPENDENT.into());
            }
            independent(&model, service)?;
        }
        let mut args = json!(current.settings);
        current.contents(&store.root, &mut args)?;
        let mut digest = Sha256::new();
        digest.update(serde_json::to_vec(&(p, &members, &args, &model)).map_err(|_| CONFIG)?);
        if adding {
            append(&mut args, &t.definition)?;
        } else {
            remove(&mut args, service)?;
        }
        let settings = Source::parse(&args)?;
        let folder = Uuid::new_v4().simple().to_string();
        let path = store.root.join(&folder);
        private_dir(&path, false)?;
        let draft = Draft(Some(path.clone()));
        let revision = Revision::stage(&path, folder, settings, &args).await?;
        let next = render(p, &store.root, &revision).await?;
        let mut expected = services.clone();
        if adding {
            let added = &next["services"][service];
            if added["labels"][workload::MARKER] != t.id || added["image"] != t.preview["image"] {
                return Err(CONFIG.into());
            }
            independent(&next, service)?;
            expected.insert(service.into(), added.clone());
        } else {
            expected.remove(service);
        }
        if next["services"] != json!(expected) {
            return Err(UNSAFE.into());
        }
        digest.update(serde_json::to_vec(&args).map_err(|_| CONFIG)?);
        let fingerprint = format!("{:x}", digest.finalize());
        let network = next["networks"]["default"]["name"]
            .as_str()
            .map(str::to_owned);
        Ok(Self {
            before: p.clone(),
            members,
            revision,
            draft,
            fingerprint,
            network,
            empty: expected.is_empty(),
        })
    }

    fn pending(&mut self, store: &mut Deploy) -> Result<()> {
        let mut project = self.before.clone();
        project.pending = Some(self.revision.clone());
        project.token_hash.clear();
        project.message = RECOVER.to_owned();
        store.save(&project)?;
        self.draft.0 = None;
        Ok(())
    }

    fn commit(&self, store: &mut Deploy) -> Result<()> {
        let mut project = self.before.clone();
        project.token_hash.clear();
        project.checked = Timestamp::now().as_second();
        let mut revision = self.revision.clone();
        revision.time = project.checked;
        project.history.insert(0, revision);
        project.history.truncate(20);
        store.save(&project)
    }
}

struct Plan {
    item: Transfer,
    dest: RevisionChange,
    source: Option<RevisionChange>,
    key: String,
    review: String,
}

impl Plan {
    async fn prepare(store: &Deploy, context: &str, args: &Value) -> Result<Self> {
        let id = args["id"]
            .as_str()
            .filter(|s| engine::full_id(s))
            .ok_or(STALE)?;
        let target = engine::name(args, "name")?;
        let key = engine::name(args, "service")?;
        project_name(key).map_err(|_|"Use a lowercase service name of 1–63 letters, digits, underscores or hyphens starting with a letter or digit.")?;
        crate::progress::phase("Inspecting the source container");
        let item = Transfer::inspect(
            context,
            id,
            target,
            key,
            store.root.parent().ok_or(STORAGE)?,
        )
        .await?;
        if item.source == target {
            return Err("Choose a different destination stack.".into());
        }
        let source = if item.source.is_empty() {
            None
        } else {
            crate::progress::phase("Validating the source stack");
            Some(
                RevisionChange::prepare(store, context, &item.source, &item, &item.service, false)
                    .await?,
            )
        };
        crate::progress::phase("Validating the destination stack");
        let dest = RevisionChange::prepare(store, context, target, &item, key, true).await?;
        let mut hash = Sha256::new();
        hash.update(store.review_key);
        hash.update(&item.proof);
        hash.update(&dest.fingerprint);
        if let Some(change) = &source {
            hash.update(&change.fingerprint);
        }
        let review = format!("{:x}", hash.finalize());
        Ok(Self {
            item,
            dest,
            source,
            key: key.into(),
            review,
        })
    }

    fn preview(&self) -> Value {
        let mut preview = self.item.preview.clone();
        let mut warnings = vec![
            "Files outside mounts will be lost. Back up your data first.",
            "Destination stack administrators can read the command, environment overrides and labels.",
            "The container ID and name change. Recheck access grants and automation.",
        ];
        if preview["mounts"].as_array().is_some_and(|m| !m.is_empty()) {
            warnings.push("The replacement reuses existing mounts. Rollback cannot undo writes to shared storage.");
        }
        if preview["networks"][0] != "none" {
            if let Some(network) = &self.dest.network {
                preview["networks"] = json!([network]);
            }
            warnings.push("Check client addresses and access on the destination network.");
        }
        if self.item.running {
            warnings.push("There will be a short interruption while the replacement starts.");
        }
        if let Some(source) = &self.source {
            warnings.push(
                "A rollback can recreate the service. Check both stacks and shared volumes first.",
            );
            if self.item.definition["volumes"].is_object() {
                warnings.push(
                    "Keep the external volumes when removing or recreating the source stack.",
                );
            }
            if source.empty {
                warnings.push(
                    "The source will remain as an empty managed stack. Its volumes will be kept.",
                );
            }
        }
        if self
            .source
            .iter()
            .chain(std::iter::once(&self.dest))
            .any(|p| !p.before.token_hash.is_empty())
        {
            warnings.push("Transfer disables existing deployment webhooks on the affected stacks.");
        }
        preview["review"] = json!(self.review);
        preview["warnings"] = json!(warnings);
        preview
    }

    async fn candidate(&self) -> Result<Option<String>> {
        let project = &self.dest.before;
        let output = engine::read(
            &project.context,
            &[
                "ps",
                "--all",
                "--quiet",
                "--no-trunc",
                "--filter",
                &format!("label=com.docker.compose.project={}", project.name),
                "--filter",
                &format!("label=com.docker.compose.service={}", self.key),
                "--filter",
                &format!("label={}={}", workload::MARKER, self.item.id),
            ],
        )
        .await
        .map_err(|_| RECOVER)?;
        match output.lines().collect::<Vec<_>>().as_slice() {
            [] => Ok(None),
            [id] if engine::full_id(id) && *id != self.item.id => Ok(Some((*id).into())),
            _ => Err(RECOVER.into()),
        }
    }

    async fn unchanged(&self, new: Option<&str>) -> Result<()> {
        for change in self.source.iter().chain(std::iter::once(&self.dest)) {
            let mut rows = review::members(&change.before, true).await?;
            rows.retain(|m| Some(m.id.as_str()) != new);
            if rows != change.members {
                return Err(STALE.into());
            }
        }
        Ok(())
    }

    async fn install(&mut self, store: &mut Deploy) -> Result<String> {
        let p = &self.dest.before;
        crate::progress::phase("Creating the replacement container");
        super::verify_storage(
            &p.context,
            &mut p.compose(&store.root, &self.dest.revision)?,
        )
        .await?;
        let mut cmd = p.compose(&store.root, &self.dest.revision)?;
        cmd.args([
            "up",
            "--no-start",
            "--no-deps",
            "--no-build",
            "--no-recreate",
            "--pull",
            "never",
            &self.key,
        ]);
        run(&mut cmd, 120, FAILED).await?;
        let new = self.candidate().await?.ok_or(FAILED)?;
        crate::progress::phase("Verifying settings, mounts and ports");
        self.item
            .verify(&p.context, &new, &p.name, &self.key)
            .await?;
        self.unchanged(Some(&new)).await?;
        self.item.switch(&p.context, &new).await?;
        crate::progress::phase("Saving stack revisions");
        self.dest.commit(store)?;
        if let Some(source) = &self.source {
            source.commit(store)?;
        }
        crate::progress::phase("Removing the original container");
        self.item.retire(&p.context).await?;
        Ok(new)
    }

    async fn rollback(&self, store: &mut Deploy) -> Result<()> {
        crate::progress::phase("Restoring the original container and stack definitions");
        let ctx = &self.dest.before.context;
        // A lost CLI response after a successful remove must never cause us
        // to delete the only remaining container.
        let original = engine::read(
            ctx,
            &["container", "inspect", "--format", "{{.Id}}", &self.item.id],
        )
        .await
        .map_err(|_| RECOVER)?;
        if original.trim() != self.item.id {
            return Err(RECOVER.into());
        }
        if let Some(id) = self.candidate().await? {
            self.item.remove_candidate(ctx, &id).await?;
        }
        let restore = self.item.recover(ctx).await;
        let dest = store.save(&self.dest.before);
        if let Some(source) = &self.source {
            store.save(&source.before)?;
        }
        dest?;
        restore
    }

    async fn apply(mut self, store: &mut Deploy, args: &Value) -> Result<Value> {
        if args["confirm"] != self.item.name
            || !bool::from(
                self.review
                    .as_bytes()
                    .ct_eq(args["review"].as_str().unwrap_or_default().as_bytes()),
            )
        {
            return Err("The transfer review or confirmation no longer matches. Review the current container and both stacks again.".into());
        }
        self.unchanged(None).await?;
        self.item.unchanged(&self.dest.before.context).await?;
        if self.candidate().await?.is_some() {
            return Err(STALE.into());
        }
        crate::progress::phase("Preparing stack revisions");
        self.dest.pending(store)?;
        if let Some(source) = &mut self.source
            && let Err(error) = source.pending(store)
        {
            store.save(&self.dest.before)?;
            return Err(error);
        }
        match self.install(store).await {
            Ok(id) => Ok(json!({"id":id,"name":self.dest.before.name,"service":self.key})),
            Err(error) => {
                self.rollback(store).await.map_err(|_| RECOVER)?;
                Err(format!(
                    "{error} The original container and stack definitions were kept."
                ))
            }
        }
    }
}

impl Deploy {
    pub(super) async fn transfer(
        &mut self,
        context: &str,
        op: &str,
        args: &Value,
    ) -> Result<Value> {
        if self.approvals.is_some()
            || self.policy.active()
            || crate::flag("ZENTAURI_RESTRICT_COMPOSE")?
        {
            return Err("Stack transfers require unrestricted editor deployments.".into());
        }
        let _guard = workload::guard()?;
        let plan = Plan::prepare(self, context, args).await?;
        if op == "deploy.movePreview" {
            Ok(plan.preview())
        } else {
            plan.apply(self, args).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remove_one_service_preserves_other_blocks_and_variables() {
        let header = "# do not expand\nservices:\n";
        let a = "  alpha:\n    image: test\n    command: |\n      echo 'beta:'\n";
        let b = "  'beta':\n    image: ${IMAGE}\n    volumes: [store:/data]\n";
        let c = "  gamma: { image: test }\n";
        let end = "volumes:\n  store: {}\n";
        let mut args = json!({"yaml":format!("{header}{a}{b}{c}{end}"),
            "env":"IMAGE='private'","overrides":["services:\n  beta:\n    restart: always\n"]});
        remove(&mut args, "beta").unwrap();
        assert_eq!(args["yaml"], format!("{header}{a}{c}{end}"));
        assert_eq!(args["overrides"], json!(["services: {}\n"]));
        assert_eq!(args["env"], "IMAGE='private'");
        assert_eq!(
            remove_service(&format!("services:\n{b}{end}"), "beta")
                .unwrap()
                .unwrap(),
            format!("services: {{}}\n{end}")
        );
    }

    #[test]
    fn repeated_transfers_use_one_override_and_remove_it_after_the_last_service() {
        let original = json!({"yaml":"services: {}\n","overrides":[],"env":"VAR=untouched"});
        let mut args = original.clone();
        for key in [
            "a", "b", "third", "fourth", "fifth", "sixth", "seventh", "eighth",
        ] {
            append(
                &mut args,
                &json!({"services":{(key):{"image":"test"}},
                "volumes":{(format!("zt_{key}_demo")):{"external":true,"name":key}}}),
            )
            .unwrap();
        }
        assert_eq!(args["overrides"].as_array().unwrap().len(), 1);
        assert!(
            Source::parse(&json!({"source":"editor","yaml":args["yaml"],
            "overrides":args["overrides"],"env":args["env"]}))
            .is_ok()
        );
        for key in [
            "a", "b", "third", "fourth", "fifth", "sixth", "seventh", "eighth",
        ] {
            remove(&mut args, key).unwrap();
        }
        assert_eq!(args, original);
    }

    #[test]
    fn remove_service_rejects_references_in_both_directions() {
        let mut model = json!({"services":{"api":{"image":"hello","depends_on":{"db":{"required":true}}},"db":{"image":"db"}}});
        assert!(independent(&model, "db").is_err());
        assert!(independent(&model, "api").is_err());
        model["services"]["api"] = json!({"network_mode":"service:db"});
        assert!(independent(&model, "db").is_err());
        model["services"]["api"] = json!({"image":"hello"});
        assert!(independent(&model, "db").is_ok());
        model["services"]["db"]["deploy"] = json!({"replicas":2});
        assert!(independent(&model, "db").is_err());
    }
}
