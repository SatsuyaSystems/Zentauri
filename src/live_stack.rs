//! Explicit opt-in integration test for a local Docker Engine and Compose v2.
//! Uses one UUID-named, offline project. No published ports, mounts or pulls.
use super::{Deploy, engine};
use serde_json::{Value, json};
use std::process::{Command, Stdio};
use uuid::Uuid;

const CONTEXT: &str = "default";
const IMAGE: &str = "node:24-bookworm-slim";

fn docker(args: &[&str]) -> Result<String, String> {
    let output = Command::new("docker")
        .args(["--context", CONTEXT])
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_owned());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

struct TestStack(String);

impl TestStack {
    fn yaml(&self, hostname: &str) -> String {
        format!(
            r#"services:
  probe:
    image: {IMAGE}
    pull_policy: never
    stop_grace_period: 1s
    command: ["node", "-e", "setInterval(()=>{{}},10000)"]
    hostname: {hostname}
    network_mode: none
    user: "1000:1000"
    read_only: true
    cpus: 0.25
    mem_limit: 128m
    labels:
      dev.zentauri.live-test: "{}"
"#,
            self.0
        )
    }

    fn ids(&self) -> Result<String, String> {
        docker(&[
            "container",
            "ls",
            "--all",
            "--quiet",
            "--no-trunc",
            "--filter",
            &format!("label=com.docker.compose.project={}", self.0),
            "--filter",
            &format!("label=dev.zentauri.live-test={}", self.0),
        ])
    }

    async fn inspect(&self, hostname: &str, state: &str) -> Value {
        let id = self.ids().unwrap();
        assert_eq!(id.lines().count(), 1, "expected exactly one test container");
        let response = engine::action(CONTEXT, "container.inspect", &json!({"id":id}))
            .await
            .unwrap();
        let data: Value = serde_json::from_str(response["text"].as_str().unwrap()).unwrap();
        assert_eq!(data["Id"], id);
        assert_eq!(data["Config"]["Hostname"], hostname);
        assert_eq!(data["HostConfig"]["NetworkMode"], "none");
        assert_eq!(data["State"]["Status"], state);
        data
    }
}

// Normal teardown is tested through deploy.remove. If a command or assertion fails
// midway, remove only containers with BOTH the generated Compose and owner labels.
// network_mode: none and the absence of mounts leave no project networks or volumes.
impl Drop for TestStack {
    fn drop(&mut self) {
        let cleanup = self.ids().and_then(|ids| {
            for id in ids.lines() {
                if id.len() != 64 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err("Unexpected test container ID".into());
                }
                docker(&["container", "rm", "--force", id])?;
            }
            Ok(())
        });
        if let Err(error) = cleanup {
            eprintln!("Cleanup failed for {}: {error}", self.0);
        }
    }
}

async fn reviewed(store: &mut Deploy, action: &str, mut args: Value) {
    args["action"] = json!(action);
    let current = store
        .action(CONTEXT, "deploy.details", &args)
        .await
        .unwrap();
    args["expectedRevision"] = current["currentRevision"].clone();
    let preview = store
        .action(CONTEXT, "deploy.preview", &args)
        .await
        .unwrap();
    args["review"] = preview["review"].clone();
    store
        .action(CONTEXT, &format!("deploy.{action}"), &args)
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "requires local Docker, Compose v2 and a cached node:24-bookworm-slim image"]
async fn compose_lifecycle() {
    docker(&["image", "inspect", "--format", "{{.Id}}", IMAGE])
        .expect("the test requires node:24-bookworm-slim already present locally");
    let dir = tempfile::tempdir().unwrap();
    let mut store = Deploy::open(dir.path()).unwrap();
    let stack = TestStack(format!("zentauri-test-{}", Uuid::new_v4().simple()));
    let name = json!({"name":stack.0});
    let first = stack.yaml("first");
    let second = stack.yaml("second");

    store
        .action(
            CONTEXT,
            "deploy.save",
            &json!({
                "name":stack.0,"source":"editor","yaml":first,"createOnly":true
            }),
        )
        .await
        .unwrap();
    let list = store.list(CONTEXT);
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert_eq!(list[0]["name"], stack.0);
    assert_eq!(list[0]["status"], "deployed");
    let initial = store
        .action(CONTEXT, "deploy.details", &name)
        .await
        .unwrap();
    let revision = initial["revision"].as_str().unwrap();
    assert!(!revision.is_empty());
    assert_eq!(initial["yaml"], first);
    assert_eq!(initial["history"].as_array().unwrap().len(), 1);
    let running = stack.inspect("first", "running").await;

    engine::action(CONTEXT, "stack.stop", &name).await.unwrap();
    stack.inspect("first", "exited").await;
    engine::action(CONTEXT, "stack.start", &name).await.unwrap();
    let started = stack.inspect("first", "running").await;
    engine::action(CONTEXT, "stack.restart", &name)
        .await
        .unwrap();
    let restarted = stack.inspect("first", "running").await;
    assert_eq!(restarted["Id"], running["Id"]);
    assert_ne!(
        started["State"]["StartedAt"],
        restarted["State"]["StartedAt"]
    );

    reviewed(
        &mut store,
        "save",
        json!({"name":stack.0,"source":"editor","yaml":second}),
    )
    .await;
    stack.inspect("second", "running").await;
    // Reopen storage so rollback also exercises the persisted revision metadata.
    let mut store = Deploy::open(dir.path()).unwrap();
    let updated = store
        .action(CONTEXT, "deploy.details", &name)
        .await
        .unwrap();
    assert_eq!(updated["yaml"], second);
    assert_ne!(updated["revision"], revision);
    assert_eq!(updated["history"].as_array().unwrap().len(), 2);
    assert_eq!(updated["history"][1]["revision"], revision);

    reviewed(
        &mut store,
        "rollback",
        json!({"name":stack.0,"revision":revision}),
    )
    .await;
    stack.inspect("first", "running").await;
    let restored = store
        .action(CONTEXT, "deploy.details", &name)
        .await
        .unwrap();
    assert_eq!(restored["revision"], revision);
    assert_eq!(restored["yaml"], first);
    assert_eq!(restored["history"][1]["revision"], updated["revision"]);

    reviewed(&mut store, "remove", name).await;
    assert!(stack.ids().unwrap().is_empty());
    assert_eq!(Deploy::open(dir.path()).unwrap().list(CONTEXT), json!([]));
}
