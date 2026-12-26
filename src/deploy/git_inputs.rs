//! Optional administrator-authored inputs for Git revisions. The checkout
//! never chooses their filenames and Git-only deployments cannot use them.
use super::*;

pub(super) const PREFIX: &str = ".zentauri-inputs";
const ENV_FILE: &str = ".zentauri-inputs/variables.env";
const GIT_ONLY: &str = "Git-only policy requires a Git source without local files, variables or a custom project directory.";
const BIND: &str = "Stable paths require a local default context and a pre-existing, non-symlink project directory below ZENTAURI_GIT_BIND_ROOT, mounted at the same absolute path on both hosts.";
const UNSAFE_PATH: &str = "Use existing bind sources strictly within the stable project directory. Links and paths outside this directory are not allowed.";

impl Source {
    pub(super) fn check_policy(&self) -> Result<()> {
        if std::env::var("ZENTAURI_GIT_ONLY").as_deref() == Ok("1")
            && (self.source != "git"
                || self.has_env
                || !self.local_files.is_empty()
                || self.stable_paths)
        {
            return Err(GIT_ONLY.into());
        }
        Ok(())
    }
    pub(super) fn env_name(&self) -> &'static str {
        if self.source == "git" {
            ENV_FILE
        } else {
            ".env"
        }
    }
    pub(super) fn configure_git_inputs(&mut self, args: &Value) -> Result<()> {
        let local = files::overrides(args)?;
        if local
            .iter()
            .any(|text| text.trim().is_empty() || text.contains('\0'))
            || local.iter().map(|text| text.len()).sum::<usize>() > 1024 * 1024
        {
            return Err("Supply non-empty local overrides up to 1 MiB combined.".into());
        }
        let env = args
            .get("env")
            .map_or(Some(""), Value::as_str)
            .ok_or("Invalid .env file.")?;
        files::env_file(env)?;
        self.local_files = (1..=local.len())
            .map(|i| format!("{PREFIX}/local-{i}.yaml"))
            .collect();
        self.has_env = !env.is_empty();
        self.check_policy()
    }
    pub(super) fn write_git_inputs(&self, dir: &Path, args: &Value) -> Result<()> {
        if !self.has_env && self.local_files.is_empty() {
            return Ok(());
        }
        let reserved = dir.join(PREFIX);
        private_dir(&reserved, false)
            .map_err(|_| "The repository must not contain a .zentauri-inputs directory or link.")?;
        let local = files::overrides(args)?;
        if local.len() != self.local_files.len() {
            return Err(STORAGE.into());
        }
        for (file, text) in self.local_files.iter().zip(local) {
            crate::vault::save_private(&dir.join(file), text.as_bytes())?;
        }
        if self.has_env {
            let text = args["env"].as_str().ok_or(STORAGE)?;
            files::env_file(text)?;
            crate::vault::save_private(&dir.join(ENV_FILE), text.as_bytes())?;
        }
        Ok(())
    }
}
impl Revision {
    pub(super) fn read_git_inputs(&self, root: &Path, details: &mut Value) -> Result<()> {
        let read = |file: &str| {
            let path = self.input_path(root, file)?;
            String::from_utf8(crate::vault::read_private(&path)?).map_err(|_| STORAGE.to_string())
        };
        details["overrides"] = json!(
            self.settings
                .local_files
                .iter()
                .map(|name| read(name))
                .collect::<Result<Vec<_>>>()?
        );
        if self.settings.has_env {
            details["env"] = json!(read(ENV_FILE)?);
        }
        Ok(())
    }
}

fn canonical_dir(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute()
        || !path.is_dir()
        || path.parent().is_none()
        || path.canonicalize().map_err(|_| BIND)? != path
    {
        return Err(BIND.into());
    }
    Ok(path.to_owned())
}
fn check_paths(dir: &Path, model: &Value) -> Result<()> {
    let services = model["services"].as_object().ok_or(UNSAFE_PATH)?;
    for service in services.values() {
        for mount in service["volumes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| v["type"] == "bind")
        {
            let source = Path::new(mount["source"].as_str().ok_or(UNSAFE_PATH)?);
            if !source.starts_with(dir)
                || source == dir
                || source.canonicalize().map_err(|_| UNSAFE_PATH)? != source
            {
                return Err(UNSAFE_PATH.into());
            }
        }
    }
    Ok(())
}
impl Project {
    pub(super) fn stable_dir(&self) -> Result<PathBuf> {
        if self.context != "default" {
            return Err(BIND.into());
        }
        project_name(&self.name)?;
        let base = canonical_dir(&PathBuf::from(
            env::var_os("ZENTAURI_GIT_BIND_ROOT").ok_or(BIND)?,
        ))?;
        canonical_dir(&base.join(&self.name))
    }
    pub(super) async fn check_binds(&self, root: &Path, r: &Revision) -> Result<()> {
        if !r.settings.stable_paths {
            return Ok(());
        }
        let mut cmd = self.compose(root, r)?;
        let bytes = execute(
            cmd.args(["config", "--format", "json"]),
            Duration::from_secs(30),
            8 * 1024 * 1024,
            "Could not resolve stable paths. Check the project directory and files.",
        )
        .await?;
        check_paths(
            &self.stable_dir()?,
            &serde_json::from_slice(&bytes).map_err(|_| BIND)?,
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_settings_are_derived_and_private() {
        let args = json!({"source":"git","repository":"https://git.example.test/a","files":["more.yml"],
              "env":"APP=private","overrides":["services: {}"],"localFiles":["../../ignored"]});
        let s = Source::parse(&args).unwrap();
        assert_eq!(
            s.inputs().collect::<Vec<_>>(),
            [
                "compose.yaml",
                "more.yml",
                ".zentauri-inputs/local-1.yaml",
                ENV_FILE
            ]
        );
        let root = tempfile::tempdir().unwrap();
        let folder = "a".repeat(32);
        let dir = root.path().join(&folder);
        private_dir(&dir, false).unwrap();
        s.write_git_inputs(&dir, &args).unwrap();
        assert!(s.write_git_inputs(&dir, &args).is_err());
        let revision = Revision {
            settings: s,
            folder,
            change: None,
            time: 0,
            commit: "b".repeat(40),
            revision: "sample".into(),
        };
        let mut result = json!({});
        revision.read_git_inputs(root.path(), &mut result).unwrap();
        assert_eq!(result["env"], args["env"]);
        assert_eq!(result["overrides"], args["overrides"]);
        for invalid in [
            json!({"env":"COMPOSE_FILE=/tmp/file"}),
            json!({"file":".zentauri-inputs/config"}),
            json!({"overrides":[""]}),
        ] {
            let mut candidate = args.clone();
            for (k, v) in invalid.as_object().unwrap() {
                candidate[k] = v.clone();
            }
            assert!(Source::parse(&candidate).is_err());
        }
    }
    #[test]
    fn stable_paths_reject_escapes_missing_sources_and_links() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().canonicalize().unwrap().join("app");
        fs::create_dir_all(project.join("data")).unwrap();
        let check = |source: &Path| {
            check_paths(
                &project,
                &json!({"services":{"app":{"volumes":[{"type":"bind","source":source}]}}}),
            )
        };
        assert!(check(&project.join("data")).is_ok());
        assert!(check(&project).is_err());
        assert!(check(root.path()).is_err());
        assert!(check(&project.join("data/..")).is_err());
        assert!(check(&project.join("missing")).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.path(), project.join("link")).unwrap();
            assert!(check(&project.join("link")).is_err());
        }
    }
}
