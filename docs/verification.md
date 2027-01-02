# Release verification

## 6.0.0

The [milestone table](../ROADMAP.md) covers 5.0.1 through 6.0.0. Use the [test commands and results](testing.md#600-local-integration) to repeat the checks. Release verification uses a single Linux Docker Engine with disposable controller state. A local registry exercises downloads without publishing packages externally.

| Area | Verified locally | Further checks |
| --- | --- | --- |
| Controller | Build, default and custom installs, a 5.0.0 to 6.0.0 update, startup failure rollback, login and persistent settings. | Other operating systems, external distribution and many-host upgrades. |
| Workspace and cleaner | Table reordering, Shift selection, contrast, keyboard shortcuts, typed approvals, stale revisions, pinned IDs, version ranking and removal of a disposable image. | Multi-day retention, disk pressure and accessibility testing with assistive hardware. |
| Wake and games | HTTP and Java handshakes, dependent startup, synthetic RCON, recovery of one terrain region and one player file, preservation of unrelated files and SteamCMD draft creation. | Live game clients, mods, publisher downloads and simultaneous players. |
| Compose | Service edits, preserving variables and comments, collisions, cycle detection and editor handoff. | Provider-specific tags and complex Compose merge behavior. |
| Databases | Real local database containers, native export and recovery to separate destinations, scoped writes and input validation. | Large production data sets, custom authentication and nonstandard images. |
| Monitoring and updates | Local metrics, two-service rehearsal, candidate checks and automatic profile transitions. | Full retention window, real traffic switch with active clients and physical host actions. |
| Migration | Encrypted package transfer between test keys, mapping checks, selective restore and interactive offline installation. | A separate destination server, interrupted copies over slow links and disaster recovery timing. |
| Local assistant | Synthetic model endpoint, data minimization, validated templates and rejection of unsupported fields. | Response quality, performance and memory on real model hardware. |

Historical results below apply to the stated versions.

## 5.0.0

One local build combines the milestones below. The controller and matching agent tag build independently of publication. No registry account is needed for local tests with cached images.

| Area | Verification and scope |
| --- | --- |
| 4.0.1 · Everyday use | Check draft fields, inventory-scoped recent routes, undo state and error suggestions. Confirm layout on small and large screens. |
| 4.1 · [Application Center](applications.md) | Compose and standalone grouping, external discovery, enrollment without recreation, log navigation and app setup. |
| 4.2 · [Storage](resilience.md) | Changed drive identity blocks starts. Test safe copies, duplicate candidates, unrelated resources and retirement blocked after failed health. |
| 4.3 · [Player access](players.md) | Simulated Java game, scoped wake and revocation, player history, whitelist review, map, CPU control, protocol and mod fixtures. |
| 4.4 · [Recovery](resilience.md) | Create and restore a cold group of stack, container, volume and network. Check coverage, drill isolation and recovery rules. |
| 4.5 · [Network Center](network-center.md) | Container namespace, declared peer, invalid target, port conflict, private domain certificate and DNS. |
| 4.6 · [Automation Studio](automation-studio.md) | Simulate branches, then run idle-game checkpoints on Docker. A failed save must leave the service running. |
| 4.7 · [Security Center](security-5.md) | Recovery-code replay, TOTP, permissions, browser notification, temporary grants, stale secret review, successful rotation and failed startup recovery. |
| 4.8 · [Host Manager](host-manager.md) | Check profile transitions, stale confirmation, CPU limits, unlimited CPU restoration, pause and idle stop. Validate a daemon candidate without restarting Docker. |
| 4.9 · [Marketplace](marketplace.md) | Verify a sample signed file, reject tampering, check six Compose configurations and hand off a bundle to the stack editor. |
| 5.0 · [Home](home-5.md) | Dashboard sync across two sessions, guest access, revocation, curated status, rejected Docker, log and terminal access, responsive views. |

See [Test coverage](testing.md) for reproduction and untested environments. The [state rehearsal](state-lab.md) is optional. It introduces no automatic conversion of existing JSON data.

## 4.0.0

This development series is delivered as one 4.0.0 build. The rows below describe review areas, not separate published releases. See [integration results and limits](testing.md#400-local-integration) for the test environment.

| Area | Verification |
| --- | --- |
| 3.0.1 · Compatibility | Open existing unversioned data, reject a future format before setup, confirm the normal installer and upgrade path. |
| 3.1 · [Workspace](desktop.md) | Reorder navigation, customize a launcher entry, compare logs, preview and apply live limits to disposable containers. |
| 3.2 · [Diagnostics](workspace-4.md) | Compare loopback-only and offline containers. Check the support report before sharing. |
| 3.3 · [Files](files.md) | Save and restore a revision, reject a stale save and check the location picker. |
| 3.4 · [Game Center](game-center.md) | Review the additional presets, world transfer, player controls, checkpoints and temporary sharing. |
| 3.5 · [App Store Pro](store-pro.md) | Review catalog pins, grouped installs, credential rotation and host project import. |
| 3.6 · [Account protection](security-center.md) | Register and remove a passkey, sign in, revoke a session and check encrypted secret storage. |
| 3.7 · [Update Lab](update-lab.md) | Test a candidate offline, schedule a change and check recovery after an intentionally failed HTTP probe. |
| Recovery | Check encrypted copies and retention. Verify logical restores using isolated databases with disposable data. |
| Interface and documentation | Check small viewports, keyboard navigation, the English manual and selected German controls. |
| 4.0 · [Home](workspace-4.md) | Set a personal startup page, check the visible application links and return to the Docker workspace. |

## 3.0.0

See the [local integration checks and test limits](testing.md#300-local-integration) for the recorded coverage. The following feature milestones are included together in 3.0.0. Upgrade directly from 2.0.0.

| Milestone | What to check |
| --- | --- |
| 2.1 | [Workbench](workbench.md) imports Docker commands and shows host ports, dependencies and storage moves. Review configuration differences before replacing a container. |
| 2.2 | [Uptime and rules](workbench.md) adds service checks, scheduled actions, alerts, crash reports, storage estimates and combined logs. |
| 2.3 | [Game server catalog](game-hub.md) covers nine presets, Java mod and plugin metadata, player statistics, recurring commands and copying a world. |
| 2.4 | [Incremental archives](archive-center.md) adds encrypted snapshots, logical database exports, five destination types and restore testing. |
| 2.5 | [Application catalog](app-catalog.md) covers 59 recipes, external databases, custom catalogs, proxy setup and release notes. |
| 3.0 | [Personal workspace](desktop.md) covers dashboard widgets, favorites, app folders, custom icons, the launcher, container tabs, docked shell and optional German UI. |

Keep a verified offline controller backup and its separate installation key. Protect application folders and volume data separately. Check host port availability, existing stack ownership, the agent connection, LAN settings and the health endpoint after an upgrade. Review automation targets after recreating containers. The local build does not change the image served by a registry.

## 2.0.0

See [local integration checks](testing.md#200-local-integration) for upgrade paths, safe rollback, proxy and storage tests, app coverage and untested environments.

### Changes since 1.7.0

| Milestone | What to check |
| --- | --- |
| 1.7.1 | Check the selected [network adapter](https.md), waiting state and [controller version](updates.md) before upgrading. |
| 1.8 | [Storage explorer, network map and cleanup budgets](insights.md) help locate large writable layers and unused cache. |
| 1.9 | [Game server controls](game-servers-2.md) add player management, modpack settings, world transfers and restart protection. |
| 1.10 | [App Store](app-store-2.md) includes multi-service recipes, templates, port selection and installed app links. |
| 1.11 | [App proxy](sites.md) adds local names, optional DNS, TLS and access control. |
| 2.0 | [Diagnostics, comparison windows, Compose generation and safe updates](insights.md) accompany the [installable web app](pwa.md). |

These milestones describe the changes included in the 2.0.0 build. The intermediate feature milestones do not require individual installations.

## 1.7.0

See [release checks](testing.md#170-release-checks) for guided installation, GHCR distribution, controller upgrades and rollback tests.

## 1.6.0

See [agent pairing and transport verification](testing.md#160-release-results) for the single-controller checks and the limits of testing on an isolated local Docker bridge.

## 1.5.0

See [recovery point verification](testing.md#150-release-results) for individual and combined Docker rollback tests, managed stack revisions and offline controller activation.

## 1.4.2

See the [local release results](testing.md#142-release-results) for App Store installations, stack editor drafts, Activity, network creation and the live home directory migration.

## 1.4.1

See [home container checks](testing.md#141-home-container-checks) for lifecycle and certificate persistence coverage.

## 1.4.0

See the [home access results](testing.md#140-release-results) for the installed Wi-Fi gateway, isolated address changes, certificate and browser tests. The [reproduction steps](testing.md#home-network-access) explain which network data the Docker lab simulates.

## 1.3.0

The [release results](testing.md#130-release-results) describe the App Store, deployment progress, container transfers and recovery checks. The [platform matrix](testing.md#multiple-hosts-and-other-platforms) identifies features without live multi-host verification.

## 1.2.0

See the [1.2.0 release results](testing.md#120-release-results) for the game server, storage and recovery checks.

## 1.1.0

| Area | Local verification |
| --- | --- |
| Game servers | Chromium submitted all three Compose previews to the Docker host. It verified that both Minecraft editions require an explicit EULA choice. No Minecraft license was accepted and neither game server was started. |
| Factorio | A temporary loopback-only server reported hosting with a named volume and again with a custom host directory containing a space. The second test checked the actual saved world, private settings and player limit on disk. Both test installations were removed. |
| Storage | Automated checks cover the default path under `/srv/zentauri/games`, blocked sensitive paths, existing game directories, symlink rejection in the standard game directory and controller backup exclusions. Custom paths outside that directory must be verified by the operator on the host. |
| Logs | A private installation checked role denial, retention periods, confirmation, activity refresh and the persisted cleanup record. A live test container continued to stream after **Clear view** and showed older output again with **Show history**. |
| Registries | Chromium exercised the four public defaults, saved login state, search and prefilled actions using isolated test credentials. Public repository and tag availability depends on each provider. |
| Layout | Desktop and narrow-screen checks cover ten pages at 320, 390, 768, 1024, 1366 and 1920 pixels. Tests include data alignment, sidebar height, page overflow and keyboard interaction inside container details. |

Run `node scripts/test_layout.cjs target/debug/zentauri` with a protected running container for the layout checks. For game tests use `node scripts/test_game_servers.cjs target/debug/zentauri` on an isolated local Docker host. Set `ZENTAURI_TEST_FACTORIO=1` to include a temporary Factorio deployment. The other browser checks use `scripts/test_registry_ui.cjs`, `scripts/test_audit_cleanup.cjs` and `scripts/test_ui.cjs`. Install Playwright and its Chromium runtime first.

## 1.0.0

This release targets a single local Docker Engine and Compose. The table maps the 17 items from the local feature review to implementation and evidence. These checks cover Zentauri's behavior on this host. They do not certify another product's feature set, multi-server operation, authorization in an arbitrary deployment, or third-party support.

| Review | What changed | Evidence and limits |
| --- | --- | --- |
| 1 | Image status in the container and stack lists. Links narrow the Update Center. | Chromium showed a changed local tag with the current process left intact. Registry comparisons use repository digests. |
| 2 | Shared memory, reservations, hosts, sysctls, runtime and confirmation for privileged mode. | Disposable Docker workloads, duplicate and update tests. Privileged mode is never enabled on user workloads as a test. |
| 3 | GPU names, capabilities, CLI preview, GPU Center and direct device checks. | A CUDA memory write and read passed in a new container, a previously CPU-only container and a Compose override. Device removal was checked. |
| 4 | IPv4 and IPv6, address exclusions, labels and network driver options. | Dual-stack bridge inspected on the local engine. No physical NIC or network infrastructure reconfigured. |
| 5 | Temporary volumes, file operations and transfers. | Docker tmpfs volume, multi-part upload, offset and revision rejection, exact bytes, file edit, permissions, no-clobber copy, move, ZIP traversal rejection and isolated restore. Network shares were registered against reserved addresses only. |
| 6 | Directory and HTTPS build sources. | Browser checks for ignored entries, previews and sensitive paths. Docker used an explicit build context. Actual remote availability depends on the builder and source. |
| 7 | Editor stack webhooks and opt-in image updates. | Real stack lifecycle, fixed webhook inputs and rollback. Simulated polling checks stopped containers, changed membership and late drift. |
| 8 | Git inputs, force and pull options, UTC window and stable paths. | Temporary HTTPS Git source, ordered overrides, variable persistence, resync, rollback and opt-in host directory. |
| 9 | App Store, custom Git and editor templates and a reviewed catalog snapshot. | Browser catalog and template tests, import limits and encrypted saved sources. No unreviewed catalog was installed on the live service. |
| 10 | Backup Center, protected export, local retention and restore checks. | Isolated encrypted export, wrong passphrase rejection, local archive, independent restore, missing and wrong installation keys, loopback S3 fixture and offline backup tests. |
| 11 | Per-resource rights and delegated actions. | Actual Docker inventory isolation, denied writes, service limit override, network connect and disconnect, volume backup, stale grants and revocation. |
| 12 | Independent editing, Console and Attach access with read-only tools. | Role, token, maintenance, revocation and terminal checks. Attach input, detach, separate streams, resize and protected targets were exercised. |
| 13 | Personal and shared Git credentials, registry profiles and account selection. | Loopback registry, encrypted Git and registry account recovery, permission checks, no live cloud credentials. |
| 14 | Self-service passwords, session policy and native OpenID Connect. | Local HTTPS provider with PKCE and signed ID token, exact issuer and subject mapping, state replay rejection and session termination. No external identity provider involved. |
| 15 | Linux device inventory and optional read-only project files. | An isolated project root was listed and previewed. Symlinks were blocked. Hardware visibility depends on Docker and host mounts. |
| 16 | Personal Docker label filter and temporary reveal. | Exact label match, saved browser choice and Show hidden on a real disposable container. |
| 17 | Installation vault and private-file upgrade. | Isolated pre-vault installation, current, previous and pending editor revisions, templates, authenticated readback, resumed conversion, owner checks, wrong keys and tampering. Git source and user files remained unchanged. |

### Additional local checks

- The Rust suite passed 150 tests, followed by both opt-in Docker integration tests. The browser-side logic and documentation suite passed 40 tests.
- Inventory sorting uses actual start timestamps. The stack log chooser supported a simulated 20-container project with an eight-stream limit. External adoption distinguishes tracking from importing a verified definition. Deployment history and readiness are separate from mere acceptance of a Compose command.
- Chromium exercised Docker Doctor, port lookup, the dependency map, notifications, project files, filters and list layouts. Desktop and 320 px layouts were checked for overflow. A text file was uploaded, edited and read back through a disposable Docker volume.
- `scripts/test_autoupdate.py` used a private loopback registry and Docker Buildx. It checked the opt-in rule, stopped and unchanged skips, a real pull, a failed backup before mutation, a replacement ID, startup failure recovery and explicit rollback. Compose polling has separate tests.
- Image inspection, an offline scanner fixture, denied socket creation and cleanup were checked. No real Trivy executable or vulnerability database was installed for these tests. A fixture cannot establish the vulnerability status of an image.
- Run the commands in [Operations](operations.md#release-verification) only with the prerequisites described in each script. Browser tests use isolated sessions and disposable data. No production password, external mail delivery or GitHub workflow is needed.


### Release image and upgrade

The final local image passed the packaged Docker and external-workload suites with `ZENTAURI_LOCAL_VAULT=1`. The tests verified a real scheduled configuration backup after restart, retention of one snapshot, Docker ID history with the browser closed, existing service discovery, enrollment and undo, replica and one-off handling, checked imports, preservation of original IDs and volume data, and cleanup of the transient resources.

One earlier run missed a second aggregate metric during concurrent Docker activity. The inventory now drops disappeared IDs and retries an incomplete stats response once. The ID history test checks minute samples separately from the 24-hour chart, which intentionally aggregates three minutes per bucket. The final package passed both checks.

Chromium rendered all 53 bundled English guides at 1366 px and 320 px. HTTPS, origin checks, proxy header stripping and OpenID code exchange were tested with a temporary Compose project, private certificates and a local provider. The default local service retains loopback HTTP. External identity and email services were not used.

Before switching the controller, the previous release was stopped, a private cold backup was restored in a temporary filesystem, and the recovered configuration started on the new release without a Docker socket in maintenance mode. The service reported healthy after the upgrade, preserved initialization, and served the new web bundle. The local installation key was checked for private permissions. A separate checksum check passed. Automatic container replacements and local backup schedules were left off.

## 0.5.0

This release focuses on one local Docker host. The numbers below refer to the 32 items in the local Docker review. The table records the changes and the scope of the checks. The review does not certify feature parity with another product.

| Review | Changes | Checks and boundaries |
| --- | --- | --- |
| 01–03 | Files and Backups target the selected volume. A busy deployment preserves the editor. Navigation offers Stay or Discard. | Chromium opened the selected test volume and kept a real Compose draft through a simulated busy response, a sidebar change and browser Back. No secret-bearing drafts are stored in browser storage. |
| 04–07 | Health and lifecycle status appear separately. Bulk actions preserve selection and retry failures. Mobile image actions include Run, and Run can pin a local ID. | A failing health check stayed visible while the container ran. Cancel retained selection. The menu fit at 320, 390, 510 and 1366 pixels. A locally tagged test image ran without a pull. |
| 08–09 | Attach observes PID 1 and offers explicit, single-line input where safe. Console runs a separate command as a chosen user. | Checked TTY and non-TTY output, input guards, detach, process identity, permissions and session closure. The short timeout test used a test-only timeout. |
| 10–12 | Stats, process list, log controls, related resources and searchable Inspect. | Chromium checked six charts, log search, process metadata and redaction. An eligible administrator revealed a synthetic credential and hid it again. Stats history is collected while the panel is open. |
| 13–15 | State-aware actions, structured settings, live changes, replacement preview, GPU selection and Create image. | Docker fixtures covered CPU quota and resource changes, ports, devices, logging, DNS, health checks and saving an image. CUDA memory write/read passed on a compatible GPU with direct mappings, including an existing test container and Compose. Volume content is separate from commits. |
| 16–18 | Track external IDs, review replacements, import Compose files, review revisions, check readiness and roll back. | The packaged server discovered existing projects, tracked and released them, imported definitions and detached without changing the original IDs or volume content. Separate tests exercised stale reviews, new members, protection and rollback. |
| 19–20 | Update Center separates running images, local tags and registry checks. Stack sources collect Git and webhook controls. | Moving a test tag to another image triggered Recreate required while the original PID kept running. Manual and scheduled public tag checks ran separately. Git used a private loopback HTTPS fixture. |
| 21–23 | Linked resource details, network and mount controls, identity checks before removal. | Opened volume and network details from live inventory. The package rejected stale image, network and volume identifiers. Docker volumes have no immutable ID, so the guard uses Docker's available creation metadata. |
| 24–26 | Build files, archive transfers, cleanup rules, registry browsing, tag management and access rules. | Checked disposable builds, archive round trips and protections for stopped dependencies. Registry pagination used 613 simulated entries. Remote mutations used local fixtures. There was no global prune, unattended deletion, external registry write or full 8 GiB transfer. Conditional tag deletion depends on registry support. A rename can leave both tags if removal fails. |
| 27–30 | Local navigation, Host details, diagnostic event filters, effective access, Helpdesk and server policy explanations. | Checked the live Host and access panels, scoped permissions, team roles, restricted tokens and rejection of unauthorized requests. A viewer received only basic host metadata. |
| 31–32 | Searchable templates and separate recovery instructions for manager state and volume data. | Tested template parameters, archive validation, isolated extraction, scheduled volume backup across restart and restore into a fresh volume. No live data was restored. NFS and SMB checks registered settings only. |

### Local checks

- 126 Rust tests passed. Both optional Docker tests ran separately. TypeScript, Rust formatting, 29 web tests and the release build passed.
- The packaged instance used isolated state and a temporary loopback port. It retained accounts and revisions after restart, invalidated sessions, executed governance corrections and removed its temporary resources.
- The English manual contains 48 guides. The parser tests checked anchors, internal guide links and examples. Chromium opened all 48 bundled articles at both 320 and 1366 pixels. The Attach article also passed at 390, 768 and 1024 pixels. Search, reload, section linking and browser Back were checked with a separate native test instance.
- To repeat the packaged manual check, run `node scripts/test_docs.cjs zentauri:0.5.0` with Playwright and Chromium installed. The temporary server does not receive the Docker socket or a persistent data directory. See the [operations guide](operations.md#release-verification) for more test commands.


## 0.4.1

- The packaged Docker tests passed with temporary containers and data. A separate integration test discovered and enrolled external workloads, verified service grouping and stack actions, and confirmed that importing and detaching a project preserved the original container IDs, states and volume data.
- 109 Rust tests passed. Two opt-in tests were skipped in the regular test run. Nine browser-model and routing tests, TypeScript, Prettier and the production web build passed.
- A headless Chromium test used sample responses for the container, stack, cleanup, network and volume screens. It exercised browser history and reload, a lifecycle confirmation and cancellation, cleanup selection and filtering, and the standalone and Compose GPU controls. Desktop and mobile views had no page-level horizontal overflow at the tested sizes. The cleanup test never submitted a deletion.
- The [GPU integration test](../scripts/test_gpu.py) exercised NVIDIA direct on a compatible GPU with a local glibc image. It verified a CUDA memory write and read after creation and after adding GPU access to an existing CPU-only container, checked removal, validated Compose export and repeated the CUDA test with the generated Compose override. Ordinary Docker GPU requests on this engine still require runtime or CDI configuration.

## 0.4.0

All checks on this page ran locally. The gateway and directory integration results carry over from 0.2.0. The external Kubernetes client tests and the 21-width layout sweep were recorded on 0.3.0. The rows below identify isolated fixtures and live Docker exercises separately. Follow the [operations guide](operations.md#release-verification) for each build and target environment.

| Check | Result and scope |
| --- | --- |
| Rust | 106 regular tests passed. Both opt-in Docker tests also passed. Rustfmt and Clippy with warnings denied passed. |
| Web | Five demo behavior tests, TypeScript, Prettier and the Vite production build passed. Browser checks covered the dashboard, navigation and first-run instructions. Container and stack lists fit at 21 widths from 360 to 1920 pixels. Icon centering and row alignment were checked on desktop. |
| Release packaging | The local Linux release executable and the Docker image both bundle the UI. The Compose service reported healthy on host loopback and could access Docker Engine 29.7.2. |
| Local admin browser | A temporary account on the Docker host opened the terminal, the existing-container editor, a generated Compose draft and the multi-file stack editor. Checks at a width of 360 pixels covered seven pages and the container settings tabs. |
| Standalone editor | Docker tests covered duplication, rename, configuration and mount preservation, changed local images, stopped containers, webhooks, explicit rollback, failed start, failed health check, partial batch recovery and guarded retirement of old containers. The host engine rejected GPU allocation. No positive GPU test is claimed. |
| Console and access | The browser terminal connected to a disposable Docker workload. A WebSocket test ran an interactive shell with PTY resize and rejected a foreign origin and a non-admin account. Restricted inventory, log access, token authentication and revocation passed. |
| Images and networks | A temporary registry exposed only on loopback received a test image. Tests verified build, tagging, push, repository and tag listing, export, import, cleanup preview, selected image deletion, a private bridge, attach, topology and disconnect. Other network drivers depend on the target host. |
| Update Center | Manual and scheduled comparisons checked a public Python tag via Docker Buildx. Tests also covered stale settings, restart and disabling the schedule. They left the local tag unchanged. |
| Storage | Tests covered path restrictions, binary transfers, file changes, scheduled backup across restart and restore into a new volume. NFS and SMB registration used test addresses. No remote share was mounted. |
| Configuration schedule | Manual and scheduled uploads used a local HTTPS receiver with test credentials. It checked the request fields, not the signature against a real cloud account. Restore, pause and refused redirects passed. |
| Notifications | Channel setup and removal passed. Five offline tests exercised the Discord, Telegram, email and registry clients with substitute transports. No external messages were sent. |
| Compose editor | Editor and Git file ordering, environment files, templates, duplication and collision protection, display names, restart and rollback passed with disposable projects. |
| Podman | Context registration used a temporary Docker CLI configuration and the Docker socket. No Podman engine was installed. |
| Live inventory | The authenticated HTTP router queried the local default context. The app returned inventory and host metadata without warnings. |
| Existing workloads | A standalone container and Compose projects created outside Zentauri were discovered, added and released without recreation. Assignments survived a server restart. Tests covered logs, inspection, name conflicts, replica and service actions, changed membership, mismatched Compose hashes, file import and detach. Original files and volume data were preserved. |
| Compose | A temporary project was started, stopped, restarted, edited, rolled back and removed on Docker, with registry filtering, required resource limits and Compose restrictions enabled. |
| Packaged application | A separate test instance had its own data volume and random local port. Tests created and removed an image, network, volume, workload and Compose project. They verified Docker-enforced CPU and memory limits, metrics, environment delivery, logs, inspect redaction, pause, resume, start, stop and restart. The tests checked the server and data volume protection labels. |
| Restart and authorization | Admin setup, authentication, team grants, denied operations, audit records and logout passed. A server restart retained accounts and both deployment revisions, invalidated the browser session and allowed a subsequent rollback. The test verified cleanup of all resources named for the temporary project. |
| Git | A temporary private HTTPS Git repository exercised credentials, webhook rotation, update, rollback, revocation and cleanup. The change-control run verified commit matching, approval withdrawal during validation, ticket history and rejection of missing grants. This test substituted a local recorder for Compose. Real Compose was exercised separately. |
| Backups | Eight Python backup tests passed using isolated data. The [server recovery drill](backup.md#native-recovery-drill) verified lock refusal, access records, effective team permissions, audit history, session invalidation, maintenance restrictions and return to normal service. |
| Runtime policies | Protected resources, group membership, stale review rejection, confirmed repair and scheduled CPU correction passed on a Docker test container. It remained stopped. The server recorded a second metric sample without an active browser. |
| HTTPS and OIDC | Loopback NGINX and OAuth2 Proxy exercised TLS, HSTS, origin filtering, cookies, PKCE, token exchange, signed claims, mapped team access and group revocation with a local test issuer. The [provider profiles](providers.md) passed offline Compose checks. No external tenant was used. |
| Directory and audit | An isolated OpenLDAP server over TLS verified binding, password rejection, provisioning, scheduled membership changes, user deletion, ambiguous results and session invalidation. The Active Directory disabled-account flag used synthetic responses. Local Unix syslog delivery was tested without an external collector. |
| Kubernetes | Real kubectl 1.37.4 and Helm 3.19.0 used a loopback test API for inventory, logs, security labels, scale, restart, dry runs, manifest application and chart install, upgrade and rollback. Additional tests used simulated clients. No live cluster, controller, RBAC or workload readiness was tested. |
| Talos and Omni | Isolated CLI fixtures exercised catalog review, rejection of destructive plans or changed inputs, one-use confirmation and policy enforcement. No live Omni or Talos infrastructure was used. |
| Swarm | Standalone engine detection succeeded. A CLI fixture exercised service creation, logs, image update, removal, stale reviews, and manager and ownership checks. Configs and secrets were not exercised on a live manager. No live Swarm cluster was initialized or changed. |
| Dependency checks | The production web dependency audit and RustSec scan of the final lockfile reported no advisories at test time. |

There is no claim of independent security certification. The tests do not establish readiness for an arbitrary public network, hostile tenants, a particular workload size or a specific recovery objective. Review the [operating requirements](operations.md) and perform a restore drill with the target infrastructure.
