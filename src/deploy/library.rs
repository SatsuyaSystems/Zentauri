//! Reusable administrator-authored Compose files. Do not copy deployment
//! environment files, repository credentials, history or automation settings.
use super::*;

const CHANGED: &str = "Template changed or was removed. Reload the library before retrying.";
const DUPLICATE: &str = "The duplicate needs independent resources. Remove fixed container names, published host ports, host networking, bind mounts, shared volumes and custom or external networks.";

fn load(path: &Path) -> Result<Value> {
    protect(path, false)?;
    serde_json::from_slice(&crate::vault::read_private(path)?).map_err(|_| STORAGE.into())
}

pub(super) fn templates(root: &Path, op: &str, args: &Value) -> Result<Value> {
    let dir = root.join("templates");
    private_dir(&dir, true)?;
    let paths = || {
        fs::read_dir(&dir)
            .map_err(|_| STORAGE)?
            .filter_map(|e| match e {
                Ok(entry) if entry.path().extension().is_some_and(|s| s == "json") => {
                    Some(Ok(entry.path()))
                }
                Ok(_) => None,
                Err(_) => Some(Err(STORAGE.to_string())),
            })
            .collect::<Result<Vec<_>>>()
    };
    if op == "deploy.templates" {
        let mut files = paths()?;
        files.sort();
        return files.iter().map(|path|{
            let item=load(path)?;
            // The index excludes all free-form author content, including descriptions.
            Ok(json!({"name":item["name"],"revision":item["revision"],"updated":item["updated"],"source":item["source"]}))
        }).collect::<Result<Vec<Value>>>().map(Value::Array);
    }
    let name = args["name"].as_str().unwrap_or_default();
    project_name(name)?;
    let path = dir.join(format!("{name}.json"));
    let exists = path.try_exists().map_err(|_| STORAGE)?;
    if op == "deploy.template" {
        return if exists {
            let item = load(&path)?;
            if args.get("revision").is_some() && args["revision"] != item["revision"] {
                return Err(CHANGED.into());
            }
            Ok(item)
        } else {
            Err(CHANGED.into())
        };
    }
    if exists && load(&path)?["revision"] != args["revision"]
        || !exists && !args["revision"].is_null()
    {
        return Err(CHANGED.into());
    }
    match op {
        "deploy.templateRemove" if exists => {
            fs::remove_file(path).map_err(|_| STORAGE)?;
            Ok(json!({}))
        }
        "deploy.templateSave" => {
            let git = args["source"] == "git";
            let settings = if git {
                Source::parse(args)?
            } else {
                files::editor(args)?
            };
            if settings.has_env || !settings.local_files.is_empty() {
                return Err(
                    "Do not store .env values or local Git overrides in a shared template.".into(),
                );
            }
            if !exists && paths()?.len() >= 100 {
                return Err(
                    "Remove an unused template first. The library holds 100 templates.".into(),
                );
            }
            let description = args["description"].as_str().unwrap_or_default().trim();
            if description.chars().count() > 240 || description.chars().any(char::is_control) {
                return Err("Use a single-line description up to 240 characters.".into());
            }
            let revision = Uuid::new_v4().simple().to_string();
            let mut item = json!({"name":name,"revision":revision,"updated":Timestamp::now().as_second(),"description":description,"source":settings.source,"yaml":"","overrides":[]});
            if git {
                item["repository"] = json!(settings.repository);
                item["branch"] = json!(settings.branch);
                item["tag"] = json!(settings.tag);
                item["file"] = json!(settings.file);
                item["files"] = json!(settings.files);
            } else {
                item["yaml"] = args["yaml"].clone();
                item["overrides"] = json!(files::overrides(args)?);
            }
            let tmp = dir.join(format!("{revision}.tmp"));
            if let Err(e) =
                crate::vault::save_private(&tmp, &serde_json::to_vec(&item).map_err(|_| STORAGE)?)
                    .and_then(|_| fs::rename(&tmp, path).map_err(|_| STORAGE.into()))
            {
                let _ = fs::remove_file(tmp);
                return Err(e);
            }
            Ok(json!({"revision":revision}))
        }
        _ => Err("Unknown template or action.".into()),
    }
}

fn isolated(model: &Value, project: &str) -> Result<Vec<String>> {
    if model["name"] != project {
        return Err(DUPLICATE.into());
    }
    let mut volumes = vec![];
    for kind in ["volumes", "networks"] {
        if let Some(items) = model[kind].as_object() {
            for (key, spec) in items {
                let expected = format!("{project}_{key}");
                if spec["name"] != expected
                    || spec["external"] == true
                    || !spec["driver_opts"].is_null()
                    || spec["driver"]
                        .as_str()
                        .is_some_and(|d| d != if kind == "volumes" { "local" } else { "bridge" })
                {
                    return Err(DUPLICATE.into());
                }
                if kind == "volumes" {
                    volumes.push(expected)
                }
            }
        }
    }
    for service in model["services"].as_object().ok_or(DUPLICATE)?.values() {
        if !service["container_name"].is_null()
            || !service["volumes_from"].is_null()
            || service["network_mode"]
                .as_str()
                .is_some_and(|m| m != "none")
            || service["ports"]
                .as_array()
                .is_some_and(|p| p.iter().any(|v| !v["published"].is_null()))
            || service["volumes"].as_array().is_some_and(|v| {
                v.iter()
                    .any(|m| m["type"] != "volume" && m["type"] != "tmpfs")
            })
        {
            return Err(DUPLICATE.into());
        }
    }
    Ok(volumes)
}
impl Project {
    pub(super) async fn check_duplicate(&self, root: &Path, revision: &Revision) -> Result<()> {
        let data = execute(
            self.compose(root, revision)?
                .args(["config", "--format", "json"]),
            Duration::from_secs(30),
            8 * 1024 * 1024,
            DUPLICATE,
        )
        .await?;
        let volumes = isolated(
            &serde_json::from_slice(&data).map_err(|_| DUPLICATE)?,
            &self.name,
        )?;
        if !volumes.is_empty() {
            let existing = execute(
                command("docker").args(["--context", &self.context, "volume", "ls", "--quiet"]),
                Duration::from_secs(30),
                8 * 1024 * 1024,
                DUPLICATE,
            )
            .await?;
            if String::from_utf8_lossy(&existing)
                .lines()
                .any(|name| volumes.iter().any(|v| name == v))
            {
                return Err("A volume for this duplicate already exists. Choose a different project ID to preserve its data.".into());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn library_separates_env_and_detects_stale_saves() {
        let root = tempfile::tempdir().unwrap();
        let run = |op, args: &Value| templates(root.path(), op, args);
        let mut item = json!({"name":"app","yaml":"services: {}","overrides":["services: {}"]});
        run("deploy.templateSave", &item).unwrap();
        let summary = run("deploy.templates", &Value::Null).unwrap();
        assert!(summary[0].get("yaml").is_none());
        assert!(summary[0].get("description").is_none());
        assert!(summary[0].get("overrides").is_none());
        assert!(run("deploy.template", &json!({"name":"app","revision":"stale"})).is_err());
        assert!(run("deploy.templateSave", &item).is_err());
        item["revision"] = summary[0]["revision"].clone();
        item["env"] = json!("KEY=test");
        assert!(run("deploy.templateSave", &item).is_err());
        run("deploy.templateRemove", &item).unwrap();
        assert!(run("deploy.template", &item).is_err());
    }
    #[test]
    fn git_template_excludes_automation_and_private_settings() {
        let root = tempfile::tempdir().unwrap();
        let args = json!({"name":"git","source":"git","repository":"https://git.example.test/t/project","files":["prod.yml"],
           "interval":5,"credential":"private-identifier","registryAccount":"private-account","token":"private"});
        templates(root.path(), "deploy.templateSave", &args).unwrap();
        let record = templates(root.path(), "deploy.template", &args).unwrap();
        assert_eq!(record["branch"], "main");
        assert_eq!(record["files"], args["files"]);
        assert!(record.get("interval").is_none());
        assert!(!record.to_string().contains("private"));
    }

    #[test]
    fn duplication_rejects_shared_settings() {
        let mut model =
            json!({"name":"new","volumes":{"data":{"name":"new_data"}},"services":{"app":{}}});
        assert_eq!(isolated(&model, "new").unwrap(), ["new_data"]);
        for service in [
            json!({"container_name":"old"}),
            json!({"network_mode":"host"}),
            json!({"ports":[{"published":"80"}]}),
            json!({"volumes":[{"type":"bind"}]}),
        ] {
            model["services"]["app"] = service;
            assert!(isolated(&model, "new").is_err());
        }
        model["services"]["app"] = json!({});
        model["volumes"]["data"]["name"] = json!("old_data");
        assert!(isolated(&model, "new").is_err());
    }
}
