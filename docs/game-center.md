# Game server center

Use **Game servers** as a global administrator on a connected Docker environment. Choose a preset, check host ports, memory, storage, image publisher and terms, and review the Compose plan. Selecting a game or importing settings does not start a container. Some game images download tens of gigabytes or require a separate subscription, server token or license agreement. Check the image instructions before continuing.

Start with loopback access on the Docker host. To let friends connect on your LAN, select the host interface address and verify your firewall. Changing access to Zentauri itself does not change game ports. Never expose Docker or RCON to allow players to join.

## Dedicated server presets

The following community images supplement the [existing game options](game-hub.md). Verify support for your architecture and current game version. Their `latest` tags are mutable. A successful container start does not mean a game has finished downloading, updating or generating its world.

| Preset and image guide | Setup | Persistent container path |
| --- | --- | --- |
| [Rust](https://github.com/Didstopia/rust-server) | Select the map seed, size, player limit and autosave interval. Allow two consecutive UDP ports. A new seed can generate a different map. | `/steamcmd/rust` |
| [Project Zomboid](https://github.com/indifferentbroccoli/projectzomboid-server-docker) | Choose a server profile, player limit, automatic updates and memory. Leave room for the JVM. Configuration and saves persist. A replacement container can download binaries again. | `/project-zomboid-config` |
| [Counter-Strike 2](https://github.com/joedwards32/CS2) | LAN mode with a starting map, team mode, player password and separate admin password. Reserve at least 60 GB for installation and more for updates and backups. | `/home/steam/cs2-dedicated` |
| [V Rising](https://github.com/indifferentbroccoli/vrising-server-docker) | Pick a save name, maximum player count and startup update policy. The game and query ports are consecutive. Initial startup can take several minutes. | `/data/server-files` |
| [7 Days to Die](https://github.com/silentmecha/7dtd) | Private Navezgane world with up to eight players in the preset. Keep 26900 TCP and 26900–26902 UDP free. | `/home/steam/.local/share/7DaysToDie` |
| [Don't Starve Together](https://github.com/Jamesits/docker-dst-server) | Provide a dedicated Klei cluster token. The 64-bit preset uses surface and cave shards with fixed UDP ports 10999, 11000, 12346 and 12347. Edit cluster settings in Files after initial startup. Keep cluster credentials private. | `/data` |

The 7 Days to Die and Don't Starve Together images have older publication dates. Verify image maintenance, server update behavior and compatibility in a fresh installation before trusting existing saves to them. These are configuration presets. The Minecraft player tools do not apply to these games.

## Storage, templates and recovery

- Prefer the default dedicated folder under `/srv/zentauri/games/`. For a custom path, check the selected host, free space and ownership. On the standard local install, Zentauri can initialize a fresh empty default directory for Counter-Strike 2, V Rising and 7 Days to Die with UID and GID 1000. Existing directories are never recursively reassigned by the initializer. Prepare writable custom folders according to the image's instructions. Images themselves may modify their mounted files.
- Under **Settings templates**, export a JSON file for the same game. It carries gameplay options, limits, pack identifiers and mod selections. It excludes server names, host paths and ports, addresses, passwords, Klei tokens, player lists and world files. Importing resets private fields and generates a new draft. Supply any required credentials again. Verify every included project and release before deployment.
- Keep an independent backup before image upgrades. **Backups** archives the server's data mount, which can include installed binaries, tokens, world saves and configuration. Store downloads securely. Stop the server for a consistent offline copy. Restoring a data archive cannot restore a previous Docker image or Compose revision.

## Minecraft tools

**Properties** discovers simple fields in the current `server.properties`. Search for a key or label, stop the server, edit and save. Known options use range or choice checks. Other plain single-line values remain editable. Duplicate keys, continuation lines, sensitive keys, unsupported escape sequences and unfamiliar syntax may require the file editor. The original comments and line endings are preserved. Game image environment settings can override a file at startup.

**Worlds** recognizes direct Java folders with a regular `level.dat`. Stop a guided server, import a ZIP or choose **Review switch**, then review the world name in Settings. Applying the change starts the server with that world. One world is active at a time. Other folders stay on disk. A plugin's extra dimensions or companion directories may need separate handling. Use a full data backup before moving worlds.

**Players & RCON** uses the Java image's internal `rcon-cli`. Keep RCON enabled inside the container. Live refresh samples the last 100 Docker log lines and periodically requests the online roster while the page is visible. Pause polling if needed. Tab completes suggested commands and player names. Review player actions including whitelist, operator access, ban and unban carefully. Commands execute with server privileges. The roster parser expects English Java list output.

**Browse mods** and **Browse plugins** compare stable provider releases with the selected Minecraft version and loader. Declared required projects, release pins and known conflicts are checked within each provider. Choose missing required releases explicitly and resolve conflicts before applying changes. These checks cover catalog metadata available at selection time, up to 50 direct relationships per release. Older saved selections, manually copied files, cross-provider duplicates, optional dependencies, pack internals and runtime compatibility need manual verification. The game image downloads selected projects at startup.

A guided Java settings change involving a selected mod, modpack, loader, Minecraft version or world first requests a verified game checkpoint. A failed checkpoint cancels deployment. For other stack changes use **Maintenance → Back up before Zentauri applies this stack**. Neither option intercepts changes made directly in Docker or by a running image.

## Shares and Discord

**Share** grants an existing user the Operate permission on the selected Docker container. The recipient uses **Containers** for start, stop and other lifecycle actions, logs and diagnostics. Choose an account without broader roles or team grants for isolated access. New shares can expire. Adding a person to an existing share keeps its current expiration. Revoking a direct grant does not remove other access paths. Review replacement container IDs and manage roles, teams and restrictions in **Users & teams**.

Configure Discord in **Settings** first. Then enable **Maintenance → Discord notifications** for a server. This sends the server name and scheduled restart and backup outcomes. An additional Java option shares newly observed player names with the same destination. It compares periodic successful RCON samples after an initial baseline. Short visits, disconnected servers and unsupported output can cause missed joins. Disable the option before transferring a server to another group. Notification delivery is best effort.
