//! Upgrade private inputs in place while Access holds the data-directory lock.
//! References are validated by Project::restore. Only direct children of known
//! private folders are eligible. Never walk or write a repository checkout.
use super::*;
use crate::vault;
use nix::{
    errno::Errno,
    fcntl::{OFlag, openat, renameat},
    sys::stat::Mode,
    unistd::{UnlinkatFlags, unlinkat},
};
use std::{
    collections::BTreeSet,
    fs::{File, Metadata},
    io::{Read, Seek, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
};
use zeroize::Zeroizing;
const INVALID: &str = "Cannot encrypt a deployment input. Check private file ownership, permissions, hard links and available space. Restore missing or damaged records from a trusted backup.";
// Includes room for JSON escaping in a one-MiB editor template and its envelope.
const MAX: u64 = 8 * 1024 * 1024;
fn child(dir: &File, name: &str, flags: OFlag) -> Result<Option<File>> {
    if !matches!(
        Path::new(name).components().next(),
        Some(Component::Normal(_))
    ) || name.contains('/')
    {
        return Err(INVALID.into());
    }
    match openat(
        dir,
        name,
        OFlag::O_NOFOLLOW | OFlag::O_CLOEXEC | OFlag::O_NONBLOCK | flags,
        Mode::from_bits_truncate(0o600),
    ) {
        Ok(fd) => Ok(Some(fd.into())),
        Err(Errno::ENOENT) => Ok(None),
        Err(_) => Err(INVALID.into()),
    }
}
fn directory(root: &File, name: &str) -> Result<Option<File>> {
    let Some(dir) = child(root, name, OFlag::O_RDONLY | OFlag::O_DIRECTORY)? else {
        return Ok(None);
    };
    let meta = dir.metadata().map_err(|_| INVALID)?;
    if !meta.is_dir()
        || meta.mode() & 0o077 != 0
        || meta.uid() != root.metadata().map_err(|_| INVALID)?.uid()
    {
        return Err(INVALID.into());
    }
    Ok(Some(dir))
}
fn same(a: &Metadata, b: &Metadata) -> bool {
    a.dev() == b.dev()
        && a.ino() == b.ino()
        && a.len() == b.len()
        && a.nlink() == b.nlink()
        && a.ctime() == b.ctime()
        && a.ctime_nsec() == b.ctime_nsec()
}
fn read(file: &mut File) -> Result<Zeroizing<Vec<u8>>> {
    let mut bytes = Zeroizing::new(Vec::new());
    file.take(MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID)?;
    if bytes.len() as u64 > MAX {
        return Err(INVALID.into());
    }
    Ok(bytes)
}
fn migrate(dir: &File, name: &str) -> Result<usize> {
    let Some(mut file) = child(dir, name, OFlag::O_RDONLY)? else {
        // Missing historical inputs stay missing. Do not synthesize files for
        // incomplete restorations or replace them from another revision.
        return Ok(0);
    };
    let prior = file.metadata().map_err(|_| INVALID)?;
    if !prior.is_file()
        || prior.nlink() != 1
        || prior.mode() & 0o7077 != 0
        || prior.uid() != dir.metadata().map_err(|_| INVALID)?.uid()
    {
        return Err(INVALID.into());
    }
    let source = read(&mut file)?;
    if vault::has_envelope(&source) {
        // Authenticate before trusting a prior conversion or resuming an upgrade.
        let _verified = Zeroizing::new(vault::open(&source)?);
        return Ok(0);
    }
    if source.contains(&0) || std::str::from_utf8(&source).is_err() {
        return Err(INVALID.into());
    }
    if name.ends_with(".json") || name == "snapshot" {
        let value: Value = serde_json::from_slice(&source).map_err(|_| INVALID)?;
        if let Some(id) = name.strip_suffix(".json") {
            if value["name"] != id || !value["yaml"].is_string() {
                return Err(INVALID.into());
            }
        } else if !value["templates"].is_array() {
            return Err(INVALID.into());
        }
    }
    let encrypted = vault::seal(&source)?;
    let temp = format!(".seal-{}", Uuid::new_v4().simple());
    let mut out =
        child(dir, &temp, OFlag::O_RDWR | OFlag::O_CREAT | OFlag::O_EXCL)?.ok_or(INVALID)?;
    let mut stage = || -> Result<()> {
        let meta = out.metadata().map_err(|_| INVALID)?;
        if meta.uid() != prior.uid() || meta.gid() != prior.gid() {
            return Err(INVALID.into());
        }
        out.set_permissions(fs::Permissions::from_mode(prior.mode() & 0o777))
            .map_err(|_| INVALID)?;
        out.write_all(&encrypted)
            .and_then(|_| out.sync_all())
            .and_then(|_| out.rewind())
            .map_err(|_| INVALID)?;
        let bytes = read(&mut out)?;
        if !vault::has_envelope(&bytes) || *Zeroizing::new(vault::open(&bytes)?) != *source {
            return Err(INVALID.into());
        }
        let current = child(dir, name, OFlag::O_RDONLY)?.ok_or(INVALID)?;
        if !same(&current.metadata().map_err(|_| INVALID)?, &prior) {
            return Err(INVALID.into());
        }
        renameat(dir, temp.as_str(), dir, name).map_err(|_| INVALID)?;
        dir.sync_all().map_err(|_| INVALID)?;
        Ok(())
    };
    if let Err(e) = stage() {
        let _ = unlinkat(dir, temp.as_str(), UnlinkatFlags::NoRemoveDir);
        return Err(e);
    }
    Ok(1)
}
pub(super) fn upgrade(store: &Deploy) -> Result<()> {
    let root = fs::OpenOptions::new()
        .read(true)
        .custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_DIRECTORY)
        .open(&store.root)
        .map_err(|_| INVALID)?;
    let revisions = store
        .projects
        .iter()
        .flat_map(|p| p.history.iter().chain(&p.pending));
    let git = revisions
        .clone()
        .filter(|r| r.settings.source == "git")
        .map(|r| &r.folder)
        .collect::<BTreeSet<_>>();
    let mut count = 0;
    for r in revisions.filter(|r| r.settings.source == "editor") {
        if git.contains(&r.folder) {
            return Err(INVALID.into());
        }
        if let Some(dir) = directory(&root, &r.folder)? {
            for name in r.settings.inputs() {
                count += migrate(&dir, name)?;
            }
        }
    }
    if let Some(dir) = directory(&root, "templates")? {
        for item in fs::read_dir(store.root.join("templates")).map_err(|_| INVALID)? {
            let file_name = item.map_err(|_| INVALID)?.file_name();
            let Some(name) = file_name.to_str() else {
                continue;
            };
            if name
                .strip_suffix(".json")
                .is_some_and(|id| project_name(id).is_ok())
            {
                count += migrate(&dir, name)?;
            }
        }
    }
    if let Some(dir) = directory(&root, "catalog")? {
        count += migrate(&dir, "snapshot")?;
    }
    if count > 0 {
        eprintln!("Encrypted {count} existing private deployment inputs.")
    }
    Ok(())
}
