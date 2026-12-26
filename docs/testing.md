# Test coverage

Zentauri's main integration target is **one Linux host running Docker Engine and Compose**. The project also has tests that simulate several environments, external services and cluster APIs. **There is no recorded end-to-end run against multiple independent Docker hosts.**

Use the release results to see what ran and the [developer commands](#reproduce-the-checks) to repeat individual checks. A test script in the repository describes a scenario. Only a recorded run establishes a result for a particular build.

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
| Container management | 0.5.0 and 1.0.0 covered Console, Attach, log streams, resize, detach, permissions and protection of restricted resources. A CUDA memory check passed on an RTX 5070 Laptop GPU with direct device mappings. | GPU runtime requests, other drivers and hardware need separate checks. |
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
python3 -B scripts/test_docker.py zentauri:1.3.0
python3 -B scripts/test_external.py zentauri:1.3.0
```

For file and backup tests, cache the exact Python helper image pinned in [test_storage.py](../scripts/test_storage.py). The [game storage test](../scripts/test_game_storage.py) gives the helper image a temporary Minecraft repository tag. It exercises real Docker mounts, file operations, archive verification, failed extraction and restoration using disposable data. The `--scheduled` option also waits up to 85 seconds for a scheduled run. The temporary image runs Python. A game itself must be tested separately.

```sh
python3 -B scripts/test_storage.py target/release/zentauri
python3 -B scripts/test_game_storage.py target/release/zentauri --scheduled
```

### Browser checks

Install Playwright and its Chromium runtime separately. Set `PLAYWRIGHT_MODULE` to an absolute module path if Node cannot resolve `playwright`. The registry and audit checks use fixtures. The remaining commands need Docker. Layout checks require a protected running container, and the guide rendering test needs the packaged image.

```sh
node scripts/test_registry_ui.cjs
node scripts/test_audit_cleanup.cjs target/release/zentauri
node scripts/test_layout.cjs target/release/zentauri
node scripts/test_docs.cjs zentauri:1.3.0
node scripts/test_game_servers.cjs target/release/zentauri
ZENTAURI_TEST_FACTORIO=1 node scripts/test_game_servers.cjs zentauri:1.3.0
node scripts/test_apps_moves.cjs zentauri:1.3.0
ZENTAURI_EXTRA_APPS=1 node scripts/test_apps_moves.cjs zentauri:1.3.0
```

Run the app tests on a disposable default Docker engine with the `nginx` project name available and `node:24-bookworm-slim` in the local image cache. The default run installs Nginx, PostgreSQL and MongoDB and tests transfers. The extra run installs Redis, Valkey and MariaDB. Docker may pull app images. The tests remove their workloads and leave the images cached.

For a separate live Factorio run, set `ZENTAURI_TEST_FACTORIO=1` on the game server command. The run can download a game image and leave it cached. A Compose preview checks configuration. Confirm server startup, client connectivity and saved progress separately for each game and version you plan to use.

See [additional local tests](operations.md#release-verification) and [gateway verification](gateway-tests.md) for GPU, registry, Git, HTTPS and identity prerequisites.

## Record a run

Record the revision, build or image tag, host and tool versions, exact commands and optional flags. Identify each real service and each simulated dependency. List failures, skips, cleanup issues and anything left untested. Keep credentials, private host details, world files, raw logs and screenshots containing user data out of the report.
