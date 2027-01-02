//! Exercise the real HTTP router without a listener or Docker daemon.
use super::*;
use axum::{
    body::{Body, to_bytes},
    http::{Request as HttpRequest, StatusCode as Code},
};
use tower::ServiceExt;

const PASSWORD: &str = "temporary test account";
const IP: &str = "192.0.2.33";

struct Fixture {
    app: Shared,
    routes: Router,
    _dir: tempfile::TempDir,
}

fn post_json(path: &str, body: Value, cookie: &str) -> HttpRequest<Body> {
    HttpRequest::post(path)
        .header(header::HOST, "console.example:7878")
        .header(header::ORIGIN, "https://console.example:7878")
        .header("sec-fetch-site", "same-origin")
        .header("x-zentauri", "1")
        .header(header::CONTENT_TYPE, "application/json")
        .header(
            header::COOKIE,
            format!("other=ignored; {cookie}; theme=dark"),
        )
        .body(Body::from(body.to_string()))
        .unwrap()
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let mut app = App::open(dir.path().join("data")).unwrap();
        app.secure = true;
        app.sso = None;
        app.git_only = true;
        let app = Arc::new(app);
        Self {
            routes: router(app.clone()),
            app,
            _dir: dir,
        }
    }

    async fn send(&self, mut req: HttpRequest<Body>, status: Code) -> (HeaderMap, Value) {
        let peer: SocketAddr = format!("{IP}:12345").parse().unwrap();
        req.extensions_mut().insert(ConnectInfo(peer));
        let res = self.routes.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), status);
        let (parts, body) = res.into_parts();
        let bytes = to_bytes(body, 1024 * 1024).await.unwrap();
        let data: Value = serde_json::from_slice(&bytes).unwrap();
        if status.is_client_error() {
            assert!(data["error"].is_string());
            assert!(!parts.headers.contains_key(header::SET_COOKIE));
        }
        (parts.headers, data)
    }

    fn setup_payload(&self) -> Value {
        let code = fs::read_to_string(&self.app.setup_path).unwrap();
        assert!(!code.trim().is_empty());
        json!({"method":"setup","code":code.trim(),"username":"Owner","password":PASSWORD})
    }

    async fn sign_in(&self, body: Value) -> String {
        let (headers, result) = self.send(post_json("/api/auth", body, ""), Code::OK).await;
        assert_eq!(result, json!({}));
        let set = headers[header::SET_COOKIE].to_str().unwrap();
        for flag in [
            "HttpOnly",
            "Secure",
            "SameSite=Strict",
            "Path=/",
            "Max-Age=43200",
        ] {
            assert!(set.split("; ").any(|part| part == flag));
        }
        let cookie = set.split(';').next().unwrap();
        assert!(!cookie.strip_prefix("zentauri=").unwrap().is_empty());
        cookie.to_owned()
    }

    async fn action(&self, cookie: &str, op: &str, args: Value, expected: Code) -> Value {
        let body = json!({"op":op,"args":args,"context":"east"});
        self.send(post_json("/api/action", body, cookie), expected)
            .await
            .1
    }
}

#[tokio::test]
async fn sign_in_before_setup_does_not_prevent_a_fresh_restart() {
    let f = Fixture::new();
    for method in ["login", "ldap"] {
        f.send(
            post_json(
                "/api/auth",
                json!({"method": method, "username": "Owner", "password": PASSWORD}),
                "",
            ),
            Code::FORBIDDEN,
        )
        .await;
    }
    f.send(post_json("/api/sso", json!({}), ""), Code::FORBIDDEN)
        .await;
    let dir = f._dir;
    drop(f.routes);
    drop(f.app);
    let restarted = App::open(dir.path().join("data")).unwrap();
    assert!(restarted.setup_path.exists());
    assert!(restarted.access(|a| a.setup_required()).await);
}

#[tokio::test]
async fn setup_requires_same_origin_and_a_single_use_code() {
    let f = Fixture::new();
    let req = HttpRequest::get("/api/session")
        .body(Body::empty())
        .unwrap();
    let (headers, state) = f.send(req, Code::OK).await;
    assert_eq!(headers[header::CACHE_CONTROL], "no-store");
    assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert!(
        headers[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'")
    );
    assert_eq!(state["setup"], true);
    assert_eq!(state["gitOnly"], true);
    assert_eq!(state["contexts"], json!([]));
    assert!(state["user"].is_null());
    assert!(!state.to_string().contains(&f.app.setup_key));

    let setup = f.setup_payload();
    for (header, replacement) in [
        ("x-zentauri", None),
        ("x-zentauri", Some("0")),
        ("origin", Some("https://other.example:7878")),
        ("origin", Some("https://console.example")),
        ("host", None),
        ("sec-fetch-site", Some("cross-site")),
        ("sec-fetch-site", Some("same-site")),
    ] {
        let mut req = post_json("/api/auth", setup.clone(), "");
        req.headers_mut().remove(header);
        if let Some(value) = replacement {
            req.headers_mut()
                .insert(header, HeaderValue::from_static(value));
        }
        f.send(req, Code::FORBIDDEN).await;
    }
    let mut invalid = setup.clone();
    invalid["code"] = json!("invalid");
    f.send(post_json("/api/auth", invalid, ""), Code::FORBIDDEN)
        .await;
    assert!(f.app.setup_path.exists());
    let owner = f.sign_in(setup.clone()).await;
    assert!(!f.app.setup_path.exists());
    f.send(post_json("/api/auth", setup, ""), Code::BAD_REQUEST)
        .await;

    let mut req = post_json("/api/action", json!({"op":"user.list"}), &owner);
    req.headers_mut().remove("x-zentauri");
    f.send(req, Code::FORBIDDEN).await;
    let users = f.action(&owner, "user.list", Value::Null, Code::OK).await;
    assert_eq!(
        users["users"],
        json!([{"name":"Owner","admin":true,"grants":{}}])
    );
}

#[tokio::test]
async fn logout_revokes_the_cookie_and_audit_redacts_failed_sign_ins() {
    let f = Fixture::new();
    f.action("", "user.list", Value::Null, Code::UNAUTHORIZED)
        .await;
    let first = f.sign_in(f.setup_payload()).await;
    let logout = post_json("/api/auth", json!({"method":"logout"}), &first);
    let (headers, _) = f.send(logout, Code::OK).await;
    let expired = headers[header::SET_COOKIE].to_str().unwrap();
    assert!(expired.starts_with("zentauri=;"));
    assert!(expired.contains("Max-Age=0"));
    f.action(&first, "user.list", Value::Null, Code::UNAUTHORIZED)
        .await;

    let wrong = json!({"method":"login","username":"unrecognized","password":PASSWORD});
    f.send(post_json("/api/auth", wrong, ""), Code::BAD_REQUEST)
        .await;
    let second = f
        .sign_in(json!({"method":"login","username":"owner","password":PASSWORD}))
        .await;
    assert_ne!(first, second);
    let audit = f.action(&second, "audit.list", Value::Null, Code::OK).await;
    let events = audit["events"].as_array().unwrap();
    assert_eq!(events[0]["user"], "Owner");
    assert_eq!(events[0]["op"], "auth.login");
    assert_eq!(events[0]["success"], true);
    assert_eq!(events[1]["user"], "Anonymous");
    assert_eq!(events[1]["success"], false);
    assert_eq!(events[2]["op"], "auth.logout");
    assert_eq!(events[3]["op"], "auth.setup");
    assert!(events.iter().all(|e| e["ip"] == IP));
    for private in [PASSWORD, "unrecognized", &first, &second, &f.app.setup_key] {
        assert!(!audit.to_string().contains(private));
    }
}

#[tokio::test]
async fn audit_cleanup_requires_confirmation_and_preserves_a_single_receipt() {
    let mut f = Fixture::new();
    // Keep this independent of the shared HTTP login limiter during parallel tests.
    let owner = f
        .app
        .access(|a| {
            a.setup("Owner", PASSWORD).unwrap();
            a.record("Owner", "auth.setup", "", "", true, IP);
            format!("zentauri={}", a.issue_session("Owner", false).unwrap())
        })
        .await;
    for days in [0, -1, 1, 365] {
        let list = f.action(&owner, "audit.list", Value::Null, Code::OK).await;
        assert_eq!(list["canClear"], true);
        assert!(
            list["events"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["op"] == "auth.setup")
        );
        let args = json!({
            "days":days, "revision":list["revision"], "expectedCount":list["events"].as_array().unwrap().len()
        });
        f.action(&owner, "audit.clear", args, Code::BAD_REQUEST)
            .await;
    }
    let list = f.action(&owner, "audit.list", Value::Null, Code::OK).await;
    let count = list["events"].as_array().unwrap().len();
    assert_eq!(count, 5);
    let args =
        json!({"days":0,"revision":list["revision"],"expectedCount":count,"confirm":"CLEAR"});
    let result = f
        .action(&owner, "audit.clear", args.clone(), Code::OK)
        .await;
    assert_eq!(result["removed"], count);
    let audit = f.action(&owner, "audit.list", Value::Null, Code::OK).await;
    let entries = audit["events"].as_array().unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0]["op"], "audit.clear");
    assert_eq!(entries[0]["user"], "Owner");
    assert_eq!(entries[0]["ip"], IP);
    assert_eq!(entries[0]["success"], true);
    assert_eq!(entries[0]["target"], "5 removed - all existing entries");

    drop(f.routes);
    Arc::get_mut(&mut f.app).unwrap().maintenance = true;
    f.routes = router(f.app.clone());
    let list = f.action(&owner, "audit.list", Value::Null, Code::OK).await;
    assert_eq!(list["canClear"], false);
    f.action(&owner, "audit.clear", args, Code::LOCKED).await;
}

#[tokio::test]
async fn team_grants_update_existing_sessions_without_global_escalation() {
    let f = Fixture::new();
    let owner = f.sign_in(f.setup_payload()).await;
    let member =
        json!({"name":"Alex","password":PASSWORD,"admin":false,"grants":{"east":"viewer"}});
    f.action(&owner, "user.save", member, Code::OK).await;
    let cookie = f
        .sign_in(json!({"method":"login","username":"Alex","password":PASSWORD}))
        .await;
    let mut headers = HeaderMap::new();
    headers.insert(header::COOKIE, cookie.parse().unwrap());
    // Resolve the profile directly. An authenticated GET /session would enumerate Docker contexts.
    assert_eq!(
        f.app.user(&headers).await.unwrap()["grants"]["east"],
        "viewer"
    );
    let team = json!({"name":"Ops","members":["Alex"],"grants":{"east":"admin","west":"operator"}});
    f.action(&cookie, "team.save", team.clone(), Code::FORBIDDEN)
        .await;
    f.action(&owner, "team.save", team.clone(), Code::OK).await;
    let profile = f.app.user(&headers).await.unwrap();
    assert_eq!(profile["admin"], false);
    assert_eq!(profile["grants"], team["grants"]);
    for op in [
        "user.list",
        "audit.list",
        "audit.clear",
        "activity.clear",
        "team.remove",
        "user.save",
    ] {
        f.action(
            &cookie,
            op,
            json!({"name":"Alex","admin":true,"grants":{}}),
            Code::FORBIDDEN,
        )
        .await;
    }
    let audit = f.action(&owner, "audit.list", Value::Null, Code::OK).await;
    let denied = &audit["events"][0];
    assert_eq!(denied["user"], "Alex");
    assert_eq!(denied["op"], "user.save");
    assert_eq!(denied["success"], false);
    f.action(&owner, "team.remove", team, Code::OK).await;
    assert_eq!(
        f.app.user(&headers).await.unwrap()["grants"],
        json!({"east":"viewer"})
    );
    f.action(&owner, "user.remove", json!({"name":"Alex"}), Code::OK)
        .await;
    f.action(&cookie, "user.list", Value::Null, Code::UNAUTHORIZED)
        .await;
}

#[test]
fn permissions_are_context_scoped_and_git_only_applies_even_to_global_admins() {
    // All engine and deployment operations stay inside the pure authorization check.
    let profiles = [
        json!({"admin":false,"grants":{"west":"admin"}}),
        json!({"admin":false,"grants":{"east":"viewer"}}),
        json!({"admin":false,"grants":{"east":"operator"}}),
        json!({"admin":false,"grants":{"east":"admin"}}),
        json!({"admin":true,"grants":{}}),
    ];
    let groups = [
        (1, "snapshot fleet.summary"),
        (4, "agent.list agent.prepare agent.finish agent.remove"),
        (
            5,
            "agent.unknown controller.unknown sites.unknown inspector.unknown archives.unknown tools.unknown",
        ),
        (
            4,
            "controller.status controller.check controller.install sites.status sites.save inspector.overview inspector.history inspector.measure inspector.schedule inspector.diagnose archives.list archives.files archives.job archives.run archives.lab archives.schedule archives.cancel archives.retention tools.ports tools.migrate tools.dependencies tools.status tools.save tools.remove tools.check tools.forecast tools.crash tools.doctor tools.files",
        ),
        (
            4,
            "home.status home.scan home.save home.renew activity.clear",
        ),
        (
            3,
            "enrollment.addContainer enrollment.removeContainer enrollment.addStack enrollment.removeStack",
        ),
        (
            2,
            "container.start container.stop container.pause container.unpause container.restart container.logs container.inspect stack.start stack.stop stack.restart",
        ),
        (
            3,
            "container.create container.remove image.pull image.remove volume.create volume.remove network.create network.remove",
        ),
        (
            4,
            "audit.list user.list user.save user.remove team.save team.remove registry.login registry.logout image.check deploy.save deploy.sync deploy.remove deploy.details deploy.token deploy.rollback swarm.list swarm.tasks swarm.update swarm.scale swarm.rollback group.save group.remove kube.contexts kube.namespaces kube.list kube.logs kube.history kube.review kube.apply kube.security kube.scale kube.restart kube.install kube.upgrade kube.rollback governance.list governance.save governance.preview governance.scan governance.repair governance.pause governance.remove",
        ),
        (
            4,
            "omni.list omni.review omni.create deploy.import deploy.detach deploy.movePreview deploy.move",
        ),
        (
            4,
            "storage.appDatabase storage.gameWorldList storage.gameAlerts storage.gameStatus storage.gameConsole storage.gameMaintenance storage.gameCheckpoint storage.gameCatalog storage.gamePlayers storage.gameCommands storage.gameClone storage.gameWorldExport storage.gameWorldImport storage.appPorts storage.gameList storage.gameRead storage.gameChunk storage.gameWritePart storage.gameUpload storage.gameMkdir storage.gameSave storage.gameMetadata storage.gameExtract storage.gameRename storage.gameCopy storage.gameMove storage.gameRemove storage.gameBackup storage.gameSchedule storage.gameVerify storage.gameDownload storage.gameRestore storage.gameForget storage.gamePurgePreview storage.gamePurge storage.appList storage.appPurgePreview storage.appPurge",
        ),
        (4, "recovery.list recovery.plan recovery.apply recovery.job"),
        (
            5,
            "unknown user.promote container.exec home.other recovery.other",
        ),
    ];
    for (minimum, operations) in groups {
        for op in operations.split_whitespace() {
            let r = Request {
                op: op.into(),
                context: if op.starts_with("controller.")
                    || op.starts_with("sites.")
                    || op.starts_with("inspector.")
                    || op.starts_with("archives.")
                    || op.starts_with("tools.")
                {
                    "default"
                } else {
                    "east"
                }
                .into(),
                args: json!({"source":"editor"}),
            };
            for (index, profile) in profiles.iter().enumerate() {
                let permitted = index >= minimum;
                assert_eq!(
                    allowed(profile, &r, false),
                    permitted,
                    "{op} for role {index}"
                );
                let blocked = op.starts_with("controller.")
                    || op.starts_with("sites.")
                    || op.starts_with("inspector.")
                    || op.starts_with("archives.")
                    || op.starts_with("tools.")
                    || op.starts_with("agent.")
                    || op.starts_with("recovery.")
                    || op.starts_with("storage.game")
                    || op.starts_with("storage.app")
                    || matches!(
                        op,
                        "deploy.save"
                            | "deploy.rollback"
                            | "deploy.import"
                            | "deploy.movePreview"
                            | "deploy.move"
                            | "container.create"
                            | "swarm.scale"
                            | "swarm.update"
                            | "swarm.rollback"
                            | "omni.create"
                            | "kube.review"
                            | "kube.apply"
                            | "kube.security"
                            | "kube.scale"
                            | "kube.restart"
                            | "kube.install"
                            | "kube.upgrade"
                            | "kube.rollback"
                            | "governance.repair"
                    );
                assert_eq!(
                    allowed(profile, &r, true),
                    permitted && !blocked,
                    "{op} in Git-only mode for role {index}"
                );
            }
        }
    }
    let mut git = Request {
        op: "deploy.save".into(),
        context: "east".into(),
        args: json!({"source":"git"}),
    };
    assert!(allowed(&profiles[4], &git, true));
    assert!(!allowed(&profiles[3], &git, true));
    git.args = Value::Null;
    assert!(!allowed(&profiles[4], &git, true));
}

/// Opt in explicitly. Reads inventory only, without modifying Docker or existing accounts.
#[tokio::test]
#[ignore = "requires a Docker CLI and access to a live local engine"]
async fn live_inventory() {
    let f = Fixture::new();
    let owner = f.sign_in(f.setup_payload()).await;
    let req = post_json(
        "/api/action",
        json!({"op":"snapshot","context":"default"}),
        &owner,
    );
    let (_, inventory) = f.send(req, Code::OK).await;
    assert!(!field(&inventory["host"], "version").is_empty());
    assert_eq!(inventory["warnings"], json!([]));
    for name in [
        "containers",
        "images",
        "volumes",
        "networks",
        "registries",
        "events",
        "history",
        "deployments",
    ] {
        assert!(inventory[name].is_array(), "Missing {name}");
    }
    for c in inventory["containers"].as_array().unwrap() {
        for name in ["id", "image", "stack", "state", "name", "ports", "status"] {
            assert!(c[name].is_string(), "Unexpected {name} field");
        }
    }
}

#[test]
fn activity_resolves_container_names_without_duplicating_local_actions() {
    let id = "a".repeat(64);
    let mut snapshot = json!({
        "containers":[{"id":id,"name":"web"}],
        "events":[{"op":"container.start","time":51,"target":id,"user":"Sam"}]
    });
    let events = json!([
        {"op":"container.start","time":50,"target":"web","user":"Docker"},
        {"op":"container.stop","time":60,"target":"web","user":"Docker"}
    ]);
    merge_events(&mut snapshot, &events);
    let merged = snapshot["events"].as_array().unwrap();
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[0]["op"], "container.stop");
    assert_eq!(merged[1]["target"], "web");
    assert_eq!(merged[1]["user"], "Sam");
}

#[cfg(feature = "bundle")]
#[tokio::test]
async fn standalone_serves_only_bundled_assets() {
    let f = Fixture::new();
    for (url, status) in [
        ("/", Code::OK),
        ("/mark.svg", Code::OK),
        ("/.zentauri/setup-token", Code::NOT_FOUND),
        ("/src/main.rs", Code::NOT_FOUND),
    ] {
        let request = HttpRequest::get(url).body(Body::empty()).unwrap();
        let response = f.routes.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), status);
        if url == "/" {
            let bytes = to_bytes(response.into_body(), 65536).await.unwrap();
            let html = std::str::from_utf8(&bytes).unwrap();
            assert!(html.contains("Zentauri"));
            for path in html.split('"').filter(|v| v.starts_with("/assets/")) {
                let request = HttpRequest::get(path).body(Body::empty()).unwrap();
                assert_eq!(
                    f.routes.clone().oneshot(request).await.unwrap().status(),
                    Code::OK
                );
            }
        }
    }
}

#[test]
fn incomplete_restore_does_not_reopen_initial_setup() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("audit.json"), "[]").unwrap();
    assert!(App::open(dir.path().to_owned()).is_err());
    assert!(!dir.path().join("setup-token").exists());
}

#[tokio::test]
async fn maintenance_allows_review_and_blocks_writes_and_webhooks() {
    let dir = tempfile::tempdir().unwrap();
    let mut state = App::open(dir.path().to_owned()).unwrap();
    state.maintenance = true;
    state.secure = true;
    state
        .accounts
        .lock()
        .unwrap()
        .setup("Owner", PASSWORD)
        .unwrap();
    let app = Arc::new(state);
    let f = Fixture {
        routes: router(app.clone()),
        app,
        _dir: dir,
    };
    let owner = f
        .sign_in(json!({"method":"login","username":"Owner","password":PASSWORD}))
        .await;
    f.action(&owner, "user.list", json!({}), Code::OK).await;
    for op in [
        "user.remove",
        "group.save",
        "container.stop",
        "deploy.save",
        "governance.repair",
        "kube.apply",
        "swarm.scale",
    ] {
        f.action(
            &owner,
            op,
            json!({"name":"owner","source":"git"}),
            Code::LOCKED,
        )
        .await;
    }
    let hook = post_json("/api/webhook/invalid", json!({}), "");
    f.send(hook, Code::SERVICE_UNAVAILABLE).await;
}

#[tokio::test]
async fn home_access_requires_a_global_admin_browser_and_omits_network_details_from_audit() {
    use std::cell::RefCell;
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::UnixStream,
    };

    let mut f = Fixture::new();
    let (owner, limited, secret) = f
        .app
        .access(|a| {
            a.setup("Owner", PASSWORD).unwrap();
            a.manage(
                "user.save",
                &json!({
                    "name":"Alex","password":PASSWORD,"admin":false,"grants":{"east":"admin"}
                }),
            )
            .unwrap();
            let credential = a
                .key_action("Owner", "token.issue", &json!({"name":"test","days":1}))
                .unwrap();
            (
                format!("zentauri={}", a.issue_session("Owner", false).unwrap()),
                format!("zentauri={}", a.issue_session("Alex", false).unwrap()),
                credential["token"].as_str().unwrap().to_owned(),
            )
        })
        .await;
    for op in [
        "controller.status",
        "controller.check",
        "controller.install",
        "sites.status",
        "sites.save",
        "inspector.overview",
        "inspector.history",
        "inspector.measure",
        "inspector.schedule",
        "inspector.diagnose",
        "archives.list",
        "archives.files",
        "archives.job",
        "archives.run",
        "archives.lab",
        "archives.schedule",
        "archives.cancel",
        "archives.retention",
        "storage.appDatabase",
        "storage.gameAlerts",
        "storage.gameWorldList",
        "tools.ports",
        "tools.doctor",
        "tools.files",
        "tools.migrate",
        "tools.dependencies",
        "tools.status",
        "tools.save",
        "tools.remove",
        "tools.check",
        "tools.forecast",
        "tools.crash",
        "agent.list",
        "agent.prepare",
        "agent.finish",
        "agent.remove",
    ] {
        f.action(&limited, op, json!({}), Code::FORBIDDEN).await;
        let mut bearer = post_json(
            "/api/action",
            json!({"op":op,"args":{},"context":"east"}),
            "",
        );
        bearer.headers_mut().insert(
            header::AUTHORIZATION,
            format!("Bearer {secret}").parse().unwrap(),
        );
        f.send(bearer, Code::FORBIDDEN).await;
    }
    let revision = "a".repeat(32);
    let save = json!({
        "enabled":true, "hostname":"private-host.local", "networkId":"b".repeat(32),
        "interface":"wlan-private", "port":8443, "revision":revision,
    });
    let renew = json!({"revision":revision});
    for (op, args) in [
        ("home.status", json!({})),
        ("home.scan", json!({})),
        ("home.save", save.clone()),
        ("home.renew", renew.clone()),
    ] {
        f.action(&limited, op, args.clone(), Code::FORBIDDEN).await;
        let payload = json!({"op":op,"args":args,"context":"private-context"});
        let mut bearer = post_json("/api/action", payload.clone(), "");
        bearer.headers_mut().insert(
            header::AUTHORIZATION,
            format!("Bearer {secret}").parse().unwrap(),
        );
        f.send(bearer, Code::FORBIDDEN).await;
        f.send(
            post_json("/api/action", payload.clone(), ""),
            Code::FORBIDDEN,
        )
        .await;

        let (client, mut server) = UnixStream::pair().unwrap();
        let controller = async {
            let mut line = String::new();
            BufReader::new(&mut server)
                .read_line(&mut line)
                .await
                .unwrap();
            assert!(line.ends_with('\n'));
            assert_eq!(
                serde_json::from_str::<Value>(&line).unwrap(),
                json!({"op":op,"args":args})
            );
            server
                .write_all(b"{\"available\":true,\"description\":\"private-result\"}\n")
                .await
                .unwrap();
        };
        let request = home::TEST_CONNECTION.scope(
            RefCell::new(Some(client)),
            f.send(post_json("/api/action", payload, &owner), Code::OK),
        );
        let (_, (_, result)) = tokio::join!(controller, request);
        assert_eq!(
            result,
            json!({"available":true,"description":"private-result"})
        );
    }
    f.action(
        &owner,
        "home.save",
        json!({"name":"private-value"}),
        Code::BAD_REQUEST,
    )
    .await;
    f.action(&owner, "home.unknown", json!({}), Code::FORBIDDEN)
        .await;
    drop(f.routes);
    Arc::get_mut(&mut f.app).unwrap().maintenance = true;
    f.routes = router(f.app.clone());
    let unavailable = f.action(&owner, "home.status", json!({}), Code::OK).await;
    assert_eq!(unavailable["available"], false);
    assert!(unavailable["reason"].is_string());
    f.action(&owner, "home.save", save, Code::LOCKED).await;
    f.action(&owner, "home.renew", renew, Code::LOCKED).await;

    let audit = f.action(&owner, "audit.list", Value::Null, Code::OK).await;
    let events = audit["events"].as_array().unwrap();
    let mut successes = Vec::new();
    for entry in events
        .iter()
        .filter(|e| field(e, "op").starts_with("home."))
    {
        let op = field(entry, "op");
        assert!(matches!(op, "home.save" | "home.renew"));
        assert_eq!(entry["target"], "");
        assert_eq!(entry["context"], "");
        if entry["success"] == true {
            successes.push(op);
        }
    }
    successes.sort_unstable();
    assert_eq!(successes, ["home.renew", "home.save"]);
    for private in [
        "private-",
        "wlan-private",
        &revision,
        &"b".repeat(32),
        &secret,
    ] {
        assert!(!audit.to_string().contains(private));
    }
}

#[tokio::test]
async fn home_access_records_the_outcome_even_if_the_listener_disconnects_the_browser() {
    use std::{cell::RefCell, time::Duration};
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::UnixStream,
        time::{sleep, timeout},
    };

    let f = Fixture::new();
    let owner = f.sign_in(f.setup_payload()).await;
    let (client, mut server) = UnixStream::pair().unwrap();
    let save = json!({
        "enabled":false, "hostname":"zentauri.local", "networkId":"",
        "interface":"", "port":8443, "revision":"a".repeat(32),
    });
    timeout(Duration::from_secs(5), async {
        let mut line = String::new();
        let mut reader = BufReader::new(&mut server);
        // Drop the HTTP request once the daemon starts work, before it replies.
        tokio::select! {
            _ = home::TEST_CONNECTION.scope(
                RefCell::new(Some(client)), f.action(&owner, "home.save", save, Code::OK),
            ) => panic!("Home access returned before receiving the controller response"),
            bytes = reader.read_line(&mut line) => assert!(bytes.unwrap() > 0),
        }
        assert_eq!(
            serde_json::from_str::<Value>(&line).unwrap()["op"],
            "home.save"
        );
        server
            .write_all(b"{\"available\":true,\"enabled\":false}\n")
            .await
            .unwrap();
        loop {
            let audit = f.action(&owner, "audit.list", Value::Null, Code::OK).await;
            if let Some(entry) = audit["events"]
                .as_array()
                .unwrap()
                .iter()
                .find(|e| e["op"] == "home.save")
            {
                assert_eq!(entry["success"], true);
                assert_eq!(entry["user"], "Owner");
                return;
            }
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("Missing home access receipt after disconnect");
}

#[tokio::test]
async fn activity_clear_is_confirmed_scoped_and_preserves_audit() {
    let mut f = Fixture::new();
    let owner = f
        .app
        .access(|a| {
            a.setup("Owner", PASSWORD).unwrap();
            a.record("Owner", "image.pull", "east", "test", true, IP);
            format!("zentauri={}", a.issue_session("Owner", false).unwrap())
        })
        .await;
    f.action(&owner, "activity.clear", json!({}), Code::BAD_REQUEST)
        .await;
    let result = f
        .action(&owner, "activity.clear", json!({"confirm":true}), Code::OK)
        .await;
    let since = result["since"].as_i64().unwrap();
    assert!(!activity_visible(&json!({"time":since/1_000_000}), since));
    assert!(activity_visible(&json!({"atMicros":since+1}), since));
    assert!(!activity_visible(
        &json!({"op":"activity.clear","atMicros":since+1}),
        since
    ));
    f.app
        .access(move |a| {
            assert_eq!(a.activity_since("east"), since);
            assert_eq!(a.activity_since("west"), 0);
        })
        .await;
    let audit = f.action(&owner, "audit.list", Value::Null, Code::OK).await;
    let rows = audit["events"].as_array().unwrap();
    assert!(rows.iter().any(|e| e["op"] == "image.pull"));
    assert!(
        rows.iter()
            .any(|e| e["op"] == "activity.clear" && e["success"] == true)
    );
    drop(f.routes);
    Arc::get_mut(&mut f.app).unwrap().maintenance = true;
    f.routes = router(f.app.clone());
    f.action(
        &owner,
        "activity.clear",
        json!({"confirm":true}),
        Code::LOCKED,
    )
    .await;
}

#[test]
fn unknown_data_format_is_never_overwritten() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("data");
    drop(App::open(dir.clone()).unwrap());
    let schema = dir.join("state-format.json");
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&schema).unwrap()).unwrap(),
        json!({"format":1})
    );
    fs::write(&schema, br#"{"format":2}"#).unwrap();
    assert!(App::open(dir.clone()).is_err());
    assert_eq!(fs::read(&schema).unwrap(), br#"{"format":2}"#);
    fs::remove_file(schema).unwrap();
    assert!(App::open(dir).is_ok());
}

#[tokio::test]
async fn session_ids_are_not_credentials_and_revocation_takes_effect() {
    let f = Fixture::new();
    let one = f.sign_in(f.setup_payload()).await;
    let two = f
        .sign_in(json!({"method":"login","username":"Owner","password":PASSWORD}))
        .await;
    let status = |cookie: &str| post_json("/api/auth", json!({"method":"device.status"}), cookie);
    let (_, devices) = f.send(status(&one), Code::OK).await;
    let rows = devices["sessions"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    let target = rows.iter().find(|r| r["current"] == false).unwrap();
    let id = field(target, "id");
    assert!(!id.is_empty());
    f.send(status(&format!("zentauri={id}")), Code::FORBIDDEN)
        .await;
    f.send(
        post_json("/api/auth", json!({"method":"device.revoke","id":id}), &one),
        Code::OK,
    )
    .await;
    f.send(status(&two), Code::FORBIDDEN).await;
    assert_eq!(
        f.send(status(&one), Code::OK).await.1["sessions"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    f.send(
        post_json("/api/auth", json!({"method":"device.secrets"}), &one),
        Code::FORBIDDEN,
    )
    .await;
    f.send(
        post_json(
            "/api/auth",
            json!({"method":"device.register","password":PASSWORD}),
            "",
        ),
        Code::FORBIDDEN,
    )
    .await;
    let (_, challenge) = f
        .send(
            post_json("/api/auth", json!({"method":"device.login"}), ""),
            Code::OK,
        )
        .await;
    assert_eq!(challenge["rpId"], "console.example");
    let challenge = challenge["challenge"].clone();
    for _ in 0..2 {
        f.send(
            post_json(
                "/api/auth",
                json!({"method":"device.finishLogin","challenge":challenge,"credential":{}}),
                "",
            ),
            Code::BAD_REQUEST,
        )
        .await;
    }
}
