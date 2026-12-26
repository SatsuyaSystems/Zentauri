//! Short-lived, request-scoped deployment status. Never retain Docker output,
//! environment variables, stack definitions or credentials in the progress map.
use std::{
    collections::HashMap,
    future::Future,
    sync::{LazyLock, Mutex},
};
use tokio::io::AsyncReadExt;

type Key = (String, String, String);
static ACTIVE: LazyLock<Mutex<HashMap<Key, &'static str>>> = LazyLock::new(Default::default);
tokio::task_local! { static CURRENT: Key; }

struct Registration(Key);
impl Drop for Registration {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            active.remove(&self.0);
        }
    }
}

fn key(actor: &str, context: &str, request: &str) -> Option<Key> {
    (request.len() == 32 && request.bytes().all(|c| c.is_ascii_hexdigit()))
        .then(|| (actor.into(), context.into(), request.into()))
}

pub fn current(actor: &str, context: &str, request: &str) -> &'static str {
    key(actor, context, request)
        .and_then(|id| ACTIVE.lock().ok()?.get(&id).copied())
        .unwrap_or_default()
}

pub fn phase(text: &'static str) {
    let _ = CURRENT.try_with(|id| {
        if let Ok(mut active) = ACTIVE.lock()
            && let Some(value) = active.get_mut(id)
        {
            *value = text;
        }
    });
}

pub async fn follow<F: Future>(
    actor: &str,
    context: &str,
    request: &str,
    operation: F,
) -> F::Output {
    let registration = key(actor, context, request).and_then(|id| {
        let mut active = ACTIVE.lock().ok()?;
        if active.len() >= 128 || active.contains_key(&id) {
            return None;
        }
        active.insert(id.clone(), "Waiting for the deployment lock");
        Some(Registration(id))
    });
    if let Some(guard) = registration {
        CURRENT.scope(guard.0.clone(), operation).await
    } else {
        operation.await
    }
}

// Compose writes progress to stderr. Only recognize fixed operations without
// forwarding image names, server output or arbitrary (potentially secret) text.
fn status(line: &[u8]) -> Option<&'static str> {
    let words = std::str::from_utf8(line).ok()?.split_ascii_whitespace();
    for word in words {
        match word {
            "Waiting" => return Some("Waiting for Docker resources"),
            "Pulling" | "Downloading" => return Some("Downloading images"),
            "Extracting" | "Unpacking" => return Some("Unpacking image layers"),
            "Building" => return Some("Building images"),
            "Creating" | "Created" => return Some("Creating Docker resources"),
            "Recreating" | "Recreated" => return Some("Replacing containers"),
            "Starting" | "Started" => return Some("Starting containers"),
            "Stopping" | "Stopped" => return Some("Stopping containers"),
            "Removing" | "Removed" => return Some("Removing Docker resources"),
            _ => {}
        }
    }
    None
}

pub async fn watch(mut input: impl tokio::io::AsyncRead + Unpin) {
    let mut buffer = [0; 4096];
    let mut line = Vec::with_capacity(512);
    while let Ok(n) = input.read(&mut buffer).await {
        if n == 0 {
            break;
        }
        for &c in &buffer[..n] {
            if matches!(c, b'\r' | b'\n') {
                if let Some(text) = status(&line) {
                    phase(text);
                }
                line.clear();
            } else if line.len() < 512 {
                line.push(c);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn only_the_actor_and_context_can_poll_an_active_operation() {
        let id = "a".repeat(32);
        follow("owner", "local", &id, async {
            watch(&b" Image private-registry/app Pulling\nopaque token\n"[..]).await;
            assert_eq!(current("owner", "local", &id), "Downloading images");
            assert_eq!(current("other", "local", &id), "");
            assert_eq!(current("owner", "remote", &id), "");
            watch(&b" Container first Started\n"[..]).await;
            assert_eq!(current("owner", "local", &id), "Starting containers");
        })
        .await;
        assert_eq!(current("owner", "local", &id), "");
    }
}
