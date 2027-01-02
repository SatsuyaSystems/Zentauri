# Test coverage

Zentauri's main integration target is **one Linux host running Docker Engine and Compose**. The project also has tests that simulate several environments, external services and cluster APIs. **There is no recorded end-to-end run against multiple independent Docker hosts.**

Use the release results to see what ran and the [developer commands](#reproduce-the-checks) to repeat individual checks. A test script in the repository describes a scenario. Only a recorded run establishes a result for a particular build.

## 6.0.0 local integration

[Release verification](verification.md#600) lists the boundaries of each check. This release combines 5.0.1 through 6.0.0 on one Linux Docker Engine. These are local results with sample data. No production workloads are required.

- The final build passed 213 Rust tests plus two Docker-dependent tests for inventory and Compose, Clippy, TypeScript checking, 129 browser-independent web tests and production bundling. Seventeen additional Python tests covered the game, database and infrastructure helpers. The unchanged agent was checked with mutual TLS and refused unrelated credentials and a second registration.
- The packaged controller ran in disposable projects. Checks covered default and custom installs, a local registry upgrade from 5.0.0, rollback, external resources, authorization, backups, logs, metrics, home access, CA reuse and removal of the HTTPS companion.
- Image tests imported uniquely labeled synthetic images, checked pinning and policy revisions and removed a reviewed image. Browser checks include the visual editor, the extension shelf and live Docker change signals. The local model endpoint was simulated. No real model was downloaded.
- Game checks use HTTP fixtures, synthetic Minecraft handshakes and RCON, and isolated world files. Database tests used PostgreSQL 16, MariaDB 11, MySQL 8.4, MongoDB 8 and Redis 7. The migration tests staged an encrypted application under a different installation key and ran the offline installer using a disposable recovery repository.
- Profile tests paused and resumed a test container on separate scheduler passes. Two-service rehearsals used isolated local resources. Physical UPS shutdown, USB attachment, remote shares, Wake-on-LAN, live multiplayer and production proxy traffic require separate checks. No multi-host cluster or long-duration retention test was run.

### Installed controller

A separate local 5.0.0 installation was stopped and backed up before replacement. The archive checksum passed. An isolated restore matched the access database and vault marker byte for byte. The installation key stayed outside the configuration archive. The SQLite rehearsal passed twice on a temporary copy. After the upgrade, HTTP and trusted local HTTPS reported 6.0.0, both services became healthy, and the controller used the expected host bind mounts. Chromium verified the login screen at 1440 and 390 CSS pixels without submitting account credentials.

### Repeat the 6.0 checks

Use a disposable local Docker host. The scripts need access to the default Docker socket and can start containers, publish loopback ports and create temporary resources. Cache the test images listed by each script first. Install Playwright with its matching Chromium binary, and Python's pexpect for the installer test. The browser scripts accept PLAYWRIGHT_MODULE when the package is outside the project. Build the matching controller and agent locally before the packaged tests.

```sh
python3 -B scripts/build_release.py
node --experimental-strip-types --test --test-isolation=none web/*.test.ts
python3 -B scripts/test_runtime6.py
python3 -B scripts/test_data6.py
python3 -B scripts/test_infra6.py
python3 -B scripts/test_data6_docker.py zentauri:6.0.0
python3 -B scripts/test_data6_transfer.py zentauri:6.0.0
python3 -B scripts/test_data6_install.py
node scripts/test_six.cjs zentauri:6.0.0
node scripts/test_runtime6.cjs zentauri:6.0.0
node scripts/test_data6.cjs zentauri:6.0.0
node scripts/test_infra6.cjs zentauri:6.0.0
```

The local upgrade test requires the earlier 5.0.0 image too. It uses a temporary loopback registry. Historical commands below target their corresponding releases.

## 5.0.0 local integration

[Release verification](verification.md#500) lists the milestones. The local scope is a Linux Docker Engine with Compose. The installed controller stays separate from test controllers with temporary accounts. Tests use disposable containers, networks and files. Registry update tests use a short-lived local registry. Browser tests use Chromium.

- Rust tests include live inventory and the Compose lifecycle with an existing Docker socket. TypeScript, web tests and production bundling cover the English interface, app grouping, safe drafts, signed catalogs, templates and documentation routes.
- Installation and update tests include initial setup, external resources, authorization, encrypted archives, backups, a local 4.0.0 to 5.0.0 update, forced failure and rollback. Agent tests cover mutual TLS and refusal of a second owner.
- Docker tests use temporary storage to simulate a missing or replaced drive. They check a grouped restore and a rehearsal, plus the failed-health guard on a copied app. Recovery rules use deterministic failure fixtures. Physical SMB and NFS mounts, actual disk loss, a production app cutover and source retirement remain unverified.
- A simulated Java server exercises the player portal, RCON, CPU policies and both branches of a scheduled idle-game workflow. Other game protocols, Discord and mod services use offline fixtures. No game client, actual game install, Discord service or mod download was required.
- Local DNS and HTTPS use a temporary upstream and test CA. Network tests cover sockets, a peer handshake and reservation conflicts. A daemon candidate was validated without changing host settings. Real SMART failure, per-process power attribution, arbitrary routers, all GPU models and a live daemon restart remain unverified.
- All six bundles pass Compose configuration checks. The browser test opens Personal Cloud in the stack editor. A separate custom Nginx template was deployed and reached on loopback using the cached nginx:stable-alpine image. Complete production bring-up of every third-party service, radio hardware, push delivery to a phone, external identity providers, public distribution, real remote clusters and whole-machine disaster recovery remain outside these checks.

### Recorded local checks

The integrated run passed 207 Rust tests plus two Docker-dependent tests, 123 web tests, TypeScript checking, Clippy and the packaged production build. Chromium inspected 81 guides at widths of 320 and 1366 pixels. The user interface regression checks cover the Undo prompt with docked logs open, stale preference changes, recent navigation and restoring container, network and volume drafts. The release series used successive local builds. The final UI changes were checked again against the packaged browser suite for these areas.

Restoring the pre-upgrade controller archive into temporary storage passed a byte comparison. The SQLite tool completed two runs against that offline copy. On a small four-record sample on a temporary filesystem, repeated JSON reads averaged 0.23 ms and SQLite reads 0.10 ms. File copy with verification took 0.46 ms and SQLite insert took 0.33 ms. The two write paths perform different work. These measurements do not support replacing the production data format.

### Repeat the new checks

Use a disposable host or dedicated Docker context with no valuable workloads. The packaged end-to-end tests deliberately use the default local engine. Inspect scripts before running. Set `PLAYWRIGHT_MODULE` to your installed Playwright module if unavailable on the default Node path. Install its Chromium browser first. The five-series tests use a small cached Python image. See individual scripts for fixture requirements.

```sh
python3 -B scripts/test_state_lab.py
python3 -B scripts/test_game_pro.py
python3 -B scripts/test_portal_helper.py
python3 -B scripts/test_resilience.py
node scripts/test_everyday.cjs zentauri:5.0.0
node scripts/test_five.cjs zentauri:5.0.0
node --experimental-strip-types scripts/test_marketplace.cjs zentauri:5.0.0
node scripts/test_resilience.cjs zentauri:5.0.0
node scripts/test_game_pro.cjs zentauri:5.0.0
ZENTAURI_TEST_GAME_IDLE=1 node scripts/test_game_pro.cjs zentauri:5.0.0
ZENTAURI_TEST_GAME_IDLE=failure node scripts/test_game_pro.cjs zentauri:5.0.0
node scripts/test_portal.cjs zentauri:5.0.0
```

The [SQLite rehearsal](state-lab.md) tests interrupted migration, repeat startup, mismatched snapshots and exact round trips. Existing installations retain their files.

## 4.0.0 local integration

The following checks ran during 4.0 development on one Linux Docker Engine with Compose. They combine packaged controller tests, isolated databases, browser automation and local fixtures. Test accounts and temporary services are independent of existing application data.

| Area | Verified | Limits |
| --- | --- | --- |
| Install and update | Default and custom installation, repeat guard, a 3.0.0 to 4.0.0 update through a loopback registry, failure rollback, login and local release packaging. | No public release, remote registry upload or second physical machine. |
| Workspace | Home links and startup, browser layouts at 320, 390 and 1366 pixels, split logs, live CPU edits for two disposable containers, diagnostics and filtered JSON download. | Browser emulation. No physical phone or live weather request. |
| Access | Chromium virtual authenticator with user verification, registration, login, rejected replay, removal, session revocation and encrypted secret round trip. Single-use Docker agent binding, mutual TLS and rejection of unrelated certificates. | No physical passkey or independent remote host. |
| Files | Create, save, stale-write refusal, version history, trash and recovery. Synthetic path, link, size, concurrency and metadata cases. | Not a general-purpose host filesystem manager. External writers should be stopped during editing. |
| Applications | Host and volume Compose previews, pinned catalog and digest rejection, read-only host YAML review, two-stack browser installation, PostgreSQL and MariaDB user creation, rotation and TCP sign-in. | A preview does not exercise every image. No production database or data migration. |
| Games | Six new setup forms, settings transfer, temporary access and revocation, simulated Minecraft console, player management, commands, checkpoint and restore guards, Java and Bedrock world ZIP transfers. | No game license accepted, full game launches, real players, Discord delivery or extended restart timer test. |
| Updates and recovery | Offline clone, scheduling and cancellation, HTTP failure restoring the former container, archive replica, retention preview, staged and file recovery, real PostgreSQL, MariaDB and MongoDB test imports. | No external account, physical NAS, production recovery or undo of writes made to shared data. |
| Network access | Local HTTPS, hostname and IP, IP change, router mismatch, CA continuity, enable and disable with a temporary controller. | A Docker lab cannot cover every physical adapter or router. |

### Reproduce 4.0.0 checks

Use a disposable Linux Docker host. Review fixture requirements in each script. Browser tests require Playwright and Chromium. The update test needs both controller versions and the local registry image. App and database checks need cached database images. No upload is required.

```bash
python3 -B scripts/build_release.py
python3 -B scripts/test_install.py
python3 -B scripts/test_local_release.py 3.0.0 4.0.0
python3 -B scripts/test_update_docker.py
python3 -B scripts/test_docker.py zentauri:4.0.0
python3 -B scripts/test_external.py zentauri:4.0.0
python3 -B scripts/test_agent.py zentauri:4.0.0 zentauri-agent:4.0.0
python3 -B scripts/test_directory.py
python3 -B scripts/test_game_worlds.py
python3 -B scripts/test_archive_databases.py zentauri:4.0.0
node scripts/test_four.cjs zentauri:4.0.0
node scripts/test_desktop.cjs zentauri:4.0.0
node scripts/test_game_controls.cjs zentauri:4.0.0
node scripts/test_app_pro.cjs zentauri:4.0.0
node scripts/test_app_group.cjs zentauri:4.0.0
node scripts/test_app_import.cjs zentauri:4.0.0
node scripts/test_upgrade_lab_ui.cjs zentauri:4.0.0
node scripts/test_archive_ui.cjs zentauri:4.0.0
node scripts/test_docs.cjs zentauri:4.0.0
```

## 3.0.0 local integration

The results below combine local runs during development of 3.0.0. Some tests use deliberately limited fixtures. A preview validates a plan without launching the third-party application. Tests that modify Docker use disposable projects and are intended for a dedicated test host.

| Area | Checked | Limits |
| --- | --- | --- |
| Controller and agent | Normal and Custom installer, repeat-install guard, upgrade from 2.0.0 through a loopback registry, authenticated login, backup and failed-image rollback. Single-use pairing, TLS checks, rebind refusal and environment UI. | Local Docker Engine only. No public release, independent remote machine, router changes or third-party identity service. |
| Docker management | Real exec console, metrics, logs, network and volume lifecycle, Compose, standalone and external stack adoption and detach, drift correction, role boundaries and audit. | Isolated test resources. No deletion of existing application data. |
| Workbench | HTTP, TCP, ping, restart and weekly samples, active host port, namespace dependency, crash report, disk samples, merged logs with saved filters, Docker command preview, bind-to-volume and volume-to-bind round trips. A real scheduled failure stopped only the selected disposable container. | No real messages to external channels. Connector tests replace transports. No long-term prediction accuracy study or automatic cache pruning on a working host. |
| Applications | All 59 recipes resolved in three storage modes. 118 packaged deployment previews checked host folders and named volumes. Catalog import, WordPress database selection, Compose editor handoff and responsive layout passed. | No full startup of all 59 images. Shared production databases, release-note HTTP replies and external proxy configuration were not tested live. |
| Game servers | Disposable Java-compatible fixture with simulated RCON, scheduled commands, player statistics, clone guards, checkpoints, ZIP transfer and settings. Live Modrinth metadata lookup, missing CurseForge key rejection. | No new game license acceptance, actual mod download, paid account, real player connection or full boot of every game. |
| Archives | Local deduplication, file and staged restore, integrity rejection and isolated controller probe. PostgreSQL, MariaDB and MongoDB exports. Loopback S3, SFTP and SMB targets and a mounted directory representing a NAS. Empty-directory controller preparation. | No third-party cloud account or physical NAS. Logical dumps need a separate application-level restore check. No full machine rebuild. |
| Workspace | Browser tests covered launcher links and icons, favorites, folders, keyboard navigation, container tabs, English and German switching, dashboard customization and a real docked shell retaining its state across navigation. Help articles were checked at 320 and 1366 pixels. | Browser viewports, not physical phones. English guides and some technical labels remain in English. |

### Reproduce 3.0.0 checks

Use a disposable local Docker host. Build the matching controller and agent with the release script. The installer and upgrade checks need the previous controller image, a local registry image and Compose. Browser scripts use Playwright and Chromium. Inspect the headers of each script for additional fixture images before running it.

```bash
python3 -B scripts/test_install.py
python3 -B scripts/test_local_release.py 2.0.0 3.0.0
python3 -B scripts/test_update_docker.py
python3 -B scripts/test_agent.py zentauri:3.0.0 zentauri-agent:3.0.0
python3 -B scripts/test_docker.py zentauri:3.0.0
python3 -B scripts/test_external.py zentauri:3.0.0
python3 -B scripts/test_backup.py
python3 -B scripts/test_recovery_offline.py
python3 -B scripts/test_connectors.py
ZENTAURI_TEST_RULE_TIMERS=1 node scripts/test_workbench.cjs zentauri:3.0.0
node scripts/test_desktop.cjs zentauri:3.0.0
node scripts/test_app_preview.cjs zentauri:3.0.0
node scripts/test_app_catalog_ui.cjs zentauri:3.0.0
node scripts/test_game_controls.cjs zentauri:3.0.0
node scripts/test_archive_ui.cjs zentauri:3.0.0
node scripts/test_docs.cjs zentauri:3.0.0
```

## 2.0.0 local integration

All 183 default Rust tests passed. The two opt-in Rust tests for live inventory and Compose lifecycle passed separately. All 96 web unit tests passed. The following checks used one Linux Docker Engine with local test projects. The installer used a locally built image. Test containers, fixtures and registries were disposable.

| Area | Verified | Limits |
| --- | --- | --- |
| Controller | Normal and Custom setup, repeat-install guard, loopback registry updates from 1.7.0 to 1.7.1 and from 1.7.1 to 2.0.0, failed-image rollback | No external upgrade distribution or second machine required for these checks |
| Docker workloads | Live inventory, terminal, standalone and batch updates, rollback after failed startup and unhealthy replacements, volume archives, webhook lifecycle, external enrollment, stack import and detach with original IDs and data | During concurrent replacement a snapshot warned about missing metrics. The isolated rerun passed. |
| Agent | Internal bridge, one controller pairing, mTLS, rejected second pairing and restart persistence | Both controllers used one Docker host |
| Network access | Enable and disable, certificate persistence, network changes, address renewal and router mismatch | Isolated test network, no physical Wi-Fi handover |
| App proxy | HTTP origin, TLS, optional authentication, UDP and TCP DNS, stale targets and conflict handling | Local fixtures, no configuration changes on a real router |
| Storage and diagnostics | Read-only bind size, Docker volume, writable layer, schedule toggle, log matching and redaction, history and narrow layouts | No destructive cache pruning or 30-day soak |
| Updates | A deliberately failing service exited with code 42. A Docker volume archive was created and the original image and saved revision were restored | Persistent data rollback is manual |
| App Store | 14 recipes resolved in three storage modes. 28 deployment previews covered default paths and Docker volumes. Nginx served a page, a shared parent prevented erasure and a separate custom installation was removed | The other apps were not started as part of this matrix |
| Game servers | Simulated Minecraft console, player list, checkpoint success and failure, timed reminder and restart, Java world round trip, offline Bedrock ZIP transfer and properties controls | No live game sessions, pack download, EULA acceptance or sleep and wake test |
| Browser | Packaged Chromium, guides on desktop and mobile layouts, worker activation, manifest icons, uncached API and simulated install prompt | No physical phone installation or cross-browser matrix |

Reproduce selected checks with local image tags and the [browser prerequisites](#browser-checks). Use disposable hosts for destructive integration checks. The registry rehearsal requires the two specified local controller images and the `registry:2` image. Cache `nginx:stable-alpine`, `node:24-bookworm-slim` and the pinned Python storage helper before the workload checks. The installer ZIP contains setup instructions, a Compose file and the script, and downloads the published stable image. The self-update rehearsal writes images only to a short-lived loopback registry.

```sh
python3 -B scripts/test_install.py
python3 -B scripts/test_local_release.py 1.7.0 1.7.1
python3 -B scripts/test_local_release.py 1.7.1 2.0.0
python3 -B scripts/test_update_docker.py
python3 -B scripts/test_agent.py zentauri:2.0.0 zentauri-agent:2.0.0
python3 -B scripts/test_docker.py zentauri:2.0.0
python3 -B scripts/test_external.py zentauri:2.0.0
node scripts/test_insights.cjs zentauri:2.0.0
node scripts/test_app_preview.cjs zentauri:2.0.0
node scripts/test_game_controls.cjs zentauri:2.0.0
ZENTAURI_TEST_GAME_TIMERS=1 node scripts/test_game_controls.cjs zentauri:2.0.0
node scripts/test_sites_ui.cjs zentauri:2.0.0
node scripts/test_pwa_ui.cjs zentauri:2.0.0
node scripts/test_docs.cjs zentauri:2.0.0
```

The Nginx installation check uses a fresh random project under the default apps directory. Run it on a disposable installation. If another controller owns the parent mount, use `ZENTAURI_TEST_SHARED_ROOT=1 node scripts/test_app2.cjs zentauri:2.0.0` to check the refusal to erase shared data. Run `ZENTAURI_TEST_APP_CUSTOM=1 node scripts/test_app_removal.cjs zentauri:2.0.0` to exercise removal of a separate temporary directory.

## 1.7.0 release checks

The [guided installer](setup.md) passed Normal and Custom on disposable Linux Docker projects. `python3 -B scripts/test_install.py` requires Python pexpect and the local 1.7.0 image. It pipes the script to Bash through a pseudo-terminal, substitutes temporary storage and an unprivileged loopback port and uses Docker to prepare root-owned directories. It checks invalid inputs, resolved policies, private file permissions, health and refusal to overwrite. The `--ghcr` run verified both installation modes with the stable image from GHCR. Interactive sudo authentication and anonymous pulls were not tested.

A disposable Linux amd64 Compose project passed both a failed-image rollback and an upgrade from 1.6.2 to 1.7.0. Checks covered the original container ID on rollback, an offline archive, the same loopback port, the health endpoint, a fresh login and the authenticated status endpoint. The packaged browser test passed the local build lockout, simulated release review, cancel and confirm actions, polling and 320 px and desktop layouts.

See [installation and updates](releases.md) for the corresponding user steps. Use `python3 -B scripts/test_controller_update.py` for offline checks and `python3 -B scripts/test_update_docker.py` for a disposable local Compose upgrade and failed-start recovery. Run `node scripts/test_update_ui.cjs zentauri:1.7.0` for the packaged browser guard and simulated release review. The Docker test requires local 1.6.2 and 1.7.0 images. It backports the helper into a throwaway older image and substitutes local images for registry access. These checks do not publish packages or verify cross-host agent upgrades, non-amd64 builds or recovery after a host power loss.

## 1.6.2 app removal and agent releases

Run `python3 scripts/build_release.py` from the checkout, then use the [browser prerequisites](#browser-checks). The removal test requires cached `nginx:stable-alpine` and `mongo:8.0` images. It creates disposable installations on the local Docker host, checks a custom bind directory, both MongoDB volumes, generated credentials, a volume schedule, a shared read-only mount and stale confirmation. The separate default folder test expects an unused `/srv/zentauri/apps` on a disposable host with no other controller mounting the parent. Never target a production database. The agent tests use an internal Docker bridge on one machine.

```sh
node scripts/test_app_removal.cjs zentauri:1.6.2
ZENTAURI_TEST_APP_DEFAULT=1 node scripts/test_app_removal.cjs zentauri:1.6.2
node scripts/test_game_removal.cjs zentauri:1.6.2
python3 -B scripts/test_agent.py zentauri:1.6.2 zentauri-agent:1.6.2
node scripts/test_agent_ui.cjs zentauri:1.6.2 zentauri-agent:1.6.2
```

## 1.6.1 game removal checks

Run `node scripts/test_game_removal.cjs zentauri:1.6.1` with the [browser prerequisites](#browser-checks) on a local Docker host with `itzg/minecraft-server:stable` cached. The test creates a disposable controller, a Compose service with a sleep entrypoint, temporary host files and standalone containers with a test volume. It checks the confirmation, stale reviews, stopped consumers, archive cleanup, symlink isolation and the mobile layout. It does not launch a game, accept a license, exercise a remote Docker host or simulate a disk failure.

## 1.6.0 release results

These checks used one Linux Docker engine and temporary controller containers. The agent ran on an internal bridge with no published host port.

| Area | Verified locally | Limits |
| --- | --- | --- |
| Automated checks | 173 Rust tests and 87 frontend tests passed, including authorization checks for agent actions. TypeScript, 11 archive tests and four offline recovery tests passed. | Two opt-in Rust tests were skipped. |
| Agent identity | Two temporary controllers generated different client certificates. The agent rejected plaintext, a missing certificate, the other controller and a different binding on restart. The correct controller used Docker inventory and exec over TLS. | This checks separate keys. A copied client private key represents the same identity. No external penetration test was performed. |
| Pairing and removal | A malformed agent code and a repeated completion failed. The original host identity survived container recreation. Removing the local context left the second controller unable to connect. | No physical second host, public port, firewall change, certificate expiration or production trust rotation was exercised. |
| Browser | Chromium checked a single recent activity row, agent setup and resume, verification, live fleet health, switching, removal and narrow layouts. | The one-event snapshot was a fixture. The agent connection used the real local Docker socket and an isolated network. |

Use the [browser prerequisites](#browser-checks). Run only on a trusted disposable Linux Docker host with the current controller and agent images. The first test loads the pairing helper from the checkout. The browser test exercises the packaged helper. Both tests remove their temporary containers and networks.

```sh
docker build -t zentauri-agent:1.6.0 ./agent
python3 -B scripts/test_agent.py zentauri:1.6.0 zentauri-agent:1.6.0
node scripts/test_agent_ui.cjs zentauri:1.6.0 zentauri-agent:1.6.0
```

## 1.5.0 release results

The recovery tests used a single local Docker engine. All destructive checks used temporary workloads or synthetic state.

| Area | Verified locally | Limits |
| --- | --- | --- |
| Automated checks | 173 Rust tests, 85 frontend tests, TypeScript checking, 11 archive tests and four offline recovery tests passed. | Two opt-in Rust tests were skipped. |
| Selective recovery | A temporary container and volume were changed independently. Each rollback restored only the selected contents. The volume retained numeric ownership. A stale plan failed and a damaged archive was rejected before downtime. | No database consistency guarantees, special drivers, device files, ACLs or live database migrations were tested. |
| Combined recovery | A removed container, local volume and user-defined bridge were recreated together from a point containing an external stack and controller state. A separate managed Nginx stack reverted to its original editor revision and running environment. A safety point was recorded. An isolated app directory test restored the original file on the host. | External Compose source files, other engines, cross-host recovery and power loss during replacement were not tested. |
| Controller | Offline activation recovered synthetic audit and SQLite records, preserved separate directories and rejected a locked installation and a modified manifest. The live controller upgrade used a separate offline configuration archive with a verified test extraction. Local HTTPS retained its certificate. | The installed controller was previewed only. Its accounts and application data were never rolled back. |
| Browser | Chromium exercised combined capture, verification, selective network recreation, controller staging and the configuration tab. Layout checks covered the recovery screens and 55 guides at 320 and 1366 pixels. | No physical mobile device was tested. |

### Recovery tests

Use the [browser prerequisites](#browser-checks) and a disposable Linux Docker host with the current controller image and `nginx:stable-alpine` cached. The Docker tests require control over that engine. They create temporary labeled resources and clean them up after the run. The controller data for the Docker tests lives in temporary memory.

```sh
python3 -B scripts/test_backup.py
python3 -B scripts/test_recovery_offline.py
node scripts/test_recovery_ui.cjs zentauri:1.5.0
node scripts/test_recovery_managed.cjs zentauri:1.5.0
docker run --rm --pull=never --read-only --network=none --cpus=1 --memory=1g \
  --cap-drop=ALL --security-opt=no-new-privileges:true \
  --tmpfs /data:rw,noexec,nosuid,nodev,size=750m --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m \
  -v /var/run/docker.sock:/var/run/docker.sock -e ZENTAURI_RECOVERY_TEST=1 \
  -i --entrypoint python3 zentauri:1.5.0 -IB - < scripts/test_recovery_points.py
```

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
python3 -B scripts/test_docker.py zentauri:1.6.0
python3 -B scripts/test_external.py zentauri:1.6.0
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
  --entrypoint python3 -w /app zentauri:1.6.0 -B - < scripts/test_home_unit.py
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
node scripts/test_docs.cjs zentauri:1.6.0
node scripts/test_game_servers.cjs target/release/zentauri
ZENTAURI_TEST_FACTORIO=1 node scripts/test_game_servers.cjs zentauri:1.6.0
ZENTAURI_EDITOR_ONLY=1 node scripts/test_apps_moves.cjs zentauri:1.6.0
ZENTAURI_SKIP_MOVES=1 node scripts/test_apps_moves.cjs zentauri:1.6.0
node scripts/test_apps_moves.cjs zentauri:1.6.0
ZENTAURI_EXTRA_APPS=1 node scripts/test_apps_moves.cjs zentauri:1.6.0
```

Run the app tests on a disposable default Docker engine with the `nginx` project name available and `node:24-bookworm-slim` in the local image cache. The editor-only run checks the forms, Activity and the MongoDB draft. It creates a temporary bridge. The default run installs Nginx, PostgreSQL and MongoDB and tests transfers. Set `ZENTAURI_SKIP_MOVES=1` for installations alone. The extra run installs Redis, Valkey and MariaDB. Installation tests bind the host's `/srv/zentauri/apps` directory and need a free `nginx` subdirectory for the one-click test. Docker may pull app images. Cleanup targets the test workloads and their app directories. Images stay cached.

For a separate live Factorio run, set `ZENTAURI_TEST_FACTORIO=1` on the game server command. The run can download a game image and leave it cached. A Compose preview checks configuration. Confirm server startup, client connectivity and saved progress separately for each game and version you plan to use.

See [additional local tests](operations.md#release-verification) and [gateway verification](gateway-tests.md) for GPU, registry, Git, HTTPS and identity prerequisites.

## Record a run

Record the revision, build or image tag, host and tool versions, exact commands and optional flags. Identify each real service and each simulated dependency. List failures, skips, cleanup issues and anything left untested. Keep credentials, private host details, world files, raw logs and screenshots containing user data out of the report.
