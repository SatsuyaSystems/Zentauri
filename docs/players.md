# Game server access and player tools

Use the unrestricted local Compose installation as a global administrator. Open **Game servers**, select a server and choose **Player portal**. Zentauri checks the exact container ID, supported image, storage identity and protection policy. A replacement container needs a new link and policy. Old links stop working even if the name is reused.

## Invite players

1. Open Zentauri at the HTTPS address your players can reach. Links use the current browser address. A link created on localhost points back to the player's own device.
2. Enter a public-facing server title and a join address such as `play.example.org:25565`. Use the actual game address and published port. The portal leaves firewall, router and DNS settings unchanged.
3. Choose 1–720 hours. Status-only access is the default. Optionally grant start access or allow Minecraft Java whitelist requests.
4. Choose **Create player link** and copy the URL immediately. Share it privately. The URL fragment is a bearer credential. Anyone who receives it has the selected permissions until revocation or expiry. The controller stores only its SHA-256 digest.
5. Use **Refresh** to review requests. Confirm the username independently. Approval sends a fixed whitelist-add command to a running Java server with RCON. Enable whitelist enforcement separately in game settings. Rejection removes the pending request. **Revoke** invalidates the link and discards its pending requests. Remove existing whitelist entries in **Players & RCON**.

The player page checks status every 20 seconds while visible. Its stages distinguish offline, starting, running without a readiness signal, healthy or query-ready, and failed health checks. The player API returns no Docker identifiers, player names, logs or command access. Start requests only target stopped instances, with a two-minute cooldown per server in the running controller. Maintenance mode blocks starts. Requests are limited to 40 per minute per source IP. Users behind one proxy can share this limit.

## Counts, history and CPU profiles

| Server | Signal used |
| --- | --- |
| Minecraft Java | Recognized English RCON list response with a consistent name count |
| Minecraft Bedrock | [RakNet status](https://wiki.bedrock.dev/servers/raknet) on UDP 19132 |
| CS2, ARK, Palworld | [Steam query](https://developer.valvesoftware.com/wiki/Server_queries) on UDP 27015 |
| Rust, Valheim, V Rising | Steam query on UDP 28016, 2457, 9877 respectively |

UDP checks run inside the server network namespace against loopback. A custom port must be declared in the game environment and published for UDP. Unrecognized port settings, disabled queries, host or shared networking, unrecognized responses, unsupported games and connection errors yield **Unknown**. Automatic idle shutdown requires an explicit zero and resets the observation window when checks fail. A server may still accept a player between the last check and the Docker stop operation.

Use **Automation Studio** for a verified checkpoint and shutdown after a continuous empty interval. Java sends a save request before the archive. Other live servers produce filesystem copies that may contain in-progress writes. Stop the game first for an offline backup when consistency matters.

In **Player policy**, set both CPU limits in tenths of a core and the player threshold. A confirmed count at or above the threshold selects the busy limit. Unknown counts leave limits unchanged. These are live Docker limits. Clearing both fields stops adjustments and preserves the last limit. A Compose recreation uses the stack settings.

History is optional. It keeps the latest 360 successful samples, including up to 100 Java usernames per sample, in controller storage. Turning it off and saving clears those samples for that server. **Players & RCON → World statistics** also reads saved Java playtime, including idle ticks. Avoid inferring precise session lengths from samples.

## Worlds and mods

- In **Worlds**, save multiple browser-local Java presets for the world folder, mode, difficulty and slot count. Choose **Review switch**, inspect the guided stack settings and confirm deployment. A world folder change creates and verifies a checkpoint first. A failed checkpoint blocks deployment. Keep other worlds in their original folders.
- In **Map & mods**, enter an overworld folder and load a Java region. Select a chunk or use arrow keys to inspect its block bounds, allocation and last save timestamp. The map shows saved chunk occupancy using Anvil headers. It does not render terrain. The selector lists up to 4,096 regions nearest coordinate zero.
- **Inspect server mods** reads Fabric, Forge and NeoForge metadata and computes SHA-512 digests for up to 512 JARs, 128 MiB each, 2 GiB total. It never runs JAR code. Compare the configured loader and version with the client. A moving tag cannot establish an exact installed version.
- On HTTPS or localhost, select client JARs for a local checksum comparison. Review missing dependencies and declared version ranges. Nested JARs, aliases, optional dependencies and all version range semantics are outside this comparison.
- Select only mods permitted for clients and choose **Export client manifest**. This submits up to 100 selected hashes to the [Modrinth version API](https://docs.modrinth.com/api/operations/versionsfromhashes/). Only listed, client-compatible matches with verified hashes and official CDN URLs are exported. Unidentified JARs, server-only mods, server configuration and credentials are excluded. Check project permissions and dependencies before sharing. The JSON is a download checklist, not a bundled launcher archive.

## Optional Discord bot

1. Create a dedicated bot and a restricted channel. Give it only the ability to view that channel, read message history and send messages. Enable access to message content for the bot. See the [Discord message API](https://docs.discord.com/developers/resources/message).
2. Mount a file containing the bot token read-only into the controller at `/run/secrets/zentauri-game-bot`. Keep that file out of source control. Recreate the controller to apply this mount.
3. In **Player policy**, provide the channel ID and space-separated authorized Discord user IDs. Use one channel per game. Only enable **!zt wake** when those users should be able to start this instance.
4. Send `!zt status` or, if permitted, `!zt wake`. The controller polls up to 25 messages per cycle and answers the latest authorized command. It ignores other commands, bots, webhooks and messages older than 150 seconds. No inbound bot port is needed.
5. Clear the channel and save to disconnect. Revoke a compromised token in Discord immediately. Bot configuration is independent of notification webhooks.

Controller settings use `player-links.json` and `player-policies.json`. Treat backups as sensitive. Restoring settings can reinstate previously revoked but unexpired links and earlier history. Review access after a restore.


## Verification

Run `python3 -B scripts/test_game_pro.py` for offline protocol packets, metadata, mod filtering, simulated Discord commands and Java region files. Run `node --experimental-strip-types --test --test-isolation=none web/gamePro.test.ts web/automationStudio.test.ts` for comparison logic, manifest boundaries and template checks.

For an opt-in end-to-end check on a test Docker host, install Chromium and Playwright and run `node scripts/test_game_pro.cjs zentauri:5.0.0` with that local image available. The script starts a temporary controller and an isolated fixture with a simulated Minecraft RCON command. Set `ZENTAURI_TEST_GAME_IDLE=1` for the one-minute empty-server schedule, or `ZENTAURI_TEST_GAME_IDLE=failure` for a rejected save, CPU adjustment and history check. Allow several scheduler passes. These checks do not start a real game, accept a game license, contact a bot, send notifications, or download modpacks.

