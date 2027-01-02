# Game lab and start on demand

Open **Game lab** as an administrator on the unrestricted local controller. The packaged Linux controller, its local Docker socket and the default Docker context are required. No listener is created until an administrator enables one. A Java server also links directly to the lab from **Game servers**.

## Start a web application when someone visits

1. Give the service a fixed published TCP port. For example, publish `127.0.0.1:18080:80` on a regular web container. A Docker bridge address or an exposed container port alone cannot accept traffic after the container stops.
2. In **Game lab → Start on demand**, choose the service, **HTTP** and backend host port **18080**. Choose a separate free listener, such as **127.0.0.1** on **18081**.
3. Enter a short public waiting message. Avoid internal details, addresses or credentials.
4. Choose the permitted start hours in UTC. Equal hours allow starts at any time. A window of 22 through 06 covers the night, ending at 06:00 UTC. The schedule controls new automatic starts. It leaves existing connections and running services alone.
5. Keep the idle timeout at zero initially. Add dependencies in startup order if needed. Type the exact container name and select **Enable listener**.
6. If it is safe to stop your test service, stop it and visit `http://127.0.0.1:18081/`. The first request returns HTTP 503 with a short waiting page. The browser checks again after five seconds. Once ready, the listener relays the connection to the original host port. Use the listener address in bookmarks and reverse proxy upstreams.

HTTP requests other than ordinary page loads can also trigger a wake. The listener does not queue or replay a request body. API clients should check readiness before submitting changes. Use an authenticated reverse proxy for HTTPS. If the application checks the Host header, configure it to accept the listener hostname.

### Network boundaries

- Loopback is the default. A separate restricted helper shares the host network namespace, listens on the selected IPv4 address and connects to the backend over host loopback. It has no Docker socket or data mounts. The application keeps its existing Docker networking. No second router identity or router port forwarding is required.
- To allow direct LAN access, enter a specific private IPv4 address assigned to the host and acknowledge the warning. Wildcard and public listener addresses are blocked. A changed LAN address requires a new rule. Restrict access with your host firewall. Allow only clients you trust.
- **Anyone who can reach the listener can wake and contact the application.** The relay does not add authentication, TLS or client identity forwarding. The backend may see a local source address. Never depend on source IP alone for privileged access. A backend already published on all interfaces remains directly accessible there. Prefer publishing the backend on loopback.
- The controller checks the selected container ID, name and published port. Recreating or renaming the target requires a new rule. The controller excludes protected, privileged, auto-removed, Swarm and Docker-socket containers, as well as host, shared and disabled network modes. Ports 2375, 2376, 7878 and 25575 are reserved.
- Up to eight rules are supported. Each starts at most six dependencies in the listed order. An existing health check must turn healthy. Without a health check, a running container counts as started. Give databases meaningful readiness checks. A failed chain leaves already-started dependencies running. Check service logs and storage, then allow a minute before retrying.

### Sleep, estimates and removal

Setting the idle timeout to 5–1,440 minutes authorizes Zentauri to stop the selected service, including after a manual start. The timer considers connections through the listener and checks for active TCP sockets in the target network namespace before a stop. A busy connection postpones the stop. Dependencies keep running. Use zero for databases, UDP games, queues, workers, scheduled jobs and workloads where losing a background task would matter. TCP activity cannot prove that a service has completed all work.

The status card reports listener state, wake count, active connections, observed time asleep and the last memory sample before an automatic stop when available. These are estimates. Time asleep includes manual stops. Memory describes the container before sleep and excludes helper overhead. It is not a measurement of electricity or billing savings. Maintenance mode pauses automatic starts and stops.

**Remove listener → Confirm removal** closes proxied connections and deletes the rule. Containers keep their current state. Remove rules before offline file changes or recovery, including rules that use the server as a dependency. Settings live in `runtime6.json` in the controller data directory. The controller reloads saved rules after restart. Temporary listener statistics live in `runtime6-stats.json` and are excluded from backups. A controller restart closes active proxy connections.

## Wake Minecraft Java

Select an **itzg/minecraft-server** container with a stable published Java TCP port, for example `127.0.0.1:25565:25565`. Choose **Minecraft Java** and a separate listener such as **25566**. Give players the listener address. Keep normal game authentication and a whitelist enabled. Never publish RCON as the game listener.

A Java status handshake can display the waiting message without starting a stopped server. A login handshake requests startup. Players reconnect after startup. The existing connection is not held through world loading. This is Java TCP support. Bedrock and other UDP protocols require their normal game ports.

## Inspect a running Java server

1. Start the server, wait for the world to load and make sure the image provides a working `rcon-cli`.
2. Select **Minecraft Java → Read metrics**. Optional live polling runs every 15 seconds while this view is open. The lab displays the server's own responses to `list`, `tps`, `mspt` and `tick query`. Unsupported commands can produce an error from the game. TPS, MSPT and ping support varies with server software and installed plugins.
3. Choose an online player and select **Inspect player**. Position, ping and inventory come from the server. Inventory content can contain private player data. The lab requests it only on demand.
4. To replace one hotbar item, enter a vanilla item ID such as `iron_pickaxe`, select slot 1–9, set a legal stack size and type the exact player name. **Replace hotbar item** sends a single command to the selected online player. This overwrites the current slot immediately. There is no automatic player inventory undo. Inspect the player again to confirm the result.

Use **Players & RCON** for moderation, **Player portal** for limited player access, **Share** for delegation and **Maintenance** for announcements and countdowns. The lab's administrator actions remain restricted. See [Player portal and game analysis](players.md).

## Maps and individual region recovery

**Game servers → Map & mods → Load map** reads a selected Java overworld region. Each square represents one chunk. The helper samples the highest non-air block at the center of each supported modern Java chunk. Blues indicate water and ice, greens indicate vegetation, yellow denotes sand or birch and warmer tones cover lava or dirt. Lightness varies with elevation. Select a square to see its extent, sample and last saved time. Purple marks chunks with valid allocation records but unavailable samples. Unrecognized formats, oversized chunks and external terrain data may appear purple. The map is a sample, not a full block render.

To recover terrain after damage, first remove automatic wake rules, stop the game and ensure no other running container writes to the same storage. Keep enough free space for both a complete safety backup and a staged extraction of the source archive.

1. Open **Game lab → Minecraft Java** and choose the stopped server.
2. Enter the current container name. Select **Find existing regions** for the exact world folder.
3. Choose a region such as `r.-1.2.mca` and a backup from the same game storage. Confirm the filename and select **Back up and restore region**.
4. Zentauri verifies the source archive and creates a separate full safety backup. The offline helper stages the archive and replaces only the selected existing regular file under `<world>/region/`. The world and region must exist on both sides. A failed check leaves the original region in place.
5. Start the server, inspect the area and watch the logs. Restore the complete safety backup from **Game backups** if necessary.

A region covers 32 × 32 chunks. Player files, other regions, entities, points of interest, external chunk payloads and dimensions stay at their current revisions. Changes spanning those files can be inconsistent after a partial restore. Prefer a full game backup for coordinated recovery.

## Recover one Java player

Stop the server and remove wake rules as described for region recovery. Confirm the player's UUID against the server's own `usercache.json`. Account name changes and switching between online and offline authentication can affect identity. Never guess which player to overwrite.

1. Select **Game lab → Minecraft Java → Selective recovery → One player file**.
2. Enter the world folder. Optionally enter a UUID fragment, then choose **Find existing players**. The first 250 matching file entries are checked. Narrow the filter for larger servers.
3. Choose the exact `<uuid>.dat` under `<world>/playerdata/` and a backup of this same server storage. Confirm both the current container name and complete filename.
4. Choose **Back up and restore player**. A complete safety backup precedes the atomic replacement. Both copies must already exist as ordinary files. Symlinks and alternate paths are rejected.
5. Check the player's location, inventory and experience after restarting. Advancements, statistics, terrain, other accounts, plugins and `.dat_old` are unchanged. A restored player can appear inside changed terrain or regain previously transferred items. Review the location and inventory before reopening access.

## Branding, add-ons and test upgrades

- **Server settings** previews the Java message of the day and can insert standard section-sign colors. The preview approximates the server list. Client fonts and formatting vary.
- With the server stopped, choose initials and colors under **Server icon**. Type the exact container name and save. Zentauri creates a safety backup and writes a 64 × 64 PNG to `server-icon.png`. A server image configured to overwrite the icon during startup may replace it.
- In the guided Java settings, choose an exact Minecraft release and supported loader. **Check updates** looks up installed catalog projects at their configured provider. CurseForge requires the operator's key. Review compatible stable releases, required dependencies and conflicts. Stage individual changes, then review the project before applying. For modpacks, select a release through the pack catalog. Manually uploaded JARs need a separate review under **Map & mods**.
- For a guided project, **Create test server** opens a settings copy. Confirm a different stack name, free host port and dedicated data folder. Deploy the copy, stop both games and use **Clone** to copy data into the test server. A clone contains server files and can contain secrets. Restrict access and review inherited integrations before starting it.
- Apply changes to the test project first. Check logs, client compatibility, world generation and player access. Repeat the verified changes on the original through its settings. Guided world, loader, version and mod changes create a checkpoint before deployment. No test changes are promoted automatically. Keep an independent backup before converting a world.

## SteamCMD

**Game lab → SteamCMD** prepares a one-shot installer stack for Valheim, Project Zomboid, 7 Days to Die, Palworld or a custom numeric dedicated server app ID. The [SteamCMD container](https://github.com/steamcmd/docker) downloads files using anonymous login. Check [dedicated server IDs and account requirements](https://gamezservers.com/guides/steamcmd-no-subscription-error) and the publisher's current license before downloading.

1. Choose a preset and an unused stack name. Use an empty, writable host directory. The default is `/srv/zentauri/games/<stack>`.
2. Select validation only if SteamCMD may replace modified files. Open **Review in stack editor** and inspect the image, command and bind mount.
3. Deploy the stack and inspect its logs. A successful one-shot installation exits. No game port or server process is created automatically. Configure the game's Linux runtime, launch arguments and ports separately, or use a guided game template for a managed runtime.
4. Back up saves and stop the actual game before restarting the installer to update its files. Account-only content and Steam Guard prompts are outside this anonymous installer.

## Verification scope

`python3 -B scripts/test_runtime6.py` exercises schedules, Java handshakes, idle checks, synthetic terrain, path rejection and partial recovery of regions and player files. The opt-in `scripts/test_runtime6.cjs` uses temporary local Docker containers and Chromium to exercise listener creation, dependent startup, a simulated Java server and RCON, backups, icon generation, region recovery and responsive screens.

These fixtures do not certify every game version, live plugin command, real player inventory, client reconnect behavior, publisher download, multiplayer load or physical LAN route. Test the selected game and network with disposable data before enabling automatic stops.
