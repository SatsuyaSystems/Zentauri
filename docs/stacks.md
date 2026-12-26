# Stack files and reusable templates

Global administrators can manage saved stacks on **Stacks → Manage**. Compose files can control the Docker host. Review all services, image references, bind mounts, included files and repository changes before deploying. [Admission settings](policy.md) apply to the resolved Compose project.

## Deploy several files

1. Open **Deploy stack**, choose a new project ID and select **Compose editor**. Paste your base YAML or choose **Load YAML**.
2. Select **Add override** for each additional file. Paste or load its YAML. Use the up and down arrows to change the order. The base file is always first. Compose applies overrides from top to bottom using its own merge rules. Check lists such as published ports carefully, since additions may preserve earlier entries.
3. Expand **Environment file** and import a UTF-8 `.env` file or paste assignments. Use one `KEY=value` per line. Comments and blank lines are accepted. Duplicate keys, multiline values and reserved Docker, Compose or system settings are rejected. The maximum is 128 KiB. For example, `APP_PORT=8123` supplies `${APP_PORT}` to Compose interpolation. To expose a value inside the container, reference it in the service's environment or an environment file.
4. Review the project ID, port mappings and storage, then deploy. The editor accepts up to seven overrides and 1 MiB of YAML in total. Revision storage uses `compose.yaml`, `override-1.yaml` and so on. Only the supplied files are uploaded. Build contexts and other host files must be provided separately.

**Keep credentials out of templates and environment files.** Private file permissions protect stored definitions. When a server encryption key is configured, newly saved editor files, local Git inputs, templates and catalog snapshots use authenticated encryption. Startup also [converts existing referenced editor revisions](stack-v1.md#upgrade-an-existing-installation). Git checkouts, orphaned files and older backups may remain readable on disk. Global administrators can read them in the editor. Backups and retained revisions can contain old values. Environment values are excluded from inventory summaries. A rollback restores the old files and variables. It does not roll back volume contents or mutable image tags.

For Git, enter the primary Compose path and each additional path relative to the repository root. Repository files come from the same commit. The editor also accepts local overrides and environment values unless Git-only mode is active. By default Compose resolves relative paths from the first file's directory. See [local overrides and stable paths](stack-v1.md#apply-local-overrides-after-a-checkout) before using checkout-relative mounts. Changing the ordered file list revokes an existing webhook. With [change approvals](changes.md), add a `files` array to the approval alongside `file`, for example `"file":"base.yaml","files":["deploy/production.yaml"]`. An omitted array approves only the primary file.

## Review before changing a project

The editor keeps an open draft in memory while Docker inventory refreshes. Switching environments, using Back or Forward, or leaving through the sidebar offers **Stay** or **Discard changes**. Drafts are lost on a full reload or sign-out. Zentauri does not store drafts in browser storage.

Use **Deploy stack**, **Save & deploy**, **Redeploy** or **Roll back** to open a review before the final confirmation. Check service names, replica counts, current and proposed mount destinations, and any services marked for removal. A file summary shows the range from the first to the last changed line. It omits file contents, comments, environment values and rendered service configuration. Names and container mount destinations remain visible. Never include secrets in names or paths.

Zentauri validates the resolved Compose model, the starting revision and live Docker IDs. A Git change, a new member, a changed source or a stale revision can invalidate the review. Protected containers block deployment. Reopen a stale editor after preserving your changes securely. The review estimates service effects. Docker operations from other tools can still race the final check. Compose may recreate a container even when its service name remains the same. Keep a separate backup of application data.

**Orphans are kept by default.** Removal requires a separate checkbox during a manual review when orphan services are detected. Automatic deployments and webhooks retain orphan services. Enabling orphan cleanup can also remove completed one-off jobs. Docker may keep a project network in use by retained containers.

After Compose finishes, the readiness screen checks each existing service replica and links to **Logs** and **Stats**. A healthy Docker check displays **Ready**. A health check still starting two minutes after container startup displays **Timed out** and can recover later. **No healthcheck** means Docker has no readiness signal. A failed health check does not automatically roll back an applied revision.

### API clients

For an existing project, read `currentRevision` from `deploy.details`. Send `deploy.preview` with the intended request fields, `expectedRevision` and `action` set to `save`, `sync`, `rollback` or `remove`. Present the summary to the operator. If the result has `conflict: true`, reload the current configuration before proceeding. Send the original fields, the same `expectedRevision` and returned `review` to the corresponding deployment operation. Only add `removeOrphans: true` after separate consent. Reviews become invalid after a server restart. Fresh projects can still be created directly with `createOnly: true`. The web UI also reviews fresh projects. Poll `deploy.readiness` with the project name to check the live result.

## Share a template

For a quick installation, use [Tools → App Store](stack-v1.md#install-an-app-in-one-click). For the full editor, open **Stacks → App Store** and search by name. The [built-in apps](stack-v1.md#launch-an-app-from-the-app-store) include Nginx, Redis, Ollama, Valkey, MongoDB, PostgreSQL, MariaDB, Grafana and Uptime Kuma. Their forms accept loopback ports, existing host directories and optional environment variables. Ollama can add an NVIDIA GPU override on supported hosts. Review the generated Compose definition and any driver mounts in **Configuration**. Check host access, variable substitutions, resource limits and image tags before confirming the deployment.

To create your own template, open a managed stack or prepare a draft. Choose **App Store → Saved templates → Save draft as template**, give the draft a lowercase template ID and optional description, then select **Save template**. Nothing deploys when a template is saved. The shared library holds up to 100 templates across all environments on this server. Editor templates store the base file and overrides. Git templates store a repository, reference and ordered paths without credentials, local inputs or polling settings. Environment files are excluded, but inline YAML values are retained. Placeholder variables can remain unresolved until deployment.

Choose **Use template** to load a saved definition into a draft. The form suggests up to 64 variable names from Compose expressions such as `${APP_PORT}`. It can find comments and miss other substitutions. Check the actual files and add more variables under **Environment file**. The template index omits file contents. Trusted global administrators can read the original YAML after selecting a template. This replaces the draft's files and clears its environment. To revise a template, edit the draft and select **Update** next to its name in the library. Concurrent changes require reloading the library. Updating or deleting a template leaves existing deployments unchanged.

For local JSON files and external sources, follow [Import an external catalog](stack-v1.md#import-an-external-catalog).

## Duplicate or rename a stack

- **Manage → Settings → Duplicate stack** opens a new, editable draft. Give it a new project ID. The copy starts without an uploaded environment, Git polling, webhooks, deployment history or copied volume contents. Git deployments fetch the branch tip. A stale source revision or an occupied target is rejected. Fixed container names, published host ports, bind mounts, shared or custom volumes and external networks must be removed from the duplicate. Existing volumes under the target project name also block duplication. Check any external database or service references embedded in the YAML.
- **Manage → Settings → Rename stack** changes its display name. The Docker project ID stays visible and stable. No containers are restarted or recreated. Existing volume names, service labels, automation and approvals keep their original identifiers. Clear the display name to show only the ID. Changing a Docker project ID requires a planned migration of services and data.
- External Docker projects remain available through live inventory. One-click enrollment needs no Compose file. Importing an existing definition is a separate, verified operation. Detach an unchanged import to discard the saved copy without affecting its Docker resources.

## Verify the installation

With a native binary, Git, OpenSSL, Docker Compose and a cached `node:24-bookworm-slim` image, run `python3 -B scripts/test_stacks.py target/debug/zentauri` on a test host. It uses a temporary administrator, a loopback Git server and uniquely labeled Docker resources. It checks persistence, multiple files, interpolation, stale edits, late and protected members, orphan preservation, readiness, rollback, private data handling, display names and independent duplicate volumes, then removes the test resources.

## Follow a deployment while using other pages

After confirming a deployment, open another Zentauri page in the same tab. A progress banner shows the project, elapsed time and latest reported action. The steps depend on the operation. For example, a deployment may check the Compose inputs, fetch Git sources, download images, start containers and save a revision. A move checks the replacement before retiring the original. Fast steps can finish between two progress updates.

Select **Tasks** to inspect activity in **Operations → Task Manager**. Hiding the banner leaves the job running. When the deployment finishes, inspect the destination stack and service logs. A completed Compose command can leave an application still initializing. If the operation fails, check the project status and audit log before retrying.

Live progress is scoped to the current account, Docker context and browser tab. Changing pages keeps the task visible. Reloading the browser clears this tab's task history. A deployment already submitted to the server can continue after a disconnect. An unsaved draft or a review awaiting approval still requires your decision.

For service migration, see [Move a container to a stack](external.md#move-a-container-to-a-stack).
