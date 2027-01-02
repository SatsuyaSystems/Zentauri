# Zentauri

Manage Docker containers, Compose stacks and game servers from a self-hosted web interface. A Rust and Axum controller serves the React interface (English with optional German translations) and API and uses the Docker CLI. The Linux Compose project includes a companion for optional home network access. Embedded SQLite stores the activity timeline. Files on the host hold the rest of the application state.

[Setup tutorial](docs/setup.md) · [Install from GitHub](#install-from-github) · [Build from source](#run-with-docker-compose) · [Test coverage](docs/testing.md) · [Operations](docs/operations.md) · [Backup and recovery](docs/backup.md)

## Install from GitHub

Zentauri runs on Linux x86-64 with Docker Engine and Compose v2. The [interactive installer](install.sh) downloads the latest published stable controller from GHCR. To use the exact version in this checkout, [build from source](#run-with-docker-compose). Start in an interactive terminal on a fresh host.

```bash
curl -fsSL https://github.com/SatsuyaSystems/Zentauri/releases/latest/download/install.sh | bash
```

1. Choose **Normal** for `127.0.0.1:7878` or **Custom** for the address, port, monitoring, HTTPS cookie and deployment policies.
2. Review the plan. Confirm to pull the image and start Compose. The controller receives full access to the Docker socket.
3. Display the setup code privately. Open [Zentauri](http://127.0.0.1:7878), choose **Connect Docker** and create your administrator.

Configuration lives in `~/.config/zentauri` and persistent state in `/srv/zentauri`. The installer refuses to overwrite an existing installation. See the [complete setup tutorial](docs/setup.md) for SSH access, settings and troubleshooting. Already installed? Use [Update Center or manual upgrades](docs/releases.md).

## What you can do

- Inspect existing Docker workloads, stream logs, open a console, attach to a process and manage images, networks and volumes.
- Follow deployments across pages and review the current phase and elapsed time in **Operations → Task Manager**.
- Track [external containers and stacks](docs/external.md) without recreating them. Review a Compose change before deploying it.
- [Install common apps](docs/stack-v1.md#install-an-app-in-one-click) in one click, including MongoDB, PostgreSQL and Nginx.
- [Move a container](docs/external.md#move-a-container-to-a-stack) into a managed Compose stack or transfer it between eligible stacks.
- Create [game servers](#host-a-game) from fifteen presets. Browse game files and schedule backups for each persistent world.
- Manage access for users and teams, inspect changes in the audit log and apply deployment policies.
- Connect a phone or laptop over [home network HTTPS](docs/https.md#home-network-access) with a local name and a QR code.
- Open **Help & docs** in the sidebar for the searchable offline manual.

![Choose an app, review its local port and install it from the Zentauri App Store](docs/screenshots/app-store.png)

## Tested scope

The main target is a **single Linux host running Docker Engine and Compose**. The project includes controls for additional environments and cluster platforms. Multi-host operation has no recorded end-to-end verification. The [test coverage matrix](docs/testing.md) separates local Docker runs, simulated services and untested environments for each release.

## Run locally

The standalone Linux build embeds its web assets. Start it from the project directory so it finds the same data directory each time.

```sh
./target/release/zentauri
```

Open [Zentauri](http://127.0.0.1:7878). A fresh server opens a demo with two simulated environments. Try the menus, container operations, templates and team roles without changing Docker. Reloading clears demo edits.

To connect your own Docker installation, choose **Connect Docker** or click the **Demo** badge. Read the one-time setup code on the server and create the first administrator. The password must have at least 12 characters.

```sh
cat .zentauri/setup-token
```

The code changes on each start until setup succeeds, then the server removes the file. The browser never receives the code from the API. After setup the app requires sign-in. An administrator can still explore sample data from the sign-in page.

For live use, the service account needs the Docker CLI, permission to access the intended Docker engines, and Compose v2 for stacks. Git deployments require Git and CA certificates. Tag checks require Buildx. Check the service account's environments with `docker context ls`. Configure remote engines as Docker contexts on the server using SSH or mutual TLS. Choose **Environments → Discover contexts** to refresh the list. Keep the mapping of context names to trusted hosts stable because access grants and deployment records use those names.

## Manual download

For installation without the wizard, save [compose.ghcr.yaml](compose.ghcr.yaml) as `compose.yaml` in its own directory. Follow the [installation and update guide](docs/releases.md). This Linux amd64 installation uses the stable GitHub Container Registry image. Global administrators can review and install releases in **Update Center**. The source checkout below stays on local builds.

## Run with Docker Compose

Compose binds the Docker host's `/srv/zentauri` directory to `/data` in the container. Stop the native executable first if it occupies port 7878. **Upgrading from a named volume?** [Copy your existing data](docs/operations.md#migrate-a-named-volume) before recreating the service.

For a **fresh installation** on a rootful Linux Docker host, create the private directory first. Compose refuses to create a missing source path.

```sh
sudo mkdir -m 0700 /srv/zentauri
python3 scripts/build_release.py
docker compose up --no-build -d --wait
docker compose exec -T zentauri cat /data/setup-token
```

The local release script requires Python 3.11+ and Buildx. It prepares the controller and matching agent tag without starting an agent. For a controller-only build use `docker compose build`. Skip the build if the required images for `zentauri:6.0.0` are already on this Docker host. Open [Zentauri](http://127.0.0.1:7878), select **Connect Docker** and complete setup. The controller's Docker configuration at `/data/docker` lives on the host at `/srv/zentauri/docker`. Add remote contexts there as needed. The host directory persists after `docker compose down`.

**Access to the Docker socket grants extensive control of the host.** The controller and its temporary self-update helper use this socket. Fresh installs run only the controller. Saving an enabled home network creates a protected `home` container using Linux host networking. Saving **Disabled** removes it and preserves settings and certificates. Keep the controller private. Never expose the Docker daemon on an unauthenticated TCP port. Use trusted administrators, reviewed repositories and separate engines for workloads that require isolation. Follow the [Docker daemon security guidance](https://docs.docker.com/engine/security/#docker-daemon-attack-surface).

### Publish the dashboard on a server

Set the host binding directly in [compose.yaml](compose.yaml) under `services.zentauri.ports`. The default `127.0.0.1:7878:7878` keeps HTTP local. To publish on **all IPv4 interfaces** on an isolated management network, replace that single entry with the following mapping.

```yaml
ports:
  - "0.0.0.0:7878:7878"
```

Run `docker compose config --quiet` and `docker compose up --no-build -d --wait zentauri`. Connect to the server's real address. **Port 7878 serves unencrypted HTTP.** Restrict access before publishing it. For remote administration use an SSH tunnel or the [HTTPS gateway](docs/https.md#https). See [host address and port](docs/operations.md#choose-the-host-address-and-port) for single-interface bindings, verification and rollback.

## Open Zentauri on another device

1. On the Docker host, sign in as a global administrator and open [Settings → Network access](http://127.0.0.1:7878/#/settings/network-access).
2. Verify the detected home network and save it as trusted. The default HTTPS address is `https://zentauri.local:8443`. Keep the local tab open for recovery.
3. Follow the [home network guide](docs/https.md#home-network-access) to verify and install the public CA certificate on the second device. Scan the address QR code or use the displayed IP address. Sign in only after the browser verifies HTTPS.

With the default port mapping, the controller stays at `http://127.0.0.1:7878` on the host. Home access follows IP changes within the trusted network and stops when the network no longer matches. Keep the HTTPS port off the public internet. The private certificate authority and home settings live separately under `/srv/zentauri/network`. Follow [network identity backup](docs/backup.md#home-network-identity) to preserve trust across recovery.

For a dedicated HTTPS gateway and an optional OIDC sign-in page, follow the [HTTPS deployment guide](docs/https.md). The overlays require site-specific certificates and credentials. [Provider profiles](docs/providers.md) cover Keycloak, Microsoft Entra ID and Okta.

## Connect another Docker host

Use **Environments → Add environment** to link one Docker host to this controller with mutual TLS. Build the dedicated Rust image with `python3 scripts/build_release.py --agent-only`. The agent pins the controller certificate at installation and persists its identity in `/srv/zentauri/agent` on the target. Restrict its port to the controller. Read the [agent guide](docs/monitoring.md#connect-a-docker-host-with-zentauri-agent) before installation or replacement.

## Local tools in 6.0.0

Open **Settings → Workspace preferences** to switch between the full sidebar and everyday pages. The new tools require an unrestricted administrator on the packaged local controller. Scheduled removals, host actions, on-demand listeners and local model integration require separate setup. See [the setup tutorial](docs/setup.md) for a fresh install or offline recovery.

- [Everyday controls](docs/workspace-6.md) — Reorder columns, select ranges, adjust contrast and set keyboard shortcuts.
- [Storage cleaner](docs/cleaner.md) — Measure folders, pin images and keep a chosen number of versions.
- [Visual Compose builder](docs/visual-compose.md) — Connect services, check ports and edit bind mounts in a shared draft.
- [Wake on demand and Game lab](docs/runtime6.md) — Start services on demand and manage game files, players and backups.
- [Database Center and Migration Center](docs/data6.md) — Browse local databases, recover a table or transfer app data.
- [Monitoring Pro, Update lab and Homelab](docs/infra6.md) — Review metrics, test releases and plan host operations.
- [Local assistant and extensions](docs/assistant.md) — Convert commands, opt into a local model and create cards.
- [Zentauri Home](docs/home-5.md) — Share a curated app portal, synchronize a dashboard and publish status pages.
- [Application Center](docs/applications.md) — Find all services, storage, launch addresses and logs for an app.
- [Storage protection and recovery](docs/resilience.md) — Verify drive identities, move an app, rehearse a restore and approve repairs.
- [Player access and game tools](docs/players.md) — Share a server, review requests and compare modpacks.
- [Network Center](docs/network-center.md) — Check live connections, reserve a port and configure local HTTPS.
- [Automation Studio](docs/automation-studio.md) — Design, simulate and review a workflow with conditions and failure branches.
- [Security Center](docs/security-5.md) — Set up TOTP, review access, grant temporary privileges and rotate credentials.
- [Host Manager](docs/host-manager.md) — Preview operating profiles, share a CPU budget and collect host readings.
- [Marketplace](docs/marketplace.md) — Review a multi-service bundle or verify a signed app catalog.
- [Controller data and SQLite](docs/state-lab.md) — Understand storage locations and rehearse a migration on a private copy.

### Related guides

- [Home and workspace tools](docs/workspace-4.md) — Set up Home, compare containers, edit live limits and diagnose connections.
- [Game Center](docs/game-center.md) — Plan a game server, manage worlds and grant temporary access.
- [App Store Pro](docs/store-pro.md) — Plan groups, review catalog updates and manage database accounts.
- [Sessions, passkeys and secrets](docs/security-center.md) — Review devices, register a passkey, protect sensitive values and set grant expiry.
- [Files and storage locations](docs/files.md) — Choose a host folder, edit small files and recover previous versions.
- [Update Lab and recovery](docs/update-lab.md) — Rehearse a change, check readiness and review restore tests.

- [Insights and safe updates](docs/insights.md) covers storage, network connections, common failure causes, usage comparisons and rollback.
- [Personal workspace](docs/desktop.md) covers the launcher, folders, dashboard widgets, container tabs and docked terminal.
- [Workbench](docs/workbench.md) imports Docker commands and helps you move storage, review dependencies, check ports, explore logs and set up monitors and automated actions.
- [Application catalog](docs/app-catalog.md) describes 59 built-in apps, storage choices, dependencies and custom templates.
- [Incremental archives](docs/archive-center.md) covers encrypted backups, database exports, remote targets and restore tests.
- [Game server catalog](docs/game-hub.md) covers mod browsing, player statistics, cloning and scheduled commands.
- [Game server controls](docs/game-servers-2.md) covers Minecraft player access, scheduled restarts, checkpoints and world transfers.
- [App proxy](docs/sites.md) publishes local web apps over HTTPS with optional DNS and sign-in.
- [Install the web app](docs/pwa.md) explains home screen and desktop installation.

**App Store → Installed apps → Remove** lists the persistent data and saved revisions that will be erased. Stop and review the exact installation before confirming. Independent backups and Docker images are retained.

**Backups → Recovery points** saves selected containers, stacks, local volumes, app and game folders, bridge networks and the controller in a single point. Roll back individual resources or the entire selection. The controller activates offline. Keep the original key and home identity separately. Recovery points contain sensitive plaintext. See the [backup and recovery guide](docs/backup-v1.md) for downtime, coverage and recovery steps.

The [App Store](docs/stack-v1.md#install-an-app-in-one-click) stores new app data in `/srv/zentauri/apps/<stack>/data` by default. Choose **Customize** for another host directory or an explicit Docker volume. CPU and memory are unlimited unless set or required by policy. **Stack editor** opens the selected app with your choices and a separate environment file.

Start with [daily operations](docs/local-v1.md) for diagnostic workflows, ID-based history, port checks, notifications and automatic updates. Configure [Docker tools](docs/docker-v1.md), [stack sources](docs/stack-v1.md) and [access rules](docs/access-v1.md) separately.

**Save the installation key.** The supplied Compose file enables the local vault. On first startup it creates `/srv/zentauri/installation.key` with mode `0600`. Keep a second private copy separate from the data and archives. Neither online nor offline backups include this key. An encrypted installation will refuse startup if the key no longer matches. Follow [Backup Center](docs/backup-v1.md) before upgrading or restoring.

See the [local Docker guide](docs/local-tools.md) for the terminal, merged logs, Dockerfile builds, archive import and export, registry browser, tagging, push, cleanup, network map, container permissions, API tokens and alerts. The advanced controls appear after connecting Docker as a global administrator. Demo changes are temporary. Image monitoring, scheduled backups, external alerts and workload webhooks are opt-in.

| Task | Where to start |
| --- | --- |
| Connect a phone or laptop on the home network | [Settings → Network access](http://127.0.0.1:7878/#/settings/network-access) |
| Install an app with its own persistent storage | [Tools → App Store](http://127.0.0.1:7878/#/app-store) |
| Create a game server, manage files or restore a world | [Tools → Game servers](http://127.0.0.1:7878/#/game-servers) |
| Pull a public image or connect an account | [Registries](http://127.0.0.1:7878/#/registries) |
| Edit, duplicate, rename or update an individual container | [Containers → Edit or duplicate](docs/workloads.md) |
| Track changes to tags and update several containers | [Update Center](docs/updates.md) |
| Load YAML overrides and environment files or save a template | [Stacks → Deploy stack](docs/stacks.md) |
| Browse files, restore into a new volume or schedule local archives | [Volumes](docs/storage.md) |
| Configure S3-compatible application backups | [Settings → Configuration backups](docs/config-backup.md) |
| Register a local Podman socket through Docker compatibility | [Optional socket setup](docs/podman.md) |

The image includes Python 3 and curl for the registry, alert delivery and configuration backup helpers. The native executable uses these tools from the server's PATH. Follow the [configuration backup deployment instructions](docs/config-backup.md) for the additional scripts and private destination file.

## Use the workspace

### Host a game

As a global administrator, open **Tools → Game servers** on a connected Docker host. Choose Minecraft Java or Bedrock from itzg, Factorio, Valheim, Terraria, Satisfactory, Palworld, ARK or Enshrouded. Pick a unique stack name and keep the default loopback binding for a first local test. Minecraft requires your acceptance of the [Minecraft EULA](https://www.minecraft.net/en-us/eula). Review the generated Compose deployment, confirm it and open the server logs before joining.

Under **Game data**, the standard **Host folder** is `/srv/zentauri/games/<server-name>` on the Docker host. Change **Host path** to use a dedicated directory on another drive, or choose **Docker volume** for a fresh named volume. Restricted Compose environments use Docker volumes. Check the source path before confirming. A game server can modify existing files in its folder.

Choose **Manage** to open the server overview. **Settings** reopens compatible presets for reviewed updates. Custom projects remain editable through the stack editor. **Files** lets you browse and download while a server runs. Stop the server before editing files or restoring a backup.

Use **Backups** to create, schedule, verify and download game archives. A restore replaces current game files after saving a recovery copy. Back up the entire `/srv/zentauri/game-archives/` directory, including its index, to separate storage. Configuration and installation backups exclude game worlds and game archives. See the [game server guide](web/docs-guides.md#start-a-local-minecraft-world) for storage, ports and recovery.

To retire a server, open **Game servers → Manage → Remove** after shutdown. Review the dedicated folder or volume, game backups, schedules, stack revisions and default network before confirming. Independent recovery points and volume archives have separate retention.

### Manage workloads and platforms

- **[Existing Docker workloads](docs/external.md)** appear automatically, including stopped containers. Choose **External** under **Containers** or **Stacks**, then **Add to Zentauri** to track a container or a complete Compose project. This does not restart or recreate anything. Use **Release from Zentauri** to undo the assignment.
- **[Environments](docs/monitoring.md)** compares hosts, groups, Docker versions, container health, usage and deployments. Search by group or tag. Enable unattended sampling, audit alerts and an optional bearer-protected Prometheus endpoint.
- **[Governance](docs/governance.md)** previews runtime drift and applies reviewed CPU, memory and restart settings to pinned Docker container IDs. Automatic repair is opt-in.
- **[Kubernetes](docs/kubernetes.md)** uses administrator-supplied kubeconfig contexts and trusted Helm charts. Inspect workloads, logs, network resources and quotas. Review manifests, run rollouts and manage local chart releases. The optional [Omni integration](docs/omni.md) reviews server-approved Talos cluster templates. Provisioning requires a separately configured endpoint and explicit safeguards.
- **Dashboard** shows container CPU and memory as fractions of host capacity. Each environment retains up to 24 hours of aggregate usage across reloads and restarts. The supplied Compose installation also samples the default host in the background after setup. On successful refreshes the server records at most one sample every 30 seconds. Intervals without reads have no samples. Use the legend to hide a metric and the time menu to change the range. Set the refresh interval in Settings.
- **Containers** provides health and tracking filters, multi-select lifecycle actions and a full page per container. Overview links to related resources, Stats displays live CPU, memory, network and disk activity, and Inspect offers a searchable tree or JSON. Full configuration may contain passwords. An eligible administrator can type the container name to reveal it for up to 60 seconds.
- **Logs** supports time ranges, stream selection, search, line numbers and export. **Follow** refreshes every three seconds while the page is visible. Treat output as sensitive. Individual CPU values follow Docker's convention and can exceed 100% on multicore hosts.
- **Console** starts a separate command inside the container. **Attach** connects to its existing main process. It starts in read-only mode. Enabling input requires confirmation and compatible Docker stdin settings. Sending a command to PID 1 can change application state.
- **Create container** supports published ports, environment variables, an existing named volume, network, CPU and memory limits and restart policy. To bind only to the engine host's loopback interface, enter a mapping such as `127.0.0.1:8080:80`. An unqualified mapping like `8080:80` publishes on all interfaces.
- **Stacks** discovers Compose projects by label. Manage an existing project or its individual services directly. You can also import a matching Compose file without restarting containers. To create a stack, use the editor, an Nginx or Redis template, or a public or [private HTTPS Git repository](docs/git.md). Zentauri retains up to 20 successful revision records for each managed stack.
- **Images**, **Volumes**, **Networks** and **Registries** manage Docker resources. A tag check compares digests on demand or on an opt-in schedule. See the [image update guide](docs/images.md). Docker registry credentials are shared through the server CLI across contexts. Configure a Docker credential helper. Users who can pull or run images may be able to use those credentials.
- **[Swarm](docs/swarm.md)** lists manager and worker nodes, services and task placement. On an unrestricted manager administrators can adjust replicas, force an update or roll back a service. Single-node managers also support creating services, changing images and removing services. Config and secret controls require an active manager.
- **Activity** combines Zentauri activity with up to 100 recent matching Docker events from the past day, subject to the daemon's event retention. Global administrators can use **Clear activity** to reset the shared feed for the current environment while preserving the audit log and Docker logs. **Audit log** separately records application actions and supports filters, CSV export and optional local syslog forwarding. See [audit retention and delivery](docs/audit.md).
- **Ctrl+K** or **⌘ K** opens resource search. Escape closes a dialog or menu.

## Access and identity

Local passwords use Argon2id. The default session lifetime is 12 hours and can be changed. Restarting ends active sessions. Password changes and account deletion revoke active sessions. Direct, team and [environment group](docs/groups.md) grants combine using the highest role per context.

| Role | Permissions |
| --- | --- |
| Viewer | Inventory, usage and environment activity |
| Operator | Viewer access, logs, filtered inspection and lifecycle actions |
| Environment admin | Operator access plus one-click workload assignment, container creation and deletion, images, networks and volumes |
| Global admin | All contexts, Compose, Git, Swarm, Kubernetes, Helm, runtime policies, registries, tag checks, groups, users, teams and auditing |

Compose files and every future Git revision can affect the server and its Docker hosts. Only global administrators can manage these deployments. The optional [SSO gateway](docs/sso.md) accepts pre-provisioned users or synchronizes group claims into existing teams. The [LDAP and Active Directory connector](docs/directory.md) supports LDAPS and mapped team access. Keep the backend connection private and use separate credentials for each integration.

## Git automation and recovery

Set a branch and Compose path relative to the repository. A poll interval of zero disables polling. Positive intervals are in minutes. A UTC time window such as `22:00-03:00` limits polling and webhooks, including windows across midnight. Manual saves, redeployments and rollbacks are independent of these recurring windows. Optionally require [time-limited change approvals](docs/changes.md) for the exact Git commit, source, stack and Docker host, including manual deployments. Deployments run serially.

For a managed Git stack, generate a URL under **Manage → Webhook**. Store it privately. An HTTP POST to the URL triggers redeployment from the configured branch. The URL is a bearer secret, displayed once. Avoid logging webhook URLs at reverse proxies. Rotating the URL invalidates the previous one.

A rollback restores the selected files, disables polling and revokes the webhook. Mutable tags and volume contents can still change. Pin digests and back up application data independently. Stack removal retains volumes and deployment directories that may contain mounted files. Monitor disk use and review old checkouts before cleaning them up. Relative bind mounts in Compose resolve on the Docker host. Prefer named volumes when running the manager in a container or targeting a remote engine.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `ZENTAURI_HOST_IP` | `127.0.0.1` | GHCR Compose HTTP host address |
| `ZENTAURI_HOST_PORT` | `7878` | GHCR Compose published HTTP port |
| `ZENTAURI_BIND` | `127.0.0.1:7878` | Controller HTTP listen address. The image already listens on all container interfaces. Set host publication in the Compose ports list. |
| `ZENTAURI_HOME_DIR` | `/srv/zentauri/network` | Compose host directory for the home companion's network settings and private certificate authority. The default Compose file masks the network directory inside the controller. Keep its private identity out of workload mounts. |
| `ZENTAURI_DATA` | `.zentauri` for native runs, `/data` in the image | Private directory for access records, audit history, deployment files and setup code |
| `ZENTAURI_LOCAL_VAULT` | `0`, Compose uses `1` | Generate a private installation key inside the data directory on first initialization |
| `ZENTAURI_KEY_FILE` | unset | Absolute external file containing 32 raw key bytes, takes precedence over local key selection |
| `ZENTAURI_BROWSE_ROOT` | unset | One operator-approved directory for read-only file access |
| `ZENTAURI_SECURE_COOKIE` | `0` | Set to `1` when serving the controller exclusively behind a dedicated HTTPS gateway. Leave the base Compose setting unchanged for home access. |
| `ZENTAURI_MAINTENANCE` | `0` | Allow local sign-in and review of restored data while blocking resource changes and automatic jobs |
| `ZENTAURI_MONITOR_CONTEXTS` | unset, Compose uses `default` | Explicit Docker contexts for unattended sampling and health alerts |
| `ZENTAURI_METRICS_TOKEN_FILE` | unset | Enable bearer-protected Prometheus metrics |
| `ZENTAURI_KUBECONFIG` | unset | Absolute path to trusted operator-managed Kubernetes configuration |
| `ZENTAURI_HELM_CHARTS` | unset | Directory of reviewed local chart packages |
| `ZENTAURI_LDAP_FILE` | unset | Path to LDAPS and Active Directory configuration |
| `ZENTAURI_SSO_MAPPING_FILE` | unset | Synchronize trusted proxy groups to pre-existing local teams |
| `ZENTAURI_SSO_SECRET_FILE` | unset | Enable trusted-proxy authentication |
| `ZENTAURI_SYSLOG_SOCKET` | unset | Forward new audit events to a local Unix datagram socket |
| `ZENTAURI_GIT_CREDENTIALS_FILE` | unset | Absolute path to a private per-repository HTTPS credential file |
| `GIT_SSL_CAINFO` | unset | Trusted CA bundle for Git servers with an internal CA |
| `ZENTAURI_CHANGE_FILE` | unset | Read-only JSON approval export for Git deployments. Requires Git-only mode. |
| `ZENTAURI_OMNI_TEMPLATES` | unset | Reviewed Talos templates. See [Omni](docs/omni.md) for required client, credentials and endpoint settings. |
| `ZENTAURI_GIT_ONLY` | `0` | Require Git for new deployments and block direct container creation |
| `ZENTAURI_RESTRICT_COMPOSE` | `0` | Restrict Compose options and block direct host networking |
| `ZENTAURI_REGISTRIES` | unset | Comma-separated registry host allowlist |
| `ZENTAURI_REQUIRE_LIMITS` | `0` | Require CPU and memory limits for new workloads |

See [deployment policy checks](docs/policy.md) for precise coverage. Keep the data directory out of the web root and source control. Use one server process per data directory. Stop the server before making a consistent backup. Protect the backup like a credential store, since deployment files may contain secrets. Restore the entire directory and the Docker context configuration before restarting. Back up Docker volumes separately. See [backup and recovery](docs/backup.md) for tested tooling and instructions.

## Build and test

Use Rust stable (edition 2024, Rust 1.89 or newer), Node.js 24 and pnpm 11. The bundled build serves the compiled UI directly from the executable.

```sh
pnpm install --frozen-lockfile
pnpm build
cargo build --locked --release --features bundle
pnpm test
python3 -B scripts/test_backup.py
python3 -B scripts/test_connectors.py
python3 -B scripts/test_swarm.py target/release/zentauri
python3 -B scripts/test_config_backup.py target/release/zentauri
python3 -B scripts/test_recovery.py
python3 -B scripts/test_gitops.py target/release/zentauri
python3 -B scripts/test_kube.py target/release/zentauri
python3 -B scripts/test_omni.py target/release/zentauri
cargo test --locked --all-features
cargo clippy --locked --all-targets --all-features -- -D warnings
```

For development, run `cargo run --locked` from the project directory and `pnpm dev` in another terminal. Vite proxies the local API. The Rust debug server serves the last compiled `dist/`. Keep real deployment files and credentials outside the development server's web root.

The default automated suite isolates Docker commands. The following optional test reads the local Docker inventory through the HTTP router with a temporary account. It requires access to the default Docker context and makes no Docker changes.

```sh
cargo test --locked api_tests::live_inventory -- --ignored --exact
```

See the [local release results](docs/verification.md) and [verification commands](docs/operations.md#release-verification) for the opt-in Compose lifecycle and packaged image tests.

## Current scope

Run one controller per private data directory. Zentauri uses embedded SQLite for timeline data and files for configuration, so there is no separate database service to run. Docker Engine and Compose are the primary targets. Existing Swarm services and Kubernetes clusters have the controls described in their guides. The optional Omni integration targets new Talos clusters only. Swarm initialization, disconnected edge agents, high availability and separate AI agent products are outside this release. The service has not been independently security-audited. Review the [Portainer feature overview](https://www.portainer.io/features) when comparing enterprise coverage.
