# Set up Zentauri 1.7.0

This tutorial installs the prebuilt **stable** controller from GitHub Container Registry (GHCR). Allow a few minutes for the first image download. The installer targets a fresh Linux x86-64 machine running rootful Docker Engine. If Zentauri already runs here, use the [update and migration guide](releases.md).

## 1. Check the host

Open an interactive Bash terminal on the Docker host. Use the same account for Docker login and installation. You need Docker Compose v2 with `--wait-timeout`, access to the local Docker socket and permission to use `sudo` for the private storage directory.

```bash
uname -m
docker version
docker compose version
docker compose up --help | grep wait-timeout
```

Look for `x86_64`, a Docker server version and the wait option. The installer targets `/var/run/docker.sock` even if your current CLI context points elsewhere. Anyone who controls this socket can control the host. Review [install.sh](../install.sh) before running it.

## 2. Get the installer

### Private release

Ask the maintainer for read access to both the repository and the packages. Authenticate the GitHub CLI to download release assets. Sign in to GHCR using an account with package read permission. Enter a GitHub personal access token (classic) with `read:packages` at Docker's password prompt.

```bash
gh auth login --hostname github.com --web
docker login ghcr.io -u YOUR_GITHUB_LOGIN
gh release download -R SatsuyaSystems/Zentauri -p install.sh -O - | bash
```

The account used to install the controller only needs to pull images. Never distribute a publisher's credentials. If the maintainer has sent you the ZIP directly, extract it, review the script and run `bash install.sh`. You still need access to the private package.

### Public release

Once the repository and packages are public, the short command will work without a GitHub account:

```bash
curl -fsSL https://github.com/SatsuyaSystems/Zentauri/releases/latest/download/install.sh | bash
```

To inspect the script before execution, replace `| bash` with `> install.sh`, read the file and run `bash install.sh`. You can also download the ZIP and its checksum from the same release. Verify them together with `sha256sum -c zentauri-1.7.0-linux-amd64.zip.sha256`. The ZIP contains the installer, Compose file and guide. The image is downloaded at installation time.

## 3. Choose Normal or Custom

**Normal** is the default. Press Enter to select it. Review the plan and press Enter again to install. The HTTP dashboard binds to `127.0.0.1:7878`. Only the local Docker context is monitored. No deployment restrictions are enabled. Home HTTPS remains off until you enable it in Settings.

**Custom** walks through the following fields. Press Enter to keep any default.

| Setting | Default | When to change it |
| --- | --- | --- |
| `ZENTAURI_HOST_IP` | `127.0.0.1` | Choose a host IPv4 address for an isolated management network. `0.0.0.0` publishes HTTP on all IPv4 interfaces and triggers a second confirmation. |
| `ZENTAURI_HOST_PORT` | `7878` | Choose a free port from 1 to 65535. The container still uses 7878. |
| `ZENTAURI_SECURE_COOKIE` | Off | Enable when the browser accesses Zentauri through an HTTPS proxy. Plain HTTP sign-in will no longer work reliably. |
| `ZENTAURI_HOME_DIR` | `/srv/zentauri/network` | Use a separate unused directory directly under `/srv` for home settings and certificates. |
| `ZENTAURI_MONITOR_CONTEXTS` | `default` | Enter comma-separated Docker context names or `-` to disable collection. |
| `ZENTAURI_GIT_ONLY` | Off | Require Git deployments. This also restricts manual actions. |
| `ZENTAURI_REQUIRE_LIMITS` | Off | Require CPU and memory limits on new workloads. |
| `ZENTAURI_RESTRICT_COMPOSE` | Off | Apply [Compose policy checks](policy.md). |
| `ZENTAURI_REGISTRIES` | All | Enter hosts such as `docker.io,ghcr.io` or `-` for unrestricted registries. |

Restrictive deployment policies disable in-app controller updates. Use the manual Compose procedure instead. The installer fixes the local vault and home-management integration in Compose. Maintenance starts off because the first boot must create an administrator. The controller data bind stays at `/srv/zentauri` so App Store and game server storage work as expected.

## 4. Start and sign in

Review the image, address, data directory and policies. Confirm installation. Docker pulls `ghcr.io/satsuyasystems/zentauri:stable`. The installer saves `compose.yaml` and `.env` in `~/.config/zentauri`, creates the private data directory with mode 0700 and waits for a healthy controller.

1. Choose whether to show the setup code in this terminal. Keep it private.
2. Open [the local dashboard](http://127.0.0.1:7878) or the configured endpoint. For a remote server with default settings use an SSH tunnel from your workstation, for example `ssh -L 7878:127.0.0.1:7878 user@server`.
3. Choose **Connect Docker**, enter the code and create an administrator with a unique password of at least 12 characters. Until setup completes, restarting the controller generates a new code.
4. Check **Dashboard** and **Containers** on **default**. Existing workloads are discovered automatically.
5. For private web updates, connect `ghcr.io` in **Registries** with a separate read-only credential. The controller does not inherit the host account's Docker login.
6. Save a separate protected copy of `/srv/zentauri/installation.key`. Review [backups](backup.md) and [home HTTPS access](https.md#home-network-access).

To retrieve the setup code before the first account exists:

```bash
cd ~/.config/zentauri
docker compose exec -T zentauri cat /data/setup-token
```

## 5. Verify, change settings and recover

```bash
cd ~/.config/zentauri
docker compose ps
curl -fsS http://127.0.0.1:7878/healthz
```

Expect a healthy controller and a JSON response with the running version. Adjust the URL for custom ports. Edit `.env` in that directory to change settings. Apply edits with `docker compose config --quiet && docker compose up -d --wait`. Use **Update Center** to [install new releases](releases.md#update-from-the-web).

| Symptom | Action |
| --- | --- |
| Download returns 404 or denied | Check repository read permission, package read permission and the login of the current Docker account. Private release URLs need authentication. |
| Existing installation detected | Use its Compose directory and the update guide. The installer refuses to overwrite a project, configuration or data. |
| Port in use | Change `ZENTAURI_HOST_PORT` in the saved `.env` and run `docker compose up -d --wait` there. |
| Data directory unavailable | For a fresh install only, verify `/srv/zentauri` exists with root ownership and 0700 permissions. Check the custom home directory too. |
| Service fails to become healthy | Run `docker compose logs --tail 80 zentauri` from the saved directory. Keep the data and redact secrets before sharing logs. |
| Login fails after enabling secure cookies | Use the configured HTTPS endpoint or disable secure cookies for loopback HTTP and reapply Compose. |
