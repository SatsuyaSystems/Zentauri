//! Linux hardware visible to this service. Never attribute the server's devices
//! to an SSH/TCP context. The optional helper is explicitly started by an admin.
use super::*;
use crate::workloads::{DIRECT_FILES, DIRECT_NODES};
use std::{
    fs,
    path::Path,
    time::{Duration, Instant},
};
use tokio::{sync::Mutex, time::timeout};

const QUERY: &str = "--query-gpu=index,name,uuid,pci.bus_id,driver_version,memory.total,memory.used,utilization.gpu,temperature.gpu,power.draw,power.limit,compute_cap";
const FORMAT: &str = "--format=csv,noheader,nounits";
// The helper runs no user-supplied executable. Pin a known glibc image and
// require it to be cached. Nothing is pulled when viewing or testing GPUs.
const HELPER: &str = "node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202";
const SESSION: u64 = 120;
struct Test {
    id: String,
    mode: String,
    started: Instant,
}
static TESTS: Mutex<BTreeMap<String, Test>> = Mutex::const_new(BTreeMap::new());

async fn local(ctx: &str) -> Result<()> {
    if !engine::valid_name(ctx) {
        return Err("Select a Docker environment.".into());
    }
    let endpoint = run(
        None,
        &[
            "context",
            "inspect",
            ctx,
            "--format",
            r#"{{(index .Endpoints "docker").Host}}"#,
        ],
        None,
        8,
    )
    .await?
    .0;
    if !matches!(
        endpoint.trim(),
        "unix:///var/run/docker.sock" | "unix:///run/docker.sock"
    ) {
        return Err(
            "Hardware discovery is available only through the local Linux Docker socket.".into(),
        );
    }
    Ok(())
}

fn file(base: &Path, rel: &str) -> String {
    fs::read_to_string(base.join(rel))
        .unwrap_or_default()
        .trim()
        .chars()
        .filter(|v| !v.is_control())
        .take(128)
        .collect()
}
fn entries(path: &str) -> Vec<std::path::PathBuf> {
    let mut list = fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .map(|d| d.path())
        .take(1024)
        .collect::<Vec<_>>();
    list.sort();
    list
}
fn devices() -> Value {
    let mut pci = vec![];
    for p in entries("/sys/bus/pci/devices") {
        let id = file(&p, "device");
        let vendor = file(&p, "vendor");
        if id.is_empty() || vendor.is_empty() {
            continue;
        }
        let driver = fs::read_link(p.join("driver"))
            .ok()
            .and_then(|path| Some(path.file_name()?.to_str()?.to_owned()));
        pci.push(json!({"address":p.file_name().unwrap_or_default().to_string_lossy(),"id":id,"vendor":vendor,"class":file(&p,"class"),"driver":driver}));
    }
    let mut disks = vec![];
    for p in entries("/sys/block") {
        let name = p.file_name().unwrap_or_default().to_string_lossy();
        if !p.join("device").exists() || name.starts_with("sr") {
            continue;
        }
        let size = file(&p, "size")
            .parse::<u64>()
            .ok()
            .and_then(|n| n.checked_mul(512));
        disks.push(json!({"name":name,"size":size,"model":file(&p,"device/model"),"vendor":file(&p,"device/vendor"),
            "rotational":file(&p,"queue/rotational")=="1","readOnly":file(&p,"ro")=="1","removable":file(&p,"removable")=="1","sector":file(&p,"queue/logical_block_size")}));
    }
    json!({"pci":pci,"disks":disks,"helper":HELPER})
}

fn sample(raw: &str) -> Vec<Value> {
    let mut gpus = BTreeMap::new();
    for row in raw.lines() {
        let c = row.split(',').map(str::trim).collect::<Vec<_>>();
        if c.len() != 12
            || c[0].parse::<u16>().is_err()
            || !c[2].starts_with("GPU-")
            || !engine::valid_name(c[2])
        {
            continue;
        }
        let number = |i: usize| {
            c[i].parse::<f64>()
                .ok()
                .filter(|n| n.is_finite() && *n >= 0.)
        };
        gpus.insert(c[0],json!({"index":c[0],"name":c[1],"uuid":c[2],"pci":c[3],"driver":c[4],"total":number(5),"used":number(6),
            "utilization":number(7),"temperature":number(8),"power":number(9),"limit":number(10),"compute":c[11]}));
    }
    gpus.into_values().take(64).collect()
}

fn proc_gpus() -> Vec<Value> {
    let mut values = vec![];
    for dir in entries("/proc/driver/nvidia/gpus") {
        let Ok(raw) = fs::read_to_string(dir.join("information")) else {
            continue;
        };
        let prop = |key: &str| {
            raw.lines()
                .find_map(|s| {
                    s.split_once(':')
                        .filter(|(k, _)| *k == key)
                        .map(|(_, v)| v.trim())
                })
                .unwrap_or_default()
        };
        let uuid = prop("GPU UUID");
        if uuid.starts_with("GPU-") && engine::valid_name(uuid) {
            values.push(json!({"uuid":uuid,"index":prop("Device Minor"),"name":prop("Model"),"pci":prop("Bus Location")}));
        }
    }
    values
}

fn command(mode: &str) -> Result<Vec<String>> {
    let mut args = [
        "run",
        "--detach",
        "--rm",
        "--pull=never",
        "--network=none",
        "--read-only",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--pids-limit=32",
        "--memory=128m",
        "--log-driver=json-file",
        "--log-opt=max-size=1m",
        "--log-opt=max-file=1",
        "--label=io.zentauri.protected=true",
        "--label=io.zentauri.gpu-check=true",
        "--entrypoint=/usr/bin/timeout",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect::<Vec<_>>();
    match mode {
        "runtime" => args.push("--gpus=all".into()),
        "direct" => {
            for device in DIRECT_NODES {
                args.push(format!("--device={device}:{device}:rw"))
            }
            for path in DIRECT_FILES {
                args.push(format!("--mount=type=bind,src={path},dst={path},readonly"))
            }
        }
        _ => return Err("Choose NVIDIA direct or Docker GPU runtime.".into()),
    }
    args.extend(
        [
            HELPER,
            "--kill-after=3s",
            "120s",
            "/usr/bin/nvidia-smi",
            QUERY,
            FORMAT,
            "--loop=3",
        ]
        .into_iter()
        .map(str::to_owned),
    );
    Ok(args)
}

async fn session(ctx: &str, op: &str, a: &Value) -> Result<Value> {
    let mut tests = TESTS.lock().await;
    tests.retain(|_, t| t.started.elapsed().as_secs() < SESSION + 5);
    if op == "local.gpuStop" {
        let test = tests.get(ctx).ok_or("The GPU test has already ended.")?;
        if a["session"] != test.id {
            return Err("The GPU test has changed. Refresh first.".into());
        }
        // Never use a client-supplied container ID for stop or logs.
        run(
            Some(ctx),
            &["container", "stop", "-t", "2", &test.id],
            None,
            10,
        )
        .await
        .map_err(|_| "The GPU test is no longer available. Refresh to check its state.")?;
        tests.remove(ctx);
        return Ok(json!({}));
    }
    if tests.contains_key(ctx) {
        return Err("A GPU test is already running. Wait for it to finish.".into());
    }
    if a["confirm"] != "TEST GPU" {
        return Err("Confirm the isolated GPU test.".into());
    }
    let mode = field(a, "mode");
    policy::check_image(HELPER)?;
    let args = command(mode)?;
    let out=run(Some(ctx),&args,None,20).await.map_err(|_|"Cannot start the GPU test. Check the cached helper image, device files and Docker runtime. No image was pulled.")?.0;
    let id = out.trim();
    if !engine::full_id(id) {
        return Err("The GPU test did not return a container ID. Check Docker.".into());
    }
    tests.insert(
        ctx.to_owned(),
        Test {
            id: id.into(),
            mode: mode.into(),
            started: Instant::now(),
        },
    );
    Ok(json!({"session":id}))
}

async fn telemetry(ctx: &str) -> Result<Value> {
    let active = {
        let mut tests = TESTS.lock().await;
        tests.retain(|_, t| t.started.elapsed().as_secs() < SESSION + 5);
        tests
            .get(ctx)
            .map(|t| (t.id.clone(), t.mode.clone(), t.started.elapsed().as_secs()))
    };
    if let Some((id, mode, seconds)) = active {
        let output = read(ctx, &["logs", "--tail", "64", &id]).await;
        let gpus = sample(output.as_deref().unwrap_or_default());
        if output.is_err() && seconds > 2 {
            let mut tests = TESTS.lock().await;
            if tests.get(ctx).is_some_and(|t| t.id == id) {
                tests.remove(ctx);
            }
            if seconds < SESSION - 2 {
                return Err("The GPU test exited before reporting metrics. Verify NVIDIA drivers and device access.".into());
            }
        } else {
            return Ok(
                json!({"gpus":gpus,"source":mode,"running":true,"session":id,"seconds":SESSION.saturating_sub(seconds)}),
            );
        }
    }
    let native = tokio::process::Command::new("/usr/bin/nvidia-smi")
        .args([QUERY, FORMAT])
        .kill_on_drop(true)
        .output();
    if let Ok(Ok(out)) = timeout(Duration::from_secs(5), native).await
        && out.status.success()
    {
        let gpus = sample(&String::from_utf8_lossy(&out.stdout));
        if !gpus.is_empty() {
            return Ok(json!({"gpus":gpus,"running":false,"source":"native"}));
        }
    }
    let gpus = tokio::task::spawn_blocking(proc_gpus)
        .await
        .unwrap_or_default();
    Ok(
        json!({"source":"driver","running":false,"gpus":gpus,"status":"Live NVIDIA metrics are unavailable to this service. Start an isolated Docker test to check device access."}),
    )
}

pub(super) async fn action(ctx: &str, op: &str, a: &Value) -> Result<Value> {
    local(ctx).await?;
    match op {
        "local.hardware" => tokio::task::spawn_blocking(devices)
            .await
            .map_err(|_| "Could not enumerate Linux devices.".into()),
        "local.gpus" => telemetry(ctx).await,
        "local.gpuTest" | "local.gpuStop" => session(ctx, op, a).await,
        _ => Err("Unknown hardware operation.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parsing_handles_incomplete_metrics() {
        let g = sample(
            "notice\n0, NVIDIA Example, GPU-abc, 0000:01:00.0, 555, 12288, 123, 32, 50, [N/A], 90, 8.6\n",
        );
        assert_eq!(g.len(), 1);
        assert!(g[0]["power"].is_null());
        assert_eq!(g[0]["used"], 123.0);
    }
    #[test]
    fn helper_has_fixed_scope() {
        let v = command("direct").unwrap();
        assert_eq!(
            v.iter()
                .filter(|s| s.starts_with("--mount=") && s.ends_with(",readonly"))
                .count(),
            4
        );
        for key in [
            "--pull=never",
            "--rm",
            "--read-only",
            "--cap-drop=ALL",
            "--network=none",
            "--security-opt=no-new-privileges",
        ] {
            assert!(v.iter().any(|e| e == key))
        }
        assert!(!v.iter().any(|e| e.contains("privileged")));
        assert!(command("custom").is_err());
    }
}
