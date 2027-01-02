//! Only forget editor projects whose complete set of services matches the reviewed app or game.
//! Never run compose down or recursively remove an arbitrary checkout.
use super::*;

const UNSAFE: &str = "This stack is imported, shared, or has custom files. Manage it under Stacks to protect other services and data.";

impl Deploy {
    pub(crate) fn app_specs<'a>(
        &'a self,
        context: &'a str,
    ) -> impl Iterator<Item = (&'a str, Value)> {
        self.projects.iter().filter_map(move |p| {
            let r = p.latest();
            if p.context != context
                || p.imported.is_some()
                || r.settings.source != "editor"
                || !r.settings.files.is_empty()
            {
                return None;
            }
            let path = r.input_path(&self.root, "compose.yaml").ok()?;
            let body = crate::vault::read_private(&path).ok()?;
            Some((p.name.as_str(), serde_json::from_slice(&body).ok()?))
        })
    }

    pub(crate) async fn single_stack(
        &self,
        context: &str,
        name: &str,
        id: &str,
        work: &str,
        app: bool,
    ) -> Result<Value> {
        self.reviewed_stack(context, name, &[id.to_owned()], work, app)
            .await
    }

    pub(crate) fn app_history(
        &self,
        context: &str,
        name: &str,
        service: &str,
        image: &str,
    ) -> Vec<Value> {
        let Some(p) = self
            .projects
            .iter()
            .find(|p| p.context == context && p.name == name)
        else {
            return vec![];
        };
        let Ok((repo, _)) = crate::engine::tag_parts(image) else {
            return vec![];
        };
        p.history
            .iter()
            .filter_map(|r| {
                if r.settings.source != "editor" || !r.settings.files.is_empty() {
                    return None;
                }
                let path = r.input_path(&self.root, "compose.yaml").ok()?;
                let body = crate::vault::read_private(&path).ok()?;
                let model: Value = serde_json::from_slice(&body).ok()?;
                let (repository, tag) =
                    crate::engine::tag_parts(model["services"][service]["image"].as_str()?).ok()?;
                (repository == repo).then(|| json!({"revision":r.revision,"time":r.time,"tag":tag}))
            })
            .collect()
    }

    pub(crate) async fn reviewed_stack(
        &self,
        context: &str,
        name: &str,
        ids: &[String],
        work: &str,
        app: bool,
    ) -> Result<Value> {
        if name.is_empty() {
            return Ok(Value::Null);
        }
        project_name(name)?;
        let Some(p) = self
            .projects
            .iter()
            .find(|p| p.context == context && p.name == name)
        else {
            return Ok(Value::Null);
        };
        if p.imported.is_some()
            || p.pending.is_some()
            || self.root.join(&p.latest().folder) != Path::new(work)
        {
            return Err(UNSAFE.into());
        }
        let mut files = std::collections::BTreeSet::new();
        for r in &p.history {
            if r.settings.source != "editor"
                || r.settings.stable_paths
                || !folder_id(&r.folder)
                || !r.settings.files.is_empty()
                || !r.settings.local_files.is_empty()
                || (!app && r.settings.has_env)
                || self.projects.iter().any(|other| {
                    other.key() != p.key()
                        && other
                            .history
                            .iter()
                            .chain(other.pending.iter())
                            .any(|x| x.folder == r.folder)
                })
            {
                return Err(UNSAFE.into());
            }
            let dir = self.root.join(&r.folder);
            protect(&dir, true)?;
            for file in r.settings.inputs() {
                protect(&dir.join(file), false)?;
            }
            if fs::read_dir(&dir).map_err(|_| STORAGE)?.count() != r.settings.inputs().count() {
                return Err(UNSAFE.into());
            }
            files.insert(&r.folder);
        }
        let live = review::members(p, true).await?;
        if ids.is_empty()
            || live.len() != ids.len()
            || live.iter().any(|m| !ids.contains(&m.id) || m.job())
        {
            return Err(UNSAFE.into());
        }
        let plan = self.review(p, p.latest(), "remove", &live).await?;
        if plan["services"]
            .as_array()
            .is_none_or(|rows| rows.len() != ids.len())
            || plan["orphans"] != 0
        {
            return Err(UNSAFE.into());
        }
        Ok(json!({"review": plan["review"], "revisions":p.history.len(), "folders":files}))
    }

    pub(crate) fn forget_single_stack(&mut self, context: &str, name: &str) -> Result<()> {
        let index = self
            .projects
            .iter()
            .position(|p| p.context == context && p.name == name)
            .ok_or(STORAGE)?;
        let project = &self.projects[index];
        fs::remove_file(self.root.join(format!("{}.json", project.key()))).map_err(|_| STORAGE)?;
        let project = self.projects.remove(index);
        let mut folders = std::collections::BTreeSet::new();
        for revision in project.history {
            if folders.insert(revision.folder.clone()) {
                let dir = self.root.join(revision.folder);
                protect(&dir, true)?;
                for file in revision.settings.inputs() {
                    fs::remove_file(dir.join(file)).map_err(|_| STORAGE)?;
                }
                fs::remove_dir(dir).map_err(|_| STORAGE)?;
            }
        }
        Ok(())
    }
}
