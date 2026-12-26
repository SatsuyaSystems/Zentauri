//! Raw Docker archives bypass JSON, with a private temporary file and bounded uploads.
use crate::{Shared, denied, engine, fail, field, trusted};
use axum::{
    Json,
    body::Body,
    extract::{ConnectInfo, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use http_body_util::BodyExt;
use serde::Deserialize;
use serde_json::json;
use std::{net::SocketAddr, path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};
use tokio_util::io::ReaderStream;
#[derive(Deserialize)]
pub struct Params {
    context: String,
    #[serde(default)]
    name: String,
    mode: String,
}
struct Temp(PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
const MAX: u64 = 8 * 1024 * 1024 * 1024;

pub async fn exchange(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(p): Query<Params>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    static LIMIT: Semaphore = Semaphore::const_new(2);
    if !trusted(&headers) || !app.unrestricted() || !engine::valid_name(&p.context) {
        return denied();
    }
    let Some(user) = app.user(&headers).await.filter(|v| v["admin"] == true) else {
        return denied();
    };
    let Ok(_slot) = LIMIT.try_acquire() else {
        return fail(
            StatusCode::TOO_MANY_REQUESTS,
            "Two archive transfers are already active.",
        );
    };
    let op = match p.mode.as_str() {
        "save" if engine::image_ref(&p.name).is_ok() => "image.export",
        "load" if p.name.is_empty() => "image.import",
        "build"
            if engine::tag_parts(&p.name).is_ok()
                && crate::policy::check_image(&p.name).is_ok() =>
        {
            "local.build"
        }
        _ => return fail(StatusCode::BAD_REQUEST, "Invalid archive request."),
    };
    let path = app
        .root()
        .join(format!(".transfer-{}", uuid::Uuid::new_v4()));
    let result = timeout(Duration::from_secs(1200), transfer(&p, body, path))
        .await
        .unwrap_or_else(|_| Err(std::io::Error::other("Archive transfer timed out.")));
    app.log(
        field(&user, "name"),
        op,
        &p.context,
        &p.name,
        result.is_ok(),
        &addr.ip().to_string(),
    )
    .await;
    result.unwrap_or_else(|e| fail(StatusCode::BAD_REQUEST, &e.to_string()))
}
async fn transfer(p: &Params, mut body: Body, path: PathBuf) -> std::io::Result<Response> {
    let mut file = File::options()
        .create_new(true)
        .write(true)
        .read(true)
        .mode(0o600)
        .open(&path)
        .await?;
    let temp = Temp(path);
    // Unix retains the open handle. Disconnects, crashes and concurrent backups
    // cannot leave an archive in application storage.
    std::fs::remove_file(&temp.0)?;
    drop(temp);
    let mut cmd = Command::new("docker");
    cmd.kill_on_drop(true)
        .args(["--context", &p.context, "image"])
        .stdin(Stdio::null())
        .stderr(Stdio::piped());
    if p.mode == "save" {
        let result = cmd
            .args(["save", &p.name])
            .stdout(Stdio::from(file.try_clone().await?.into_std().await))
            .spawn()?
            .wait_with_output()
            .await?;
        if !result.status.success() {
            return Err(std::io::Error::other(
                "Cannot export this image. Check disk space and image tag.",
            ));
        }
        let len = file.metadata().await?.len();
        file.rewind().await?;
        Ok((
            [
                (header::CONTENT_TYPE, "application/x-tar".to_string()),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=zentauri-image.tar".into(),
                ),
                (header::CONTENT_LENGTH, len.to_string()),
            ],
            Body::from_stream(ReaderStream::new(file)),
        )
            .into_response())
    } else {
        let mut size = 0;
        while let Some(frame) = body.frame().await {
            if let Ok(chunk) = frame.map_err(std::io::Error::other)?.into_data() {
                size += chunk.len() as u64;
                if p.mode == "build" && size > 1024 * 1024 * 1024 {
                    return Err(std::io::Error::other("Build context exceeds 1 GiB."));
                }
                if size > MAX {
                    return Err(std::io::Error::other("Archive exceeds 8 GiB."));
                }
                file.write_all(&chunk).await?;
            }
        }
        file.flush().await?;
        file.rewind().await?;
        if p.mode == "build" {
            validate_context(&mut file, size).await?;
            file.rewind().await?;
            cmd.args(["build", "--tag", &p.name, "-"]);
        } else {
            cmd.arg("load");
        }
        let mut child = cmd
            .stdin(Stdio::from(file.into_std().await))
            .stdout(Stdio::piped())
            .spawn()?;
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let (output, logs, status) =
            tokio::try_join!(capture(stdout), capture(stderr), child.wait())?;
        if !status.success() {
            return Err(std::io::Error::other(if p.mode == "build" {
                "Build failed. Check the Dockerfile, selected files and image sources."
            } else {
                "Import failed. Choose a trusted docker save archive."
            }));
        }
        Ok(Json(json!({"text":format!("{output}{logs}")})).into_response())
    }
}

async fn capture(mut pipe: impl tokio::io::AsyncRead + Unpin) -> std::io::Result<String> {
    let mut output = Vec::new();
    (&mut pipe).take(64 * 1024).read_to_end(&mut output).await?;
    tokio::io::copy(&mut pipe, &mut tokio::io::sink()).await?;
    Ok(String::from_utf8_lossy(&output).into_owned())
}

// Accept the regular-file subset emitted by the browser. The service never
// extracts a build context on its filesystem or combines it with host paths.
async fn validate_context(file: &mut File, len: u64) -> std::io::Result<()> {
    use std::io::{Error, SeekFrom};
    let invalid =
        || Error::other("Choose a Dockerfile and regular files with unique relative paths.");
    let mut paths = std::collections::BTreeSet::new();
    let mut offset = 0;
    loop {
        let mut header = [0u8; 512];
        file.read_exact(&mut header).await?;
        if header == [0; 512] {
            let mut end = [0u8; 512];
            file.read_exact(&mut end).await?;
            return if offset + 1024 == len && end == [0; 512] && paths.contains("Dockerfile") {
                Ok(())
            } else {
                Err(invalid())
            };
        }
        let expected = u32::from_str_radix(
            std::str::from_utf8(&header[148..154]).map_err(|_| invalid())?,
            8,
        )
        .map_err(|_| invalid())?;
        header[148..156].fill(b' ');
        if header.iter().map(|b| u32::from(*b)).sum::<u32>() != expected {
            return Err(invalid());
        }
        let name = std::str::from_utf8(&header[..100])
            .map_err(|_| invalid())?
            .trim_end_matches('\0');
        let size = u64::from_str_radix(
            std::str::from_utf8(&header[124..136])
                .map_err(|_| invalid())?
                .trim_end_matches('\0'),
            8,
        )
        .map_err(|_| invalid())?;
        if header[156] != b'0'
            || name.len() > 99
            || &header[257..263] != b"ustar\0"
            || header[345..].iter().any(|b| *b != 0)
            || name.chars().any(char::is_control)
            || name.contains('\\')
            || name.split('/').any(|p| matches!(p, "" | "." | ".."))
            || (name == "Dockerfile" && (size == 0 || size > 1024 * 1024))
            || !paths.insert(name.to_owned())
            || paths.len() > 257
            || size > len
        {
            return Err(invalid());
        }
        offset += 512 + size.div_ceil(512) * 512;
        if offset + 1024 > len {
            return Err(invalid());
        }
        file.seek(SeekFrom::Start(offset)).await?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(name: &str, kind: u8) -> Vec<u8> {
        let mut bytes = vec![0u8; 1024];
        bytes[..name.len()].copy_from_slice(name.as_bytes());
        bytes[124..135].copy_from_slice(b"00000000001");
        bytes[148..156].fill(b' ');
        bytes[156] = kind;
        bytes[257..263].copy_from_slice(b"ustar\0");
        let sum = bytes[..512].iter().map(|b| u32::from(*b)).sum::<u32>();
        bytes[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
        bytes[512] = b'x';
        bytes
    }

    async fn check(mut data: Vec<u8>) -> bool {
        data.extend([0; 1024]);
        let mut file = File::from_std(tempfile::tempfile().unwrap());
        file.write_all(&data).await.unwrap();
        file.flush().await.unwrap();
        file.rewind().await.unwrap();
        validate_context(&mut file, data.len() as u64).await.is_ok()
    }

    #[tokio::test]
    async fn accepts_only_valid_build_context_entries() {
        let base = entry("Dockerfile", b'0');
        assert!(check([base.clone(), entry("data/message", b'0')].concat()).await);
        assert!(!check(entry("message", b'0')).await);
        for (path, kind) in [
            ("../data", b'0'),
            ("Dockerfile", b'0'),
            ("/host", b'0'),
            ("symlink", b'2'),
            ("link", b'1'),
            ("pipe", b'6'),
        ] {
            assert!(!check([base.clone(), entry(path, kind)].concat()).await);
        }
        let mut invalid = base;
        invalid[148] = b'7';
        assert!(!check(invalid).await);
    }
}
