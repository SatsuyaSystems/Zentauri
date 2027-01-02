//! Authenticated invalidations only. No Docker event names, labels or IDs leave the host.
use super::*;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

static STOP: std::sync::LazyLock<tokio::sync::watch::Sender<bool>> =
    std::sync::LazyLock::new(|| tokio::sync::watch::channel(false).0);
pub fn stop() {
    STOP.send_replace(true);
}

static WATCHERS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(6);
pub async fn live(State(app): State<Shared>, headers: HeaderMap) -> Response {
    if !control::allowed(&app)
        || headers.contains_key(header::AUTHORIZATION)
        || token(&headers).is_empty()
        || !app.user(&headers).await.is_some_and(|p| p["admin"] == true)
    {
        return denied();
    }
    let mut stop = STOP.subscribe();
    if *stop.borrow() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let Ok(slot) = WATCHERS.try_acquire() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let mut cmd = tokio::process::Command::new("docker");
    cmd.args(["--context", "default", "events", "--format", "{{.Type}}"]);
    for kind in ["container", "network", "image", "volume"] {
        cmd.arg("--filter").arg(format!("type={kind}"));
    }
    for action in [
        "create",
        "destroy",
        "start",
        "die",
        "pause",
        "unpause",
        "rename",
        "update",
        "remove",
        "pull",
        "tag",
        "untag",
        "delete",
        "connect",
        "disconnect",
        "health_status",
    ] {
        cmd.arg("--filter").arg(format!("event={action}"));
    }
    let Ok(mut proc) = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
    else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Some(pipe) = proc.stdout.take() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let (reader, mut writer) = tokio::io::duplex(128);
    tokio::spawn(async move {
        let _slot = slot;
        let mut events = BufReader::new(pipe).lines();
        let mut clock = tokio::time::interval(std::time::Duration::from_secs(2));
        let mut ticks = 0;
        let mut pending = false;
        if writer
            .write_all(b"retry: 10000\n: connected\n\n")
            .await
            .is_err()
        {
            return;
        }
        loop {
            tokio::select! {
                _ = stop.changed() => break,
                _ = clock.tick() => {
                    ticks += 1;
                    if !pending && ticks % 6 != 0 { continue }
                    if !app.user(&headers).await.is_some_and(|p| p["admin"] == true) { break }
                    let data: &[u8] = if pending { b"data: refresh\n\n" } else { b": keep-alive\n\n" };
                    let write = writer.write_all(data);
                    if !matches!(tokio::time::timeout(Duration::from_secs(5), write).await, Ok(Ok(()))) {
                        break
                    }
                    pending = false;
                }
                event = events.next_line() => {
                    if !matches!(event, Ok(Some(_))) { break }
                    pending = true;
                }
            }
        }
        let _ = proc.kill().await;
    });
    (
        [
            (header::CONTENT_TYPE, "text/event-stream"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(reader)),
    )
        .into_response()
}
