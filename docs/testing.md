# Test coverage

Zentauri's main integration target is **one Linux host running Docker Engine and Compose**. The project also has tests that simulate several environments, external services and cluster APIs. **There is no recorded end-to-end run against multiple independent Docker hosts.**

Use the release results to see what ran and the [developer commands](#reproduce-the-checks) to repeat individual checks. A test script in the repository describes a scenario. Only a recorded run establishes a result for a particular build.

## 1.4.2 release results

These checks ran against a single Linux Docker host. Browser tests used a separate controller with disposable accounts. The upgrade check used the installed controller.

| Area | Verified locally | Limits |
| --- | --- | --- |
| Automated checks | 173 Rust tests, 83 frontend tests, TypeScript checking and 11 backup tests passed. Chromium checked all 55 guides at 320 and 1366 pixels. | Two opt-in Rust tests were skipped. |
| App Store | Nginx, PostgreSQL and MongoDB started with loopback ports, host directories under `/srv/zentauri/apps` and no CPU or memory quota. HTTP, SQL and authenticated MongoDB probes succeeded. Navigation and inventory refresh worked during installation. | The other six apps, custom host paths, optional Docker volumes and transfers were not exercised live in this run. |
| Stack editor | Chromium verified the MongoDB name, custom port, restart policy, both mounts, optional limits and environment. The generated password stayed out of the Compose document, URL and browser storage. Discarding opened a clean editor on the next visit. | The edited draft was discarded before deployment. |
| Activity and forms | An administrator cleared the test feed. Older entries stayed hidden after reload and audit records remained. Chromium checked network creation at 320, 1366 and 1920 pixels, created an isolated bridge and opened the volume form. | The installed activity feed was left intact. No overlay or multi-host network was created. |
| Home access | Lifecycle tests covered first activation, removal, restart and certificate persistence. A configuration backup was restored into a temporary directory before the live upgrade. The move to `/srv/zentauri/network` retained the original TLS certificate over both the local name and IP. Both containers reported healthy. A request from a separate Docker subnet received HTTP 403. | No physical phone, router changes or multi-host deployments were tested. |

## 1.4.1 home container checks

| Area | Verified locally | Limits |
| --- | --- | --- |
| Automated checks | 171 Rust tests, 80 frontend tests, TypeScript checking and seven isolated home HTTPS tests passed. | Two opt-in Rust tests were skipped. |
| First use | A disposable controller detected the physical Wi-Fi interface through the admin API. Startup, status and explicit discovery left no home container, saved settings or certificates. | Only one physical Linux host was tested. |
| Container lifecycle | The Docker lab verified failed activation cleanup, stale edit rejection, removal on disable, a new ID on re-enable and restoration of enabled access on startup. Both PEM bundles remained byte-identical across the cycle. | The lab uses an isolated loopback interface and simulates discovery, controller readiness and multicast advertisement. |
| Browser | Chromium exercised trust, both QR codes, certificate download and renewal, port changes and disable. All 55 offline guides fit at 320 and 1366 pixels. A simulated router change stopped access. An address change on the trusted bridge reissued the server certificate under the original CA. | The browser lab uses a prestarted companion. No physical phone or mobile trust store was tested. |
| Upgrade | After migration from 1.4.0, Docker reported both containers healthy with access enabled. The saved settings and CA matched. Both the local name and Wi-Fi IPv4 address served the original TLS certificate. A request from a separate Docker subnet received HTTP 403. | No router configuration changes or physical DHCP lease changes were tested. |

See [home network access](#home-network-access) for test commands.

## 1.4.0 release results

These checks ran on a single Linux host with Docker Engine 29.7.2. The browser exercise used disposable accounts and a separate Docker bridge. The live checks used the installed controller and its actual Wi-Fi interface.

| Area | Verified locally | Limits |
| --- | --- | --- |
| Application | The TypeScript check, production builds, 80 web tests, 171 Rust tests and six companion tests passed. The Rust suite covered administrator sessions, maintenance restrictions, unavailable sockets, invalid requests and audit receipts after a browser disconnect. | Two opt-in Rust tests for general inventory and Compose lifecycle were skipped in this build. Their previous results are below. |
| Settings and help | Chromium used the packaged controller to enable sharing, change the port, renew the certificate and disable sharing. The test checked the trust gate, both QR codes, PEM and DER downloads and their fingerprint. Settings and all 55 offline articles fit at 320 and 1366 pixels. | No physical phone, mobile browser or device trust store was used. |
| Address changes | The Docker test disconnected the test interface and attached it again with a different private IPv4 address. HTTPS recovered without a settings change. The new leaf certificate validated against the original CA. The IP QR code changed and the hostname stayed the same. A different simulated router on the same subnet closed the listener. | Docker supplied the actual interfaces and IP addresses. The test substituted the physical adapter classification and router MAC. It did not interrupt the host Wi-Fi, renew its DHCP lease or replace its router. |
| Recovery | Tests checked a busy port, a missing mDNS publisher, automatic renewal inside the renewal period, a damaged CA file, a restart with persisted settings, and disabling access while disconnected. | Expiry was simulated. The tests did not wait for a real certificate to expire or exercise all Linux network managers. |
| Installed service | The previous controller backup passed checksum and test restore. The host resolved the local name over mDNS. The browser assets, login requirement, HTTPS health checks, cookie flags and origin checks passed. Requests from a separate Docker subnet returned HTTP 403 even with a forwarded address header. The original loopback address still worked. | The host's own resolver and a container checked access. Firewall settings, client isolation and multicast handling vary by network. No remote engine or multi-host test ran. |

## 1.3.0 release results

These runs used Docker Engine 29.7.2 on one Linux host. The host CLI used Compose 2.40.3. The packaged controller uses the Compose client in its own image. The test controller had separate accounts and data. Its temporary stacks, containers, networks and volumes shared the host's default Docker engine.

| Area | Verified locally | Limits |
| --- | --- | --- |
| Build and logic | The TypeScript check, production web build, 74 web tests and 167 regular Rust tests passed. The two opt-in Rust tests passed separately against the local inventory and a disposable Compose stack. | The web build warned about the size of the main JavaScript chunk. No performance benchmark was run. |
| Offline help | Chromium opened all 54 English articles in the packaged demo workspace at 1366 and 320 pixels. The checks covered headings, content, viewport overflow and browser errors. | These checks did not execute every procedure described in the manual or test other browser engines. |
| Game servers | The packaged controller produced Compose previews for all seven games at both widths. An isolated Factorio server hosted on loopback with a custom host directory. The test stopped the server, edited, uploaded and downloaded files, verified and restored a backup, then changed the player limit and checked the retained history. | Minecraft Java and Bedrock, Valheim, Terraria, Satisfactory and Palworld were previewed only. Neither Minecraft EULA was accepted. No game client connected. The scheduled backup tests used a separate fixture in 1.2.0. |
| App Store | Automated tests checked template generation for all nine apps. Chromium installed Nginx with one click and customized PostgreSQL, MongoDB, Redis, Valkey and MariaDB. Tests verified loopback ports, volumes, resource limits and generated credentials. Nginx served its home page, both SQL databases answered a query and MongoDB accepted an authenticated ping. Redis and Valkey rejected anonymous access and responded to authenticated clients. | Grafana, Uptime Kuma and Ollama were not started. The tests did not expose a public endpoint, migrate a user database or exercise application upgrades. |
| Deployment progress | With automatic inventory polling disabled, Chromium left the Nginx preview and saw the inventory refresh after deployment. During a transfer it visited Task Manager and Volumes, returned to the old URL and opened the destination stack. The backend reported stopping, starting and checking replacement health. Unit tests covered user and context isolation, late responses and polling failures. | Live progress belongs to the current tab. A reload clears the tab's task history. A successful Compose operation does not guarantee application readiness. |
| Container moves | A standalone container joined one stack and then moved to another. The checks verified a persistent file, host port, environment, stack revisions and unrelated container IDs. A separate exercise moved the last service out of a project. A failed health check restored the original running container and prior stack revision. | Replacement changes the Docker ID. Unmounted files are lost. The tests did not simulate power loss, simultaneous external changes or rollback of writes to shared data. |
| Local upgrade | A stopped 1.1.0 installation was backed up. Its checksum and an isolated restore of the configuration were verified before replacing only the controller. The 1.3.0 service passed its health check, recognized the initialized data directory and served the new web assets. | The archive excludes the installation key, game worlds and game archives. The check did not perform a full host rebuild or a downgrade. |

For multi-host and cluster features, see the [platform matrix](#multiple-hosts-and-other-platforms). The earlier release results below record separate test runs.

## 1.2.0 release results

These checks used one local Linux Docker Engine, the native debug server and Chromium. Each live deployment used disposable test resources.

| Area | Verified | Remaining limits |
| --- | --- | --- |
| Build and logic | TypeScript and the production web build passed. All 61 web tests and 160 regular Rust tests passed. The two opt-in Rust tests also passed separately with the local inventory and a temporary Compose project. | The web build reported a large main JavaScript chunk. No load or latency benchmark was run. |
| Game setup | Compose previews ran for Minecraft Java, Minecraft Bedrock, Factorio, Valheim, Terraria, Satisfactory and Palworld. Tests checked the expected game ports and mount targets. Both Minecraft presets required an explicit EULA choice. | Only Factorio was started by this test suite. No game client joined. Compatibility of individual mods, versions, crossplay, routers and public access remains unverified. |
| Game server lifecycle | Factorio reported hosting on loopback. Chromium exercised a clean stop, creation and editing of text files, upload, download, backup, verification and restoration. Updating the player limit from 10 to 12 preserved files and backup history across container replacement. | The live game used a dedicated host directory. The named-volume test used synthetic game data. |
| Backup and recovery | Docker fixtures covered host folders and named volumes, scheduled execution, checksum failure, failed extraction, interrupted restore, retained safety copies and blocked writes to active storage. Eleven offline backup tests passed. A local HTTPS receiver checked scheduled configuration uploads and an isolated restore. | No remote storage provider, disk failure, full-disk condition or large-world recovery benchmark was exercised. A live backup cannot capture unsaved game state. |
| Integrations | Five simulated delivery tests passed. Swarm, Kubernetes, Helm and Omni scenarios passed using local command fixtures. | No live cluster or multi-host environment was used. See [platform coverage](#multiple-hosts-and-other-platforms). |

## Historical coverage

The [release verification log](verification.md) records the individual checks and their limitations. These results belong to the releases listed below. A later change can affect any of these paths.

| Area | Recorded evidence | Limit |
| --- | --- | --- |
| Docker and Compose | 1.0.0 exercised the packaged app, disposable workloads, lifecycle actions, rollback, networks and storage on a local engine. Existing containers and projects were tracked, released and imported while preserving their IDs and data. | The test resources shared one Docker daemon. |
| Container management | 0.5.0 and 1.0.0 covered Console, Attach, log streams, resize, detach, permissions and protection of restricted resources. A CUDA memory check passed on a compatible GPU with direct device mappings. | GPU runtime requests, other drivers and hardware need separate checks. |
| Games | 1.1.0 previewed the Minecraft Java, Bedrock and Factorio definitions in Chromium. A local Factorio server reported hosting with both a named volume and a custom host directory. The host directory contained a save and the expected settings. | Neither Minecraft edition was launched. The preview left the EULA choice to the user. This run gives no evidence for later presets or a player joining a game. |
| Browser and permissions | 1.1.0 checked ten pages across six widths from 320 to 1920 pixels, audit cleanup permissions, log history and public registry controls. Earlier tests covered scoped access, revocation and session invalidation. | Chromium coverage is limited to the pages, widths and roles exercised. Registry UI fixtures use synthetic responses. |
| Backup and recovery | 1.0.0 covered isolated exports, failed recovery with the wrong key or passphrase, local retention, offline recovery and a loopback storage receiver. Earlier tests restored a Docker volume into a new volume. | Controller state, volumes and game files have separate recovery paths. The receiver checked requests locally. Remote storage and recovery time remain site-specific. |
| Identity and integrations | Earlier runs used a local HTTPS issuer, OAuth2 Proxy, an isolated OpenLDAP service, a private HTTPS Git repository and a loopback registry. Notification tests substituted transports. | External providers, MFA, cloud credentials, real message delivery and remote NFS or SMB mounts remain unverified. |

Historical test counts measure executed cases. The project has no published percentage for line or branch coverage. A successful local run gives no assurance of feature parity with another product, independent security certification, production load capacity or a particular recovery objective.

## Multiple hosts and other platforms

The distinction between an environment name and a working remote engine matters. For example, [the recovery drill](../scripts/test_recovery.py) provides the names `east`, `west`, `lab` and `hidden` through a temporary Docker command. This lets the test verify direct, team and group permissions after a restore without connecting to those hosts.

| Capability | Evidence available | Still unverified |
| --- | --- | --- |
| Docker contexts, groups and monitoring | The [packaged Docker test](../scripts/test_docker.py) exercises fleet access, metrics and policy repair on `default`. The recovery drill tests permissions across synthetic context names. | Independent engines over SSH or mutual TLS, concurrent inventory, partial outages, reconnection, isolation of identically named resources and repairs across hosts. |
| [Swarm](swarm.md) | Standalone-engine detection ran locally. A [Docker CLI fixture](../scripts/test_swarm.py) supplies simulated manager, service and task responses. | A live manager, worker placement, quorum loss, rolling updates, secrets, configs and recovery on real nodes. |
| [Kubernetes and Helm](kubernetes.md#verification) | Tests use simulated commands or real clients talking to a loopback API. Earlier client checks used kubectl 1.37.4 and Helm 3.19.0. | Cluster credentials, TLS, admission, RBAC, scheduling, reconciliation, workload readiness and real rollback behavior. |
| [Talos and Omni](omni.md) | A [local CLI fixture](../scripts/test_omni.py) exercises plan review, changed inputs, confirmation and policy decisions. | Any live Omni tenant, Talos machine or cluster lifecycle. |
| [Podman](podman.md#limits-and-verification) | A temporary Docker CLI configuration exercises registration and collision handling through a local Docker socket. | An actual Podman service, rootless operation and API compatibility. |

Before relying on multiple hosts, run a separate staging exercise with two disposable engines. Give each a distinct Docker context and create identically named temporary resources on both. Verify the following with one account limited to a single context and another authorized on both.

1. Compare inventory, effective access, metrics and audit records with the intended engine. Confirm that a denied action leaves both engines unchanged.
2. Change a disposable resource on one engine and verify the other by its own Docker ID. Repeat after a controller restart and after revoking the relevant grant.
3. Make one staging endpoint unavailable, check the surviving host and inspect sample timestamps. Restore connectivity and confirm that actions, alerts and history still refer to the correct environment.
4. Verify backup selection, recovery and cleanup independently on each host. Record the observed results and failures before expanding the deployment.

These are proposed staging checks. The local suites below do not perform this exercise.

## Reproduce the checks

Run commands from the repository root on Linux. Use Rust stable with Rust 2024 support, Node.js 24, pnpm 11 and Python 3. Build the web assets before compiling with `bundle`. The native executable embeds the contents of `dist/` at build time.

### Build and test without a Docker daemon

The installation and build steps may fetch dependencies on a fresh machine. Use the checked-in lockfiles. The regular Rust suite skips two opt-in Docker tests. The web tests cover logic, routing and documentation. Browser automation runs separately.

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm build
cargo test --locked --all-features
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo build --locked --release --features bundle
python3 -B scripts/test_backup.py
python3 -B scripts/test_connectors.py
```

The following tests start temporary loopback servers with isolated state. They use simulated commands or generated identities. The [native recovery drill](backup.md#native-recovery-drill) restores synthetic controller state.

```sh
python3 -B scripts/test_recovery.py target/release/zentauri
python3 -B scripts/test_access_v1.py target/release/zentauri
python3 -B scripts/test_swarm.py target/release/zentauri
python3 -B scripts/test_kube.py target/release/zentauri
python3 -B scripts/test_omni.py target/release/zentauri
```

### Local Docker integration

Use an isolated Linux test host with a local `default` context, Docker socket access, Compose v2 and the cached `node:24-bookworm-slim` image. Run the tests sequentially. The first command reads inventory. The second creates a temporary Compose project. Check that each command reports one executed test, since an exact-name filter can also succeed with zero matches.

```sh
cargo test --locked --all-features api_tests::live_inventory -- --ignored --exact
ZENTAURI_REQUIRE_LIMITS=1 ZENTAURI_RESTRICT_COMPOSE=1 ZENTAURI_REGISTRIES=docker.io \
  cargo test --locked --all-features live_stack::compose_lifecycle -- --ignored --exact
```

The packaged tests run a temporary controller with Docker socket access and create and remove actual Docker resources. Build the local image from this checkout first. Confirm the tag matches [compose.yaml](../compose.yaml).

```sh
docker compose build
python3 -B scripts/test_docker.py zentauri:1.4.2
python3 -B scripts/test_external.py zentauri:1.4.2
```

For file and backup tests, cache the exact Python helper image pinned in [test_storage.py](../scripts/test_storage.py). The [game storage test](../scripts/test_game_storage.py) gives the helper image a temporary Minecraft repository tag. It exercises real Docker mounts, file operations, archive verification, failed extraction and restoration using disposable data. The `--scheduled` option also waits up to 85 seconds for a scheduled run. The temporary image runs Python. A game itself must be tested separately.

```sh
python3 -B scripts/test_storage.py target/release/zentauri
python3 -B scripts/test_game_storage.py target/release/zentauri --scheduled
```

### Home network access

Build the controller image from this checkout. The unit suite runs with loopback only. The integration test needs Linux, the local default Docker context, the host `ip` command, Node.js, Playwright and Chromium. It creates a temporary bridge on a free private subnet, a socket volume and two temporary containers. The controller's test port is published on loopback. Neither container receives the Docker socket. The test deliberately supplies synthetic router metadata to a virtual adapter. Do not mount that fixture in a real installation.

The separate lifecycle test needs the local Docker socket and permission to create temporary bind mounts under the host temporary directory. Its disposable controller uses the socket to create and remove a real companion on a loopback-only network. Run this test only with a trusted local image on a development engine.

```sh
docker run --rm -i --network none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges:true --tmpfs /tmp:rw,noexec,nosuid,nodev,size=24m \
  --entrypoint python3 -w /app zentauri:1.4.2 -B - < scripts/test_home_unit.py
python3 -Bu scripts/test_home.py
python3 -Bu scripts/test_home_lifecycle.py
```

For an actual client test, follow the [home network guide](https.md#home-network-access) from another device on the trusted LAN. Check the name and IP separately, verify the CA fingerprint before installation and confirm that the original local dashboard remains available.

### Browser checks

Install Playwright and its Chromium runtime separately. Set `PLAYWRIGHT_MODULE` to an absolute module path if Node cannot resolve `playwright`. The registry and audit checks use fixtures. The remaining commands need Docker. Layout checks require a protected running container, and the guide rendering test needs the packaged image.

```sh
node scripts/test_registry_ui.cjs
node scripts/test_audit_cleanup.cjs target/release/zentauri
node scripts/test_layout.cjs target/release/zentauri
node scripts/test_docs.cjs zentauri:1.4.2
node scripts/test_game_servers.cjs target/release/zentauri
ZENTAURI_TEST_FACTORIO=1 node scripts/test_game_servers.cjs zentauri:1.4.2
ZENTAURI_EDITOR_ONLY=1 node scripts/test_apps_moves.cjs zentauri:1.4.2
ZENTAURI_SKIP_MOVES=1 node scripts/test_apps_moves.cjs zentauri:1.4.2
node scripts/test_apps_moves.cjs zentauri:1.4.2
ZENTAURI_EXTRA_APPS=1 node scripts/test_apps_moves.cjs zentauri:1.4.2
```

Run the app tests on a disposable default Docker engine with the `nginx` project name available and `node:24-bookworm-slim` in the local image cache. The editor-only run checks the forms, Activity and the MongoDB draft. It creates a temporary bridge. The default run installs Nginx, PostgreSQL and MongoDB and tests transfers. Set `ZENTAURI_SKIP_MOVES=1` for installations alone. The extra run installs Redis, Valkey and MariaDB. Installation tests bind the host's `/srv/zentauri/apps` directory and need a free `nginx` subdirectory for the one-click test. Docker may pull app images. Cleanup targets the test workloads and their app directories. Images stay cached.

For a separate live Factorio run, set `ZENTAURI_TEST_FACTORIO=1` on the game server command. The run can download a game image and leave it cached. A Compose preview checks configuration. Confirm server startup, client connectivity and saved progress separately for each game and version you plan to use.

See [additional local tests](operations.md#release-verification) and [gateway verification](gateway-tests.md) for GPU, registry, Git, HTTPS and identity prerequisites.

## Record a run

Record the revision, build or image tag, host and tool versions, exact commands and optional flags. Identify each real service and each simulated dependency. List failures, skips, cleanup issues and anything left untested. Keep credentials, private host details, world files, raw logs and screenshots containing user data out of the report.
