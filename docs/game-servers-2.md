# Game server operations

Open **Tools → Game servers** as a global administrator and select **Manage**. The server may come from Zentauri, Docker Compose or an external tool. The controller checks the image, container ID and dedicated mount on each request. Servers with a nested mount, a volume subpath or a protected label need attention in their original project. Use a standard local Docker volume or a dedicated host folder. New installations normally store game data under `/srv/zentauri/games/<project>`.

| Goal | Where to go | Scope |
| --- | --- | --- |
| Pick a modpack or sleep timer | Settings or the new server form | Minecraft Java using a compatible Zentauri preset |
| View or moderate players and run commands | Players & RCON | Running `itzg/minecraft-server` with working RCON |
| Edit individual server rules | Properties | Java and Bedrock with an existing `server.properties` |
| Transfer one world as a ZIP | Worlds | Stopped Java and Bedrock servers |
| Schedule restarts or protect a managed deployment | Maintenance | All supported game images |
| Recover the complete game data directory | Backups | Dedicated game mounts, including external servers |

File changes and imports require a stopped server and writable storage. Stop other containers that share the data, too. Use the browser with unrestricted administrator access for console commands, maintenance controls and world transfers. These controls are unavailable in read-only, maintenance and restricted deployment modes.

## Install a Minecraft Java modpack

1. Choose **Minecraft Java**. For an existing managed server, download a verified backup and open **Settings**.
2. Select **Modrinth** or **CurseForge** under **Server type**. Use **Browse** to open the provider, check the project publisher and supported game releases, and copy the short project identifier from its URL.
3. Enter the identifier under **Modpack slug**. For a Modrinth path ending in `/modpack/cobblemon-fabric`, enter `cobblemon-fabric`. For a CurseForge path ending in `/modpacks/all-the-mods-8`, enter `all-the-mods-8`.
4. Pin a **Modpack version or ID** for Modrinth or a numeric **Modpack file ID** for CurseForge. An empty field lets the image select a compatible release at startup. The **Minecraft version** and **Java runtime** are separate settings. Use a current image with Java 17 or newer for built-in CurseForge support.
5. Check memory, storage, ports and the generated Compose file. Review the applicable licenses before you choose whether to deploy. Check **Logs** for downloads, missing files and loader compatibility. Use matching client mods where the pack requires them.

The [itzg Modrinth integration](https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/mod-platforms/modrinth-modpacks/) uses `MODRINTH_MODPACK` and optional `MODRINTH_VERSION`. The [itzg CurseForge integration](https://docker-minecraft-server.readthedocs.io/en/latest/types-and-platforms/mod-platforms/auto-curseforge/) uses `CF_SLUG` and optional `CF_FILE_ID`. Zentauri generates Compose settings. The image resolves the actual mod loader and downloads the pack on startup. A successful Compose preview does not verify each provider download. Only install packs you trust. Pack code runs on the server and can change the world or its configuration.

### Pause an empty Java server

In **World settings → Advanced settings**, choose **Sleep when empty (minutes)**. Zero disables the preset's auto-pause option. Values from 1 through 1,440 set both the initial delay and the delay after the last player leaves. The [image's auto-pause feature](https://docker-minecraft-server.readthedocs.io/en/latest/misc/autopause-autostop/autopause/) pauses the Java process. The container stays running and a client connection can wake the game. A nonstandard network interface or rootless runtime may require additional image configuration.

**Idle timeout** controls how long an inactive player stays connected. It is independent of the sleep timer. Wake the server before sending RCON commands if a sleeping game does not respond.

## Work with connected players

1. Wait until Minecraft reports a successful startup. Open **Players & RCON → List players**. Use **Refresh** when the player list changes.
2. Select an online player or type an account name. Choose **Kick**, **Ban**, **Unban**, **Add to whitelist** or **Remove from whitelist**. Check **Review action** and confirm the exact player. You can also inspect the current whitelist and ban list.
3. Read the response in **RCON console**. Custom plugins and localized responses may change how names appear. The console retains up to 20 replies on the current screen. **Clear view** clears this local display.
4. For a group announcement, enter `say Maintenance begins in five minutes` and press **Send**. Commands run immediately with server privileges. The UI accepts one line at a time. Never include a password or access token.

The controller invokes the bundled [rcon-cli](https://docker-minecraft-server.readthedocs.io/en/latest/sending-commands/commands/) inside the selected container. This integration requires no published RCON port. Check the image configuration and server logs if RCON is unavailable. A whitelist supplied in **Settings** is synchronized at startup. Make lasting changes there as well.

## Edit server.properties

Start the server once so the image can create the file. Stop the game and open **Properties**. Change one or more fields and choose **Save changes**. The editor preserves other lines, comments and line endings and checks the original file revision before writing. If a second editor has changed the file, discard your pending edits, refresh and reapply them to the new revision. For custom keys or unusual syntax, open **Files**.

The image can regenerate values on startup from Compose environment variables. Prefer **Settings** for values such as difficulty and player limits when the matching preset provides a field. External servers may need the equivalent change in their original Compose file.

## Transfer a single world

1. Ask players to disconnect. Stop the source server and open **Worlds → Export a world**. Select the folder containing `level.dat`. Zentauri looks under `/data` for Java and `/data/worlds` for Bedrock.
2. Choose **Export and download**. Leave the screen open for the transfer. The ZIP remains in the root of **Files**. Downloads above 128 MiB require a browser with a file save picker. If the picker is unavailable after preparing the export, download the completed ZIP from **Files**.
3. Open the stopped destination server of the same edition. Make a full backup first. For Bedrock, let the image initialize the `worlds` directory before stopping it.
4. In **Worlds → Import a world**, select a local ZIP or Bedrock `.mcworld` file, or choose an existing archive from the root of **Files**. Enter an unused world folder name. Choose **Import world**.
5. In **Settings → World folder**, enter that exact name and apply the reviewed settings. For an external project, set the world in its original configuration. Start the server, check the logs and join the world. Remove leftover transfer archives in **Files** when you no longer need them.

Use archives with one `level.dat` at the root or directly inside a single top-level folder. Bedrock worlds need a `db/` directory with data. The helper rejects links, encrypted entries, paths outside the destination and existing destinations. It stages the import under a temporary name and publishes it only after successful extraction. Allow space for both the ZIP and its unpacked contents. The limit is 50,000 entries and 8 GiB of world data. Large transfers can also hit Docker, browser or proxy timeouts.

Exports include only the selected directory. Separate dimension folders, plugins, mods and server configuration can live outside it. Use **Backups** to protect the entire mount. A world ZIP does not convert the world between editions.

## Protect deployments and schedule restarts

In **Maintenance**, choose which safeguards to enable and select **Save maintenance**. Automatic restarts and pre-deployment checkpoints are opt-in. Saving restarts the interval.

- **Scheduled restarts** run every 1 to 168 hours while the controller is available. The scheduler checks roughly once a minute. It skips stopped servers, paused containers and restart windows missed by over ten minutes. For Java, choose 1 to 30 minutes of notice or zero to skip it. The scheduler rechecks the running process after the notice and skips the restart if the server already restarted.
- **Back up and verify before each scheduled restart** captures the data mount. A failed checkpoint cancels the restart.
- **Back up before Zentauri applies this stack** protects an existing managed server before Compose changes, rollbacks and automatic image deployments. A failed checkpoint blocks that deployment. External Docker commands, direct container changes, new installations and downloads made inside the game container are outside this hook.
- **Create checkpoint now** creates a verified manual archive. Use **Backups** to download, verify, restore or delete it.

For a running Java server, checkpoints first request `save-all flush` over RCON. Hot backups can still capture changes in progress. For a consistent offline copy, stop the game first. Automatic checkpoints share retention with scheduled game backups. The default is five copies when no regular schedule exists. Manual copies stay until removed. Store a verified copy on a separate disk before changing versions.

Maintenance preferences live in `game-maintenance.json` in the controller data directory. They are scoped to the Docker environment, container name and game mount identity. Recheck them after a rename, mount move or recreation with another volume. A normal Compose recreation using the same name and storage retains them. **Remove → Permanently remove** also removes the associated maintenance settings.

## Verification scope

Run `node --experimental-strip-types --test web/game*.test.ts` to exercise preset generation, compatibility checks and property editing. Run `python3 scripts/test_game_worlds.py` for offline Java and Bedrock ZIP fixtures. The Docker and Chromium test in `scripts/test_game_controls.cjs` uses the pinned Python helper under a disposable tag and a simulated RCON client. It exercises the controller's Docker integration without starting a game. Real client connections, live provider downloads, game-specific saves, wake-on-connect and end-to-end gameplay require separate tests with the chosen game versions and applicable licenses.
