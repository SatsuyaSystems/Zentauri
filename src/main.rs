mod access;
mod agent_link;
#[cfg(test)]
mod api_tests;
mod archives;
mod assist6;
mod clean6;
mod config_backup;
mod console;
mod control;
mod controller_update;
mod data6;
mod deploy;
mod directory;
mod engine;
mod enrollment;
mod events6;
mod governance;
mod home;
mod infra6;
mod inspector;
mod integrations;
mod kube;
#[cfg(test)]
mod live_stack;
mod local;
mod metrics;
mod monitor;
mod omni;
mod policy;
mod portal;
mod progress;
mod recovery;
mod resilience;
mod runtime6;
mod sites;
mod sso;
mod storage;
mod studio;
mod swarm;
mod timeline;
mod tools;
mod transfer;
mod updates;
mod vault;
mod workloads;

use access::Access;
use axum::{
    Json, Router,
    extract::{ConnectInfo, DefaultBodyLimit, Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use deploy::Deploy;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    env, fs,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::Mutex as AsyncMutex;
use tower_http::set_header::SetResponseHeaderLayer;
use uuid::Uuid;

type Shared = Arc<App>;
type InFlight = tokio::sync::OnceCell<Result<Value, String>>;

fn flag(key: &str) -> Result<bool, String> {
    match env::var_os(key).as_deref().map(|s| s.to_str()) {
        None | Some(Some("0" | "")) => Ok(false),
        Some(Some("1")) => Ok(true),
        _ => Err(format!("{key} must be 0 or 1.")),
    }
}

struct App {
    switches: access::security::Switches,
    accounts: Arc<Mutex<Access>>,
    deploy: AsyncMutex<Deploy>,
    enrollment: AsyncMutex<enrollment::Enrollment>,
    governance: AsyncMutex<governance::Governance>,
    metrics: Arc<metrics::Metrics>,
    monitor: monitor::Monitor,
    readings: Mutex<std::collections::HashMap<String, std::sync::Weak<InFlight>>>,
    setup_key: String,
    setup_path: PathBuf,
    secure: bool,
    sso: Option<sso::Sso>,
    directory: Option<directory::Directory>,
    git_only: bool,
    maintenance: bool,
}

impl App {
    fn open(dir: PathBuf) -> Result<Self, String> {
        let secure = flag("ZENTAURI_SECURE_COOKIE")?;
        let maintenance = flag("ZENTAURI_MAINTENANCE")?;
        let git_only = flag("ZENTAURI_GIT_ONLY")?;
        let sso = sso::Sso::from_env()?;
        let directory = directory::Directory::open()?;
        if directory.is_some() && !secure {
            return Err("LDAP requires HTTPS and ZENTAURI_SECURE_COOKIE=1.".into());
        }
        if sso.is_some() && !secure {
            return Err("Enable ZENTAURI_SECURE_COOKIE=1 with the trusted SSO proxy.".into());
        }
        policy::Policy::from_env()?;
        if !dir.exists() {
            let mut options = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                options.mode(0o700);
            }
            options
                .recursive(true)
                .create(&dir)
                .map_err(|e| e.to_string())?;
        }
        let schema = dir.join("state-format.json");
        if schema
            .try_exists()
            .map_err(|_| "Cannot check the data format.")?
        {
            let raw = fs::read(&schema).map_err(|_| "Cannot read the data format.")?;
            if serde_json::from_slice::<Value>(&raw).ok() != Some(json!({"format":1})) {
                return Err("Unknown controller data format. Use a compatible release or restore a verified backup.".into());
            }
        }
        let accounts = Access::open(&dir)?;
        vault::initialize(&dir)?;
        let setup_path = dir.join("setup-token");
        let setup_key = Uuid::new_v4().simple().to_string();
        if accounts.setup_required() {
            if maintenance
                || [
                    "audit.json",
                    "registry-profiles.json",
                    "governance.json",
                    "enrollment.json",
                    "workloads.json",
                    "storage.json",
                    "game-schedules.json",
                    "game-maintenance.json",
                    "game-commands.json",
                    "game-alerts.json",
                    "secrets.json",
                    "passkeys.json",
                    "portal.json",
                    "player-links.json",
                    "control.sqlite3",
                    "workflows.json",
                    "automation.json",
                    "updates.json",
                    "config-backup.json",
                ]
                .iter()
                .any(|f| dir.join(f).exists())
                || [
                    "deployments",
                    "helm",
                    "metrics",
                    "volume-archives",
                    "game-archives",
                ]
                .iter()
                .any(|d| fs::read_dir(dir.join(d)).is_ok_and(|mut items| items.next().is_some()))
            {
                return Err("Administrator records missing. Check the data mount and restore access.json before starting this installation.".into());
            }
            let mut options = fs::OpenOptions::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            use std::io::Write;
            let temp = dir.join(format!(".setup-{}", Uuid::new_v4()));
            let mut file = options
                .write(true)
                .create_new(true)
                .open(&temp)
                .map_err(|e| e.to_string())?;
            writeln!(file, "{setup_key}").map_err(|e| e.to_string())?;
            fs::rename(temp, &setup_path).map_err(|e| e.to_string())?;
            println!(
                "Open Connect Docker in the dashboard. Your single-use setup code is in {}",
                setup_path.display()
            );
        }
        let service = Self {
            switches: accounts.switches.clone(),
            accounts: Arc::new(Mutex::new(accounts)),
            deploy: AsyncMutex::new(Deploy::open(&dir)?),
            enrollment: AsyncMutex::new(enrollment::Enrollment::open(&dir)?),
            governance: AsyncMutex::new(governance::Governance::open(&dir)?),
            metrics: Arc::new(metrics::Metrics::open(&dir)?),
            monitor: monitor::Monitor::open()?,
            setup_key,
            setup_path,
            readings: Mutex::default(),
            secure,
            sso,
            directory,
            git_only,
            maintenance,
        };
        if !schema.exists() {
            access::save_json(
                schema.parent().unwrap(),
                "state-format.json",
                &json!({"format":1}),
            )?;
        }
        Ok(service)
    }

    // Concurrent dashboard requests share one CLI inventory read per context.
    // The last waiter drops the result, so the next refresh sees new changes.
    async fn inventory(&self, context: &str) -> Result<Value, String> {
        let reading = {
            let mut active = self.readings.lock().map_err(|_| "Inventory unavailable.")?;
            active.retain(|_, r| r.strong_count() > 0);
            let slot = active.entry(context.to_owned()).or_default();
            slot.upgrade().unwrap_or_else(|| {
                let read = Arc::new(InFlight::new());
                *slot = Arc::downgrade(&read);
                read
            })
        };
        reading
            .get_or_init(|| async {
                let mut data = engine::snapshot(context).await?;
                let metrics = self.metrics.clone();
                let timeline_root = self.root().to_path_buf();
                let ctx = context.to_owned();
                tokio::task::spawn_blocking(move || {
                    if timeline::record(
                        &timeline_root,
                        &ctx,
                        &data,
                        jiff::Timestamp::now().as_second(),
                    )
                    .is_err()
                    {
                        data["warnings"]
                            .as_array_mut()
                            .unwrap()
                            .push(json!("Could not store container history."));
                    }
                    match metrics.record(&ctx, &data) {
                        Ok(history) => data["history"] = history,
                        Err(err) => {
                            eprintln!("Metric history unavailable: {err}");
                            data["warnings"].as_array_mut().unwrap().push(json!(
                                "Could not save metric history. Check server storage."
                            ));
                        }
                    }
                    Ok(data)
                })
                .await
                .map_err(|_| "Inventory task failed.")?
            })
            .await
            .clone()
    }

    // Password hashing and atomic file commits must stay off Tokio's worker threads.
    async fn access<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Access) -> T + Send + 'static,
    ) -> T {
        let accounts = self.accounts.clone();
        tokio::task::spawn_blocking(move || {
            f(&mut accounts.lock().expect("Account state unavailable"))
        })
        .await
        .expect("Account task failed")
    }

    async fn user(&self, headers: &HeaderMap) -> Option<Value> {
        if let Some(secret) = headers.get(header::AUTHORIZATION) {
            if !token(headers).is_empty()
                || headers.get_all(header::AUTHORIZATION).iter().count() != 1
            {
                return None;
            }
            let secret = secret.to_str().ok()?.strip_prefix("Bearer ")?.to_owned();
            return self.access(move |a| a.bearer(&secret)).await;
        }
        let token = token(headers);
        let assertion = if token.starts_with("sso_") {
            let proxy = self.sso.as_ref()?;
            let identity = proxy.authenticate(headers).ok()??;
            Some((identity, proxy.claims(headers).ok()?))
        } else {
            None
        };
        self.access(move |accounts| {
            let user = accounts.user(&token)?;
            if let Some((identity, claims)) = assertion {
                let name = field(&user, "name");
                let valid = match claims {
                    Some((provider, teams)) => {
                        name == identity && accounts.external_matches(&provider, &identity, &teams)
                    }
                    None => name.eq_ignore_ascii_case(&identity) && user["provider"].is_null(),
                };
                if !valid {
                    accounts.logout(&token);
                    return None;
                }
            }
            Some(user)
        })
        .await
    }

    async fn log(
        &self,
        user: &str,
        op: &str,
        context: &str,
        target: &str,
        success: bool,
        ip: &str,
    ) {
        let [user, op, context, target, ip] = [user, op, context, target, ip].map(str::to_owned);
        self.access(move |a| a.record(&user, &op, &context, &target, success, &ip))
            .await;
    }

    async fn sync_directory(&self, mut stopping: tokio::sync::watch::Receiver<bool>) {
        let Some(directory) = &self.directory else {
            return;
        };
        loop {
            tokio::select! {
                _=stopping.changed()=>return,
                _=tokio::time::sleep(Duration::from_secs(60))=>{}
            }
            for (name, result) in directory.reconcile(self.accounts.clone()).await {
                self.log(
                    "Directory",
                    "directory.reconcile",
                    "",
                    &name,
                    result.is_ok(),
                    "scheduler",
                )
                .await;
            }
        }
    }

    async fn enforce(&self, mut stopping: tokio::sync::watch::Receiver<bool>) {
        loop {
            tokio::select! {
                _=stopping.changed()=>return,
                _=tokio::time::sleep(Duration::from_secs(60))=>{}
            }
            let mut governance = self.governance.lock().await;
            let groups = self.access(|a| a.groups()).await;
            let attempts = governance.reconcile(&groups).await;
            drop(governance);
            for (context, name, result) in attempts {
                self.log(
                    "Governance",
                    "governance.reconcile",
                    &context,
                    &name,
                    result.is_ok(),
                    "scheduler",
                )
                .await;
            }
        }
    }

    fn root(&self) -> &std::path::Path {
        self.setup_path.parent().expect("data directory")
    }

    fn unrestricted(&self) -> bool {
        self.switches.editing()
            && !self.git_only
            && !self.maintenance
            && policy::Policy::from_env().is_ok_and(|p| !p.active())
    }

    async fn scheduled(&self, mut stopping: tokio::sync::watch::Receiver<bool>) {
        loop {
            tokio::select! {
                _=stopping.changed()=>return,
                _=control::SCHEDULE.notified()=>{}
                _=tokio::time::sleep(Duration::from_secs(60))=>{}
            }
            if self.access(|a| a.setup_required()).await {
                continue;
            }
            if !control::maintenance(self.root()) && self.unrestricted() {
                clean6::tick(self).await;
                data6::tick(self).await;
                infra6::tick(self).await;
            }
            if self.unrestricted() {
                runtime6::tick(self).await;
            }
            studio::tick(self).await;
            if self.unrestricted()
                && !control::maintenance(self.root())
                && let Err(error) = local::tick(self.root()).await
            {
                eprintln!("Image cleanup failed: {error}");
            }
            if let Some(result) = config_backup::tick(self.root()).await {
                self.log(
                    "Backup",
                    "backup.scheduled",
                    "",
                    "",
                    result.is_ok(),
                    "scheduler",
                )
                .await;
            }
            inspector::tick(self).await;
            tools::tick(self).await;
            portal::tick(self).await;
            resilience::tick(self).await;
            if control::maintenance(self.root()) {
                continue;
            }
            archives::tick(self).await;
            if self.unrestricted() && storage::game::tick_maintenance(self.root()).await.is_err() {
                self.log(
                    "Games",
                    "storage.gameMaintenance",
                    "",
                    "",
                    false,
                    "scheduler",
                )
                .await;
            }
            if updates::tick(self.root()).await.is_err() {
                self.log("Updates", "updates.tick", "", "", false, "scheduler")
                    .await;
            }
            if !self.git_only
                && !flag("ZENTAURI_RESTRICT_COMPOSE").unwrap_or(true)
                && storage::tick(self.root()).await.is_err()
            {
                self.log("Storage", "storage.tick", "", "", false, "scheduler")
                    .await;
            }
        }
    }

    async fn background(&self, mut stopping: tokio::sync::watch::Receiver<bool>) {
        loop {
            tokio::select! {
                _=stopping.changed()=>return,
                _=tokio::time::sleep(Duration::from_secs(60))=>{}
            }
            if control::maintenance(self.root()) {
                continue;
            }
            let results = self.deploy.lock().await.poll().await;
            for (context, name, result) in results {
                self.log(
                    "GitOps",
                    "deploy.poll",
                    &context,
                    &name,
                    result.is_ok(),
                    "scheduler",
                )
                .await;
            }
        }
    }
}

fn token(headers: &HeaderMap) -> String {
    headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| {
            s.split(';')
                .find_map(|p| p.trim().strip_prefix("zentauri="))
        })
        .unwrap_or_default()
        .to_owned()
}

fn trusted(headers: &HeaderMap) -> bool {
    if !headers.get("x-zentauri").is_some_and(|h| h == "1")
        || headers
            .get("sec-fetch-site")
            .is_some_and(|v| v != "same-origin" && v != "none")
    {
        return false;
    }
    if let Some(origin) = headers.get(header::ORIGIN) {
        let Ok(origin) = origin.to_str() else {
            return false;
        };
        let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) else {
            return false;
        };
        return origin == format!("http://{host}") || origin == format!("https://{host}");
    }
    true
}

fn fail(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({"error":message}))).into_response()
}
fn denied() -> Response {
    fail(
        StatusCode::FORBIDDEN,
        "You do not have permission for this action.",
    )
}

async fn session(State(app): State<Shared>, headers: HeaderMap) -> Json<Value> {
    let user = app.user(&headers).await;
    let setup = app.access(|a| a.setup_required()).await;
    let mut contexts = vec![];
    let mut discovery_failed = false;
    let mut summaries = Vec::new();
    if let Some(ref profile) = user {
        match engine::contexts().await {
            Ok(available) => contexts = available,
            Err(_) => discovery_failed = true,
        }
        contexts.retain(|c| profile["admin"] == true || profile["grants"][c].is_string());
        let groups = app.access(|a| a.groups()).await;
        for g in groups.as_array().into_iter().flatten() {
            let visible: Vec<_> = contexts
                .iter()
                .filter(|c| {
                    g["contexts"]
                        .as_array()
                        .is_some_and(|assigned| assigned.iter().any(|item| item == *c))
                })
                .collect();
            if !visible.is_empty() {
                summaries.push(json!({"name":g["name"],"tags":g["tags"],"contexts":visible}));
            }
        }
    }
    Json(json!({
        "setup": setup,
        "maintenance":app.maintenance,
        "editing":app.switches.editing(),"exec":app.interactive(false),"attach":app.interactive(true),
        "monitored":contexts.iter().filter(|c|app.monitor.contexts.contains(c)).collect::<Vec<_>>(),
        "packaged": env::var("ZENTAURI_DATA").as_deref()==Ok("/data"),
        "user": user,
        "contexts": contexts,
        "discoveryFailed":discovery_failed,
        "sso": app.sso.is_some() && !app.maintenance,
        "directory": app.directory.is_some() && !app.maintenance,
        "groups":summaries,
        "gitOnly": app.git_only,
        "changeControl": user.is_some() && env::var_os("ZENTAURI_CHANGE_FILE").is_some(),
        "limits": env::var("ZENTAURI_REQUIRE_LIMITS").as_deref()==Ok("1"),
        "restricted": env::var("ZENTAURI_RESTRICT_COMPOSE").as_deref()==Ok("1"),
        "registries": if user.is_some() { env::var("ZENTAURI_REGISTRIES").ok() } else {None}
    }))
}

async fn auth(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    if !trusted(&headers) {
        return denied();
    }
    let ip = addr.ip().to_string();
    let method = body["method"].as_str().unwrap_or_default();
    // A persisted audit log without access.json indicates an incomplete restore.
    // Do not write login attempts or contact a directory before first setup.
    if matches!(method, "login" | "ldap") && app.access(|a| a.setup_required()).await {
        return denied();
    }
    let ttl = app.access(|a| a.session_seconds()).await;
    let cookie = |token: &str| {
        let life = if token.is_empty() { 0 } else { ttl };
        let secure = if app.secure { "; Secure" } else { "" };
        (
            [(
                header::SET_COOKIE,
                format!(
                    "zentauri={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={life}{secure}"
                ),
            )],
            Json(json!({})),
        )
            .into_response()
    };
    let agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    if method.starts_with("device.") {
        if headers.contains_key(header::AUTHORIZATION)
            || app.maintenance
            || (method.starts_with("device.secret") && !app.unrestricted())
            || (!matches!(method, "device.login" | "device.finishLogin")
                && app.user(&headers).await.is_none())
            || app.access(|a| a.setup_required()).await
        {
            return denied();
        }
        let origin = headers
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        let current = token(&headers);
        let kind = method.to_string();
        let result = app
            .access(move |a| {
                let before = a.user(&current);
                let res = a.devices(body, &current, &ip, &origin, &agent);
                if matches!(
                    kind.as_str(),
                    "device.finishRegister"
                        | "device.factorEnable"
                        | "device.factorDisable"
                        | "device.elevate"
                        | "device.endElevation"
                        | "device.remove"
                        | "device.revoke"
                        | "device.secretSave"
                        | "device.secretRead"
                        | "device.secretRemove"
                ) && let Some(actor) = before
                {
                    a.record(field(&actor, "name"), &kind, "", "", res.is_ok(), &ip);
                }
                res
            })
            .await;
        return match result {
            Ok((_, Some(t))) => cookie(&t),
            Ok((v, None)) => Json(v).into_response(),
            Err(e) => fail(StatusCode::BAD_REQUEST, &e),
        };
    }
    if method == "logout" {
        let current = token(&headers);
        app.access(move |a| {
            if let Some(user) = a.user(&current) {
                a.record(field(&user, "name"), "auth.logout", "", "", true, &ip);
                a.logout(&current);
            }
        })
        .await;
        return cookie("");
    }
    let username = field(&body, "username").to_owned();
    let password = field(&body, "password").to_owned();
    let otp = field(&body, "otp").to_owned();
    let result = match method {
        "setup" => {
            if field(&body, "code").trim() != app.setup_key {
                return fail(
                    StatusCode::FORBIDDEN,
                    "Invalid setup code. Read the current setup-token file on the server.",
                );
            }
            let result = app
                .access(move |a| {
                    a.setup(&username, &password)?;
                    a.record(&username, "auth.setup", "", "", true, &ip);
                    a.issue_session(&username, false)
                })
                .await;
            if result.is_ok() {
                let _ = fs::remove_file(&app.setup_path);
            }
            result
        }
        "ldap" if !app.maintenance => {
            let Some(provider) = &app.directory else {
                return denied();
            };
            let identity = provider.login(&username, &password, &ip).await;
            let source = provider.provider();
            app.access(move |a| {
                let result = identity
                    .as_ref()
                    .map_err(String::clone)
                    .and_then(|(name, teams)| {
                        a.sync_external(&source, name, teams).map_err(|_| {
                            "Directory sign-in failed. Check your credentials and team access."
                                .to_owned()
                        })
                    });
                let who = identity
                    .as_ref()
                    .map(|(n, _)| n.as_str())
                    .unwrap_or("Anonymous");
                a.record(who, "auth.ldap", "", "", result.is_ok(), &ip);
                result
            })
            .await
        }
        "login" => {
            app.access(move |a| {
                let result = a.login_factor(&username, &password, &ip, &otp);
                let name = result.as_ref().ok().and_then(|t| a.user(t));
                a.record(
                    name.as_ref()
                        .map(|u| field(u, "name"))
                        .unwrap_or("Anonymous"),
                    "auth.login",
                    "",
                    "",
                    result.is_ok(),
                    &ip,
                );
                result
            })
            .await
        }
        _ => return denied(),
    };
    match result {
        Ok(token) => {
            let copy = token.clone();
            app.access(move |a| a.describe_device(&copy, &agent)).await;
            cookie(&token)
        }
        Err(e) => fail(StatusCode::BAD_REQUEST, &e),
    }
}

async fn sso_login(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    if !trusted(&headers) {
        return denied();
    }
    if app.maintenance || app.access(|a| a.setup_required()).await {
        return denied();
    }
    let Some(sso) = app.sso.as_ref() else {
        return denied();
    };
    let Ok(Some(user)) = sso.authenticate(&headers) else {
        return denied();
    };
    let agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let Ok(claims) = sso.claims(&headers) else {
        return denied();
    };
    let result = app
        .access(move |a| {
            let result = match claims {
                None => a.issue_session(&user, true),
                Some((provider, teams)) => a.sync_external(&provider, &user, &teams),
            };
            if let Ok(ref t) = result {
                a.describe_device(t, &agent);
            }
            a.record(
                &user,
                "auth.sso",
                "",
                "",
                result.is_ok(),
                &addr.ip().to_string(),
            );
            result
        })
        .await;
    let ttl = app.access(|a| a.session_seconds()).await;
    match result {
        Ok(token) => (
            [(
                header::SET_COOKIE,
                format!(
                    "zentauri={token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age={ttl}"
                ),
            )],
            Json(json!({})),
        )
            .into_response(),
        Err(_) => denied(),
    }
}

fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}

#[derive(Deserialize)]
struct Request {
    op: String,
    #[serde(default)]
    context: String,
    #[serde(default)]
    args: Value,
}

// Keep read-only Docker inventory independent from admission checks on writes.
// Every operation still requires the corresponding user and resource grant.
fn local_read(op: &str) -> bool {
    matches!(
        op,
        "local.scannerStatus"
            | "local.map"
            | "local.unused"
            | "local.cleanupStatus"
            | "local.registry"
            | "local.registryTest"
            | "local.gpus"
            | "local.hardware"
            | "local.explore"
            | "local.objects"
    )
}

fn allowed(profile: &Value, r: &Request, git_only: bool) -> bool {
    if matches!(
        r.op.as_str(),
        "account.status"
            | "account.password"
            | "deploy.credentials"
            | "deploy.credentialSave"
            | "deploy.credentialRemove"
    ) {
        return true;
    }
    if matches!(r.op.as_str(), "account.settings" | "account.oauth") {
        return profile["admin"] == true;
    }
    if r.op.starts_with("controller.")
        || r.op.starts_with("sites.")
        || r.op.starts_with("inspector.")
        || r.op.starts_with("archives.")
        || r.op.starts_with("tools.")
        || r.op.starts_with("control.")
        || r.op.starts_with("clean6.")
        || r.op.starts_with("runtime6.")
        || r.op.starts_with("data6.")
        || r.op.starts_with("infra6.")
        || r.op.starts_with("assist6.")
        || r.op.starts_with("resilience.")
    {
        return profile["admin"] == true
            && !git_only
            && r.context == "default"
            && (controller_update::known(&r.op)
                || sites::known(&r.op)
                || inspector::known(&r.op)
                || archives::known(&r.op)
                || tools::known(&r.op)
                || control::known(&r.op)
                || clean6::known(&r.op)
                || runtime6::known(&r.op)
                || data6::known(&r.op)
                || infra6::known(&r.op)
                || assist6::known(&r.op)
                || resilience::known(&r.op));
    }
    if r.op.starts_with("agent.") {
        return profile["admin"] == true && !git_only && agent_link::known(&r.op);
    }
    if r.op.starts_with("recovery.") {
        return profile["admin"] == true && !git_only && recovery::known(&r.op);
    }
    if r.op.starts_with("home.") {
        return profile["admin"] == true && home::known(&r.op);
    }
    if let Some(permitted) = access::sharing::authorization(profile, r, git_only) {
        return permitted;
    }
    let root = profile["admin"] == true;
    let role = field(&profile["grants"], &r.context);
    let admin = root || role == "admin";
    let operator = admin || role == "operator";
    if r.op.starts_with("studio.") {
        return root && studio::known(&r.op);
    }
    if !root && let Some(ids) = profile["limits"][&r.context].as_array() {
        let included = |id: &Value| ids.contains(id) && id.as_str().is_some_and(engine::full_id);
        let permitted = match r.op.as_str() {
            "token.list" | "token.issue" | "token.revoke" | "snapshot" | "fleet.summary" => true,
            "container.start" | "container.stop" | "container.pause" | "container.unpause"
            | "container.restart" | "container.inspect" | "container.stats" | "container.logs" => {
                included(&r.args["id"])
            }
            "stack.start" | "stack.stop" | "stack.restart" => r.args["ids"]
                .as_array()
                .is_some_and(|v| !v.is_empty() && v.iter().all(included)),
            _ => false,
        };
        if !permitted {
            return false;
        }
    }
    match r.op.as_str() {
        "token.issue" | "token.list" | "token.revoke" => profile["provider"].is_null(),
        "host.usage" | "backup.status" | "backup.save" | "backup.run" => root,
        "notify.status" | "notify.test" | "notify.save" | "notify.disconnect"
        | "updates.status" | "updates.scan" | "updates.save" => root,
        "scope.list" | "scope.save" | "scope.clear" => root,
        "registry.permissions" | "registry.savePermissions" => root,
        "registry.profiles" | "registry.profileSave" | "registry.profileRemove" => admin,

        "deploy.catalog" | "deploy.revision" => root,
        "deploy.compare" => root && !git_only,
        "audit.list" | "audit.clear" | "activity.clear" | "user.list" | "user.save"
        | "user.remove" | "team.save" | "team.remove" | "registry.login" | "registry.logout"
        | "image.check" => root,
        "group.save" | "group.remove" => root,
        "governance.list" | "governance.preview" | "governance.save" | "governance.scan"
        | "governance.pause" | "governance.remove" => root,
        "governance.repair" => root && !git_only,
        "omni.list" | "omni.review" => root,
        "omni.create" => root && !git_only,
        "kube.contexts" | "kube.namespaces" | "kube.list" | "kube.logs" | "kube.history" => root,
        "kube.review" | "kube.apply" | "kube.security" | "kube.scale" | "kube.restart"
        | "kube.install" | "kube.upgrade" | "kube.rollback" => root && !git_only,
        "swarm.list" | "swarm.tasks" | "swarm.logs" => root,
        "swarm.create" | "swarm.image" | "swarm.remove" | "swarm.scale" | "swarm.update"
        | "swarm.rollback" => root && !git_only,
        "snapshot" | "fleet.summary" => operator || matches!(role, "viewer" | "helpdesk"),
        "enrollment.addContainer"
        | "enrollment.removeContainer"
        | "enrollment.addStack"
        | "enrollment.removeStack" => admin,
        "container.start" | "container.stop" | "container.pause" | "container.unpause"
        | "container.restart" | "stack.start" | "stack.stop" | "stack.restart" => operator,
        "container.logs" | "container.stats" | "container.inspect" => {
            operator || role == "helpdesk"
        }
        "container.configuration" => root && !git_only,
        "container.create" => admin && !git_only,
        "container.remove" | "image.pull" | "image.remove" | "volume.create" | "volume.remove"
        | "network.create" | "network.remove" => admin,
        // Compose files can access files on the server running the CLI.
        "deploy.preview" => {
            root && (!git_only
                || match field(&r.args, "action") {
                    "save" => r.args["source"] == "git",
                    "rollback" => false,
                    "sync" | "remove" => true,
                    _ => false,
                })
        }
        "deploy.refs" | "deploy.readiness" | "deploy.disableToken" | "deploy.progress" => root,
        "deploy.save" => root && (!git_only || r.args["source"] == "git"),
        "deploy.sync" | "deploy.remove" | "deploy.details" | "deploy.token" => root,
        "deploy.rollback" | "deploy.import" | "deploy.movePreview" | "deploy.move" => {
            root && !git_only
        }
        op if op.starts_with("local.") => root && (local_read(op) || !git_only),
        "deploy.detach"
        | "deploy.templates"
        | "deploy.template"
        | "deploy.templateSave"
        | "deploy.templateRemove"
        | "deploy.rename" => root,
        "workload.inspect" | "workload.compose" | "workload.history" | "storage.status" => root,
        op if op.starts_with("workload.") || op.starts_with("storage.") => root && !git_only,
        _ => false,
    }
}

// Prefer attributed application events to equivalent Docker notifications.
fn activity_visible(event: &Value, since: i64) -> bool {
    event["op"] != "activity.clear"
        && (since == 0
            || event["atMicros"].as_i64().unwrap_or_else(|| {
                event["time"]
                    .as_i64()
                    .unwrap_or_default()
                    .saturating_mul(1_000_000)
            }) > since)
}

fn merge_events(data: &mut Value, external: &Value) {
    let names: std::collections::HashMap<String, String> = data["containers"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| (field(c, "id").to_owned(), field(c, "name").to_owned()))
        .collect();
    let Some(events) = data["events"].as_array_mut() else {
        return;
    };
    for e in events.iter_mut() {
        if let Some(target) = e["target"]
            .as_str()
            .filter(|t| t.len() == 64 && t.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            let id = target.to_owned();
            e["target"] = json!(names.get(target).map_or(&target[..12], String::as_str));
            e["resourceId"] = json!(id);
        }
    }
    let from_engine: Vec<_> = external
        .as_array()
        .into_iter()
        .flatten()
        .filter(|event| {
            let name = field(event, "target");
            let timestamp = event["time"].as_i64().unwrap_or_default();
            !events.iter().any(|e| {
                e["op"] == event["op"]
                    && e["target"] == name
                    && timestamp.abs_diff(e["time"].as_i64().unwrap_or_default()) < 10
            })
        })
        .cloned()
        .collect();
    events.extend(from_engine);
    events.sort_by_key(|e| std::cmp::Reverse(e["time"].as_i64()));
    events.truncate(200);
}

async fn run_action(app: &App, r: &Request, user: &Value) -> Result<Value, String> {
    let global = user["admin"] == true;
    let Request { context, op, args } = r;
    if op.starts_with("token.") || op.starts_with("scope.") {
        let (actor, op, args, context) = (
            field(user, "name").to_owned(),
            op.clone(),
            args.clone(),
            context.clone(),
        );
        return app
            .access(move |a| {
                if op.starts_with("token.") {
                    a.key_action(&actor, &op, &args)
                } else {
                    a.scope_action(&context, &op, &args)
                }
            })
            .await;
    }
    let kind = op.split('.').next().unwrap_or_default();
    if matches!(op.as_str(), "home.status" | "home.scan") && global {
        return home::action(op, args).await;
    }
    if op == "activity.clear" && global {
        if args != &json!({"confirm":true}) {
            return Err("Confirm clearing this environment’s activity.".into());
        }
        let ctx = context.clone();
        return app.access(move |a| a.clear_activity(&ctx)).await;
    }
    if kind == "studio" && global {
        return studio::action(app, context, op, args).await;
    }
    if kind == "backup" {
        return config_backup::action(context, op, args, app.root()).await;
    }
    if kind == "notify" {
        return integrations::action(app.root(), op, args).await;
    }
    if kind == "governance" {
        let mut governance = app.governance.lock().await;
        let groups = app.access(|a| a.groups()).await;
        return governance.action(context, op, args, &groups).await;
    }
    if kind == "kube" {
        return kube::action(op, args).await;
    }
    if kind == "omni" {
        if op == "omni.create" && policy::Policy::from_env()?.active() {
            return Err("Cluster provisioning is disabled by deployment policy.".into());
        }
        return omni::action(op, args).await;
    }
    if matches!(kind, "audit" | "user" | "team" | "group") {
        // Freeze environment group membership throughout policy verification and repair.
        let _guard = if kind == "group" {
            Some(app.governance.lock().await)
        } else {
            None
        };
        let (op, args) = (op.clone(), args.clone());
        let mut result = app.access(move |a| a.manage(&op, &args)).await?;
        if kind == "audit" {
            result["canClear"] = json!(!app.maintenance);
        }
        return Ok(result);
    }
    if context.is_empty() || context.len() > 255 {
        return Err("Select an environment.".into());
    }
    if matches!(
        op.as_str(),
        "registry.permissions" | "registry.savePermissions"
    ) {
        let (context, op, args) = (context.clone(), op.clone(), args.clone());
        return app
            .access(move |a| a.registry_action(&context, &op, &args))
            .await;
    }
    if kind == "resource" || kind == "shared" {
        return app.shared_action(user, r).await;
    }
    if matches!(
        op.as_str(),
        "registry.profiles" | "registry.profileSave" | "registry.profileRemove"
    ) {
        let (user, ctx, op, args) = (user.clone(), context.clone(), op.clone(), args.clone());
        return app
            .access(move |a| a.account_action(&user, &ctx, &op, &args))
            .await;
    }
    if kind == "updates" {
        return updates::action(context, op, args, app.root()).await;
    }
    if kind == "local" {
        if !local_read(op) && !app.unrestricted() {
            return Err("Docker tools are disabled by server policy.".into());
        }
        return local::action(context, op, args, app.root()).await;
    }
    if kind == "workload" {
        if !matches!(
            op.as_str(),
            "workload.compose" | "workload.inspect" | "workload.history"
        ) && !app.unrestricted()
        {
            return Err("Workload changes are disabled by server policy.".into());
        }
        return workloads::action(context, op, args, app.root()).await;
    }
    if kind == "storage" {
        if (op.starts_with("storage.gameWorld")
            || matches!(
                op.as_str(),
                "storage.gameConsole"
                    | "storage.gameMaintenance"
                    | "storage.gameAlerts"
                    | "storage.gameCheckpoint"
                    | "storage.gameCatalog"
                    | "storage.gamePlayers"
                    | "storage.gameCommands"
                    | "storage.gameClone"
            ))
            && (!global || !app.unrestricted())
        {
            return Err("Game controls are disabled by server policy.".into());
        }
        if op != "storage.status" && flag("ZENTAURI_RESTRICT_COMPOSE")? {
            return Err("Volume operations are disabled by server policy.".into());
        }
        if matches!(
            op.as_str(),
            "storage.gamePurgePreview" | "storage.gamePurge"
        ) {
            if !global || !app.unrestricted() || !engine::valid_name(context) {
                return Err("Game server removal is disabled by server policy.".into());
            }
            return storage::game::remove_server(app, context, args, op == "storage.gamePurge")
                .await;
        }
        if matches!(
            op.as_str(),
            "storage.appList"
                | "storage.appPorts"
                | "storage.appDatabase"
                | "storage.appPurgePreview"
                | "storage.appPurge"
        ) {
            if !global || !app.unrestricted() || !engine::valid_name(context) {
                return Err("App removal is disabled by server policy.".into());
            }
            return storage::apps::action(app, context, op, args).await;
        }
        return storage::action(context, op, args, app.root()).await;
    }
    if kind == "enrollment" {
        return app.enrollment.lock().await.action(context, op, args).await;
    }
    if op == "snapshot" || op == "fleet.summary" {
        let mut data = app.inventory(context).await?;
        if global
            && op == "snapshot"
            && let Ok(status) =
                updates::action(context, "updates.status", &Value::Null, app.root()).await
        {
            data["imageChecks"] = status["checks"].clone();
        }
        if !global {
            data["registries"] = json!([]);
            if let Some(host) = data["host"].as_object_mut() {
                host.retain(|key, _| {
                    matches!(
                        key.as_str(),
                        "name" | "version" | "os" | "arch" | "cpus" | "memory"
                    )
                });
            }
        }
        data["deployments"] = match app.deploy.try_lock() {
            Ok(deploy) => deploy.list(context),
            Err(_) => {
                data["deploymentBusy"] = json!(true);
                data["warnings"].as_array_mut().unwrap().push(json!(
                    "A deployment is running. Deployment history will refresh when it finishes."
                ));
                json!([])
            }
        };
        if !global && user["resources"][context]["limited"] == true {
            access::sharing::filter(user, context, &mut data);
            if op == "snapshot" {
                return Ok(data);
            }
        }
        if !global && let Some(ids) = user["limits"][context].as_array() {
            data["containers"]
                .as_array_mut()
                .unwrap()
                .retain(|c| ids.contains(&c["id"]));
            for key in [
                "images",
                "networks",
                "volumes",
                "deployments",
                "events",
                "dockerEvents",
                "history",
            ] {
                data[key] = json!([])
            }
            if op == "snapshot" {
                app.enrollment
                    .lock()
                    .await
                    .annotate(context, &mut data, false);
                return Ok(data);
            }
        }
        if op == "fleet.summary" {
            let containers:Vec<_>=data["containers"].as_array().into_iter().flatten().map(|item|json!({
                "stack":item["stack"],"state":item["state"],"cpu":item["cpu"],"memory":item["memory"],"status":item["status"]
            })).collect();
            let deployments: Vec<_> = data["deployments"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|item| json!({"name":item["name"],"status":item["status"]}))
                .collect();
            return Ok(
                json!({"host":data["host"],"warnings":data["warnings"],"containers":containers,"deployments":deployments}),
            );
        }
        app.enrollment.lock().await.annotate(
            context,
            &mut data,
            global || user["grants"][context] == "admin",
        );
        let ctx = context.clone();
        let (events, since) = app
            .access(move |a| {
                let since = a.activity_since(&ctx);
                let audit = a.manage("audit.list", &Value::Null)?;
                let mut events = vec![];
                for event in audit["events"].as_array().into_iter().flatten() {
                    if event["context"] == ctx
                        && activity_visible(event, since)
                        && (global || !field(event, "op").starts_with("registry."))
                        && !matches!(
                            field(event, "op"),
                            "container.inspect"
                                | "container.configuration"
                                | "container.logs"
                                | "deploy.readiness"
                                | "deploy.details"
                        )
                    {
                        let mut e = event.clone();
                        if !global {
                            e["ip"] = Value::Null;
                            e["user"] = Value::Null;
                        }
                        events.push(e);
                        if events.len() >= 200 {
                            break;
                        }
                    }
                }
                Ok::<_, String>((Value::Array(events), since))
            })
            .await?;
        data["events"] = events;
        let mut external = data
            .as_object_mut()
            .unwrap()
            .remove("dockerEvents")
            .unwrap_or_default();
        if let Some(rows) = external.as_array_mut() {
            rows.retain(|event| activity_visible(event, since));
        }
        merge_events(&mut data, &external);
        return Ok(data);
    }
    match op.as_str() {
        "container.create" => {
            policy::check_image(field(args, "image"))?;
            if env::var("ZENTAURI_REQUIRE_LIMITS").as_deref() == Ok("1")
                && (field(args, "cpus").is_empty() || field(args, "memory").is_empty())
            {
                return Err("The server requires CPU and memory limits.".into());
            }
            if env::var("ZENTAURI_RESTRICT_COMPOSE").as_deref() == Ok("1")
                && args["network"] == "host"
            {
                return Err("Host networking is disabled by server policy.".into());
            }
        }
        "image.pull" | "image.check" => policy::check_image(field(args, "name"))?,
        _ => (),
    }
    if op == "image.pull" && args.get("registryAccount").is_some_and(|p| !p.is_string()) {
        return Err("Select a registry account.".into());
    }
    if op == "image.pull" && !field(args, "registryAccount").is_empty() {
        return app.account_pull(user, context, op, args).await;
    }
    if kind == "swarm" {
        return swarm::action(context, op, args).await;
    }
    if kind == "deploy" {
        if matches!(op.as_str(), "deploy.movePreview" | "deploy.move")
            && (!global || !app.unrestricted() || flag("ZENTAURI_RESTRICT_COMPOSE")?)
        {
            return Err("Container transfers are disabled by server policy.".into());
        }
        let mut deploy = app.deploy.lock().await;
        progress::phase(
            if matches!(op.as_str(), "deploy.preview" | "deploy.movePreview") {
                "Reviewing stack configuration"
            } else {
                "Checking stack configuration"
            },
        );
        if app.git_only
            && (op == "deploy.sync" || (op == "deploy.preview" && args["action"] == "sync"))
            && deploy
                .list(context)
                .as_array()
                .into_iter()
                .flatten()
                .any(|item| item["name"] == args["name"] && item["source"] != "git")
        {
            return Err("Only Git deployments are allowed by the server policy.".into());
        }
        let actor = field(user, "name").to_owned();
        let id = app
            .access(move |a| a.user_id(&actor))
            .await
            .ok_or("Account removed.")?;
        deploy.action_as(context, op, args, &id, global).await
    } else {
        engine::action(context, op, args).await
    }
}

async fn action(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(mut r): Json<Request>,
) -> Response {
    if !trusted(&headers) {
        return denied();
    }
    if (r.op.starts_with("studio.")
        || r.op.starts_with("home.")
        || r.op.starts_with("agent.")
        || r.op.starts_with("controller.")
        || r.op.starts_with("sites.")
        || r.op.starts_with("inspector.")
        || r.op.starts_with("archives.")
        || r.op.starts_with("tools.")
        || r.op.starts_with("control.")
        || r.op.starts_with("clean6.")
        || r.op.starts_with("runtime6.")
        || r.op.starts_with("data6.")
        || r.op.starts_with("infra6.")
        || r.op.starts_with("assist6.")
        || r.op.starts_with("resilience.")
        || r.op.starts_with("storage.gameWorld")
        || r.op == "storage.appDatabase"
        || matches!(
            r.op.as_str(),
            "storage.gameConsole"
                | "storage.gameMaintenance"
                | "storage.gameAlerts"
                | "storage.gameCheckpoint"
                | "storage.gameCatalog"
                | "storage.gamePlayers"
                | "storage.gameCommands"
                | "storage.gameClone"
        ))
        && (headers.contains_key(header::AUTHORIZATION) || token(&headers).is_empty())
    {
        return denied();
    }
    if r.op.starts_with("home.") && !home::known(&r.op) {
        return denied();
    }
    let Some(user) = app.user(&headers).await else {
        return fail(StatusCode::UNAUTHORIZED, "Sign in to continue.");
    };
    let ip = addr.ip().to_string();
    let actor = field(&user, "name");
    // This correlation ID is independent of the reviewed Compose inputs.
    let correlation = if r.op.starts_with("deploy.") {
        r.args
            .as_object_mut()
            .and_then(|a| a.remove("_progress"))
            .unwrap_or_default()
    } else {
        Value::Null
    };
    // Home access is a host setting. Never copy client-provided network
    // names, credentials or Docker context strings into action receipts.
    let target = if home::known(&r.op)
        || agent_link::known(&r.op)
        || controller_update::known(&r.op)
        || sites::known(&r.op)
        || inspector::known(&r.op)
        || tools::known(&r.op)
        || control::known(&r.op)
        || clean6::known(&r.op)
        || runtime6::known(&r.op)
        || data6::known(&r.op)
        || infra6::known(&r.op)
        || assist6::known(&r.op)
        || resilience::known(&r.op)
        || archives::known(&r.op)
    {
        ""
    } else if r.op.starts_with("storage.game") || r.op.starts_with("storage.appPurge") {
        r.args["container"]
            .as_str()
            .filter(|id| engine::full_id(id))
            .unwrap_or_default()
    } else if (r.op.starts_with("workload.") && r.args["id"].is_string())
        || (r.op.starts_with("container.") && r.op != "container.create")
        || matches!(
            r.op.as_str(),
            "enrollment.addContainer" | "enrollment.removeContainer"
        )
    {
        field(&r.args, "id")
    } else {
        field(&r.args, "name")
    };
    let kube_context;
    let ctx = if r.op == "governance.repair" {
        field(&r.args, "context")
    } else if r.op.starts_with("kube.") {
        kube_context = format!(
            "kube:{}/{}",
            field(&r.args, "cluster"),
            field(&r.args, "namespace")
        );
        &kube_context
    } else if matches!(
        r.op.as_str(),
        "registry.permissions" | "registry.savePermissions"
    ) {
        &r.context
    } else if matches!(
        r.op.split('.').next(),
        Some(
            "user"
                | "team"
                | "group"
                | "audit"
                | "registry"
                | "governance"
                | "omni"
                | "home"
                | "agent"
        )
    ) {
        ""
    } else {
        &r.context
    };
    if (recovery::known(&r.op)
        && (headers.contains_key(header::AUTHORIZATION) || token(&headers).is_empty()))
        || (r.op.starts_with("account.")
            && (headers.contains_key(header::AUTHORIZATION)
                || token(&headers).is_empty()
                || (r.op == "account.password" && token(&headers).starts_with("sso_"))))
        || (matches!(
            r.op.as_str(),
            "deploy.credentials"
                | "deploy.credentialSave"
                | "deploy.credentialRemove"
                | "audit.clear"
                | "activity.clear"
                | "storage.appList"
                | "storage.appPorts"
                | "storage.appDatabase"
                | "storage.appPurge"
                | "storage.appPurgePreview"
                | "storage.gamePurge"
                | "storage.gamePurgePreview"
                | "registry.profileSave"
                | "registry.profileRemove"
        ) && (headers.contains_key(header::AUTHORIZATION) || token(&headers).is_empty()))
        || (r.op.starts_with("token.")
            && (headers.contains_key(header::AUTHORIZATION) || token(&headers).starts_with("sso_")))
        || !allowed(&user, &r, app.git_only)
        || !app.registry_permitted(&user, &r).await
    {
        if !matches!(r.op.as_str(), "home.status" | "home.scan" | "agent.list") {
            app.log(actor, &r.op, ctx, target, false, &ip).await;
        }
        return denied();
    }
    if r.op == "deploy.progress" {
        return Json(
            json!({"phase":progress::current(actor, &r.context, field(&r.args,"request"))}),
        )
        .into_response();
    }
    if r.op == "container.configuration"
        && (!app.unrestricted()
            || headers.contains_key(header::AUTHORIZATION)
            || token(&headers).is_empty())
    {
        app.log(actor, &r.op, ctx, target, false, &ip).await;
        return denied();
    }
    if app.maintenance
        && !matches!(
            r.op.as_str(),
            "studio.history" | "studio.status" | "studio.filter"
        )
        && !local_read(&r.op)
        && !matches!(
            r.op.as_str(),
            "snapshot"
                | "fleet.summary"
                | "home.status"
                | "home.scan"
                | "scope.list"
                | "account.status"
                | "resource.list"
                | "registry.profiles"
                | "registry.permissions"
                | "deploy.revision"
                | "deploy.credentials"
                | "backup.status"
                | "notify.status"
                | "updates.status"
                | "token.list"
                | "local.map"
                | "deploy.templates"
                | "deploy.template"
                | "storage.status"
                | "user.list"
                | "audit.list"
                | "governance.list"
                | "host.usage"
                | "workload.inspect"
                | "workload.history"
                | "workload.compose"
                | "container.inspect"
                | "container.logs"
                | "container.stats"
                | "deploy.readiness"
                | "deploy.details"
                | "swarm.list"
                | "swarm.tasks"
                | "swarm.logs"
                | "kube.contexts"
                | "kube.list"
                | "kube.logs"
                | "kube.history"
                | "kube.namespaces"
                | "omni.list"
        )
    {
        app.log(actor, &r.op, ctx, target, false, &ip).await;
        return fail(
            StatusCode::LOCKED,
            "Maintenance mode is active. Changes are disabled.",
        );
    }
    if let Err(message) = data6::protect(&app, &r.op, &r.context, &r.args).await {
        app.log(actor, &r.op, ctx, target, false, &ip).await;
        return fail(StatusCode::CONFLICT, &message);
    }
    if archives::known(&r.op) {
        return match archives::run(app, r, actor.to_owned(), ip).await {
            Ok(v) => Json(v).into_response(),
            Err(e) => fail(StatusCode::BAD_REQUEST, &e),
        };
    }
    if recovery::known(&r.op) {
        return match recovery::run(app, r, actor.to_owned(), ip).await {
            Ok(v) => Json(v).into_response(),
            Err(e) => fail(StatusCode::BAD_REQUEST, &e),
        };
    }
    if matches!(r.op.as_str(), "home.save" | "home.renew") {
        return match home::commit(app, r, actor.to_owned(), ip).await {
            Ok(Ok(value)) => Json(value).into_response(),
            Ok(Err(message)) => fail(StatusCode::BAD_REQUEST, &message),
            Err(_) => fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Home access update interrupted. Refresh the status before trying again.",
            ),
        };
    }
    if agent_link::known(&r.op)
        || controller_update::known(&r.op)
        || sites::known(&r.op)
        || inspector::known(&r.op)
        || tools::known(&r.op)
        || control::known(&r.op)
        || clean6::known(&r.op)
        || runtime6::known(&r.op)
        || data6::known(&r.op)
        || infra6::known(&r.op)
        || assist6::known(&r.op)
        || resilience::known(&r.op)
        || archives::known(&r.op)
    {
        let task = tokio::spawn(async move {
            let result = if sites::known(&r.op) {
                sites::action(&app, &r.op, &r.args).await
            } else if clean6::known(&r.op) {
                clean6::action(&app, &r.op, &r.args).await
            } else if runtime6::known(&r.op) {
                runtime6::action(&app, &r.op, &r.args).await
            } else if data6::known(&r.op) {
                data6::action(&app, &r.op, &r.args).await
            } else if infra6::known(&r.op) {
                infra6::action(&app, &r.op, &r.args).await
            } else if assist6::known(&r.op) {
                assist6::action(&app, &r.op, &r.args).await
            } else if control::known(&r.op) {
                control::action(&app, &r.op, &r.args).await
            } else if resilience::known(&r.op) {
                resilience::action(&app, &r.op, &r.args).await
            } else if tools::known(&r.op) {
                tools::action(&app, &r.op, &r.args).await
            } else if inspector::known(&r.op) {
                inspector::action(&app, &r.op, &r.args).await
            } else if controller_update::known(&r.op) {
                controller_update::action(&app, &r.op, &r.args).await
            } else {
                agent_link::action(&app, &r.op, &r.args).await
            };
            if !matches!(
                r.op.as_str(),
                "agent.list"
                    | "controller.status"
                    | "sites.status"
                    | "inspector.overview"
                    | "inspector.history"
                    | "infra6.status"
                    | "infra6.telemetry"
                    | "infra6.catalog"
                    | "runtime6.status"
                    | "clean6.status"
                    | "assist6.status"
                    | "data6.status"
                    | "control.status"
                    | "resilience.status"
                    | "control.sensors"
                    | "control.network"
                    | "tools.status"
                    | "tools.weather"
                    | "tools.ports"
                    | "tools.forecast"
                    | "tools.dependencies"
            ) {
                app.log(field(&user, "name"), &r.op, "", "", result.is_ok(), &ip)
                    .await;
            }
            result
        });
        return match task.await {
            Ok(Ok(value)) => Json(value).into_response(),
            Ok(Err(message)) => fail(StatusCode::BAD_REQUEST, &message),
            Err(_) => fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Operation interrupted. Refresh to check the status.",
            ),
        };
    }
    if matches!(r.op.as_str(), "storage.gamePurge" | "storage.appPurge") {
        let task = tokio::spawn(async move {
            let result = run_action(&app, &r, &user).await;
            app.log(
                field(&user, "name"),
                &r.op,
                &r.context,
                field(&r.args, "container"),
                result.is_ok(),
                &ip,
            )
            .await;
            result
        });
        return match task.await {
            Ok(Ok(value)) => Json(value).into_response(),
            Ok(Err(message)) => fail(StatusCode::BAD_REQUEST, &message),
            Err(_) => fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Removal interrupted. Verify the server, data and backups.",
            ),
        };
    }
    // Keep approved deployments and their audit records alive across navigation.
    if matches!(
        r.op.as_str(),
        "deploy.move"
            | "deploy.save"
            | "deploy.sync"
            | "deploy.rollback"
            | "deploy.remove"
            | "deploy.preview"
            | "deploy.movePreview"
    ) {
        let task = tokio::spawn(async move {
            let result = progress::follow(
                field(&user, "name"),
                &r.context,
                correlation.as_str().unwrap_or_default(),
                run_action(&app, &r, &user),
            )
            .await;
            app.log(
                field(&user, "name"),
                &r.op,
                &r.context,
                field(&r.args, "name"),
                result.is_ok(),
                &ip,
            )
            .await;
            result
        });
        return match task.await {
            Ok(Ok(value)) => Json(value).into_response(),
            Ok(Err(message)) => fail(StatusCode::BAD_REQUEST, &message),
            Err(_) => fail(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Deployment interrupted. Check the stack state before retrying.",
            ),
        };
    }
    let result = if r.op == "audit.clear" {
        let (user, address, args) = (actor.to_owned(), ip.clone(), r.args.clone());
        match app
            .access(move |a| a.clear_audit(&user, &address, &args))
            .await
        {
            // Successful cleanup already wrote its own receipt. Log failures below.
            Ok(result) => return Json(result).into_response(),
            Err(error) => Err(error),
        }
    } else if r.op.starts_with("account.") {
        app.security_action(&r, &headers, &ip).await
    } else {
        run_action(&app, &r, &user).await
    };
    let continuing_transfer = matches!(
        r.op.as_str(),
        "storage.gameChunk" | "storage.gameWritePart" | "storage.gameDownload"
    ) && result.is_ok()
        && r.args["offset"].as_u64().unwrap_or_default() > 0;
    let console_poll = r.op == "storage.gameConsole"
        && matches!(field(&r.args, "kind"), "list" | "logs")
        && result.is_ok();
    if !continuing_transfer
        && !console_poll
        && !matches!(
            r.op.as_str(),
            "snapshot"
                | "studio.history"
                | "studio.status"
                | "studio.filter"
                | "home.status"
                | "home.scan"
                | "host.usage"
                | "container.stats"
                | "deploy.readiness"
                | "scope.list"
                | "account.status"
                | "resource.list"
                | "registry.profiles"
                | "registry.permissions"
                | "deploy.credentials"
                | "backup.status"
                | "notify.status"
                | "updates.status"
                | "token.list"
                | "local.map"
                | "deploy.templates"
                | "deploy.template"
                | "storage.status"
                | "storage.appList"
                | "storage.appPorts"
                | "storage.appPurgePreview"
                | "storage.gameStatus"
                | "storage.gamePurgePreview"
                | "user.list"
                | "audit.list"
                | "swarm.list"
                | "swarm.tasks"
                | "kube.contexts"
                | "kube.namespaces"
                | "kube.list"
                | "kube.history"
                | "governance.list"
                | "fleet.summary"
                | "omni.list"
        )
    {
        app.log(actor, &r.op, ctx, target, result.is_ok(), &ip)
            .await;
    }
    match result {
        Ok(v) => Json(v).into_response(),
        Err(e) => fail(StatusCode::BAD_REQUEST, &e),
    }
}

async fn workload_hook(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(token): Path<String>,
) -> Response {
    if control::maintenance(app.root())
        || !app.unrestricted()
        || app.access(|a| a.setup_required()).await
    {
        return denied();
    }
    let result = workloads::webhook(app.root(), &token).await;
    let (context, name) = result.as_ref().cloned().unwrap_or_default();
    app.log(
        "Webhook",
        "workload.trigger",
        &context,
        &name,
        result.is_ok(),
        &addr.ip().to_string(),
    )
    .await;
    match result {
        Ok(_) => Json(json!({"success":true})).into_response(),
        Err(_) => fail(
            StatusCode::BAD_REQUEST,
            "Webhook rejected or update failed.",
        ),
    }
}

async fn webhook(
    State(app): State<Shared>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Path(token): Path<String>,
) -> Response {
    if control::maintenance(app.root())
        || app.maintenance
        || app.access(|a| a.setup_required()).await
    {
        return fail(
            StatusCode::SERVICE_UNAVAILABLE,
            "Automation is unavailable.",
        );
    }
    let mut deployments = app.deploy.lock().await;
    let target = deployments.webhook_target(&token);
    let result = deployments.webhook(&token).await;
    drop(deployments);
    let ip = addr.ip().to_string();
    match result {
        Ok((ctx, name)) => {
            app.log("GitOps", "deploy.webhook", &ctx, &name, true, &ip)
                .await;
            Json(json!({"success":true})).into_response()
        }
        Err(_) => {
            if let Some((ctx, name)) = target {
                app.log("GitOps", "deploy.webhook", &ctx, &name, false, &ip)
                    .await;
            }
            fail(
                StatusCode::BAD_REQUEST,
                "Webhook rejected or deployment failed.",
            )
        }
    }
}

#[cfg(feature = "bundle")]
async fn asset(uri: axum::http::Uri) -> Response {
    include!(concat!(env!("OUT_DIR"), "/assets.rs"))
}

fn router(app: Shared) -> Router {
    let api = Router::new()
        .route(
            "/healthz",
            get(|| async { Json(json!({"status":"ok","version":env!("CARGO_PKG_VERSION")})) }),
        )
        .route("/metrics", get(monitor::endpoint))
        .route("/api/session", get(session))
        .route("/api/live", get(events6::live))
        .route("/api/archive", post(transfer::exchange))
        .route("/api/backup/unlock", post(studio::unlock))
        .route("/api/terminal", get(console::open))
        .route("/api/terminal/status", get(console::status))
        .route("/api/auth", post(auth))
        .route("/api/play", post(tools::play))
        .route("/api/portal", post(portal::handle))
        .route("/api/sso", post(sso_login))
        .route("/api/oauth/status", get(access::security::status))
        .route("/api/oauth/start", post(access::security::start))
        .route("/api/oauth/callback", get(access::security::callback))
        .route("/api/action", post(action))
        .route("/api/workload/{token}", post(workload_hook))
        .route("/api/webhook/{token}", post(webhook))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .layer(axum::middleware::from_fn(bound_requests))
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ));
    #[cfg(feature = "bundle")]
    let routes = api.fallback_service(get(asset));
    #[cfg(not(feature = "bundle"))]
    let routes = api.fallback_service(tower_http::services::ServeDir::new("dist"));
    routes
        .layer(SetResponseHeaderLayer::overriding(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")))
        .layer(SetResponseHeaderLayer::overriding(header::X_CONTENT_TYPE_OPTIONS,HeaderValue::from_static("nosniff")))
        .layer(SetResponseHeaderLayer::overriding(header::REFERRER_POLICY,HeaderValue::from_static("no-referrer")))
        .layer(SetResponseHeaderLayer::overriding(header::X_FRAME_OPTIONS,HeaderValue::from_static("DENY")))
        .with_state(app)
}

#[tokio::main]
async fn main() -> Result<(), String> {
    let app = Arc::new(App::open(
        env::var_os("ZENTAURI_DATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| ".zentauri".into()),
    )?);
    let addr = env::var("ZENTAURI_BIND").unwrap_or_else(|_| "127.0.0.1:7878".into());
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .map_err(|e| e.to_string())?;
    println!("Zentauri listening on http://{addr}");
    let jobs = app.clone();
    let (shutdown, stopping) = tokio::sync::watch::channel(false);
    let mut background = tokio::spawn(async move {
        if jobs.maintenance {
            let mut receiver = stopping;
            let _ = receiver.changed().await;
        } else {
            tokio::join!(
                jobs.background(stopping.clone()),
                jobs.sync_directory(stopping.clone()),
                monitor::run(jobs.clone(), stopping.clone()),
                jobs.scheduled(stopping.clone()),
                jobs.enforce(stopping)
            );
        }
    });
    if !app.maintenance && app.unrestricted() && !app.access(|a| a.setup_required()).await {
        runtime6::tick(&app).await;
    }
    let startup = tokio::spawn(home::sync("startup"));
    tokio::spawn(sites::monitor(app.clone()));
    let service = axum::serve(
        listener,
        router(app).into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown_signal().await;
        println!("Shutting down. Waiting for in-flight operations.");
        events6::stop();
        let _ = shutdown.send(true);
    });
    let serving = service.into_future();
    tokio::pin!(serving);
    // Background jobs can finish before the HTTP server drains. Both paths
    // must finish cleanup, including a startup still reconciling home access.
    let (result, jobs) = tokio::select! {
        outcome=&mut serving => (outcome, None),
        outcome=&mut background => (serving.await, Some(outcome)),
    };
    recovery::drain().await;
    archives::drain().await;
    resilience::drain().await;
    data6::drain().await;
    runtime6::drain().await;
    storage::drain().await;
    let _ = startup.await;
    home::sync("shutdown").await;
    result.map_err(|e| e.to_string())?;
    match jobs {
        Some(outcome) => outcome,
        None => background.await,
    }
    .map_err(|e| e.to_string())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate()).expect("Cannot listen for termination");
        tokio::select! {
            _=term.recv()=>(),
            _=tokio::signal::ctrl_c()=>(),
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

async fn bound_requests(request: axum::extract::Request, next: axum::middleware::Next) -> Response {
    static LIMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(64);
    static AUTH: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    static HOOKS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);
    let path = request.uri().path();
    let pool = match path {
        "/api/auth"
        | "/api/play"
        | "/api/portal"
        | "/api/sso"
        | "/api/oauth/start"
        | "/api/oauth/callback" => &AUTH,
        v if v.starts_with("/api/webhook/") || v.starts_with("/api/workload/") => &HOOKS,
        _ => &LIMIT,
    };
    let Ok(_slot) = pool.try_acquire() else {
        return fail(
            StatusCode::TOO_MANY_REQUESTS,
            "Server busy. Try again shortly.",
        );
    };
    next.run(request).await
}
