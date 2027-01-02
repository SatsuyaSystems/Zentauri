# Zentauri roadmap · 5.0.1 to 6.0.0

One local 6.0.0 build combines the milestones below. The milestones identify groups of changes. For test methods, fixtures and remaining manual checks, see [release verification](docs/verification.md#600) and [coverage](docs/testing.md#600-local-integration).

| Milestone | User-facing changes | Boundary |
| --- | --- | --- |
| 5.0.1 · [Workspace](docs/workspace-6.md) | Fix the night profile wake signal. Add column order, range selection, editable shortcuts, a simple sidebar, stronger contrast and live Docker refresh. | Desktop table headers can move. Mobile cards keep a compact layout. Some strings still fall back to English. |
| 5.1 · [Storage cleaner](docs/cleaner.md) | Inspect a folder treemap, protect image IDs and retain numeric versions by repository. | Removal is opt-in. Time since last use is based on observations. |
| 5.2 · [Start on demand](docs/runtime6.md#start-a-web-application-when-someone-visits) | Wake an HTTP service or Minecraft Java server and start prerequisites. Set hours, a waiting message and an idle timeout. | Fixed host ports, no arbitrary protocol detection. |
| 5.3 · [Visual Compose](docs/visual-compose.md) | Build a diagram and Compose file together. Connect services, publish ports, bind folders, check dependencies and undo a change. | Complex YAML remains editable in text mode. |
| 5.4 · [Game lab](docs/runtime6.md) | Inspect players and inventory, recover individual files, generate server icons and prepare SteamCMD installation stacks. | Java-specific features depend on world format and RCON. SteamCMD launch configuration remains game-specific. |
| 5.5 · [Database Center](docs/data6.md) | Inspect five database families, run supported queries, manage access and restore selected tables or collections into a new database. | Native tools must be available. Redis uses key operations. |
| 5.6 · [Monitoring Pro](docs/infra6.md) | Inspect a service timeline, historical anomalies, logs, processes and network activity. | Retention starts with recorded samples and follows container identity. |
| 5.7 · [Update lab](docs/infra6.md#rehearse-a-compose-project) | Rehearse a project on an isolated network, review versions, delay automatic updates and switch a proxy route. | Up to four compatible services. Routing rollback does not undo data writes. |
| 5.8 · [Homelab](docs/infra6.md#connect-a-linux-host) | Review optional host telemetry, scheduled profiles, named share and wake requests and power rules. | Host helper and hardware setup are opt-in. |
| 5.9 · [Migration Center](docs/data6.md#move-one-application) | Compare points, extract files, protect changes, export encrypted app packages across installations and restore a controller offline. | Imported data is staged for review. Workloads are recovered separately. |
| 6.0 · [Local assistant and extensions](docs/assistant.md) | Ask a local model for explanations and validated drafts. Convert Docker commands offline. Import and revoke permission-limited dashboard cards. | Model installation is optional. Extensions are declarative and cannot execute third-party code. |

## Previous roadmap · 4.0.1 to 5.0

[Zentauri 5.0.0](docs/verification.md#500) combines the following milestones for a single Linux Docker host. See [test coverage](docs/testing.md) for what ran on Docker, what used fixtures and what still needs hardware or remote-service testing.

Checked items have an implementation. An open item marked **Partial** has a narrower scope. The version numbers group changes in one build.

## Top five priorities

1. [Application Center](#41-application-center) — manage an entire application from one page.
2. [Game server player portal](#43-game-server-pro) — let friends wake a server without Docker access.
3. [Automation Studio](#46-automation-studio) — build and test workflows visually.
4. [Automatic recovery](#44-automatic-recovery) — identify missing backups and rehearse a full restore.
5. [Host profiles](#48-host-manager) — switch between gaming, normal use and maintenance.

## Development approach

- Start with the 4.0.1 fixes. Work through the milestones in version order.
- Keep the English interface, dark theme and purple accents consistent. Use full pages for complex tasks and short confirmations for consequential actions.
- Keep existing Docker and Compose workloads usable. Make adoption explicit and preserve external ownership until the operator chooses otherwise.
- Default new persistent data to host folders under `/srv/zentauri`. Keep custom storage selectable.
- Exercise changes with isolated Docker fixtures. Update the English guides and record both tested paths and limitations before marking an item complete.

## 4.0.1 Everyday usability

- [x] Offer a common Undo action for reversible changes. Explain what will be restored and reject stale reversals.
- [ ] **Partial** · Save unfinished edits as drafts and offer recovery after navigation or reload. Exclude credentials and other sensitive values. Container drafts retain numeric limits and restart policy. Network and volume forms retain names, selections and supported address fields. Other editors use their existing draft or leave protection.
- [x] Add recently used resources to the sidebar, scoped to the current account and environment.
- [x] Explain common errors and suggest a concrete next step.
- [x] Review spacing, icon alignment, tables, dropdowns and context menus on desktop and mobile.

## 4.1 Application Center

Use Nextcloud with a database as the reference application.

- [x] Give each application a dedicated page with a launch link, endpoints and domains.
- [x] Show related containers, database, networks, dependencies, storage usage and folders together.
- [x] Link authorized users to credential management, backups, restore options and updates.
- [x] Combine service logs with source labels and filters.
- [x] Detect externally created applications, explain the proposed grouping and offer adoption without restarting services.
- [ ] **Partial** · Preview a complete uninstall. Distinguish application-owned resources from shared databases, mounts and independent backups. Impact review is available for all groups. Verified removal with data deletion is limited to eligible App Store projects. Shared data and external owners need separate review.

## 4.2 Smart Storage

- [x] Record a drive or share identity and verify it before Zentauri starts, updates or restores a workload. Block the operation if the expected storage is missing or different.
- [x] Support mounted SMB and NFS shares as storage locations.
- [x] Forecast remaining capacity per application and highlight large files and unusual growth.
- [x] Find duplicate files and flag potentially orphaned app directories for review.
- [x] Move an application and its data to another drive. Check the copy and application health before offering to retire the source.

## 4.3 Game Server Pro

- [x] Create a player portal with server status, startup progress, join address and player counts. Keep Docker controls, logs and RCON inaccessible to portal users.
- [x] Allow scoped, expiring links to wake a specific server. Support revocation and prevent repeated starts.
- [x] Extend automatic shutdown when empty to additional games. Treat unknown player counts as unknown.
- [x] Compare Minecraft client and server mods, loader versions and required dependencies.
- [x] Export a client modpack manifest with permitted download links and checksums. Exclude server-only mods, private configuration and keys.
- [x] Add an interactive Minecraft world map, playtime statistics and player history.
- [x] Support whitelist requests with administrator approval.
- [x] Offer resource profiles based on player count.
- [x] Announce planned maintenance with an in-game countdown.
- [x] Support multiple world profiles and switching worlds after a verified save.
- [x] Add an optional Discord bot for status and explicitly authorized actions.

## 4.4 Automatic recovery

- [x] Detect restart loops and offer an opt-in circuit breaker with a retry limit and manual resume.
- [x] Track the last known working configuration for each application.
- [x] Allow preapproved repair actions for specific failure conditions and record the results.
- [x] Schedule isolated restore drills and retain the evidence of successful checks.
- [x] Show backup coverage per application, including omitted data, missing backups, stale copies and the last verified restore.
- [x] Restore an application as a unit, including its database, networks, configuration and persistent files. Explain which writes a container rollback cannot reverse.

## 4.5 Network Center

- [x] Visualize observed connections separately from configured Docker network membership.
- [x] Summarize potential reachability through loopback, LAN and other interfaces. Mark unverified reachability clearly.
- [x] Reserve ports for planned deployments and suggest free alternatives when a conflict occurs.
- [x] Configure reverse proxy routes during deployment.
- [x] Manage certificates for custom domains and alert before expiry.
- [x] Test connectivity from the selected container's network perspective.
- [x] Provide a graphical editor for local DNS entries without changing the router automatically.

## 4.6 Automation Studio

- [x] Provide a drag-and-drop workflow editor with schedules, event triggers and nested AND/OR conditions.
- [x] Simulate a workflow without running actions. Show affected resources and skipped branches.
- [x] Show per-step execution history, retries, timeouts and failure handling.
- [x] Save, import and export reusable templates without embedded secrets.

**Reference workflow** — After Minecraft has been empty for 30 minutes, create and verify a world backup. Check that the server is still empty before stopping it. Send a Discord notification with the outcome. A failed backup or an unknown player count must leave the server running.

## 4.7 Security Center

- [x] Explain risk findings per container and stack, including privileged mode, sensitive mounts and excessive permissions.
- [x] Show which services use each secret without exposing its value.
- [ ] **Partial** · Rotate a secret and update dependent services in a controlled sequence with health checks. Health-checked rotation covers eligible standalone services. Compose sources, shared database accounts and external providers require owner-side updates.
- [x] Add temporary administrator rights with automatic expiry.
- [x] Offer TOTP two-factor authentication and single-use recovery codes.
- [x] Show sign-in history and notify users about new devices.
- [x] Preview effective permissions from a selected user's perspective, including team and resource grants.

## 4.8 Host Manager

- [x] Add an optional host helper with narrowly scoped permissions for supported hardware readings.
- [x] Show CPU and GPU temperatures, RAM, swap, disk usage and drive SMART status where available.
- [ ] **Partial** · Report per-container GPU activity and energy consumption where measurable. Distinguish missing measurements from zero usage. Per-container GPU memory and process presence are available with supported drivers. Host power and energy counters remain device-wide. Per-container energy cannot be inferred reliably.
- [ ] **Partial** · Validate Docker daemon configuration changes and show restart impact before applying them. The host helper runs the installed daemon's validator. Production config replacement and daemon restarts remain manual.
- [x] Set optional resource budgets for application groups.
- [x] Add operating profiles with a change preview and a way to restore previous settings.

| Profile | Intended behavior |
| --- | --- |
| Gaming | Pause selected background services and free resources. |
| Normal | Restore the usual operating configuration. |
| Night | Run scheduled backups, maintenance and approved updates. |
| Power Saving | Stop eligible idle services. |
| Maintenance | Suspend automatic deployments and restarts managed by Zentauri. |

## 4.9 App Store Marketplace

- [x] Verify signed, versioned community catalogs and show publisher details.
- [x] Build custom app templates in a visual editor.
- [x] Add screenshots, detailed descriptions and guided setup for complex applications.
- [ ] **Partial** · Offer bundles with a combined preview of dependencies, ports, credentials and storage. Media Center uses Seerr for the Jellyseerr role. Hardware, image-specific permissions and initial account setup still require review.

| Bundle | Applications in the original plan |
| --- | --- |
| Media Center | Jellyfin, Sonarr, Radarr, Jellyseerr |
| Development | Gitea, PostgreSQL, Redis |
| Monitoring | Grafana, Prometheus, Uptime Kuma |
| Personal Cloud | Nextcloud, MariaDB, Redis |
| Smart Home | Home Assistant, Mosquitto, Zigbee2MQTT |
| AI Workspace | Ollama, Open WebUI, Qdrant |

## 5.0 Zentauri Home

Build on the [existing Home layout](docs/workspace-4.md) with an application-only access model.

- [x] Give family members and friends a separate portal showing only explicitly shared applications.
- [x] Enforce app-only permissions on the server. Verify that direct Docker API requests, logs and terminal access are denied.
- [x] Synchronize personal dashboard preferences across devices.
- [x] Add a drag-and-drop widget grid and opt-in live data from supported apps.
- [x] Extend background and accent settings with reusable themes.
- [x] Add mobile bottom navigation.
- [x] Offer internal or explicitly public status pages with a curated service list and no administrative details.
- [x] Support desktop notifications and optional Web Push.

## Architecture evaluation · Embedded SQLite

See the [SQLite evaluation and recovery guide](docs/state-lab.md). Zentauri uses embedded SQLite for historical data and host controls. Evaluate moving structured controller state such as settings, backup metadata, automations, permissions and events into a central SQLite database in stages. Keep the installation self-contained without a separate database container.

Proposed layout for evaluation only. Existing installations retain their current paths.

```text
/srv/zentauri/
├── database/
│   └── zentauri.db
├── apps/
├── games/
├── stacks/
├── backups/
├── certificates/
├── secrets/
├── themes/
└── config/
```

- [x] Measure current read and write costs and identify state that benefits from transactions.
- [x] Define schema versions and a rehearsal-only migration with a verified pre-migration backup.
- [x] Preserve custom paths, application data, encrypted values and the separate installation key.
- [x] Test interrupted migrations, repeated startup, data consistency, restore and rollback on a copy of an existing installation.
- [x] Document the recovery procedure before enabling a migration by default.
