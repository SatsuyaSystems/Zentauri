# Game server catalog and operations

Open **Tools → Game servers** as a global administrator. Choose a preset to create a server or select **Manage** on a recognized container. New guided servers start with a local address and a dedicated directory under `/srv/zentauri/games/`. For general setup, backups, RCON and world transfers, see [Game server operations](game-servers-2.md).

## Browse and update Minecraft Java projects

1. Open a new Java server or **Manage → Settings** on a compatible guided server. Back up existing worlds before changing game files.
2. Enter an exact **Minecraft version**, such as `1.21.1`. Choose **Fabric**, **Forge** or **NeoForge** for mods. Choose **Paper** or **Purpur** for plugins. To browse a complete pack, choose **Modrinth** or **CurseForge** as the server type.
3. Expand **Browse mods**, **Browse plugins** or **Browse modpacks**. Use **Catalog** to choose a provider where applicable. Modrinth works without a key. CurseForge catalog access requires your API key. Enter it in a trusted browser session over loopback or HTTPS. The controller forwards it to the provider for the current search. It stays out of the saved settings and generated Compose file.
4. Search by project name. Review the linked publisher page, license, required dependencies and supported client versions. Select **Versions**. Zentauri checks release metadata against your exact game version and loader. Paper and Purpur searches also allow compatible Bukkit and Spigot tags. A listing cannot verify compatibility between installed projects.
5. Choose **Select release**. Individual files are pinned by project ID and release ID. You may select up to 50 projects. A pack provides its own loader and dependencies. For a pack, verify its slug and release in the form.
6. Review the generated Compose definition. Read and decide whether to accept the applicable licenses before deployment. The game image downloads files on startup. Check **Logs** for missing dependencies, file restrictions and startup errors. Test with a matching client.
7. For updates, use **Change version → Update** and apply the reviewed settings. To remove a managed project, choose **Remove** and apply the revised configuration. Check **Files** after startup. Manually uploaded files have their own lifecycle. Changing the Minecraft version or loader requires updating or removing incompatible selections.

Catalog calls use [Modrinth project search](https://docs.modrinth.com/api/operations/searchprojects/) and the [CurseForge REST API](https://docs.curseforge.com/rest-api/). Requests are limited to provider metadata, with up to 20 results shown. Some projects omit loader tags or restrict distribution. A missing match can also mean the desired release falls outside the returned page. Downloads use the image's [Modrinth](https://docker-minecraft-server.readthedocs.io/en/latest/mods-and-plugins/modrinth/) and [CurseForge](https://docker-minecraft-server.readthedocs.io/en/latest/mods-and-plugins/curseforge-files/) integrations. Use a current image with Java 17 or newer when relying on its built-in CurseForge credentials.

## Player statistics and sleep

For Minecraft Java, open **Players & RCON → World statistics**, enter the actual world folder and select **Load statistics**. The offline helper reads up to 500 regular JSON records from the world's `stats/` directory and looks up player names in `usercache.json`. Missing names appear as UUIDs. The table shows saved play time, mob kills, deaths, jumps and logouts. Counts are only as current as the game's last disk write. Time uses 20 game ticks per second and includes idle play.

Use **Settings → Advanced settings → Sleep when empty** to opt into [Java auto-pause](https://docker-minecraft-server.readthedocs.io/en/latest/misc/autopause-autostop/autopause/). An incoming client connection wakes the paused Java process while its Docker container stays running. Zero disables the preset's timer. A manually stopped container requires **Start server**. Quick server-list probes may also wake a sleeping server.

## Recurring commands and announcements

Select **Maintenance → Scheduled messages & commands** on a Java server. Choose a message or an RCON command, enter an interval of 5 to 10,080 minutes and select **Schedule task**. A message such as `Remember to save your builds` uses the game's broadcast command. An example server command is `save-all flush`. Check the first occurrence and next run with **Refresh**. Select **Remove task** to stop future runs.

Up to 12 tasks can be scheduled per server. The scheduler processes one due command per tick. The game must be running and RCON must be available. The controller records an attempted run before dispatch to avoid replaying a command after a crash. Missed intervals are skipped. Tasks follow the same Docker environment, name and storage identity through a normal recreation. Controller preferences in `game-commands.json` contain the full text. Never store secrets there. Scheduled commands execute as the game administrator.

## Clone a server

**Duplicate settings** prepares a new guided deployment with available ports, separate storage, local access and replacement passwords. Review the settings before deploying. It leaves the original game data alone. Custom Compose projects can use a standard preset as a starting point.

For an exact data copy, create a compatible destination first and stop both servers. Select **Clone → Copy all game data** on the source. Pick a stopped destination of the same game, verify both storage paths and type the destination container name. **Back up and replace destination** saves verified backups of both mounts and stages the source archive before replacing the destination. Allow enough disk space for both archives and the staged files. This copies all files, including game credentials and allowlists. Check those, any instance-specific identifiers and the destination's separate Compose settings before starting it. Restore the destination's previous backup if you need to undo the copy.

## Additional game settings

| Game | Controls and defaults |
| --- | --- |
| [ARK Survival Evolved](https://github.com/Hermsi1337/docker-ark-server) | Select a map, enter comma-separated Workshop IDs and save the generated admin password. UDP ports 7777, 7778 and 27015 are the defaults. The game directory is mounted at `/app`. Allow room for the full Steam installation and backups. |
| [Enshrouded](https://github.com/indifferentbroccoli/enshrouded-server-docker) | Configure the query port, player limit and default-group password. UDP 15637 is the default. Inspect additional groups in the configuration under `/home/steam/enshrouded`. |
| Palworld | Opt into player activity logging only if appropriate for your players. The preset leaves the admin port private. |
| Satisfactory | Set the number of startup backups to keep. An empty field uses the image default. |
| Terraria | Adjust the NPC stream rate from 0 to 60. Keep the correct world size when opening existing saves. |

## Test boundaries

`scripts/test_game_hub.py` uses offline provider fixtures and synthetic player statistics. `web/gameHub.test.ts` covers release pinning, preset generation, compatibility checks and independent clone settings. The Docker and Chromium fixture in `scripts/test_game_controls.cjs` uses a local helper image, synthetic data and a simulated RCON client. It exercises operations without accepting a game license. Live game installation, third-party downloads, authenticated CurseForge search, player connections and game-specific wake behavior require separate testing.
