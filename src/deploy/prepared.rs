use super::*;
// Hold temporary files for exactly the lifetime of the Compose subprocess.
pub(super) struct Prepared {
    command: Command,
    dir: Option<tempfile::TempDir>,
}
impl std::ops::Deref for Prepared {
    type Target = Command;
    fn deref(&self) -> &Command {
        &self.command
    }
}
impl std::ops::DerefMut for Prepared {
    fn deref_mut(&mut self) -> &mut Command {
        &mut self.command
    }
}
impl Prepared {
    pub(super) fn new(command: Command) -> Self {
        Self { command, dir: None }
    }
    pub(super) fn private(&self) -> bool {
        self.dir.is_some()
    }
    pub(super) fn input(&mut self, source: &Path) -> Result<PathBuf> {
        if !crate::vault::is_encrypted(source)? {
            return Ok(source.to_path_buf());
        }
        if self.dir.is_none() {
            self.dir = Some(
                tempfile::Builder::new()
                    .prefix("zt-compose-")
                    .tempdir()
                    .map_err(|_| STORAGE)?,
            )
        }
        let path = self
            .dir
            .as_ref()
            .unwrap()
            .path()
            .join(source.file_name().ok_or(STORAGE)?);
        let bytes = zeroize::Zeroizing::new(crate::vault::read_private(source)?);
        write_private(&path, &bytes)?;
        Ok(path)
    }
}
