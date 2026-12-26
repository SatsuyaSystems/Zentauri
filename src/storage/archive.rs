//! Stream local archives. Neither payloads nor credentials pass through the UI.
use super::{Result, volume, volume::Mount};
use crate::access::{read_json, save_json};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    fs::File,
    io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    time::timeout,
};
use uuid::Uuid;

const INDEX: &str = "index.json";
const IO: &str = "Could not read or write the local archive. Check permissions and free space.";
const BACKUP: &str = "Backup failed. Check image availability, stable files, nested links, unsupported file types and size limits.";
const ARCHIVE_LIMIT: u64 = 51 * 1024 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Snapshot {
    pub id: String,
    pub context: String,
    pub name: String,
    pub time: i64,
    pub scheduled: bool,
    pub size: u64,
    pub sha256: String,
}

pub(super) fn folder(root: &Path) -> Result<PathBuf> {
    private_dir(root.join("volume-archives"))
}

pub(super) fn game_folder(root: &Path) -> Result<PathBuf> {
    private_dir(root.join("game-archives"))
}

fn private_dir(dir: PathBuf) -> Result<PathBuf> {
    let mut create = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        create.mode(0o700);
    }
    if let Err(e) = create.create(&dir)
        && e.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err(IO.into());
    }
    if !dir.symlink_metadata().is_ok_and(|s| s.is_dir()) {
        return Err(IO.into());
    }
    Ok(dir)
}

pub(super) fn list(dir: &Path) -> Result<Vec<Snapshot>> {
    let snapshots: Vec<Snapshot> = read_json(dir, INDEX)?.unwrap_or_default();
    if snapshots
        .iter()
        .any(|s| Uuid::parse_str(&s.id).is_err() || !crate::engine::valid_name(&s.name))
    {
        return Err("Invalid archive index.".into());
    }
    Ok(snapshots)
}

fn path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.tar.gz"))
}

struct Partial(PathBuf);
impl Drop for Partial {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

async fn transfer(
    mut source: impl AsyncRead + Unpin,
    mut output: Option<&mut File>,
) -> Result<(u64, String)> {
    let mut hash = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    let mut size = 0;
    loop {
        let n = source.read(&mut buf).await.map_err(|_| IO)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        if size > ARCHIVE_LIMIT {
            return Err(BACKUP.into());
        }
        hash.update(&buf[..n]);
        if let Some(ref mut dst) = output {
            dst.write_all(&buf[..n]).await.map_err(|_| IO)?;
        }
    }
    if let Some(dst) = output {
        dst.sync_all().await.map_err(|_| IO)?;
    }
    Ok((size, format!("{:x}", hash.finalize())))
}

pub(super) async fn save(
    dir: &Path,
    context: &str,
    name: &str,
    keep: Option<usize>,
    identity: Option<&str>,
) -> Result<()> {
    let created = volume::inspect(context, name, None).await?;
    if identity.is_some_and(|s| s != created) {
        return Err("Volume was replaced. Review and save the schedule again.".into());
    }
    capture(dir, context, name, keep, Mount::Volume(name)).await?;
    Ok(())
}

pub(super) async fn capture(
    dir: &Path,
    context: &str,
    name: &str,
    keep: Option<usize>,
    mount: Mount<'_>,
) -> Result<Snapshot> {
    let mut index = list(dir)?;
    let mut cmd = volume::archive_command(context, mount, "backup")?;
    let id = Uuid::new_v4().simple().to_string();
    let temp = dir.join(format!(".{id}.partial"));
    let mut options = File::options();
    #[cfg(unix)]
    options.mode(0o600);
    let mut dst = options
        .write(true)
        .create_new(true)
        .open(&temp)
        .await
        .map_err(|_| IO)?;
    let _guard = Partial(temp.clone());
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| BACKUP)?;
    let stream = child.stdout.take().ok_or(BACKUP)?;
    let (size, sha256) = timeout(Duration::from_secs(600), async {
        let info = transfer(stream, Some(&mut dst)).await?;
        if info.0 < 20 || !child.wait().await.map_err(|_| BACKUP)?.success() {
            return Err(BACKUP.to_string());
        }
        Ok(info)
    })
    .await
    .map_err(|_| "Backup exceeded ten minutes.")??;
    drop(dst);
    let file = path(dir, &id);
    std::fs::rename(temp, &file).map_err(|_| IO)?;
    let snapshot = Snapshot {
        id,
        context: context.into(),
        name: name.into(),
        time: super::now(),
        scheduled: keep.is_some(),
        size,
        sha256,
    };
    index.insert(0, snapshot.clone());
    let mut removed = vec![];
    if let Some(keep) = keep {
        let mut count = 0;
        index.retain(|row| {
            if row.scheduled && row.context == context && row.name == name {
                count += 1;
                if count > keep {
                    removed.push(path(dir, &row.id));
                    return false;
                }
            }
            true
        });
    }
    if let Err(e) = save_json(dir, INDEX, &index) {
        let _ = std::fs::remove_file(file);
        return Err(e);
    }
    for old in removed {
        if let Err(e) = std::fs::remove_file(old)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            return Err(
                "Archive saved but an older archive could not be removed from disk.".into(),
            );
        }
    }
    Ok(snapshot)
}

pub(super) fn forget(dir: &Path, context: &str, name: &str, id: &str) -> Result<()> {
    let mut index = list(dir)?;
    let at = index
        .iter()
        .position(|s| s.id == id && s.context == context && s.name == name)
        .ok_or("Archive not found.")?;
    index.remove(at);
    if let Err(e) = std::fs::remove_file(path(dir, id))
        && e.kind() != std::io::ErrorKind::NotFound
    {
        return Err(IO.into());
    }
    save_json(dir, INDEX, &index)
}

async fn open(dir: &Path, context: &str, name: &str, id: &str) -> Result<(Snapshot, File)> {
    let snapshot = list(dir)?
        .into_iter()
        .find(|s| s.id == id && s.context == context && s.name == name)
        .ok_or("Archive not found.")?;
    let file = path(dir, id);
    if !file
        .symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() == snapshot.size)
    {
        return Err("Archive has been removed or truncated.".into());
    }
    let mut options = File::options();
    #[cfg(unix)]
    options.custom_flags(nix::libc::O_NOFOLLOW | nix::libc::O_NONBLOCK);
    let src = options.read(true).open(&file).await.map_err(|_| IO)?;
    let meta = src.metadata().await.map_err(|_| IO)?;
    if !meta.is_file() || meta.len() != snapshot.size || meta.len() > ARCHIVE_LIMIT {
        return Err(IO.into());
    }
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(&meta) != 1 {
        return Err(IO.into());
    }
    Ok((snapshot, src))
}

pub(super) async fn download(
    dir: &Path,
    context: &str,
    name: &str,
    id: &str,
    offset: u64,
) -> Result<String> {
    let (snapshot, mut src) = open(dir, context, name, id).await?;
    if offset >= snapshot.size {
        return Err("Invalid download offset.".into());
    }
    let mut buf = vec![0; (snapshot.size - offset).min(1_048_576) as usize];
    src.seek(std::io::SeekFrom::Start(offset))
        .await
        .map_err(|_| IO)?;
    src.read_exact(&mut buf).await.map_err(|_| IO)?;
    Ok(STANDARD.encode(buf))
}

pub(super) async fn verified(
    dir: &Path,
    context: &str,
    name: &str,
    id: &str,
) -> Result<(Snapshot, File)> {
    let (snapshot, mut src) = open(dir, context, name, id).await?;
    let (size, hash) = transfer(&mut src, None).await?;
    if size != snapshot.size || hash != snapshot.sha256 {
        return Err("Archive integrity check failed.".into());
    }
    src.rewind().await.map_err(|_| IO)?;
    Ok((snapshot, src))
}

pub(super) async fn restore(
    dir: &Path,
    context: &str,
    name: &str,
    id: &str,
    target: &str,
) -> Result<()> {
    let (_, src) = verified(dir, context, name, id).await?;
    let cmd = volume::archive_command(context, Mount::Volume(target), "restore")?;
    volume::create(context, target, None).await?;
    // Never delete a partially restored volume. A different process may have
    // attached it, so any cleanup is left to an operator.
    let msg = "Restore incomplete. Review the new volume before attaching it or retrying under another name.";
    replay(cmd, src, msg).await
}

pub(super) async fn replay(mut cmd: tokio::process::Command, src: File, msg: &str) -> Result<()> {
    let status = timeout(
        Duration::from_secs(600),
        cmd.stdin(src.into_std().await)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status(),
    )
    .await;
    if !matches!(status,Ok(Ok(s)) if s.success()) {
        return Err(msg.into());
    }
    Ok(())
}
