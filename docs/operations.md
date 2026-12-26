# Operating Zentauri

The supplied deployment is a single Linux service on a trusted administration host. The server bundles the English UI, uses the Docker CLI and keeps its own persistent state. Its maintenance and failure domain includes every engine it can reach.

## Start and verify the service

Use a host with Docker Engine, Compose and the standard local socket. Buildx is needed to build the image from source. The service binds `/srv/zentauri` on the Docker host to `/data` in the container. Compose requires the directory to exist.

For a fresh rootful installation, run `sudo mkdir -m 0700 /srv/zentauri` on the host. Verify root ownership. For rootless or remapped engines, grant access to the mapped service UID. Keep credentials for external services in a separate private directory such as `/srv/zentauri-private`. Existing installations using a named volume must [migrate first](#migrate-a-named-volume).

Run from the project directory.

```sh
docker context show
docker compose config --quiet
docker compose build
docker compose up --no-build -d --wait --wait-timeout 60
docker compose ps
curl -fsS http://127.0.0.1:7878/healthz
```

Skip the build when the release image is already present locally. The default installation publishes only on loopback. The health endpoint reports the application version and liveness. To check end-to-end Docker access, sign in, open **Environments** and compare the selected dashboard with the host's container inventory. Check for warnings and verify that the sample data badge has disappeared.

For a new installation open [the local dashboard](http://127.0.0.1:7878), select **Connect Docker** and create an administrator. Read the one-time setup code privately in a terminal on that host.

```sh
docker compose exec -T zentauri cat /data/setup-token
```

The code is replaced on restart until setup succeeds, then removed. Keep it out of tickets and chat. If an initialized deployment suddenly asks for setup, stop the service and verify the host directory, its contents and mount before proceeding. The native executable and Compose service have independent state by default.

## Where Zentauri keeps data

Run one instance per private data directory. With the supplied Compose file, `/data` maps to `/srv/zentauri` on the host. Native installations use `.zentauri` under the working directory by default. Check `ZENTAURI_DATA` if you chose a different location. The application opens its own embedded SQLite database. You do not need a separate database service.

| Data | Location and retention |
| --- | --- |
| Local users, teams and grants | `access.json` in the private directory |
| Administrative actions | `audit.json` holds the last 2,000 entries. See [audit forwarding](audit.md) for a longer record. |
| Container metrics and Docker events | `timeline.sqlite3` stores up to one sample per minute per container and prunes data older than 30 days on the next recording pass. |
| Installation key | Keep a private copy of `installation.key` separate from all backups. See [Backup Center](backup-v1.md). |
| Game servers | The default host folder is `/srv/zentauri/games/<server-name>`. A custom host folder or a named Docker volume can hold the data instead. |
| Other workload files | Docker volumes and bind mounts live on the selected Docker host. Protect them separately with [volume archives](storage.md#backups) or a backup appropriate to the application. |

Use an [offline backup](backup.md) for Zentauri state including history. A [configuration backup](config-backup.md) covers a narrower set of files. Both exclude the top-level `games/` folder. Before restoring the controller to a fresh directory, identify any game data under the previous host path. Preserve that data and recover it separately before starting the game stacks.

Keep the controller directory and its key private. Grant a game access only to its own data folder. For a host folder, stop the game and use a host backup that preserves file ownership and permissions. For a Docker volume, stop the game and use [volume backups](storage.md#backups). Test each recovery against a separate copy before switching the original stack.

## Upgrade an existing 0.5 installation

1. Confirm the active Compose project, service and data mount. Use the same Compose files and overlays for each command. Keep a working copy of the previous image.
2. Build the new image before stopping the service. Stop only the Zentauri service and create a private [offline backup](backup.md). Verify the backup by restoring to a **fresh** directory. Keep the original data directory untouched until this check succeeds.
3. Start the new image with the same Docker socket and data mount. The supplied Compose file enables the installation vault and upgrades referenced editor files. Do not mount the converted directory into the old image.
4. Save the original installation key separately. Verify health, confirm that initial setup is no longer required, sign in again and check existing projects and roles. See [Backup Center](backup-v1.md) for what the key protects.
5. For rollback, stop the new service. Restore the verified pre-upgrade backup into an empty location, preserve the failed installation for inspection and point the old service at the restored data. Restore matching external secrets before restarting. Avoid running two controllers against the same projects.

## Migrate a named volume

Run this once on the Docker host before recreating the old container. Use the same Compose project name and overlays. Keep a verified offline backup. If `/srv/zentauri` already exists, inspect it first. Relocate any existing TLS, identity or backup secrets outside the data directory and update their configured paths. Never merge two installations.

The example assumes a rootful engine, an unused destination and the local release image. It finds the old volume through the existing container and copies installation files, including hidden files, while the service is stopped. If the old volume contains a top-level `games` entry, the example stops before copying. Inspect the entry and recover game files separately from a trusted host backup. Keep the original volume intact.

```sh
set -eu
cid="$(docker compose ps --all --quiet zentauri)"
test -n "$cid"
volume="$(docker inspect --format '{{range .Mounts}}{{if and (eq .Destination "/data") (eq .Type "volume")}}{{.Name}}{{end}}{{end}}' "$cid")"
test -n "$volume"
sudo mkdir -m 0700 /srv/zentauri
docker compose stop zentauri
docker run --rm --pull=never --network none --read-only \
  --mount "type=volume,source=$volume,target=/old,readonly" \
  --mount type=bind,source=/srv/zentauri,target=/new \
  --entrypoint /bin/sh zentauri:1.3.0 -ec '
    test -z "$(ls -A /new)"
    test -s /old/access.json || test -s /old/setup-token
    test ! -L /old/games && test ! -e /old/games || exit 1
    cp -a /old/. /new/
    chown 0:0 /new
    chmod 0700 /new
  '
docker compose up --no-build -d --wait --wait-timeout 60 zentauri
```

Check the mount source and sign in with your existing account. Verify teams, environments and stacks. Retain the old volume for rollback. If copying fails, keep the old container and volume intact and inspect the destination before retrying. To revert after recreation, stop Zentauri and restore the previous Compose configuration and image with the original project name.

## Before onboarding operators

- Grant access only to trusted staff. The [Docker socket](https://docs.docker.com/engine/security/#docker-daemon-attack-surface) and the administrator's Compose deployments can give control of the host. Use different engines for distinct trust domains. An environment administrator can run images, access unprotected named volumes and use registry credentials available to the server. An operator can view potentially sensitive application logs.
- The packaged server carries `io.zentauri.protected=true` to block direct lifecycle changes, including bulk stack actions. This label can also protect named volumes from direct removal or attachment. Host bind mounts have no Docker volume labels. Protect `/srv/zentauri` with filesystem permissions and restrict who can specify host paths in deployments.
- Use the narrowest environment grants, review [deployment restrictions](policy.md), pin approved images by digest and review the trusted Git branches. Use read-only [Git credentials](git.md) and Docker credential helpers. Keep secret files outside the project. The Docker image includes Git, SSH, Compose and Buildx. For remote contexts configure host keys, credentials and trusted endpoints inside the service.
- Keep the service private. For browser access beyond localhost, use a dedicated HTTPS origin and a trusted reverse proxy on the same host. Preserve Host including any public port, forward Origin unchanged, allow at most 2 MiB per API request and allow long deployments to finish. Exclude webhook URLs, cookies and credentials from logs. Enable `ZENTAURI_SECURE_COOKIE=1` under HTTPS and recreate the container. Test sign-in over HTTPS, rejection of cross-origin actions, logout and denied access from a low-privilege account. See [proxy SSO](sso.md) for additional requirements.
- Set proxy request limits and monitor failed sign-ins. The built-in limiter uses the peer address, which can be shared behind a proxy. The [audit log](audit.md) has bounded retention. Configure external forwarding if longer retention or an independent record is required.
- Provision storage monitoring and test [offline backup and recovery](backup.md). State can contain Docker credentials and Git checkouts. Back up workload data separately. Restrict access to server logs and backups. Never run multiple replicas on the same data directory.

For the maintained TLS and OpenID Connect gateway profiles, see [HTTPS](https.md). The gateway integrates with an existing identity provider. LDAP and Active Directory are configured [separately](directory.md).

## Routine maintenance

Check `docker compose ps`, `docker compose logs --tail 100 zentauri` and the dashboard for storage or inventory warnings. The health check does not query Docker. The [monitoring guide](monitoring.md) covers background samples, audit alerts and external metrics collection. Check the time of the latest successful reading as well as health.

For upgrades, retain the previous image under a unique local tag, record the Compose settings and take a verified offline snapshot before replacing it. Test new images in an isolated environment first. Keep the Compose project name and data mount stable. Let active deployments finish before shutdown. The server handles SIGTERM, and Compose allows a twelve-minute shutdown window. Restarting invalidates existing sessions.

```sh
docker compose stop zentauri
# Take the offline backup here.
docker compose up --no-build -d --wait --wait-timeout 60
```

To roll back the manager, stop the new instance and restore the old image, Compose configuration and compatible data snapshot. Test sign-in, permissions and deployment history. Reconcile any changes made since the snapshot with the Docker hosts. A managed stack rollback restores its saved configuration. Image tags, database migrations, volumes and bind mounts require their own recovery plan. Keep the original host directory intact during maintenance.

## Release verification

Run the build and local tests in the [README](../README.md). The Git integration test uses a local HTTPS Git server, temporary credentials and a simulated Compose command. It needs Python 3, Git, OpenSSL and permission to bind loopback ports. The [recovery drill](backup.md#native-recovery-drill) runs in a temporary directory. Build the image locally with `docker compose build` before testing it.

For the opt-in commands below, use an isolated Linux Docker host with a local default context, a working Docker socket and an existing `node:24-bookworm-slim` image. The inventory test reads real Docker metadata. The Compose test creates a short-lived network-disabled project with CPU and memory limits. It exercises start, stop, restart, deployment, rollback and removal. The Python test starts a temporary server on a random loopback port with access to the Docker socket. It creates a temporary account, image, network, volumes, workload, group, runtime policy and Compose project. The automatic CPU repair check waits for a one-minute scheduler cycle. It restarts its own server container to verify session revocation, state persistence and rollback. Cleanup targets the generated test names.

```sh
cargo test --locked --all-features api_tests::live_inventory -- --ignored --exact
ZENTAURI_REQUIRE_LIMITS=1 ZENTAURI_RESTRICT_COMPOSE=1 ZENTAURI_REGISTRIES=docker.io \
  cargo test --locked --all-features live_stack::compose_lifecycle -- --ignored --exact
python3 -B scripts/test_docker.py zentauri:1.3.0
python3 -B scripts/test_external.py zentauri:1.3.0
```

The external workload check creates its own containers using Docker and Compose before launching a test instance. It checks assignment, restart persistence, undo, service actions and optional file import. It uses unique project and volume names. Run the tests sequentially to avoid inventory changes during measurements.

Use a staging manager to validate Swarm rollouts and recovery before relying on them. Neither the tests nor the application initialize a Swarm. Validate site-specific proxy, monitoring, SSO, credentials, resilience and load requirements separately.

### Extended local checks for 1.3.0

Build the release executable first. The Docker tests use private temporary directories and randomly named resources. Check each test's header for prerequisites. The local tools exercise needs a locally cached `registry:2` and the Docker Buildx plugin. It pushes only to a short-lived loopback registry. The updates test contacts Docker Hub for the public Python tag. Tests for network volumes create registrations only. External messaging and cloud credentials are unnecessary.

```sh
python3 -B scripts/test_docker_v1.py target/release/zentauri --gpu
python3 -B scripts/test_access_v1.py target/release/zentauri
python3 -B scripts/test_native_oidc.py target/release/zentauri
python3 -B scripts/test_shared_docker.py target/release/zentauri
python3 -B scripts/test_autoupdate.py target/release/zentauri
python3 -B scripts/test_stack_upgrade.py target/release/zentauri
STUDIO_ONLY=1 node scripts/test_ui.cjs target/release/zentauri
node scripts/test_access_ui.cjs target/release/zentauri
node scripts/test_docker_ui.cjs target/release/zentauri
python3 -B scripts/test_local.py target/release/zentauri
python3 -B scripts/test_workloads.py target/release/zentauri
python3 -B scripts/test_stacks.py target/release/zentauri
python3 -B scripts/test_storage.py target/release/zentauri
python3 -B scripts/test_updates.py target/release/zentauri
python3 -B scripts/test_connectors.py
python3 -B scripts/test_registry_tags.py target/release/zentauri
python3 -B scripts/test_registry_permissions.py target/release/zentauri
python3 -B scripts/test_verify_restore.py
python3 -B scripts/test_image_tools.py target/release/zentauri
python3 -B scripts/test_config_backup.py target/release/zentauri
python3 -B scripts/test_swarm.py target/release/zentauri
python3 -B scripts/test_podman_context.py
```

### Browser verification

Run the following checks separately from the project directory with Chromium and Playwright installed. Both scripts start a temporary Zentauri instance on loopback. Keep the generated screenshots private if you set `ZENTAURI_SCREENSHOTS`.

- `node scripts/test_layout.cjs target/release/zentauri` checks page layouts from 320 to 1920 pixels against the default Docker context. It needs a running protected container to inspect.
- `node scripts/test_game_servers.cjs target/release/zentauri` checks server setup and Compose previews, including the unchecked Minecraft EULA. To exercise a live Factorio deployment on an isolated test host, set `ZENTAURI_TEST_FACTORIO=1`. The test uses a random project name, checks the loopback port and volume, then removes its project resources. A downloaded game image may remain cached.

Run `node scripts/test_ui.cjs target/release/zentauri` on a Linux host with Playwright, Chromium, Docker Compose and the images `node:24-bookworm-slim` and `python:3.13-alpine` already cached. To use a separately installed copy, set `PLAYWRIGHT_MODULE` to its absolute module path. The browser test starts an independent loopback server and generates fresh credentials. It tags only its own temporary image name, switches that tag to a different local image to check Update Center, then removes its resources. It uses real Docker responses except for one simulated busy deployment response. Set `ZENTAURI_SCREENSHOTS` to an existing private directory to record screenshots. Treat them as potentially sensitive.

### GPU verification

For an end-to-end NVIDIA direct check, run `python3 -B scripts/test_gpu.py target/release/zentauri` on a compatible Linux Docker host with Node.js 24 and the `rust:1-bookworm` image cached. It creates a private test server, checks CUDA memory writes and reads in a temporary container, removes and reassigns the GPU, then removes the labeled test containers.

Set `ZENTAURI_TEST_GPU=1` for the local tools test to check a disposable GPU request. An explicit GPU configuration error on an unsupported engine is an expected outcome and does not establish hardware support.
