//! Compose inputs live alongside the revision, never in the inventory response.
use super::*;

const LIMIT: &str = "Use a base file and up to seven non-empty overrides, at most 1 MiB combined.";
const INVALID_ENV: &str = "Use one KEY=value per line, comments or blank lines. Keys must be unique. Multiline values and Docker, Compose or system settings are unsupported.";

pub(super) fn env_file(text: &str) -> Result<()> {
    if text.len() > 128 * 1024 || text.contains('\0') {
        return Err("Supply a .env file of up to 128 KiB without null bytes.".into());
    }
    let mut keys = std::collections::HashSet::new();
    for line in text.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, value) = line.split_once('=').ok_or(INVALID_ENV)?;
        let key = key.trim();
        let value = value.trim();
        if key.is_empty()
            || key.len() > 128
            || key.as_bytes()[0].is_ascii_digit()
            || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            || ["DOCKER_", "COMPOSE_", "BUILDKIT_", "ZENTAURI_"]
                .iter()
                .any(|prefix| key.starts_with(prefix))
            || matches!(
                key,
                "HOME"
                    | "PATH"
                    | "SSH_AUTH_SOCK"
                    | "XDG_RUNTIME_DIR"
                    | "SSL_CERT_FILE"
                    | "SSL_CERT_DIR"
            )
            || !keys.insert(key)
            || value.contains('\r')
            || value.starts_with(['\'', '"']) && (value.len() < 2 || !value.ends_with(&value[..1]))
        {
            return Err(INVALID_ENV.into());
        }
    }
    Ok(())
}

pub(super) fn editor(args: &Value) -> Result<Source> {
    let extra = overrides(args)?;
    let base = args["yaml"].as_str().ok_or(LIMIT)?;
    let mut total = 0;
    for text in std::iter::once(base).chain(extra.iter().copied()) {
        total += text.len();
        if text.trim().is_empty() || total > 1024 * 1024 || text.contains('\0') {
            return Err(LIMIT.into());
        }
    }
    let env = args
        .get("env")
        .map_or(Some(""), Value::as_str)
        .ok_or(INVALID_ENV)?;
    env_file(env)?;
    Ok(Source {
        source: "editor".into(),
        file: "compose.yaml".into(),
        files: (1..=extra.len())
            .map(|i| format!("override-{i}.yaml"))
            .collect(),
        has_env: !env.is_empty(),
        ..Default::default()
    })
}

pub(super) fn overrides(args: &Value) -> Result<Vec<&str>> {
    let Some(value) = args.get("overrides") else {
        return Ok(vec![]);
    };
    value
        .as_array()
        .filter(|v| v.len() <= 7)
        .ok_or(LIMIT)?
        .iter()
        .map(|s| s.as_str().ok_or_else(|| LIMIT.to_string()))
        .collect()
}

impl Source {
    pub(super) fn validate_files(&self) -> Result<()> {
        if self.files.len() + self.local_files.len() > 7 {
            return Err(LIMIT.into());
        }
        match self.source.as_str() {
            "editor"
                if self.file == "compose.yaml"
                    && self.local_files.is_empty()
                    && !self.stable_paths
                    && self
                        .files
                        .iter()
                        .enumerate()
                        .all(|(i, f)| *f == format!("override-{}.yaml", i + 1)) =>
            {
                Ok(())
            }
            "git"
                if self
                    .local_files
                    .iter()
                    .enumerate()
                    .all(|(i, f)| *f == format!("{}/local-{}.yaml", git_inputs::PREFIX, i + 1)) =>
            {
                let mut unique = std::collections::HashSet::new();
                for file in std::iter::once(&self.file).chain(self.files.iter()) {
                    validate_git(&self.repository, &self.branch, file)?;
                    if Path::new(file).starts_with(git_inputs::PREFIX)
                        || !unique.insert(Path::new(file))
                    {
                        return Err("Choose distinct Compose files in merge order.".into());
                    }
                }
                Ok(())
            }
            _ => Err("Invalid Compose file settings.".into()),
        }
    }
    pub(super) fn inputs(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.file.as_str())
            .chain(self.files.iter().map(String::as_str))
            .chain(self.local_files.iter().map(String::as_str))
            .chain(self.has_env.then_some(self.env_name()))
    }
}

impl Revision {
    pub(super) fn input_path(&self, root: &Path, file: &str) -> Result<PathBuf> {
        let missing = "Compose file is missing or points outside the deployment directory.";
        let dir = root.join(&self.folder);
        let path = dir.join(file).canonicalize().map_err(|_| missing)?;
        if !folder_id(&self.folder)
            || !path.starts_with(&dir)
            || !path.is_file()
            || Path::new(file).starts_with(git_inputs::PREFIX) && path != dir.join(file)
            || !Path::new(file).starts_with(git_inputs::PREFIX)
                && path.starts_with(dir.join(git_inputs::PREFIX))
        {
            return Err(missing.into());
        }
        Ok(path)
    }
    pub(super) fn contents(&self, root: &Path, details: &mut Value) -> Result<()> {
        if self.settings.source == "editor" {
            let read = |file: &str| {
                String::from_utf8(crate::vault::read_private(&self.input_path(root, file)?)?)
                    .map_err(|_| STORAGE.to_string())
            };
            details["yaml"] = json!(read(&self.settings.file)?);
            details["overrides"] = json!(
                self.settings
                    .files
                    .iter()
                    .map(|f| read(f))
                    .collect::<Result<Vec<_>>>()?
            );
            if self.settings.has_env {
                details["env"] = json!(read(".env")?);
            }
        } else {
            details["yaml"] = json!("");
            self.read_git_inputs(root, details)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn input_limits_and_control_variables() {
        for value in [
            "KEY",
            "A=x\nA=y",
            "export A=x",
            "X=\"line\nbreak\"",
            "DOCKER_HOST=remote",
            "COMPOSE_FILE=a",
            "PATH=x",
            "X=\0",
            "1A=a",
        ] {
            assert!(env_file(value).is_err());
        }
        env_file("# comment\r\nKEY=\"abc\"\r\n_VALUE=a=b\nEMPTY=\n").unwrap();
        let args = json!({"source":"editor","yaml":"a","env":"X=x","overrides":["b","c"]});
        let s = Source::parse(&args).unwrap();
        assert_eq!(
            s.inputs().collect::<Vec<_>>(),
            ["compose.yaml", "override-1.yaml", "override-2.yaml", ".env"]
        );
        assert!(
            Source::parse(&json!({"source":"editor","yaml":"a","overrides":vec!["x";8]})).is_err()
        );
        for files in [vec!["../secret"], vec!["compose.yaml"], vec!["a/b", "a//b"]] {
            assert!(Source::parse(&json!({"source":"git","repository":"https://git.example.test/app","files":files})).is_err())
        }
    }
}
