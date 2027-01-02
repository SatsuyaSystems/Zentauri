# Workbench

Open **Tools → Workbench** as a global administrator on the **default** Docker environment. Workbench requires the unrestricted, packaged Compose controller with editing enabled. It is unavailable in demo, maintenance, Git-only and change-control modes, on remote environments and under deployment restrictions.

For a first investigation, open **Ports** to find the service, **Crash report** to check its last exit, then **Log explorer** to compare it with its dependencies. Use **Refresh** to repeat an observation. Some checks start short-lived helper containers from the controller's existing image. A host policy that blocks access to process or network namespaces can limit these checks.

## Turn a command into a stack

1. Open **Docker run** and choose **Use example**, or paste a single literal command such as `docker run -d --name web -p 127.0.0.1:8080:80 --restart unless-stopped nginx:stable-alpine`.
2. Read **Compose preview**. The indented JSON is valid Compose input. Confirm the image, command, port bindings, privileges, devices, mount paths and restart policy.
3. Choose **Open in stack editor**. Review the project name and any environment files before choosing **Deploy stack**. Opening the editor creates a draft and leaves Docker unchanged.

The browser parses the command without running a shell or saving the pasted text. Common flags such as `-p`, `-v`, `--mount`, `-e KEY=value`, `--network`, `--cpus` and `--memory` are supported. Remove shell substitutions, pipes and command chains. Use explicit values for labels and environment variables. Unsupported options require manual editing. Compose handles the container lifecycle, so the importer skips `-d` and omits `--rm`.

**Review secrets before opening the editor.** Explicit values appear in the draft. The importer does not read local files or infer values from your shell. Supply referenced environment files separately. Named volumes and custom networks are marked external and must already exist on the destination engine.

### Start from an existing container

In **Containers**, select the source containers and choose **Export Compose**. Use **Download YAML** or, when editing is available, **Open in stack editor**. Complete the environment, command and health check placeholders. Add required labels yourself. The export references existing storage and networks. Check for duplicate names, port collisions and concurrent writers before deploying another copy.

For a change to the original standalone container, open **Edit** and inspect **Review changes**. The summary distinguishes settings that can change in place from those requiring recreation. Sensitive fields such as environment values and commands are hidden in the comparison. Applying changes in place keeps the ID and creates no recovery point. Reducing the memory limit can stop the process. Recreation retains the previous container for rollback.

## Move a mount

Use **Move storage** to copy one mount and switch a stopped standalone container to the new location. Schedule downtime and leave the source stopped until verification finishes.

1. Make a separate backup. Stop every writer, including host services. Check that the destination has room for a complete copy.
2. Select the container and **Mount**. Only created or exited containers qualify. Compose projects, Swarm services, privileged containers and protected resources are excluded.
3. Choose **Existing empty host folder** and enter an absolute path on the Docker host, for example `/srv/zentauri/migrations/web-data`. Create the empty directory first. The controller configuration archive excludes the top-level migrations directory. Back up these workload files separately. Alternatively, choose **New Docker volume** and supply an unused volume name.
4. Type the exact container name and choose **Copy, verify and switch**. The helper reads the source through a read-only mount, copies the files and compares content hashes, paths, counts and sizes with a second read of the source.
5. On success, the recreated container stays stopped. Check the mount, start the container and verify the application's data. Keep the original until you have confirmed the result. Review rules that referenced the previous container ID.

Use plain files and folders on local Docker volumes or eligible bind mounts. Overlapping mounts, links, special files, extended attributes, volume subpaths and custom propagation can block migration. The copy has a 30-minute limit. A failure can leave a partial destination or a verified copy whose mount switch failed. Inspect both locations and the current container before retrying with an empty destination. Zentauri retains the source.

## Investigate a service

| Tab | What to check | Limits |
| --- | --- | --- |
| **Ports** | Search by port, address, protocol, process or container. Compare the host binding with the internal Docker port. | Includes observed TCP and UDP listeners and published ports. Process details depend on host permissions. An empty result reserves nothing. |
| **Dependencies** | Follow Compose dependencies and shared network namespaces. A missing target has no matching container in the current inventory. | Application connections configured through DNS, files or environment variables may be absent. |
| **Crash report** | Select a container to see its state, exit code, restart count, last finish, Docker's out-of-memory flag and up to 25 recorded events for that ID. Open **Live logs** for evidence. | Suggested causes rely on Docker state and recent log patterns. Exit 137 alone does not establish an out-of-memory kill. |
| **Capacity** | Check free space and the estimated time remaining on the filesystem containing `/data`. | Hourly measurements cover up to 30 days. A linear estimate needs at least 24 hours of comparable history and positive growth. Other filesystems can fill independently. |
| **Log explorer** | Select up to eight sources, choose **Load last 300 lines each**, then search across the combined timestamped lines. Use **Follow live logs** to stream. | The snapshot stays in memory. **Save filter** stores up to 20 queries in this browser. Keep secrets out of saved filters. |

## Enable an uptime or automation rule

Configure an alert channel first. In **Uptime & rules**, choose a condition and target. Start with **Notify only**. For a service published as `127.0.0.1:8080:80`, choose **HTTP request fails**, internal port `80`, a read-only path such as `/health` that your application serves, three consecutive failures and a one-minute interval.

Choose **Test condition** to take one sample without running the action. Verify the response, type the container name or `storage` for a disk rule and choose **Enable rule**. Saving samples the target again. The controller checks enabled rules in the background, including while the browser is closed.

| Condition | How it works |
| --- | --- |
| **HTTP request fails** | Sends a plain HTTP GET to loopback inside the container. Use a path starting with `/` without a query string or fragment. HTTP 2xx and 3xx pass, including redirects. |
| **TCP connection fails** | Connects to the internal loopback port. A connection can succeed while the application is unhealthy. |
| **Ping fails** | Checks an IPv4 address of the container from the host. ICMP filtering can cause failures. HTTP, TCP and ping probes exclude host-network containers. |
| **Stopped or unhealthy** | Checks Docker state. A running container without a health check passes. A health check still starting counts as unavailable. |
| **Restarts in 10 minutes** | Compares Docker's restart counter with observations from the previous ten minutes. |
| **Free disk space below** | Triggers below the chosen free percentage on the controller data filesystem. Type `storage` to confirm. |
| **Weekly schedule** | Select a weekday and hour in UTC. The controller must be running during that hour. |
| **Minecraft Java empty** | Requires a compatible game server with a working player list. An explicit zero-player response starts the idle timer. Unknown responses do not establish inactivity. |

### Choose an action

- **Notify only** sends the rule outcome to configured channels. For other actions, select **Also send a notification** if desired.
- **Restart container** and **Stop container** interrupt service. Account for startup time and planned stops when choosing a failure threshold.
- **Back up volumes and update** applies to standalone containers. It requests a pull and backs up Docker volumes before replacement. Manual image updates also select volume backups by default when volumes are present. A failed backup cancels the update. Review archives under **Volumes**. Back up bind mounts separately and take application-consistent database dumps where needed.
- **Roll back container** requires a standalone container with a recovery point. The previous container returns under the active name. Mounted data keeps its current contents. Check schema compatibility before automating this action.
- **Game checkpoint** requires a compatible managed game. **Game checkpoint and stop** checks the player list again after the checkpoint and stops only if the server still reports zero players.
- **Clean build cache** is available for disk rules. It prunes unused build cache older than seven days with a 10 GB retention target. Docker may store that cache on a different filesystem from `/data`.

Up to 24 rules can be enabled. An action fires once when the condition is met and rearms after the condition clears. A failed action can therefore require manual intervention. The passing percentage uses up to 180 recorded checks and the strip shows the latest 60. Unavailable observations can leave gaps. Review **Enabled rules** and the **Audit log** for outcomes. Use **Disable and remove** to delete a rule before replacing it.

Rules track container IDs. A rule that successfully updates or rolls back its own target follows the replacement ID. Review other rules after recreating, renaming or replacing a target. A new container with the same name does not inherit the old ID.

## Deliver alerts through Gotify or ntfy

As a global administrator, open **Settings → Alert delivery**. Enter the final HTTPS base URL reachable from the controller, such as `https://alerts.example.org`. Use a certificate trusted by the controller. Redirects are disabled. Keep credentials and query parameters out of the URL.

- **Gotify** requires an application token. Zentauri appends `/message` to the base URL and sends messages titled **Zentauri** at priority 5.
- **ntfy** takes the server URL and a separate **Private topic** of 1–64 ASCII letters, digits, underscores or hyphens. Enter an access token when the server requires one. Restrict publish and subscribe permissions on the server. A topic name alone does not make messages private.

Choose **Connect channel**, then **Send test** and verify receipt. Each test sends one real message to that channel. **Replace settings** replaces its saved configuration. **Disconnect** removes it. Settings are stored on the controller. Protect its data directory and backups.

Automatic notifications go to all configured channels and may include resource names, states, actions and results. The rule result reports notification failures separately. A channel accepting the message cannot guarantee delivery to the device. If a message is missing, verify the channel with **Send test**, then check the controller logs, URL, certificate, credentials and topic permissions.
