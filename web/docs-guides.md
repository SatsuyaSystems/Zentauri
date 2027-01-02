# quickstart
## Find your way around

Zentauri runs on your own server. A Docker **environment** is a named connection to an engine. The environment selector at the top determines where most operations run. If several hosts have a container called `web`, changing hosts changes which one you control.

| Term | What it means in this workspace |
| --- | --- |
| Image | A packaged filesystem and startup defaults. A tag can move to a new version. |
| Container | A specific instance of an image, with an ID, settings and its own writable layer. |
| Stack | A Docker Compose project with one or more services. A service can have several replicas. |
| Volume | Data managed separately from the container layer. Several containers can share it. |
| Network | A set of Docker endpoints through which services can communicate. |
| Registry | A server where image repositories, tags and manifests are stored. |

## Explore without changing Docker

1. On a fresh installation, stay in **Demo**. Sample data lets you learn the layout. Reloading discards demo changes.
2. Open [Dashboard](#/dashboard), then [Containers](#/containers). Search for a name, image, port or Compose project. Press **Ctrl+K** or **⌘ K** for workspace search.
3. Choose a container name. Compare **Overview**, **Logs** and **Stats**. Some live tools, including interactive sessions, require a connected host.
4. Choose **Connect Docker** when ready. Follow [installation and setup](#/docs/installation) to sign in to a real engine.

## Inspect a live host first

1. Check the environment name. Compare the container list to the engine inventory from the same Docker context.
2. Open a running container and check its image, port bindings, mount targets and deployment owner.
3. Read the [logs](#/docs/logs) and [live statistics](#/docs/stats). A running process can still fail its health check.
4. For a service you already operate, read [Track existing workloads](#/docs/external). To try a new isolated example, [create a web container](#/docs/containers).
5. To host a world for yourself or friends, start with the [game server guide](#/docs/game-servers).

```sh
docker context show
docker ps --all
docker compose ls --all
```

> Look for the Demo badge before changing anything. Actions on a live environment affect the selected Docker engine. Commands in these guides are examples for your own terminal. Copying one never executes it.

# installation
## Choose an installation

Run one controller per data directory. The supplied Linux Compose project starts the `zentauri` controller with access to the Docker socket. A fresh installation runs just this one container. The controller publishes `127.0.0.1:7878`. When enabled, the home companion uses host networking without the Docker socket. The standalone executable uses its operating-system account's Docker CLI and contexts.

> Anyone who can control Docker can have extensive access to the host. Keep the listener private. Use [HTTPS](#/docs/https) for remote access and limit global administration to trusted operators.

## Guided GitHub installation

For a fresh Linux x86-64 host with Docker Engine and Compose v2, use the stable release installer.

```bash
curl -fsSL https://github.com/SatsuyaSystems/Zentauri/releases/latest/download/install.sh | bash
```

1. Choose **Normal** to use loopback port 7878, or **Custom** to choose a host address and port, HTTPS-only cookies, home identity directory, monitored contexts and workload restrictions. The default has no resource requirements.
2. Review and confirm the plan. Docker pulls the stable image. The installer creates private storage under `/srv/zentauri` and waits for a healthy controller.
3. Read the one-time setup code privately and choose **Connect Docker** in the browser. Create the first administrator. If you need the code again, run `docker compose exec -T zentauri cat /data/setup-token` from `~/.config/zentauri` before completing setup.
4. Save the installation key separately. Use [Update Center](#/docs/updates) to check for new versions. To change settings, edit `~/.config/zentauri/.env` and run `docker compose up -d --wait` in the same directory.

The installer refuses to replace an existing project. Use the existing Compose directory for upgrades.

## Fresh Docker Compose installation from source

These commands assume a rootful Linux Docker host and an unused `/srv/zentauri`. Run them in the project directory containing `compose.yaml`. If this is an upgrade, [check the existing data location first](#/docs/operations/migrate-a-named-volume).

```sh
docker context show
docker compose version
sudo mkdir -m 0700 /srv/zentauri
docker compose config --quiet
docker compose build
docker compose up --no-build -d --wait
docker compose ps
curl -fsS http://127.0.0.1:7878/healthz
```

Compose enables the local vault. Keep `/srv/zentauri/installation.key` private and back it up separately. See [Backup Center](#/docs/backup-v1).

Skip the build if all required images for `zentauri:6.0.0` already exist locally. The controller's bind mount maps the host directory to `/data`. The controller uses `/data/docker` for its Docker configuration. Host CLI contexts do not automatically appear inside the service.

## Publish on a server

Edit the `ports` entry for `zentauri` in `compose.yaml`. The default `127.0.0.1:7878:7878` is local. For a server on an isolated management network, `0.0.0.0:7878:7878` publishes unencrypted HTTP on every IPv4 interface. Use the actual server address to connect. See [server bindings and SSH access](#/docs/operations/choose-the-host-address-and-port) before exposing any port.

Keep the default mapping for [home HTTPS](#/docs/network-access). Its switch controls the companion only. A directly published HTTP port remains reachable independently.

## First administrator

1. Open [the local web app](http://127.0.0.1:7878) on the host. Select **Connect Docker** or the **Demo** badge.
2. Read the current one-time code privately on the server. Keep it out of tickets and chat.
3. Enter the code, choose a local username and set a password of at least 12 characters. Verify that the demo badge disappears.
4. Confirm the selected host in [Environments](#/environments). A successful health probe alone only proves the web process is responding.

```sh
docker compose exec -T zentauri cat /data/setup-token
```

The setup code changes on each restart until setup succeeds, then the file is removed. If an initialized instance asks for setup again, stop and check its data mount before creating another account.

To sign in from a second device at home, follow [Network access](#/docs/network-access). You can leave it disabled if you only use this computer.

## Native Linux alternative

Start the [bundled executable](#/docs/release/build-from-source) from the project directory. Keep that working directory stable or set `ZENTAURI_DATA` to an absolute private path. Stop any other listener on the same address first.

```sh
./target/release/zentauri
```

In another terminal, read `.zentauri/setup-token` from the same directory if setup is pending. The native service needs the Docker CLI and engine permissions. Compose v2 supports stacks, Git and CA certificates support repositories, and Buildx supports tag checks.

# network-access
## Open Zentauri on another device

Use **[Settings → Network access](#/settings/network-access)** to reach the Zentauri dashboard from your phone or laptop on a trusted home network. Start on the computer running the controller. Keep [the local dashboard](http://127.0.0.1:7878) open there until the second device connects.

| Where you are | Address to use |
| --- | --- |
| On the controller host | `http://127.0.0.1:7878` also works while home access is off |
| On a device on your home network | The displayed HTTPS hostname, initially `https://zentauri.local:8443` |
| On the same network when the name fails | The current IP address shown in Settings, including `https://` and the HTTPS port |

These settings apply to the **controller computer** across all Docker environments. Changing the environment selector leaves this listener in place. [Container ports](#/docs/networks/reach-a-published-port), game servers and the Docker API have separate access controls.

## Check the installation

- Use the standard [Linux Compose installation](#/docs/installation) with rootful Docker Engine. The standalone controller lacks the companion. This setup targets Linux hosts and excludes Docker Desktop, Windows and macOS as servers. Phones, tablets and desktop browsers can be clients.
- Sign in as a **global administrator** in a browser. Network settings require an interactive session cookie. Personal API tokens cannot manage them. Maintenance mode allows review only.
- The list includes LAN, Wi-Fi, bridges, VLANs, tunnels and other host adapters. A usable private IPv4 subnet is required. Unavailable adapters show the reason. Choose **Refresh status** to check again. Confirm the network before saving. Only the chosen address is published.
- A routed connection follows DHCP on the same adapter, subnet and verified router. Direct links without a router use the exact address and link identity. Check the network and approve it again if the link changes or the host restarts. Choosing a Docker bridge can give containers on that bridge access to the sign-in page.
- Keep this management interface private. Do not forward its port through the router, publish it through a public proxy or expose the Docker socket. If you already run a fixed HTTPS or OIDC gateway, follow the [gateway guide](#/docs/https) before changing deployments.

## Enable HTTPS at home

1. In [Network access](#/settings/network-access), choose **Enable network access**. A short-lived Docker process reads the host interfaces and exits. Use **Refresh status** to repeat discovery. Saving the trusted network creates the home container from the installed image and starts HTTPS. Cancelling leaves access off.
2. Select **Network interface**. Check the interface, private subnet and gateway address if present. For example, a host at `192.168.1.23` can belong to subnet `192.168.1.0/24` with router `192.168.1.1`. Use the values detected on your host. For routed networks, Zentauri also uses the router's MAC as part of the network identity.
3. Keep **Local hostname** at `zentauri.local` or choose a unique single name such as `office-pc.local`. Use 1 to 63 lowercase letters, digits or internal hyphens before `.local`. Keep **HTTPS port** at `8443` or choose a free TCP port from `1024` through `65535`, excluding `7878`.
4. Once you recognize the network, check **I trust this network** and choose **Save changes**. Wait for **Active**. If the status shows **Waiting**, compare the detected network with the saved one before changing anything.
5. Verify the public certificate on the second device, then open the HTTPS address. Keep the local tab available in case you change the address or turn access off.

> The saved network details help detect when a laptop leaves home. Another network can imitate them. Continue to require sign-in, restrict the HTTPS port in the host firewall and grant access only to trusted users.

## Verify the certificate

When you first enable access, Zentauri creates a certificate authority (CA) for this installation. Its private key signs the HTTPS server certificate. Installing the public CA lets the device trust certificates issued by that authority. Only add it to devices you manage and remove it when you retire the installation.

1. On the controller computer, open the trusted local Settings page. Choose **Download certificate** for `zentauri-ca.crt` (PEM) or **Download .cer** for `zentauri-ca.cer` (DER). Both contain the same public CA. Keep the displayed SHA-256 fingerprint available for comparison.
2. Transfer the public certificate to the second device through a trusted channel, such as a direct cable. **Never transfer the CA private key to a client.**
3. Check the certificate's SHA-256 fingerprint against the value in the local tab. Compare every pair of digits. If the values differ, discard the file and investigate before installing anything.
4. Import the verified certificate as a trusted root for websites. Follow the device guidance below. Managed devices may require approval from their administrator.

On a computer with [OpenSSL](https://docs.openssl.org/3.3/man1/openssl-x509/), run the command for your download. Both commands print the same certificate fingerprint. A checksum of the file itself can differ because the encodings differ.

```sh
openssl x509 -in zentauri-ca.crt -noout -fingerprint -sha256
openssl x509 -inform DER -in zentauri-ca.cer -noout -fingerprint -sha256
```

## Trust the CA on your device

| Device | What to do with the verified public certificate |
| --- | --- |
| iPhone or iPad | Install the downloaded profile in Settings. Then open **General → About → Certificate Trust Settings** and enable full trust for this CA. See [Apple's instructions](https://support.apple.com/en-us/102390). |
| Android | Search Settings for **Install a certificate**, select **CA certificate** and choose the file. Menu names vary by manufacturer. See [Google's certificate settings](https://support.google.com/pixelphone/answer/2844832?hl=en). |
| Windows | Open the certificate, choose **Install Certificate**, then **Current User** and **Trusted Root Certification Authorities**. Check [Windows certificate stores](https://learn.microsoft.com/en-us/windows-hardware/drivers/install/local-machine-and-current-user-certificate-stores) before expanding trust to other users. |
| macOS | Add the certificate in Keychain Access and review its SSL trust setting. See [Apple's trust settings](https://support.apple.com/en-ca/guide/keychain-access/kyca11871/mac). |
| Ubuntu | Use the verified PEM certificate with a `.crt` suffix. Follow [Ubuntu's CA installation guide](https://ubuntu.com/server/docs/how-to/security/install-a-root-ca-certificate-in-the-trust-store/). Check the browser's own certificate settings too. |

## Scan the address and sign in

Connect the second device to the same trusted network. Select **Hostname** and scan the QR code or type the complete address in the browser. The QR code contains the URL only. Confirm that the address matches the one in Settings and that the browser accepts HTTPS before signing in with your Zentauri account.

If the hostname fails, select **IP address** and use that QR code instead. Zentauri shows only the IP address when it cannot advertise the local name. The name uses [multicast DNS](https://www.rfc-editor.org/info/rfc6762/) over UDP port `5353`. Some networks block multicast or prevent Wi-Fi devices from contacting each other. The IP address bypasses name lookup. It still requires a reachable host and a trusted certificate.

## When your address or router changes

The companion checks the network about every five seconds. A new host IP within the same trusted network updates the address and server certificate automatically. The name stays useful across DHCP renewals. An old IP bookmark or QR code may need replacing.

When the interface, subnet, gateway address or gateway MAC changes, the HTTPS listener stops. Return to the trusted network to resume access. If you replaced your router or intentionally changed networks, open the local controller, select the newly detected network under **Network interface**, verify it, check **I trust this network** and choose **Save changes**. Leave access off on unfamiliar networks.

## Renew or disable access

- **Renew the server certificate.** Zentauri issues a server certificate for 365 days and renews it automatically with 30 days or less remaining. Name and address changes also trigger reissue. While access is active, choose **Renew certificate** and **Confirm renewal** for a manual reissue. This may briefly disconnect clients. Devices keep their existing CA trust.
- **Replace expired trust.** The private CA lasts ten years. When it expires, the installation creates a new CA. Verify its new fingerprint locally, remove the old trust entry and install the new public certificate on each device. Investigate an unexpected fingerprint change before proceeding.
- **Turn off the listener.** From the host, choose **Disable network access** and **Save changes**. Verify **Disabled**. Zentauri removes the home container and keeps the selected network, hostname, port, CA and server certificate. When enabling it again, confirm the network. The existing certificate is reused if it still matches and has more than 30 days left. The local controller remains available on port `7878`. Remove the CA from devices that no longer need it.

## Troubleshoot a connection

| Symptom | Next check |
| --- | --- |
| Unavailable | Run `docker compose ps` in the installation directory. Check the controller, local Docker socket and private control directory. Review the [operations guide](#/docs/operations). |
| Disabled | Enable access and save from a global administrator's browser session. |
| Waiting | Check that the local dashboard opens and initial setup is complete. Check the default route, interface, subnet and router identity. Reconnect to the trusted network. |
| Settings changed in another tab | Refresh the page and review the current values before saving again. |
| Error | Read the status detail. Check whether another process already uses the selected TCP port. Inspect `docker logs --tail 50 zentauri-home-1` locally. |
| Active but the IP address times out | Verify the current HTTPS address, Wi-Fi network and firewall. Guest isolation can block traffic between devices. |
| Browser certificate warning | Check the client clock, hostname or IP, installed CA and current fingerprint. Never bypass the warning to enter credentials. |
| Access lost after a restore | The companion has separate storage. Review [network identity recovery](#/docs/backup/home-network-identity) before trusting a replacement CA. |

# dashboard
## Understand the selected host

[Dashboard](#/dashboard) summarizes the selected environment. Check warnings and the last refresh before comparing a graph with Docker. Changing the refresh interval in [Settings](#/settings) changes browser polling. [Background monitoring](#/docs/monitoring) has its own schedule.

- **CPU and memory** represent container usage relative to host capacity. The host can also run processes outside Docker. Individual container CPU can exceed 100% on a multicore machine.
- **History** retains up to 24 hours of aggregate samples. Gaps can indicate missing reads. Select a time range or toggle a metric in the legend.
- **Health** comes from the container state and any Docker health check. An intentional stop is different from a restart loop.

## Check engine storage

Global administrators can open [Host](#/host) to compare **Host details** with **Docker Engine**. Check the kernel, CPU count and memory on the left, then confirm the engine version, storage and logging drivers on the right. Use [GPU Center](#/host/gpus) to check device options. Refresh **Docker disk usage** for the engine's active counts and reclaimable estimates.

Reclaimable space is an estimate. Check [image cleanup rules](#/docs/local-tools/cleanup-rules) and retained recovery containers before removing anything.

## Trace a change

[Activity](#/activity) combines recent Zentauri actions with matching Docker events. Global administrators can choose **Clear activity** and confirm **Clear all activity**. This resets the feed for this environment for everyone, including hidden events. Audit records and container logs remain available. Docker event history depends on daemon retention. Compare the timestamp with [container logs](#/docs/logs). For actor information, result filters, CSV and retention, use the separate [audit log](#/docs/audit).

# external
## Which action do I need?

| Goal | Choose | Effect on running services |
| --- | --- | --- |
| Observe a service created elsewhere | Open its row in Containers or Stacks | Reads Docker inventory |
| Group it with tracked resources | Add to Zentauri | Records Docker IDs locally |
| Verify my original Compose definition | Import Compose file | Checks the resolved project and stores a separate copy |
| Change live services | Review and confirm a deployment | Compose can start or recreate containers and change networks |
| Adopt a replacement with the same project name | Review replacement | Compares previous and current IDs before tracking |

Tracking never transfers your repository, edits your host files or grants new permissions. To change one service without deploying a definition, use the existing service controls in the stack view.

# containers
## Run a small web server

Use a test environment with an unused host port and permission to create containers. This example contacts Docker Hub if the image is missing. In a restricted environment, select an approved equivalent image.

1. Open [Images](#/images), choose **Pull image** and enter `nginx:stable-alpine`. Check the registry and local image details.
2. Choose **Run** on the image, or open [Containers → Create container](#/containers/new). Use the name `docs-web`. Leave the image's command and entrypoint unchanged.
3. Map `127.0.0.1:8181:80`. Set a CPU limit of `0.5` and memory of `128` MiB. Keep the default network and avoid adding host devices or mounts.
4. Review the settings, create the container and make sure it is running. On the engine host, request response headers.
5. Check [Logs](#/docs/logs) for the request. When finished, stop the test container. Verify its name and ID before removing it.

```sh
curl -I http://127.0.0.1:8181/
```

**Loopback belongs to the Docker host.** If the engine is remote, the browser's localhost is usually a different machine. Omitting the host IP can publish the port on every interface.

## Add or transfer a container

Use **Move to stack** on the container page for a reviewed move to a Zentauri-managed editor stack on the same host. The service receives a new Docker ID. Preserve files from the writable layer before transferring it. For eligibility, downtime, volumes and recovery, read [Move a container to a stack](#/docs/external/move-a-container-to-a-stack).

## Choose a lifecycle action

| State | Typical action | Effect |
| --- | --- | --- |
| Created or exited | Start | Runs the existing container with its saved configuration |
| Running | Pause, stop or restart | Freezes execution, requests shutdown or restarts the same container |
| Paused | Resume | Continues the frozen processes |
| Restarting | Read logs, then stop if needed | Helps investigate an unstable service |
| Stopped test container | Remove after review | Deletes the container and its writable layer |

Use the checkboxes for bulk controls. Review the eligible and skipped entries before submitting. If the owner is a Compose stack or Swarm service, use that owner's deployment configuration for persistent changes.

## Where should data go?

A container's writable layer belongs to its ID. A new container starts with a new layer. Use a named [volume](#/docs/storage) for persistent content. A bind mount refers to the path on the engine host. Changing a network or port can interrupt clients even when the data volume stays attached.

# logs
## Inspect one incident

1. Open [Containers](#/containers), choose the affected container and select **Logs**. Helpdesk and higher roles can read output within their scope.
2. Set **From** and **Until** in your browser's local time. Choose 100, 300 or 1,000 lines. The default is 300. Widen the time range if a restart happened earlier.
3. Choose **both**, **stdout** or **stderr**. With a TTY, Docker combines output on stdout. An empty stderr view can be expected.
4. Search the loaded text. Move between matches or select **Only matching lines**. Toggle timestamps, wrapping and line numbers for readability.
5. Copy or download the visible output. Check the selected range and filters. Remove secrets and personal information before sharing.

## Follow new output

Clear **Until** to enable **Follow**. The browser requests a new tail about every three seconds while visible. Scroll back down to resume tracking the end. Use **Reload output** for a one-time read.

Follow displays a recent sample. A busy service can emit more lines than fit between reads. For a durable record, use your logging infrastructure. A service writing only to a file may have no Docker output.

## Clear the view for a fresh test

Choose **Clear view** in the container's **Logs** tab before reproducing an issue. Zentauri moves the start of this view to the current time and clears the end time. With **Follow** on, watch for new output while you repeat the action. Select **Show history** to restore the previous time range. Your line limit and the logging driver's retention still apply.

Docker keeps its original log data and retention settings. Clearing the view frees no disk space. [Clearing local audit entries](#/docs/audit/clear-local-audit-entries) is a separate, permanent administrative action.

## Compare several services

Select up to eight containers and choose **Live logs**, or use the same action on an eligible stack. The merged viewer samples 300 timestamped lines per container. Pause to compare timestamps and filter by a request identifier. For the main process's new output without polling, see [Attach](#/docs/attach).

# stats
## Read a live sample

Open a running container and select **Stats**. The default interval is three seconds. Choose two, three, five or fifteen seconds, pause polling or request a manual refresh. Sampling pauses in a hidden browser tab. This view keeps the latest 120 samples while open.

| Graph | How to read it |
| --- | --- |
| CPU | Docker's per-container percentage can exceed 100% when using multiple cores. |
| Memory | Compare current bytes with the limit reported by Docker. Check explicit quotas in Overview. |
| Network in and out | Rates come from consecutive receive and transmit byte counters. |
| Disk read and write | Rates reflect Docker's block I/O counters. They do not measure free disk space. |

Rates need at least two samples. A failed refresh leaves old samples visible with a warning. A stopped container has no live samples. Read its [last logs](#/docs/logs) instead.

## Investigate a spike

1. Pause the chart and record the time, usage and container ID.
2. Compare the **Processes** table with the CPU or memory graph. It lists up to 500 processes. The task count can include threads.
3. Check [Inspect](#/docs/inspect) for resource limits. Compare the same interval on the host dashboard.
4. Inspect logs for retries, memory errors or a surge in requests before changing any limits.

# inspect
## Find the effective configuration

Open a container's **Overview** and scroll to **Runtime & connections**. Compare **State & health** with **Runtime & limits** to investigate restarts and resource pressure. Check **Port bindings** for the hostname and published ports. **Mounts** identifies attached volumes. **Image & configuration** shows the runtime user, working directory and environment names.

Use **Inspect → Tree** to explore fields or **JSON** to search and copy a filtered view. A redacted field can still have a real value inside the container.

| Field | Check |
| --- | --- |
| `State` | Running state, exit information and available health data |
| `Config` | Image configuration, user and visible environment names |
| `HostConfig` | Restart policy, resource limits and runtime settings |
| `NetworkSettings` | Network endpoints, IP addresses and published ports |
| `Mounts` | Container destinations and access modes |

## Handle sensitive details

The default inspection hides sensitive fields. **Reveal full configuration** requires an unrestricted interactive global administrator session and an unprotected container. Type the exact container name to confirm. Full details can include credentials, command arguments and private host paths. Do not share your screen or copy the output into a ticket.

The reveal closes after 60 seconds, when the tab is hidden or when you leave. If unavailable, check [Permissions and policies](#/docs/accounts) and use the filtered view for routine diagnostics.

# console
## Run a separate process

**Console** uses Docker exec. It starts another process inside an eligible running container. To see the existing main process instead, use [Attach](#/docs/attach).

1. Sign in through the browser as a global administrator with Console enabled by [access policies](#/docs/access-v1). Select a running, unprotected container.
2. Open **Console**. Use `/bin/sh` if installed or enter a specific executable. Leave **User** empty for the container default. Use a known username or UID and optional group only when needed.
3. Choose **Connect**. Run a read-only check, then exit the shell or choose **Disconnect**. A short command can finish and close the session immediately.

```sh
id -u
```

## Understand the command field

The command field groups quoted arguments and accepts up to 64 arguments including the executable. It does not expand environment variables or pipelines itself. If a shell is intentionally required, select an installed shell or supply an explicit command.

```sh
/bin/sh -c 'id -u && pwd'
```

A minimal image might contain neither a shell nor `id`. Use [Stats](#/docs/stats), [Inspect](#/docs/inspect) and [Logs](#/docs/logs) when no executable is available.

## Session limits

Interactive access uses a same-origin WebSocket and a browser session. Personal API tokens cannot connect. The server limits simultaneous sessions, closes idle sessions after 15 minutes without input and caps sessions at one hour. Disconnected background processes can keep running. Avoid putting secrets in commands.

# attach
## Observe PID 1 safely

**Attach** connects to the container's existing main process. It requires a running, unprotected container and a global administrator browser session with Attach allowed by [access policies](#/docs/access-v1). A console starts a separate process and can be more appropriate for diagnosis.

1. Select the container in [Containers](#/containers) and choose **Attach**.
2. Check the program, TTY and stdin details. Verify that this is the intended process.
3. Select **Attach read only**. Only new output appears. If it is quiet, use [Logs](#/docs/logs) for earlier output.
4. Choose **Detach** to end observation and leave the main process running.

## Send one line to the application

> Input goes to the running application itself. It can stop a server, change its data or trigger a privileged action. Use only a documented command accepted by that application.

**Enable input** appears only when stdin is open and Docker is not configured to close it after one attachment. Review the warning and confirm. Enter one printable line up to 4,096 bytes, then choose **Send**. Control sequences such as Ctrl+C and multiline paste are blocked. A sent message does not guarantee that the application accepted it.

Select **Disable input** to keep observing without sending more lines. Read-only sessions also time out after 15 minutes without input. A TTY combines the output streams. Without one, stderr is distinguished in the transcript.

## If the session ends

Confirm the container is still running with the same ID. Check that the signed-in account still has access and the proxy supports WebSocket upgrades. When the main program expects no interactive input, use [Console](#/docs/console) to start a separate diagnostic process.

# gpu
## Pick the appropriate GPU option

Check the selected [Host](#/host) first. Docker runtime requests require a working engine GPU integration. In an unrestricted standalone editor, open **Resources → GPU access**. Use `all`, a positive count or a selection such as `device=0,1` when your runtime supports it.

The **NVIDIA direct (GPU 0)** preset maps specific devices and driver files. It grants the workload hardware access. Use only trusted images. Deployment policy can disable GPU settings.

## NVIDIA direct for containers and stacks

# compose
## Deploy a small Compose project

Once you confirm deployment, you can switch to another page in the same tab. The progress banner shows the active stack, operation and elapsed time. Open [Task Manager](#/operations/tasks) to check active and completed tasks.

A global administrator can start a test stack on an unrestricted environment. Check that the host port is unused and that Docker can access the image. Change the example port if needed.

1. Open [Stacks → Deploy stack](#/stacks/deploy). Enter `docs-site` and choose **Compose editor**.
2. Paste the YAML below. Keep the loopback binding unless you have planned external access.
3. Choose **Deploy stack**. Check the project name, file changes, service count and mount destinations. Confirm the deployment.
4. Wait for the readiness screen. This example has no Docker health check. Test it separately from the Docker host.
5. Return to **Stacks**, open `docs-site` and check the `web` service and container logs.

```yaml
services:
  web:
    image: nginx:stable-alpine
    cpus: "0.5"
    mem_limit: 128m
    restart: unless-stopped
    ports:
      - "127.0.0.1:8182:80"
```

```sh
curl -I http://127.0.0.1:8182/
```

## Check the result

**Ready** indicates a passing health check. **Starting** means a service is still coming up. **Unhealthy** needs investigation. **Timed out** means a check still reports starting after two minutes. **No healthcheck** requires a separate application test. Experimenting in demo mode does not start real services.

## Retire the example

Open the test deployment's **Settings** and review **Remove stack**. Confirm that only the test project is affected. Removal can delete containers, project networks and revision history. Named volumes and stored checkout directories are retained. For imported projects that were never deployed, **Detach file** removes only Zentauri's copy.

# templates
## Install an app in one click

Open **Tools → [App Store](#/app-store)** as a global administrator. Pick an app and check its suggested loopback port. **Install** starts a new stack with data under `/srv/zentauri/apps/<stack>/data`. MongoDB also stores configuration in `config`. Under **Customize**, select a different host directory or a Docker volume, change the image tag, address, port and restart policy, or supply environment variables.

CPU and memory are unlimited by default unless host policy requires limits. Set either independently. Choose **Stack editor** to review the generated Compose file and attached environment before deployment. The editor keeps this draft in memory until you leave or reload.

Wait for the result, save any generated password and open **Manage stack** to review startup. Use the displayed address on the Docker host. For MongoDB, authenticate as `root` against `admin`. For PostgreSQL use `postgres` for both the username and initial database. For Nginx, open the HTTP address to check the default site.

See the [first connection table](#/docs/stack-v1/install-an-app-in-one-click) for the original presets and [App Store recipes](#/docs/app-store-2) for the full catalog. Choose the full editor below for existing data directories, advanced variables, GPU options or a custom Compose definition.

## Permanently remove an installed app

Open **Tools → App Store → Installed apps**. Each row represents one recognized installation, including older compatible App Store projects. Check the stack name carefully if you installed the same app more than once. Open **Manage stack** for ordinary stack operations that keep persistent data.

1. Make an independent [backup](#/backups) of anything you need to keep. Choose **Remove** on the intended installation.
2. Select **Stop and review** to disconnect clients and shut down the service. For a stopped app choose **Review removal**. Cancelling leaves the service stopped and its files intact.
3. Review the exact container, saved stack revisions, folders or volumes, backup schedules and default bridge. MongoDB uses separate data and configuration storage. The entire contents of every listed location will be erased, including any pre-existing files in custom data folders.
4. Confirm exclusive use of the storage, enter the exact stack name and choose **Permanently remove**. This also removes the associated Compose and environment files, including generated passwords. A changed installation requires a fresh review.

The standard location is `/srv/zentauri/apps/<stack>`. Zentauri removes this directory when empty. With custom storage it removes only the listed `data` and `config` subdirectories and keeps their parent. Docker images, independent archives, recovery points, audit history and exported copies remain separate.

Only global administrators with unrestricted editing can remove a verified installation. Shared mounts or networks, extra services, unsupported changes and protected resources block cleanup. Other stopped containers count as users. Check **Stacks** for imported projects, Git and custom Compose files. If Docker reports a partial cleanup, inspect the reported storage, network and stack before reusing the name.

## Configure a built-in template

For Minecraft, Factorio and other supported games, use the dedicated [Game servers](#/docs/game-servers) setup.

1. Open [Stacks → App Store](#/stacks/templates). Choose **Built-in apps** and search for Nginx, Redis, Valkey, MongoDB, PostgreSQL, MariaDB, Grafana, Uptime Kuma or Ollama.
2. Select a template and choose an unused loopback port. If you enter an existing host directory, verify what the service can read or write. Nginx can serve files from that directory.
3. Review CPU and memory. Enter any required password and optional variables. Values are placed in a separate `.env` file. The editor uses Compose substitutions. Administrators can read the stored revision.
4. For Ollama, review the optional [GPU mappings](#/docs/gpu). Confirm the host driver layout and memory requirements.
5. Choose **Review in editor**. Check every image, port and mount. Select a unique project name before starting deployment review.

## Save a reusable definition

Open a managed stack or prepare a draft. Choose **App Store → Saved templates → Save draft as template**, enter a lowercase name and select **Save template**. Library entries are shared across deployment administrators. Editor templates retain the base YAML and overrides. Git templates retain the repository, reference and ordered file paths. Separate environment files, repository credentials and automation settings are excluded.

Use placeholders in a template. This example requires a value in the environment file.

```yaml
services:
  web:
    image: nginx:stable-alpine
    cpus: "0.5"
    mem_limit: 128m
    ports:
      - "127.0.0.1:${APP_PORT:?required}:80"
```

```env
APP_PORT=8183
```

Choose **Use template** and review any detected variables. Inspect the raw files in Configuration before confirming. Replacing a draft clears its previous environment. Updating a shared template leaves deployed stacks unchanged.

## Explore external catalogs

Choose **External catalog → Manage external source** to load a shared JSON snapshot. Review the [catalog format and supported options](#/docs/stack-v1/import-an-external-catalog). Inspect each application and its access requirements before using a draft.

# game-servers
## Start a local Minecraft world

Sign in as a global administrator and select the Docker host that will run the game. Your first test can stay private to that host. Allow time and disk space for the first image pull, server downloads and world generation.

1. Open **Tools → [Game servers](#/game-servers)**. Choose **Minecraft Java**. For a first game, leave **Server type** on **Vanilla** and **Minecraft version** empty for the latest release.
2. Set **Server name** to `friends-world`. This becomes the Compose project name. If that project already exists, choose another name. To continue playing an existing world, open its current server instead.
3. Keep **Network access** on **This computer only** and **Host port** at `25565` if available. Check the memory budget against **Host**. Leave the seed empty under **World settings** to generate a random world.
4. Under **Game data**, check the storage location. The default **Host folder** for this example is `/srv/zentauri/games/friends-world`. If your host restricts bind mounts, use **Docker volume**.
5. Choose **Review server**. Check the image, resource limits, published address and storage mapping. Expand **Compose file** to read the generated definition or choose **Edit settings** to make changes.
6. Read the [Minecraft EULA](https://www.minecraft.net/en-us/eula). If you agree, select the acceptance box for this server. Both Minecraft editions require this step. Choose **Create server** to start deployment.
7. Open **Server logs**. Wait for startup and world generation to finish. In Minecraft Java on the Docker host, choose **Multiplayer → Direct Connection** and enter `127.0.0.1:25565`. Substitute your host port if you changed it.

> Loopback refers to the Docker host. If you use Zentauri in a browser on a different computer, its own `127.0.0.1` points back to that computer. [Docker documents a loopback limitation](https://docs.docker.com/engine/network/port-publishing/) on engines older than 28.0.0, where nearby devices on the same network segment may reach the published port.

## Choose where to store game data

The **Game data** setting chooses where the server writes worlds, configuration and game files. **World folder** is a Minecraft setting inside that storage. Changing the world folder selects a world within the game directory.

| Choice | Storage location | Backup method |
| --- | --- | --- |
| Host folder | A writable directory on the selected Docker host. The default is `/srv/zentauri/games/<server-name>`. | Stop the server and open **Game servers → Backups** or copy the folder with a host backup tool. |
| Docker volume | A fresh named volume managed by Docker. Restricted Compose environments use this option. | Use **Game servers → Backups** for in-place recovery or [volume backups](#/docs/storage/backups) to recover into another volume, where permitted. |

The default path follows **Server name** until you customize it. Choose **Use default path** to return to the suggested location. Under `/srv/zentauri`, choose a new folder directly below `games/`. The local installation rejects existing folders there to protect saved worlds. Use an absolute path without hidden folders, empty segments or a trailing slash.

### Store a world on a second drive

1. Mount the drive on the Docker host and verify that the intended filesystem is available there. For example, a drive may be mounted at `/mnt/games`.
2. Select **Host folder** and enter an absolute Linux **Host path** such as `/mnt/games/friends-world`. Choose an empty directory dedicated to this server. Check that the path and its parents contain no symbolic links.
3. Check **Storage** in the review. The source is on the Docker host. The destination is inside the game container, `/data` for Minecraft or `/factorio` for Factorio.
4. Verify the source path again before creating the server. Docker can create missing directories. A misspelling or an absent drive can create an empty world on the wrong filesystem.
5. For a custom location, select the folder confirmation only after checking the directory on the host. The game may change the contents and ownership of existing files.

> A [writable bind mount](https://docs.docker.com/engine/storage/bind-mounts/) lets the game modify files in the chosen folder. Never select a home directory, system directory, shared parent, Docker socket or the Zentauri installation root. Keep `installation.key`, administrative backups and other servers' data outside the game's reach.

If you reuse a folder, the game can read, modify or upgrade existing saves. Stop the previous server, make an independent backup and check game and mod compatibility first. Never run two servers against the same writable data.

## Choose names and limits

Zentauri suggests an unused project name and checks ports against the current Docker inventory. Your proposed port can differ from the standard port if another container already uses it. Always check the host port on the review screen.

| Setting | What to enter |
| --- | --- |
| Server name | Up to 63 lowercase letters, digits, hyphens or underscores. Start with a letter or digit. Choose a name distinct from existing stacks and containers. |
| CPU and memory | Use whole numbers. Keep the CPU limit within the host's available processor count. The memory limit must fit in host memory, including Java overhead. |
| Players | Defaults depend on the game. Bedrock supports up to 16 in this preset. Adjust according to RAM, mods and world size. |
| Minecraft world | The world folder can contain up to 48 letters, digits, underscores or hyphens. To generate a particular new world, supply its seed. Keep the game version and generator consistent for repeatable results. |

## Pick a game and version

| Preset | Image | Default host ports | Directory inside the game container |
| --- | --- | --- | --- |
| Minecraft Java | `itzg/minecraft-server:stable` | `25565/tcp` | `/data` |
| Minecraft Bedrock | `itzg/minecraft-bedrock-server:latest` | `19132/tcp`, `19140–19155/udp` | `/data` |
| Factorio | `factoriotools/factorio:stable` | `34197/udp` | `/factorio` |
| Valheim | `ghcr.io/community-valheim-tools/valheim-server:latest` | `2456/udp`, `2457/udp` | `/config` |
| Terraria | `passivelemon/terraria-docker:terraria-latest` | `7777/tcp` | `/opt/terraria/config` |
| Satisfactory | `robtme/satisfactory-server:latest` | `7777/tcp`, `7777/udp`, `8888/tcp` | `/config` |
| Palworld | `thijsvanloef/palworld-server-docker:latest` | `8211/udp`, `27015/udp` | `/palworld` |
| Enshrouded | `indifferentbroccoli/enshrouded-server-docker:latest` | `15637/udp` | `/home/steam/enshrouded` |
| ARK Survival Evolved | `hermsi/ark-server:latest` | `7777/udp`, `7778/udp`, `27015/udp` | `/app` |
| Rust | `didstopia/rust-server:latest` | `28015/udp`, `28016/udp` | `/steamcmd/rust` |
| Project Zomboid | `indifferentbroccoli/projectzomboid-server-docker:latest` | `16261/udp`, `16262/udp` | `/project-zomboid-config` |
| Counter-Strike 2 | `joedwards32/cs2:latest` | `27015/udp` | `/home/steam/cs2-dedicated` |
| V Rising | `indifferentbroccoli/vrising-server-docker:latest` | `9876/udp`, `9877/udp` | `/data/server-files` |
| 7 Days to Die | `silentmecha/7dtd:latest` | `26900/udp`, `26901–26902/udp`, `26900/tcp` | `/home/steam/.local/share/7DaysToDie` |
| Don't Starve Together | `jamesits/dst-server:latest` | `10999/udp`, `11000/udp`, `12346–12347/udp` | `/data` |

### Reuse settings and share access

Use **Export template** to save game options without server credentials, player lists, paths, host ports or world data. On a new server of the same game, choose **Import template** and review the settings. Treat imported mods as executable code.

Use **Share** to grant lifecycle access to one specific game container. Existing permissions still apply. Use an account without a broader environment role for isolated access. Review grants when a container is replaced. Under **Maintenance** an administrator can opt into Discord delivery of scheduled backup and restart results. Java join alerts share player names with the configured Discord destination.

### Other dedicated servers

Check disk space and image requirements before deployment. Counter-Strike 2 uses LAN mode. Project Zomboid persists configuration and saves separately from its downloaded binaries. Don't Starve Together requires a Klei cluster token. 7 Days to Die and Don't Starve Together rely on older community images and fixed game ports. Verify current game compatibility before using either with existing data.

### Minecraft Java

**Players & RCON** refreshes player names and logs on visible pages. Use commands only on trusted servers. Operator and ban changes take effect immediately. In **Worlds**, review a switch between folders containing a regular `level.dat` on a stopped, guided Java server. One folder is active at a time. Guided Java edits that change mods, the game version, loader or world require a verified checkpoint. Backups of a running Java server need working RCON.

For individual projects, choose an exact Minecraft release with **Fabric**, **Forge**, **NeoForge**, **Paper** or **Purpur**. Open **Browse mods** or **Browse plugins**. Search Modrinth or provide a CurseForge API key for catalog queries. Choose **Versions** and a stable compatible release. Use **Change version** for updates. Check dependencies and client requirements on the project page. The game image installs the selected files when the reviewed stack starts. Changing loaders or game versions requires a fresh compatibility match.

Choose **Vanilla** for the standard server or **Paper** or **Purpur** to run compatible plugins. **Fabric**, **Forge** and **NeoForge** provide mod loaders. Install compatible mods separately and check the client requirements for each mod. A loader alone gives you an empty mod setup.

Choose **Modrinth** or **CurseForge** under **Server type** to install a modpack through the game image. Copy the project slug from its page URL, such as `cobblemon-fabric` from `/modpack/cobblemon-fabric`. Pin a [Modrinth version or ID](https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/mod-platforms/modrinth-modpacks/) or a numeric [CurseForge file ID](https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/mod-platforms/auto-curseforge/). Leave the field blank for a compatible release at startup. Choose Java 17 or newer for built-in CurseForge support. Only use trusted packs. Back up an existing world before switching loaders or versions. The game image downloads packs after deployment. Check its logs if a provider or pack file is unavailable.

Under **World settings → Advanced settings**, set **Sleep when empty (minutes)** to a value from 1 to 1,440 to enable [automatic pausing](https://docker-minecraft-server.readthedocs.io/en/latest/misc/autopause-autostop/autopause/). The Java process pauses when the server stays empty. Connecting wakes it. The container stays running. Zero disables the preset's sleep option. **Idle timeout** separately controls how long inactive players can stay connected.

Under **World settings**, set the game mode and difficulty. Turn off **Allow PvP** if players should avoid damaging one another. For a private group, enter the Java usernames of allowed players in **Whitelist**, separated by commas. Include your own account. The player limit alone allows any eligible player to fill a vacant slot.

Use an exact game release such as `1.21.4` if players or mods need a specific version. With `LATEST`, the image can download a new game release on startup. The Java image tag selects a runtime separately. Check the [itzg Java version table](https://docker-minecraft-server.readthedocs.io/en/latest/versions/java/) before changing **Java runtime** for an older game or loader.

The Java heap is only part of the server's memory use. Zentauri reserves another 1 GiB in the container limit for the runtime and other processes. For example, a 4 GiB heap gives the container a 5 GiB limit. Leave room on the host for Docker, the operating system and other workloads. Check **Stats** during play. See [JVM options](https://docker-minecraft-server.readthedocs.io/en/latest/configuration/jvm-options/).

### Minecraft Bedrock

This preset follows the latest Bedrock Dedicated Server and uses the [NetherNet transport](https://github.com/itzg/docker-minecraft-bedrock-server#nethernet) introduced as the default in 1.26.50. The client contacts the TCP port first. Each connected client also needs one UDP port. The default 16-port range covers up to 16 simultaneous connections.

Use **Add Server** in a compatible Bedrock client. Enter the host address and the TCP port separately. An empty LAN discovery list can occur even when the direct address works. A Java client cannot join a standard Bedrock server.

### Factorio

Use **Multiplayer → Connect to address** with `127.0.0.1:34197` for the default local setup. Public listing, LAN listing and the **Space Age** expansion are off by default. Enable Space Age only for a group using that expansion. Match the game release and mods to the server.

After first startup, the [Factorio image](https://github.com/factoriotools/factorio-docker) stores settings in `config/server-settings.json` inside the chosen game directory. Stop the server before editing that file and start it again to load the changes.

For a new Factorio preset, use **Settings** for the player limit, password, auto-pause and autosave options. The startup script applies these values to the settings file while keeping other fields. Game autosaves share the game disk. Keep separate recovery copies under **Backups**.

### Valheim

The [Valheim preset](https://github.com/community-valheim-tools/valheim-server-docker) creates a private Steam world with crossplay off. Copy the generated join password and share it with players privately. Choose a world name, a world preset and two consecutive UDP ports. **Keep current** leaves existing world rules alone. Set a save interval that balances disk activity and potential progress loss. A host port of `2456` also reserves `2457`. Check the image's own update and backup options. These copies live inside the game storage and increase the size of full archives.

### Terraria

The [Terraria preset](https://github.com/PassiveLemon/terraria-docker) uses a named world, player limit and optional password. Choose the size and difficulty for a new world. A seed influences generation. Retain the same world name when continuing an existing save. Review **Files** after the first successful startup and verify the world is in the mounted directory before relying on backups.

### Satisfactory

Start the [Satisfactory server](https://github.com/robtme/satisfactory-server) with **This computer only**. In the game's Server Manager, add the host and game port, claim the server and set an administrator password before opening it to others. The game port needs both TCP and UDP. The messaging port uses TCP. Match the client branch to the server and back up saves before switching to Experimental.

### Palworld

The [Palworld preset](https://github.com/thijsvanloef/palworld-server-docker) uses a separate UDP query port. Set an optional join password, adjust experience, gathering and capture rates, and choose a death penalty. Check available host memory before deployment. An internal, generated admin password allows the image to save on shutdown. The preset does not publish the admin port.

### Enshrouded and ARK

For [Enshrouded](https://github.com/indifferentbroccoli/enshrouded-server-docker), choose an available UDP query port and a password for the default group. Edit additional player groups in the game configuration after initial startup.

For [ARK Survival Evolved](https://github.com/Hermsi1337/docker-ark-server), choose a map and keep the game port, the adjacent UDP port and the query port available. Copy your generated administrator password. Add trusted Steam Workshop IDs as a comma-separated list. Leave enough disk space for the server installation, map files, mods and backups.

> Treat any server with a password as sensitive. The review masks password values. Compose, the Docker configuration and some game files or backups may contain them. Restrict access to trusted administrators.

## Invite other players

1. Under **Network access**, select **All IPv4 interfaces** only if you intend to accept other clients. Verify which networks can reach your Docker host. Review [published ports](https://docs.docker.com/engine/network/port-publishing/) and restrict inbound access to the intended players.
2. Give players the host's reachable address and published game port. On a LAN this could be `192.168.1.10:25565` for Java. Keep your administration URL, Docker socket and remote console private. The presets leave RCON unpublished.
3. For Bedrock, enter the reachable address under **IPv4 address for players**. If the default range is occupied, set **First gameplay port (UDP)** to the beginning of a free block of 16 ports. Allow the TCP port and the entire configured UDP range. If a router translates connections, account for both protocols. A working TCP handshake alone cannot carry the game.
4. Test with one client on the intended network. If access fails, check [Networks & ports](#/docs/networks) before widening access. Zentauri does not change your router configuration.

## Manage existing servers

**Your servers** recognizes supported images on the selected host, including externally created containers. **Manage** opens an overview of the image, address, state, storage and backups. Use the same page to start, stop or restart a server, check **Logs** or open the associated container and stack. Discovery preserves the original ownership. See [Track existing workloads](#/docs/external) before adopting a project.

Open **Settings** to update a server created with a compatible preset. Change your options, review all ports and storage in **Review server**, then choose **Apply settings**. Deployment starts the server and may recreate the container. Ask players to leave and make a backup first. The server name and storage stay fixed. A changed seed only affects newly generated worlds.

Zentauri checks the saved revision and actual mount before enabling the guided editor. Compatible Minecraft stacks from 1.1.0 can adopt the new defaults at review. For external projects, custom Compose, additional services or incompatible revisions, open the original stack or use the container settings. A manual change to the Compose file can disable guided editing.

The **Files** and **Backups** tabs require a supported image with a dedicated mount at the path in the table. Use a standard local Docker volume or a supported host folder. Nested mounts and protected containers are excluded. Deployment and storage policies can restrict these tools.

## Manage players and send commands

Use **World statistics** on Minecraft Java to inspect saved play time, deaths and other counters. Enter the world folder and choose **Load statistics**. Game ticks include idle time. Missing entries in the server cache appear as player identifiers. **Maintenance → Scheduled messages & commands** runs repeated Java announcements or RCON commands every 5 to 10,080 minutes. Commands run with administrator privileges and are saved with controller settings. Keep secrets out of them.

Use **Clone → Duplicate settings** to start a new guided project with independent storage, fresh credentials and local access. To copy game files, stop both servers and use **Clone → Copy all game data**. Verify the destination carefully. This replaces all files there, including credentials, after creating verified backups of both mounts. Check the copied configuration before starting the destination.

For a running Minecraft Java server, open **Players & RCON → List players**. Select a player or enter a name, choose a kick, ban, unban or whitelist action and check **Review action** before confirming. Use **Refresh** to see an updated list. The console shows the reply even when a plugin changes the player list format. Keep the saved whitelist in **Settings** up to date because the image can synchronize it at startup.

Enter one command such as `say Maintenance begins in five minutes` in **RCON console**. **Send** runs it immediately with server privileges. Keep secrets out of commands. The controller runs the [bundled client](https://docker-minecraft-server.readthedocs.io/en/latest/sending-commands/commands/) inside the selected container. Leave the RCON port private. If the command fails, check startup logs, wake a sleeping server and verify RCON is enabled.

## Edit properties and transfer a Minecraft world

1. Start the server once to initialize its folders, ask players to leave, then stop the server. Create a verified backup before making changes.
2. Open **Properties** to change supported values in `server.properties`. **Save changes** checks the original file revision and preserves other entries. Use **Settings** for values the image regenerates from the Compose file. Open **Files** to inspect additional keys.
3. In **Worlds → Export a world**, select the folder containing `level.dat` under `/data` for Java or `/data/worlds` for Bedrock. Choose **Export and download**. Only this folder is included. Use **Backups** for separate dimensions, mods and server configuration.
4. On a stopped destination of the same edition, open **Worlds → Import a world**. Select a trusted ZIP or Bedrock `.mcworld` file from your device or a ZIP in the root of **Files**. The archive must contain one `level.dat` at its root or inside a single top-level folder. Keep it within 50,000 entries and 8 GiB unpacked.
5. Enter an unused world folder name and choose **Import world**. Open **Settings → World folder**, enter that name and review deployment. For external servers, set the world in their original project. Verify the world in game. Uploads and exported ZIPs stay in **Files** until you remove them.

## Schedule restarts and protect updates

Open **Maintenance** and select **Save maintenance** to apply your choices. Scheduled restarts and deployment protection start disabled. Saving resets the interval. Use unrestricted administrator access for these actions.

- Set a restart interval of 1–168 hours. Java can notify players 1–30 minutes in advance. Use zero for no notice. Stopped servers stay stopped. A missed window, failed notice or failed checkpoint skips the restart.
- Select **Back up and verify before each scheduled restart** for a recovery point before restarting. Choose **Back up before Zentauri applies this stack** to protect managed Compose changes, rollbacks and automatic image deployments. A failed checkpoint blocks the deployment. Direct Docker operations and downloads performed inside a game container are outside this protection.
- **Create checkpoint now** creates a verified manual copy. Running Java servers need working RCON for a world save. For consistency, stop the game first. Use **Backups** to restore or download the archive. Automatic checkpoints share retention with scheduled game backups, with five retained when there is no regular backup schedule.

## Manage game files

Open **Files** for a server in [Game servers](#/game-servers). Check the storage mapping before making changes. **Root** opens the server's data directory. On a Minecraft server with a host folder mapped to `/data`, opening `server.properties` here reads `/data/server.properties` in the container.

1. Browse folders by name and use the path at the top to go back. **Search files** matches part of a name anywhere in the current folder, ignoring case. Results include up to 250 entries per page. Open a subfolder to search its contents.
2. Select a file name to read UTF-8 text up to 1 MiB. Use **Download** for binary files or larger saves. Files above 128 MiB require a browser with a file save picker. If the file changes during a transfer, reload the folder and retry.
3. Before editing, ask players to leave, save the world, stop the server and make a backup. While the server runs you can browse and download. Editing also requires writable game storage.
4. Open the file again, make the change and choose **Save changes**. For a new text file, choose **New file**, supply a name and content, then choose **Create file**. Saving an existing file preserves its owner and basic permissions. It removes extended attributes and special mode bits.
5. Start the server and check its logs. If a setting reverts on startup, check whether the stack supplies it through an environment variable. Update the stack to change a setting that the image regenerates.

For example, to edit Factorio settings, open `config` and select `server-settings.json`. Check for **Valid JSON** before saving. The editor checks syntax only. The server still needs to accept the keys and values.

### Transfer worlds, plugins and configuration

Use **Upload files** or drop files into the list. Use **Upload folder** to preserve a folder and its nested files. Choose a new name for every upload, including the top-level folder. Empty directories can be created with **New folder**. Uploads accept up to 2,000 files at once and up to 8 GiB per file. New files and folders inherit the parent directory's owner and group.

If a transfer stops, reload the folder. Earlier files may already have arrived. Check for incomplete `.zt-part-` files and confirm that no transfer is still running before removing any. Keep the original data until the server has loaded the transferred world successfully.

| Action | How to use it |
| --- | --- |
| Rename | Enter a new name within the current folder. |
| More actions → Move | Enter a new path from Root, including the name, such as `archive/server.properties`. Create the parent folder first and omit the leading slash. |
| More actions → Copy file | Choose an unused destination path for a file up to 256 MiB. |
| More actions → Extract ZIP | Enter the path of a new folder. The ZIP can be up to 64 MiB with at most 2,000 entries and 256 MiB unpacked. Encrypted entries, links and special files are blocked. |
| More actions → Permissions | Check the current permissions and owner. Enter a three-digit octal mode and numeric `UID:GID`, then type the current name to confirm. |
| Delete | Type the exact name to permanently remove a file or an empty folder. |

> Links and special entries can appear in the list but cannot be opened or changed. If a file changed since you opened it, keep a private copy of your edits, reload the folder and compare the latest version before trying again.

## Protect a saved game

1. Record the game version, loader, mods and storage mapping. Ask players to leave, save the world and stop the server. Check that no other process writes to its files.
2. Open **Backups → Create backup**. Zentauri archives the entire mounted game directory on the controller. A live backup can miss data held in memory or fail when files change. Prefer a stopped server for important saves.
3. In **Backup history**, choose **Verify** to compare size and SHA-256 with the stored record. Use **Download** to keep a private copy on another disk. Use a browser with a file save picker for archives above 128 MiB. Verify the world in a separate test server before relying on a recovery plan.
4. For automatic backups, choose an interval from 1 to 168 hours and retain 1 to 30 scheduled copies. Choose **Enable schedule**. The first copy is due on the next scheduler pass. The schedule leaves a running server online. Inspect the next run and any errors in **Backups**. Automatic cleanup only rotates scheduled copies. Disabling the job leaves existing archives in place.

### Restore a game

Stop the server and any other writers using this storage. Select **Restore** on the desired archive and type the displayed container name. **Restore backup** replaces the entire directory, including files added after capture. Allow space for both a safety backup and staged extraction. Zentauri checks the archive and keeps a separate pre-restore backup of the current data. The server stays stopped. Verify the recovered files, match the game version and start the server manually.

Use **Delete** and confirm the name to permanently remove one archive. Keep a downloaded copy before removing or moving a server. The game view finds backups by storage identity. A different mount can have a different history.

> The standard installation stores these archives and their index in `/srv/zentauri/game-archives/`. Protect that directory separately. Configuration and offline installation backups exclude `games/` and `game-archives/`. Stack rollback restores the Compose definition separately from the world. Game backups cover only the mounted game data.

## Permanently remove a game server

Use **Stop server** to pause hosting and keep the world. Removing a stack from **Stacks** also keeps persistent storage. For a permanent cleanup, sign in as a global administrator in the browser.

1. Open **Game servers → Manage → Backups**. Download and verify any saves you want to keep on another disk. Ask players to leave and choose **Stop server**. Wait for the shutdown to finish.
2. Open **Remove → Review removal**. Check the container name, entire host folder or local Docker volume, stack revisions, dedicated default network, backup count and schedules. A custom host folder may contain unrelated files. Review its contents before continuing.
3. Confirm that the storage belongs only to this game, type the exact container name and choose **Permanently remove**. **Cancel** discards the review. Changes to the selected resources or backup list require another review.
4. Check **Game servers** and **Stacks** after completion. If a Docker or filesystem error interrupts cleanup, check the reported path, remaining Docker resources and backup schedules before reusing the name. Removal spans multiple systems and cannot be undone.

Zentauri deletes the stopped container, everything in the listed storage including hidden files, its game archives and schedule, and any volume schedule for that volume. For dedicated Zentauri editor stacks it also removes the stack record and its saved Compose revisions. Only an unshared Compose default bridge is eligible for network cleanup. An external project's Compose files remain on its host. Disable any outside automation that would recreate the container.

Shared mounts, extra mounts, protected containers, multi-container projects and unverified storage block removal. Other stopped containers count as users. A host folder must be a dedicated subdirectory at least three components deep. A symlink or disk mount in place of the game directory is unsafe. Use **Stacks** for imported projects, Git deployments and custom projects with extra files.

Docker images, independent volume archives, recovery points, installation backups, audit records and downloaded copies remain available separately. Review these in [Backups](#/backups) or at their original location if you also want to retire independent copies.

## Troubleshoot startup and connections

| Symptom | First check |
| --- | --- |
| Game servers is missing | Connect a live host and verify global administrator access. |
| Creation is blocked | Check maintenance mode, [deployment policies](#/docs/policy), registry permissions and pending stack work. |
| Stack saved but deployment failed | Choose **Open the saved stack to retry** and inspect the failed service before starting a new project. |
| Address already in use | Inspect host port bindings for the indicated protocol. Another host process can occupy a port even if Docker shows it as free. |
| Image pull fails | Read the registry error. Check outbound access, Docker Hub credentials and the policy for the selected image. |
| Process keeps restarting | Check **Logs** for download problems, Java compatibility or missing mods. Check **State & health** for an out-of-memory exit. |
| Running but players cannot join | Wait for world generation, match the game edition and version, and test the published port from the intended client. For Bedrock, check the advertised address and UDP range. |
| A new world appears unexpectedly | Stop the server and check the host path or volume name, mounted drive, container destination and world settings before saving further changes. |
| The game cannot write its files | Check the game folder's ownership, permissions and free space on the Docker host. Keep the parent installation directory private. |

# git
## Connect an existing repository

1. Open [Git sources](#/stacks/sources). To create a deployment, open **Configuration** and choose **Git repository**.
2. Enter a clean HTTPS clone URL. For private repositories, choose a credential that matches the exact URL. Select **Check connection**, choose a branch or supported tag, then specify the Compose path and ordered overrides relative to the repository root.
3. Set polling to zero for manual deployments. Positive values are minutes. An optional UTC window such as `22:00-03:00` limits polling and webhooks, including across midnight.
4. Review the resolved commit and services before confirming. Compare the deployed commit with the remote one using **Check connection** in Git sources.

For local overrides, additional variables or bind mounts shared across checkouts, review [Git deployment inputs](#/docs/stack-v1/configure-a-git-deployment). Git-only mode disallows these local additions.

## Automate deliberately

Git polling normally waits for a new commit. Enabling **Reapply on every poll** can also start stopped services or pull mutable image tags on unchanged commits. Managed editor projects have a separate [image polling option](#/docs/stack-v1/editor-image-polling).

In **Webhook**, choose the pull policy for the new URL, generate it and store it privately. Editor hooks use the saved files and values. Git hooks fetch the saved reference. Request parameters cannot change variables or pull policy. An HTTP POST can trigger a real deployment during its configured window. Rotating or disabling the URL invalidates the old one. A rollback pauses polling and revokes the webhook. For Git-only deployments, restore an earlier version through Git.

## Private repositories

# images
## Use a local image

Open [Images](#/images) and select the image name to see its local ID, other tags and connected containers. In the advanced **Run** workflow, the selected ID pins the image even if a tag moves. Choose **Pull before running** when you intentionally want the current registry tag.

**Pull** changes the local cache. Existing containers keep their original image until recreated. [Update Center](#/docs/updates) shows when those versions differ. Delete only after checking running, stopped and recovery containers.

## Compare a tag

# local-tools
## Build from a Dockerfile

Global administrators on an unrestricted host can choose **Images → Build image**. Enter a disposable tag such as `docs-site:local`. Include only required build files. This example expects a file named `index.html` in the context. Review the base image before building.

```dockerfile
FROM nginx:stable-alpine
COPY index.html /usr/share/nginx/html/index.html
```

Choose **Run** on the resulting local image and publish an unused loopback port. A build can access the network. Never add keys or private configuration to a build context.

## Transfers and unused images

# registry
## Start with a public registry

Open [Registries](#/registries) as a global administrator and search by provider name or host. Zentauri lists common public registries so you can pull a public image without adding an account first. These entries are shortcuts. Opening the list does not sign you in, test network access or save credentials. A [registry allowlist](#/docs/policy) can limit the defaults you see.

| Registry | Host | Example image reference |
| --- | --- | --- |
| Docker Hub | `docker.io` | `docker.io/library/nginx:stable-alpine` |
| GitHub Container Registry (GHCR) | `ghcr.io` | `ghcr.io/owner/image:tag` |
| Quay.io | `quay.io` | `quay.io/prometheus/prometheus:tag` |
| Kubernetes | `registry.k8s.io` | `registry.k8s.io/pause:tag` |

Choose **Pull image** on the Docker Hub row. Zentauri fills in the host prefix. Complete it with `library/nginx:stable-alpine` to obtain `docker.io/library/nginx:stable-alpine`. Check the reference before confirming. For other providers, replace placeholders such as `owner`, `image` and `tag` with the published values. Open [Images](#/images) to see the local copy. Pulling an image leaves running containers unchanged.

## Read the Access column

| Access | What it means |
| --- | --- |
| Public images | This is a built-in shortcut. You can try pulling a public image. The Kubernetes shortcut offers a direct pull without the browse or login actions. |
| Docker CLI | The server has a Docker login entry for this host. The entry alone cannot establish that the credential still works. |
| Blocked by policy | An existing Docker entry is visible but the server's registry policy prevents image pulls from this host. |

Public registries also host private repositories. An anonymous pull can fail because the image needs authentication, the account lacks access or the provider limits requests. Check the registry, repository path and tag before entering credentials. A public entry remains available after you disconnect its Docker credentials.

## Connect and verify

1. Choose **Connect registry** for a new host or **Connect** on a public registry row where available. Verify the destination host and enter the account credentials. A saved Docker login and an encrypted Zentauri profile have different scopes.
2. Choose **Browse** on the row or **Browse registry** in the toolbar. Enter the repository path, omitting the registry host and tag. For Docker Hub, try `library/nginx`. Select **Test access** before relying on the connection.
3. Browse tags. **Pull** downloads an image to the engine. **Copy remote tag** points a new tag at an existing manifest in that repository.
4. To publish a local image, use **Images → Tag** for its target reference, then **Push**. Verify the destination registry, repository, tag and account before typing the confirmation.

Docker uses the server account's shared credentials by default. Disconnecting a Docker login affects all its contexts. Where available, select an encrypted access profile for an individual pull. Review [profile access](#/docs/access-v1) before relying on delegation.

Open the registry's detail page to configure [registry permissions](#/docs/registry-permissions), even on a public shortcut without a saved login. Check every context that can reach the same host. Disconnecting credentials leaves these permission rules in place.

## When browsing fails

The built-in public providers require a repository for **List tags**. Some independent registries support **List repositories** with the repository field empty. If the browser cannot use the provider's catalog or authentication API, try **Pull image** with the complete image reference through Docker. A failed catalog request alone cannot tell you whether a specific image can be pulled. For a private registry on loopback, remember that the Zentauri container and its Docker host have different loopback interfaces.

## Remote tag changes

# updates
## Update Zentauri itself

The GitHub download uses `compose.ghcr.yaml` and `ghcr.io/satsuyasystems/zentauri:stable`. Local builds stay on the source release process. Run `python3 scripts/build_release.py` from the reviewed checkout and then `docker compose up --no-build -d --wait` to install a new local build.

On a standard GitHub installation, sign in as an unrestricted global administrator and select **default**. Open **Update Center → Check for updates**. Review the release version and digest. Finish deployments, check disk space and save an independent backup and installation key. Confirm **Install and restart** only when a short interruption is acceptable. Checks never trigger a scheduled controller restart.

A temporary helper downloads the reviewed digest and creates an offline controller backup under `/srv/zentauri/controller-updates/`. The browser and optional home endpoint disconnect briefly. Other containers keep running. Reload after the health check. The helper tries to restart the previous controller if startup fails. Data migrations are not reversed. Keep workload data, home certificates, recovery points and keys separately. Review old archives manually.

For a manual GitHub upgrade, back up first and use `docker compose pull` followed by `docker compose up -d --wait` from the download directory with the file named `compose.yaml`. Keep the same data bind. Agent commands use the matching version. Existing remote agents are upgraded separately.

## Decide whether to update

Expand **Container versions** in [Update Center](#/update-center). Compare the running container image ID with the current local image ID. Compare the registry digest separately. A local image ID and a registry manifest digest identify different objects.

| Result | Next step |
| --- | --- |
| Tag changed | Review the remote release and decide whether to pull it. |
| Recreate required | The container still uses another image. Review recreation or update its owning stack. |
| Local tag differs | A protected container uses a different image ID. Two builds can share a version. Use the Zentauri update controls for the controller, or use Compose for a local build. |
| Matches local | The image IDs agree. Check the tag again if the remote state matters. |
| Unknown or Failed | Investigate missing local references or registry access before deciding. |

## Registry checks

# networks
## Connect two workloads

1. Open [Networks](#/networks), choose **Create network** and give a user-defined bridge an unused name such as `docs-net`.
2. Select the network to inspect its driver, subnet and connected containers. Check for overlap with host, VPN and existing Docker ranges.
3. Open **Network map** or **Manage connections**. Choose the intended running container. Add a network alias or compatible static address if necessary.
4. Connect and verify the endpoint in the container's **Overview**. Test from another member of the same network with the service's container port.
5. Before disconnecting, check that applications no longer rely on that endpoint. Remove an unused network only after verifying its members.

## Reach a published port

In `127.0.0.1:8181:80/tcp` the first address belongs to the Docker host, `8181` is the host port and `80` is the container port. Exposing a container port in the image does not by itself publish a host port. Use the same user-defined network for service-to-service traffic where practical.

## Network drivers

# accounts
## Match a role to the task

Open [Settings → Permissions and policies](#/settings) to check your effective access in the selected environment. A global administrator can expand **Who can access this?** in a container's details to inspect grants and the actions available to each user.

| Role | Typical capabilities |
| --- | --- |
| Viewer | Inventory, usage and permitted activity |
| Helpdesk | Viewer access plus logs, live statistics and filtered inspection |
| Operator | Diagnostics plus lifecycle actions such as start, stop and restart |
| Environment admin | Operator actions plus assignment, container creation and deletion, image pulls, networks and volumes |
| Global admin | All environments, user management, stack deployments, registries, governance and advanced tools subject to server policy |

## Grant the smallest useful scope

1. Open [Users & teams](#/users-teams). Create a local user with a unique name and a password of at least 12 characters.
2. For shared duties, create a team and choose its members. Assign an environment role directly or through an [environment group](#/docs/groups).
3. For diagnostics without restart access, choose **Helpdesk**. To limit an account further, use **Container access** and select the exact Docker IDs.
4. Verify effective access. Ask the user to refresh the workspace after changing permissions.

A selected-ID restriction limits eligible operations even when a team grants a broader role. Selecting no containers leaves none visible. A replacement needs a new grant. **Remove restriction** restores the whole environment role. Global administrators bypass ID restrictions.

## Maintain identities

Browser sessions default to 12 hours. An administrator can adjust the lifetime, and a restart ends all sessions. See [password changes and sign-in](#/docs/access-v1). Resetting a local password ends existing sessions and revokes personal tokens. Preserve a working local administrator account before enabling [single sign-on](#/docs/sso) or [LDAP](#/docs/directory). Mapped external membership follows provider rules.

# recovery
## Identify what was lost

| Incident | Appropriate recovery |
| --- | --- |
| Bad update to a standalone container | Review [container recovery points](#/docs/workloads/recovery-points) |
| Bad Compose deployment | Review [stack revisions](#/docs/stacks) or revert in Git |
| Damaged files in a Docker volume | Restore a [volume archive](#/docs/storage/backups) to a new volume |
| Lost game world | Restore the [game folder or volume backup](#/docs/game-servers/protect-a-saved-game) into separate storage before reconnecting the stack |
| Lost server configuration | Recover a trusted [S3 configuration snapshot](#/docs/config-backup) |
| Lost Zentauri data directory | Restore the [offline archive](#/docs/backup) |
| Lost the home network certificate authority | Recover the [separate home identity](#/docs/backup/home-network-identity) or verify and trust the replacement CA |
| Damaged database or bind-mounted data | Use the application's consistent backup or separate host backup |

> Rolling back a container or stack does not undo writes to mounted storage or external databases. Preserve a copy of the current data before attempting recovery.

## Validate an archive

Open [Settings → Restore](#/settings) and choose **Volume data**, **Configuration (S3)** or **Offline backup**. Confirm the last successful run and destination where available. For volume data, select the correct archive and a new unused volume name.

For a downloaded configuration or offline archive, obtain a trusted SHA-256 digest independently. **Verify checksum** compares a file up to 128 MiB locally in compatible browsers. It does not upload the archive. A match confirms the supplied bytes only. Use the isolated Linux test shown on that page to validate structure and the administrator record.

## Return to service carefully

1. Keep the original data directory intact. Stop competing writers and restore server records to a new directory.
2. Start the recovered installation with `ZENTAURI_MAINTENANCE=1`. Use a local administrator to check users, grants, schedules, deployment definitions and environment mappings.
3. Restore required secrets, credentials and application data separately. Reconcile resource IDs with the current Docker engine.
4. Re-enable changes only after reviewing all automatic jobs, webhooks and external access. Verify service health and monitor the audit log.

# monitoring
## Register another Docker context

The engine connection belongs to the Zentauri service account. Configure SSH or mutual TLS on that server. In a containerized installation use its persistent Docker configuration and provide required credentials separately. Never expose an unauthenticated Docker API.

```sh
docker context ls
docker --context default version
```

Use [Environments](#/environments) and choose **Discover contexts**. Review grants before reusing a context name. Saved deployment records and permissions refer to that name.

## Read fleet health

# alerts
## Configure delivery

1. Open [Settings → Alert delivery](#/settings) as a global administrator.
2. Select Discord, Telegram or email over SMTP with TLS. Supply only the intended destination's credentials.
3. Save the channel. Send a test only when the recipient expects a real notification.
4. Enable [background monitoring](#/docs/monitoring) for chosen contexts or enable change notifications in [Update Center](#/docs/updates).

## Diagnose missing alerts

A healthy initial reading normally produces no incident. Check the last sample, monitoring context names, maintenance mode and notification settings. Review activity and audit history. Delivery is best effort without a persistent queue.

Channel credentials are stored in the private server configuration and can be included in backups. Protect those copies. Review what environment names and incident information the recipient may see before enabling a channel.

# swarm
## Configs and secrets

On an active manager, open **Swarm → Configs & secrets** if permitted. Choose the object type and verify the name before creating or removing it. Keep secret values out of screenshots. Check all dependent services before retiring an object.

## Services and nodes

# api
## Create a token

Local users can open [Settings → Personal API tokens](#/settings), enter a descriptive label and set an expiry. Copy the new credential once to a private credential store. Each local account can have up to ten active credentials valid for up to 90 days. Tokens inherit the owner's current permissions and survive restarts.

Revoke unused tokens. Password resets and account removal also revoke them. Use a browser session to manage tokens. Bearer credentials cannot create more tokens, open the interactive console or manage [home network access](#/docs/network-access). Keep API credentials separate from browser cookies, metrics credentials and webhook URLs.

## Read inventory

The following example assumes a token has already been supplied securely in `ZENTAURI_TOKEN`. It queries the local service. Replace the server address with a trusted HTTPS endpoint for remote access. The authorization header is read from standard input.

```sh
printf 'Authorization: Bearer %s\n' "$ZENTAURI_TOKEN" | curl -fsS -H @- \
  -H 'X-Zentauri: 1' -H 'Content-Type: application/json' \
  --data '{"context":"default","op":"snapshot","args":{}}' \
  http://127.0.0.1:7878/api/action
```

Successful actions return their JSON result directly. Use the full Docker ID from the selected environment for container-specific actions. Output can include private infrastructure information.

## Request examples

Replace the JSON body in the previous command to read the last 100 stderr lines. Replace the placeholder with a real full container ID.

```json
{
  "context": "default",
  "op": "container.logs",
  "args": {
    "id": "REPLACE_WITH_FULL_CONTAINER_ID",
    "tail": 100,
    "stream": "stderr"
  }
}
```

| Read operation | Arguments and notes |
| --- | --- |
| `snapshot` | Empty object. Current authorized inventory. |
| `fleet.summary` | Empty object. Compact environment health data. |
| `container.inspect` | `id`. Filtered inspection data in `text`. |
| `container.stats` | `id` of a running container. Live usage and available processes. |
| `container.logs` | `id`, optional `tail`, `stream`, `since` and `until`. Use ISO timestamps with a time zone. |
| `deploy.readiness` | `name` of a managed project. Global administrator required. |
| `host.usage` | Empty object. Global administrator disk report. |

For a managed stack change, follow the [review protocol](#/docs/stacks/api-clients). Never retry a write blindly after a connection problem. Check the current resource and audit outcome first.

## Endpoints and errors

| Route | Purpose |
| --- | --- |
| `GET /healthz` | Web service liveness and version |
| `GET /metrics` | Optional [Prometheus exporter](#/docs/monitoring/optional-metrics-export) with its own bearer token |
| `POST /api/action` | Same-origin JSON actions with `X-Zentauri: 1` |
| `POST /api/webhook/{token}` | Approved Git or editor stack trigger |
| `POST /api/workload/{token}` | Standalone container update trigger |

A 400 response can indicate invalid arguments, stale resources or an engine failure. Check the JSON error. For 401 check authentication and expiry. For 403 check the required header, origin, role and scope. A 423 response indicates maintenance mode. Never log authorization headers or full webhook URLs.

# configuration
## Where settings apply

Set these values on the service process. For a container, pass them explicitly through the Compose service's environment or an overlay, then recreate the service using its existing project and data mount. A stack's `.env` configures that project separately. Keep credentials outside the web root and source checkout.

| Additional setting | Purpose |
| --- | --- |
| `ZENTAURI_BACKUP_FILE` | Private destination file for [configuration backups](#/docs/config-backup) |
| `ZENTAURI_BACKUP_SCRIPT` | Absolute native path to the configuration snapshot helper |
| `ZENTAURI_STORAGE_HELPER` | Trusted digest-pinned image for [volume tools](#/docs/storage) |

## Core options

# release
## What to explore in 6.0.0

- [Everyday controls](#/docs/workspace-6) — Reorder columns, select ranges, adjust contrast and set keyboard shortcuts.
- [Storage cleaner](#/docs/cleaner) — Measure folders, pin images and keep a chosen number of versions.
- [Visual Compose builder](#/docs/visual-compose) — Connect services, check ports and edit bind mounts in a shared draft.
- [Wake on demand and Game lab](#/docs/runtime6) — Start services on demand and manage game files, players and backups.
- [Database Center and Migration Center](#/docs/data6) — Browse local databases, recover a table or transfer app data.
- [Monitoring Pro, Update lab and Homelab](#/docs/infra6) — Review metrics, test releases and plan host operations.
- [Local assistant and extensions](#/docs/assistant) — Convert commands, opt into a local model and create cards.
- [Zentauri Home](#/docs/home-5) — Share a curated app portal, synchronize a dashboard and publish status pages.
- [Application Center](#/docs/applications) — Find all services, storage, launch addresses and logs for an app.
- [Storage protection and recovery](#/docs/resilience) — Verify drive identities, move an app, rehearse a restore and approve repairs.
- [Player access and game tools](#/docs/players) — Share a server, review requests and compare modpacks.
- [Network Center](#/docs/network-center) — Check live connections, reserve a port and configure local HTTPS.
- [Automation Studio](#/docs/automation-studio) — Design, simulate and review a workflow with conditions and failure branches.
- [Security Center](#/docs/security-5) — Set up TOTP, review access, grant temporary privileges and rotate credentials.
- [Host Manager](#/docs/host-manager) — Preview operating profiles, share a CPU budget and collect host readings.
- [Marketplace](#/docs/marketplace) — Review a multi-service bundle or verify a signed app catalog.
- [Controller data and SQLite](#/docs/state-lab) — Understand storage locations and rehearse a migration on a private copy.

### Related guides

- [Home and workspace tools](#/docs/workspace-4) — Set up Home, compare containers, edit live limits and diagnose connections.
- [Game Center](#/docs/game-center) — Plan a game server, manage worlds and grant temporary access.
- [App Store Pro](#/docs/store-pro) — Plan groups, review catalog updates and manage database accounts.
- [Sessions, passkeys and secrets](#/docs/security-center) — Review devices, register a passkey, protect sensitive values and set grant expiry.
- [Files and storage locations](#/docs/files) — Choose a host folder, edit small files and recover previous versions.
- [Update Lab and recovery](#/docs/update-lab) — Rehearse a change, check readiness and review restore tests.

- [Personalize the dashboard](#/docs/desktop) and try the launcher, tabs and docked terminal.
- [Workbench](#/docs/workbench) imports Docker run commands, moves storage, diagnoses crashes and automates maintenance.
- [Incremental archives](#/docs/archive-center) supports individual file recovery, database exports and test restores.
- [Application catalog](#/docs/app-catalog) covers imported templates and dependencies.
- [Game server catalog](#/docs/game-hub) explains mod browsing, cloning and player statistics.

- **[Insights](#/docs/insights)** combines storage measurements, network connections, diagnostics and historical comparisons. Learn how to guard an update and check rollback.
- **[App proxy](#/docs/sites)** serves local web apps on the trusted home network.
- **[Install the web app](#/docs/pwa)** on your phone or desktop.
- **[Game server controls](#/docs/game-servers-2)** covers Minecraft commands, maintenance and world transfers.

- **[App Store](#/docs/templates)** installs 59 common applications with generated credentials where needed.
- **[Network access](#/docs/network-access)** connects a phone or laptop to the dashboard on a trusted home network.
- **[Move to stack](#/docs/external/move-a-container-to-a-stack)** adds a standalone container to a managed stack or transfers a service between eligible stacks.

- **[Game servers](#/docs/game-servers)** covers fifteen presets, player access, game files, scheduled backups and world recovery.
- **[Host](#/host)** and the [container overview](#/docs/inspect) group runtime details, ports and mounts for easier comparison.
- **[Registries](#/docs/registry)** shows public image sources alongside configured Docker credentials.
- **[Logs](#/docs/logs/clear-the-view-for-a-fresh-test)** lets you hide earlier output during a test. **[Audit log](#/docs/audit/clear-local-audit-entries)** lets global administrators remove local records after review.
- **[Daily operations](#/docs/local-v1)** covers Docker Doctor, Ports, the dependency map, notifications, automatic updates, tasks and file access.
- **[Advanced Docker tools](#/docs/docker-v1)** covers GPU capabilities, dual-stack networking, temporary volumes, directory builds and scanner setup.
- **[Backup Center](#/docs/backup-v1)** explains what to save and how to verify encrypted exports before recovery.
- **[Resource access](#/docs/access-v1)** explains delegated management, personal credentials, session settings and OpenID Connect.

- **Diagnose** with [live stats](#/docs/stats), filtered logs, inspection, [Console](#/docs/console) and [Attach](#/docs/attach).
- **Manage existing services** through [tracking and verified import](#/docs/external). Use [deployment review](#/docs/stacks) to inspect service and storage changes.
- **Operate locally** with [image tools](#/docs/local-tools), the [network map](#/docs/networks), [volume archives](#/docs/storage) and [registry controls](#/docs/registry).
- **Delegate access** through [Helpdesk and container restrictions](#/docs/accounts), teams and registry permissions.

The Linux Compose project starts a controller that creates the home network companion on demand. Each has [separate local storage](#/docs/operations/where-zentauri-keeps-data). Docker Engine and Compose are the primary targets. Existing Swarm managers and Kubernetes clusters have dedicated tools. Swarm initialization, disconnected edge agents and high availability are outside this release.

## Build from source

# troubleshooting
## I see setup instead of my account

If this server was initialized before, stop and confirm `ZENTAURI_DATA` or the `/srv/zentauri` bind mount. The native and Compose installations normally use different directories. Avoid creating a second administrator database by mistake. For a fresh install use the current code from [installation](#/docs/installation/first-administrator).

## Docker is unavailable or the wrong host is selected

1. Check the environment selector and the **Demo** badge.
2. On the server, verify access as the service account. Use the same Docker configuration and intended context. Local CLI access under another account does not prove service access.
3. Open **Environments → Discover contexts**. Check the host identity and effective permissions before changing resources.

```sh
docker context ls
docker --context default version
docker --context default ps --all
```

## An action is hidden or disabled

Open [Permissions and policies](#/docs/accounts). Check the role, selected container IDs, maintenance mode and deployment policy. Protected resources and managed service containers have separate rules. A fresh container ID can require a new grant. Global administration does not override all server policies.

## My phone cannot open Zentauri

Open [Network access](#/settings/network-access) on the controller host. Check the saved network and the current HTTPS address. If the IP works and the name fails, check multicast DNS. If the browser rejects the certificate, verify the CA fingerprint before signing in. Follow [home access troubleshooting](#/docs/network-access/troubleshoot-a-connection).

## A service is running but unavailable

Check [health and output](#/docs/logs), then [Stats](#/docs/stats). In Overview verify the published host address, container port, network and mount destinations. Test from the right machine. A loopback port on a remote engine is local to that engine. A process can be running while its health check fails.

## Stack review was refused

Check the expected revision, Docker IDs, protection status and Git reference. A second editor, an externally changed service or a moved tag can invalidate a review. Preserve your draft securely and reopen the project. During import compare the original Compose paths, overrides, environment, profiles, replica count and Compose version. You can continue [tracking](#/docs/external) without importing.

## A pull succeeded but the app is unchanged

Open [Update Center](#/docs/updates). Compare the container image ID to the local image ID. A pull moves a local tag. Recreate an eligible standalone container or redeploy the owning stack to change the running image.

## A backup or restore failed

Check credentials, storage space, file permissions, destination and operation type. Use a new destination for every restore attempt. Verify [which archive you need](#/docs/recovery) before retrying. Protect the original data until the recovered instance is verified.
