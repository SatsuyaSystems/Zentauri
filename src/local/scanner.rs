//! Optional, explicit local vulnerability scans. Docker exports an immutable ID;
//! Trivy receives only a private archive path and a pre-installed offline database.
use super::*;
use std::{
    env, fs,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};

const LIMIT: u64 = 8 * 1024 * 1024 * 1024;
const MAX_REPORT: u64 = 64 * 1024 * 1024;
const EXEC: &str =
    "The offline scan failed. Check Trivy compatibility, database files and available storage.";
const EXPORT: &str = "Could not export this image into private temporary storage. Check disk space and the local image ID.";
const STAGE: &str = "Private scanner staging is unavailable.";
const OFFLINE: &str = "Install a trusted Trivy executable and current offline vulnerability database on a supported Linux server.";
const SUPPORTED: bool = cfg!(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
));
static SCANS: Semaphore = Semaphore::const_new(1);

struct Installation {
    binary: PathBuf,
    cache: PathBuf,
    installed: bool,
    updated: Option<String>,
}
impl Installation {
    fn load() -> Self {
        let binary = env::var_os("ZENTAURI_TRIVY_BINARY")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                let local = PathBuf::from("/usr/local/bin/trivy");
                if local.is_file() {
                    local
                } else {
                    PathBuf::from("/usr/bin/trivy")
                }
            });
        let cache = env::var_os("ZENTAURI_TRIVY_CACHE")
            .or_else(|| env::var_os("TRIVY_CACHE_DIR"))
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                PathBuf::from(env::var_os("HOME").unwrap_or_default()).join(".cache/trivy")
            });
        let installed = binary.is_absolute()
            && binary
                .metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0);
        let db = cache.join("db/trivy.db");
        let meta = cache.join("db/metadata.json");
        let updated = if cache.is_absolute()
            && db.metadata().is_ok_and(|m| m.is_file() && m.len() > 0)
            && meta
                .metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= 16384)
        {
            fs::read(meta)
                .ok()
                .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
                .and_then(|m| {
                    field(&m, "UpdatedAt")
                        .parse::<jiff::Timestamp>()
                        .ok()
                        .map(|t| t.to_string())
                })
        } else {
            None
        };
        Self {
            binary,
            cache,
            installed,
            updated,
        }
    }
    fn ready(&self) -> bool {
        SUPPORTED && self.installed && self.updated.is_some()
    }
}
struct Private(PathBuf);
impl Drop for Private {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn save(ctx: &str, id: &str, path: &Path) -> Result<()> {
    if !engine::valid_name(ctx) {
        return Err(EXPORT.into());
    }
    let mut file = tokio::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(path)
        .await
        .map_err(|_| STAGE)?;
    let mut export = Command::new("docker")
        .args(["--context", ctx, "image", "save", id])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| EXPORT)?;
    let mut source = export.stdout.take().ok_or(EXPORT)?.take(LIMIT + 1);
    let count = tokio::io::copy(&mut source, &mut file)
        .await
        .map_err(|_| EXPORT)?;
    if count > LIMIT {
        return Err("This archive exceeds the 8 GiB offline scan limit.".into());
    }
    file.flush().await.map_err(|_| EXPORT)?;
    if count == 0 || !export.wait().await.is_ok_and(|s| s.success()) {
        return Err(EXPORT.into());
    }
    Ok(())
}

// The service can use Docker, but the scanner cannot open network or Unix
// sockets, even if a future scanner version tries to contact an update service.
// Fail closed if a Linux runtime forbids the additional process-local filter.
#[cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
fn deny_sockets() -> std::io::Result<()> {
    use nix::libc;
    let op = |code, jt, jf, k| libc::sock_filter { code, jt, jf, k };
    let mut filter = [
        op(0x20, 0, 0, 0), // BPF_LD | BPF_W | BPF_ABS: seccomp_data.nr
        op(0x15, 3, 0, libc::SYS_socket as u32),
        op(0x15, 2, 0, libc::SYS_connect as u32),
        op(0x15, 1, 0, libc::SYS_socketpair as u32),
        op(0x06, 0, 0, libc::SECCOMP_RET_ALLOW),
        op(0x06, 0, 0, libc::SECCOMP_RET_ERRNO | libc::EPERM as u32),
    ];
    let program = libc::sock_fprog {
        len: filter.len() as u16,
        filter: filter.as_mut_ptr(),
    };
    // SAFETY: all structures are stack-local and the kernel copies the filter
    // before returning. Only async-signal-safe child setup runs between fork/exec.
    unsafe {
        if libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0
            || libc::prctl(
                libc::PR_SET_SECCOMP,
                libc::SECCOMP_MODE_FILTER,
                &program as *const _,
                0,
                0,
            ) != 0
        {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(())
}
#[cfg(not(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
)))]
fn deny_sockets() -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

fn report(id: &str, raw: &[u8], updated: &str) -> Result<Value> {
    let data: Value = serde_json::from_slice(raw).map_err(|_| EXEC)?;
    if data["SchemaVersion"] != 2
        || !data.is_object()
        || !(data["Results"].is_null() || data["Results"].is_array())
    {
        return Err(EXEC.into());
    }
    const SEVERITIES: [&str; 5] = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"];
    let mut counts = [0usize; 5];
    let mut groups: [Vec<Value>; 5] = Default::default();
    let mut targets = 0;
    for target in data["Results"].as_array().into_iter().flatten() {
        if !matches!(field(target, "Class"), "os-pkgs" | "lang-pkgs") {
            continue;
        }
        targets += 1;
        if !target["Vulnerabilities"].is_null() && !target["Vulnerabilities"].is_array() {
            return Err(EXEC.into());
        }
        for issue in target["Vulnerabilities"].as_array().into_iter().flatten() {
            let rank = SEVERITIES
                .iter()
                .position(|v| *v == field(issue, "Severity"))
                .unwrap_or(4);
            counts[rank] += 1;
            if groups[rank].len() >= 1000 {
                continue;
            }
            let text = |key| {
                field(issue, key)
                    .chars()
                    .filter(|v| !v.is_control())
                    .take(160)
                    .collect::<String>()
            };
            groups[rank].push(json!({"id":text("VulnerabilityID"),"severity":SEVERITIES[rank],"package":text("PkgName"),
                "installed":text("InstalledVersion"),"fixed":text("FixedVersion")}));
        }
    }
    let findings = groups.into_iter().flatten().take(1000).collect::<Vec<_>>();
    Ok(
        json!({"id":id,"updated":updated,"targets":targets,"total":counts.iter().sum::<usize>(),
        "counts":SEVERITIES.into_iter().zip(counts).collect::<BTreeMap<_,_>>(),"findings":findings}),
    )
}

async fn scan(ctx: &str, id: &str, root: &Path, installation: &Installation) -> Result<Value> {
    let dir = root
        .canonicalize()
        .map_err(|_| STAGE)?
        .join(format!(".scan-{}", uuid::Uuid::new_v4()));
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&dir)
        .map_err(|_| STAGE)?;
    let temp = Private(dir);
    save(ctx, id, &temp.0.join("image.tar")).await?;
    let mut cmd = Command::new(&installation.binary);
    cmd.current_dir(&temp.0)
        .env_clear()
        .env("HOME", &temp.0)
        .env("TMPDIR", &temp.0)
        .env("TRIVY_CACHE_DIR", &installation.cache)
        .env("TRIVY_DISABLE_TELEMETRY", "true")
        .env("TRIVY_SKIP_VERSION_CHECK", "true")
        .env("TRIVY_SKIP_CHECK_UPDATE", "true")
        .args([
            "image",
            "--input",
            "image.tar",
            "--scanners",
            "vuln",
            "--offline-scan",
            "--skip-db-update",
            "--skip-java-db-update",
            "--cache-backend",
            "memory",
            "--no-progress",
            "--timeout",
            "5m",
            "--format",
            "json",
        ])
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // SAFETY: deny_sockets only operates on the isolated child, without
    // locking or allocating. No untrusted arguments can alter the executable.
    unsafe {
        cmd.pre_exec(deny_sockets);
    }
    let mut child = cmd.spawn().map_err(|_| EXEC)?;
    let mut body = Vec::new();
    child
        .stdout
        .take()
        .ok_or(EXEC)?
        .take(MAX_REPORT + 1)
        .read_to_end(&mut body)
        .await
        .map_err(|_| EXEC)?;
    if body.len() as u64 > MAX_REPORT {
        return Err("Trivy report exceeded the 64 MiB limit.".into());
    }
    if !child.wait().await.is_ok_and(|s| s.success()) {
        return Err(EXEC.into());
    }
    report(id, &body, installation.updated.as_deref().ok_or(OFFLINE)?)
}

pub(super) async fn action(ctx: &str, op: &str, a: &Value, root: &Path) -> Result<Value> {
    let install = Installation::load();
    if op == "local.scannerStatus" {
        return Ok(
            json!({"ready":install.ready(),"database":install.updated.is_some(),"installed":install.installed,"updated":install.updated}),
        );
    }
    let id = images::pinned(a)?;
    if op != "local.scanImage" || a["confirm"] != id {
        return Err("Confirm the selected local image ID.".into());
    }
    if !install.ready() {
        return Err(OFFLINE.into());
    }
    let _guard = SCANS
        .try_acquire()
        .map_err(|_| "Another image scan is in progress.")?;
    timeout(Duration::from_secs(600), scan(ctx, id, root, &install))
        .await
        .map_err(|_| "Image scan timed out.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_raw_scanner_material() {
        let raw=br#"{"SchemaVersion":2,"ArtifactName":"sensitive","Results":[{"Class":"os-pkgs","Target":"sensitive","Vulnerabilities":[{"Severity":"LOW","Description":"sensitive"},{"Severity":"HIGH","PkgName":"hello","VulnerabilityID":"CVE-fixture"}]}]}"#;
        let result = report("id", raw, "time").unwrap();
        assert_eq!(result["total"], 2);
        assert_eq!(result["findings"][0]["package"], "hello");
        assert!(!result.to_string().contains("sensitive"));
        assert!(report("id", b"{}", "now").is_err());
    }
}
