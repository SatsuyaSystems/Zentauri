# App Store, external stacks and automatic deployments

Use this guide on a local Docker Engine with Docker Compose. Start in **Stacks**. Opening a stack, comparing a file or choosing a template leaves the running project unchanged. Confirming a deployment can recreate containers and change which files and ports they use.

## Choose a workflow

| Goal | Start here | Effect on Docker |
| --- | --- | --- |
| See a project launched from a terminal | Stacks → External | Reads existing Compose labels |
| Keep a shortcut to an externally managed project | Add to Zentauri or Track only | Saves an assignment without changing Docker |
| Investigate one broken service | Open stack → Live logs | Reads selected container logs |
| Bring existing YAML under revision control in Zentauri | Import Compose file → Compare with Docker | Stores a verified copy only after you confirm |
| Install a preset immediately | Tools → App Store → Install | Creates a new local stack with dedicated storage where needed |
| Try a known app | Stacks → App Store → Built-in apps | Opens a draft to inspect before deployment |
| Reuse a local definition | App Store → Saved templates | Copies YAML or a repository reference into the editor |
| Track changes from Git | Deploy stack → Git repository | Fetches the selected branch or tag when deployed |
| Deploy a changed image on a schedule | Managed editor stack → Configuration → Automatic image updates | Reapplies the project when an eligible tag changes |

A global administrator manages complete definitions. Restricted users only see the actions allowed by their environment role and resource grants. See [existing workloads](external.md) for identity and replacement rules and [stack files](stacks.md) for file limits, orphan handling and review.

## Compare an existing project

1. Open a discovered Compose stack. Confirm the Docker context, project ID, service names and container IDs. A displayed name can differ from the project ID.
2. Select **Import Compose file**. Supply the trusted base file, overrides in their original order and interpolation values from the original deployment. The service never opens a host path merely because a Docker label contains it.
3. If you have lost the source, **Generate draft from Docker** can provide a starting point for up to 32 containers. Inspect all generated settings. Restore any redacted values from your own records. An exported container description cannot reconstruct the original source, comments, profiles or substitutions.
4. Choose **Compare with Docker**. Review the current containers, image reference and replica count for each service. A missing service, a different image, a different replica count or a configuration hash mismatch blocks the import. **Unknown** marks missing evidence such as an absent Compose label. Unknown evidence also blocks the import.
5. Correct the inputs and compare again. Different Compose versions, expanded variables, project paths, disabled profiles and manual scaling can change the result. If you cannot establish a match, choose **Track only** and keep the original deployment process.
6. When the check succeeds, type the project ID and select **Verify & import**. The server verifies the live members again before saving a private copy. First deployment requires another verification. Until then **Detach file** removes only the saved copy.

A match describes the image references and configuration recorded by Compose at creation. It cannot verify current image bytes behind a mutable tag, the contents of a bind mount, changes made inside a running container or application data. Editing your original host file after import does not update the copy.

## Follow several services

Choose **Live logs** on the stack overview. Up to eight containers open directly. For a larger project, the **Choose log sources** screen lists each container with its service, short Docker ID and state.

- Search by service, container name or ID. Select one or more matching containers. Changing the search preserves previous checks.
- **Select matching** replaces the selection with the visible matches when there are at most eight. **Clear** resets the selection.
- **Open logs** combines the chosen IDs. The viewer reads up to 300 recent lines per source and refreshes about every three seconds. Pause while inspecting a message or filter the output.
- A replacement with the same name has a different Docker ID. Reopen the stack and select the new member. A stopped service may still have readable history depending on its log driver.

## Install an app in one click

Open **Tools → App Store** on a connected host as a global administrator. **Install** starts a deployment immediately. Zentauri suggests a project name and loopback port and creates a new stack. Recipes with persistent storage receive dedicated directories by default. It checks the resolved Compose plan against the preset before applying it. Docker can download missing images. The first startup may take several minutes.

Choose **Customize** to change the stack name, tag, port, bind address, restart policy, storage and environment. **Find port** checks Docker mappings and, on supported local installations, host TCP listeners. A suggested port remains unreserved. The default `127.0.0.1` binding is local to the Docker host. Publishing on all IPv4 interfaces may expose the service to other networks. Review the firewall and authentication first.

- **Storage** defaults to dedicated folders under `/srv/zentauri/apps/<stack>/` for persistent recipes. MongoDB gets `data` and `config`, for example. Stateless recipes skip storage creation. Deleting a stack leaves the files intact. Choose a new stack name if the directory already exists. With **Custom host directory**, prepare every subdirectory listed under **Customize** with the correct permissions before deploying. **Docker volume** is an explicit alternative.
- **Limits** are independent. An empty field leaves that resource unlimited. Hosts enforcing `ZENTAURI_REQUIRE_LIMITS=1` require both values.
- **Stack editor** opens the generated definition, including your changes. Review the project name, each host mount and the attached environment file before deployment. Additional variables use one `KEY=value` per line. The generated password stays in the environment file. A custom tag, custom path, extra variables, shared database or all-interface publication requires editor review. Leaving or reloading discards an unsaved draft.

See [App Store basics](app-store-2.md) and the [expanded catalog](app-catalog.md) for all 59 recipes. The following examples cover common first connections.

| App | First connection |
| --- | --- |
| MongoDB | Use the displayed host and port, user `root` and authentication database `admin`. |
| PostgreSQL | Open database `postgres` as user `postgres`. Create a separate role for your application. |
| Nginx | Open the local HTTP address to see the default site. Nginx serves the data directory read-only. |
| MariaDB | Use the generated `root` password for initial setup. Create a database and a dedicated user before connecting an application. |
| Redis and Valkey | Authenticate as `default`. The presets enable append-only persistence. |
| Grafana | Sign in as `admin` and configure a data source. |
| Uptime Kuma | Open the setup page and create the administrator account before sharing access. |
| Ollama | The preset runs on CPU and starts with an empty model library. Add models separately. |

Choose **Reveal password** or **Copy password** on the result screen. Store generated credentials in your password manager. Global administrators can also read the saved stack environment. Changing a variable on an initialized database may leave the current password unchanged. Rotate it in the application and update dependent services.

Open **Manage stack** to inspect startup and logs. A completed deployment can still be initializing. If the stack was saved and startup failed, fix the cause and retry that stack. Starting a new installation creates a separate project. Use [volume backups](storage.md#backups) and the database's native tools to protect application data before removal or upgrades.

**Installed apps** lists recognized projects. Review **Version history** for saved image tags, then use **Release notes** to compare upstream changes before upgrading. Choose **Save as template** to keep the recognized recipe settings without credentials, data or custom paths. For compatible web apps, **Set up proxy** proposes an authenticated HTTPS route. Review and approve it before allowing access from the trusted network.

## Launch an app from the App Store

Choose **Stacks → App Store → Built-in apps**. Search by app name, category or image. The built-in library includes WordPress, Nextcloud, Immich, Gitea, Grafana and other apps. For a shared database connection use **Tools → App Store → Customize → Database**. See the [database setup guide](app-catalog.md#use-an-existing-database) for existing MySQL, MariaDB and PostgreSQL services.

1. Choose an app and enter a unique project ID. Check the loopback host port against Docker and other programs on the host. A mapping to `127.0.0.1` is intended for clients on this computer.
2. Review CPU, memory, storage and optional environment variables. When available, a dedicated host directory provides persistence by default. A custom bind path must already exist on the Docker host with the required permissions. Nginx can serve an existing read-only document directory.
3. For MongoDB, PostgreSQL, MariaDB or Grafana enter a new password. The generated Compose file uses a variable reference. The supplied value goes into the environment input. Database initialization settings often apply only to empty storage. Changing a variable alone may leave an existing database password unchanged.
4. For Ollama review any optional NVIDIA GPU override, memory use and driver access. The model data lives separately from the image. Verify GPU availability on the host before deploying.
5. Choose **Review in editor**. Inspect the base file, overrides and environment. Review the actual plan, including published ports, data paths, requested device access and permissions. Confirm only after checking how you will restore application data.
6. Open the stack and inspect readiness and logs. Complete initial account creation where the selected app requires it. Confirm the application responds on the selected port.

Selecting another template can replace draft files and variables. Keep a separate copy of unsaved work before switching.

## Save and share a definition

Open **Configuration** and enter a Compose definition or a Git source. Under **App Store → Saved templates**, choose **Save draft as template**. Provide a lowercase ID and optional description. The shared library holds up to 100 templates for deployment administrators on this server.

| Source | Saved | Re-enter when using the template |
| --- | --- | --- |
| Editor | Base YAML and ordered overrides, including inline values | Separate environment file and deployment settings |
| Git | Repository URL, branch or tag, primary file and additional repository paths | Credentials, local overrides, environment, stable paths and automation |

Keep secrets out of the stored YAML and repository URL. A Git template follows the configured reference, which can move after the template is saved. Updating or deleting a template leaves existing deployments unchanged. A conflicting edit requires reloading the library before updating it.

## Import an external catalog

Use **App Store → External catalog → Manage external source**. Import a local JSON file or a trusted public HTTPS URL. The server stores one shared snapshot with 1–300 entries, up to 1 MiB. URL imports require public IPv4 DNS and HTTPS on port 443. Redirects, credentials and query strings are rejected. For internal sources, use a local file.

A minimal local example uses a loopback port and an explicit image tag.

```json
{
  "templates": [
    {
      "type": 1,
      "title": "Local web preview",
      "platform": "linux",
      "categories": ["Web"],
      "image": "nginx:stable-alpine",
      "ports": ["8182:80/tcp"],
      "restart_policy": "unless-stopped"
    }
  ]
}
```

Choose **Import JSON**, then **Configure** for the selected entry. Review its source and access requirements, acknowledge trust and choose **Review configuration**. Catalog import never deploys the entire list.

Linux image entries support a limited set of options such as published TCP or UDP ports, named data volumes, commands, environment names and restart policy. Converted ports bind to loopback. Enter variable values yourself. Unsupported options can make an entry unavailable, including host mounts, devices, privileged mode and Swarm templates. Direct YAML and HTTPS Git entries require careful review of the complete source. Treat a catalog as code that can control Docker.

**Refresh snapshot** requests the URL again. A new snapshot replaces the shared catalog. Removing it leaves saved templates and running projects intact. There is no automatic catalog refresh.

## Configure a Git deployment

Start with the exact HTTPS clone URL and a branch or tag. Do not put credentials in the URL. **Check connection** retrieves supported references. Select the primary Compose file relative to the repository root and any overrides from the same commit.

### Personal and shared credentials

Under **Settings → Git credentials**, choose **Add credential**. Enter a recognizable label, visibility, exact repository URL, username and read-only access token. Saved credentials require an installation encryption key. The server never returns the saved token in the credential list.

- **Personal** credentials are available for the owner's manual requests. Set the poll interval to zero and leave webhooks off.
- **Shared** credentials can be managed by a global administrator and used by deployment administrators and automation. Scope a token to the exact repository and the minimum necessary read permissions.
- Select the credential in the deployment editor. A saved credential must match the repository URL exactly, including case, path, port and any `.git` suffix. Leave the selector at its default to use the configured server credentials or anonymous access.
- To rotate a saved credential, update its username and token, test the connection and revoke the old token at the provider. Removing a credential invalidates future fetches that depend on its ID. It does not erase existing checkouts.

Git credentials authorize repository access. The separate registry selector under **Images** controls image pulls for deployments on the default context. A Git token cannot substitute for registry credentials. See [private Git repositories](git.md) for a file-based alternative and certificate setup.

### Apply local overrides after a checkout

Open **Repository overrides → Local overrides and .env**. Compose reads the primary repository file, additional repository files and local overrides in that order. The combined limit is seven additional files. Local overrides must be nonempty and fit within 1 MiB combined. A supplied environment file is limited to 128 KiB and replaces implicit environment-file loading. Verify every required value.

Local overrides and variables remain attached when you redeploy, poll or trigger the stack. They are stored under the revision's reserved `.zentauri-inputs` directory. A checkout that already contains this directory cannot receive local inputs. Keep secrets in a dedicated secret store whenever possible. Git-only deployments reject local inputs and stable project paths. External [change approvals](changes.md) require Git-only mode.

### Keep bind paths stable

An ordinary Git deployment uses a fresh checkout. For persistent files, prefer a named Docker volume. To resolve relative paths against a separate, stable project directory, select **Use a stable project directory**. This option is restricted to the local `default` Docker context.

For example, suppose the project ID is `demo` and the Compose file mounts `./static:/usr/share/nginx/html:ro`. Pre-create `/srv/zentauri-projects/demo/static` on the Docker host with the intended contents. An administrator can extend the Compose service with a separate override file.

```yaml
services:
  zentauri:
    environment:
      ZENTAURI_GIT_BIND_ROOT: /srv/zentauri-projects
    volumes:
      - type: bind
        source: /srv/zentauri-projects
        target: /srv/zentauri-projects
        read_only: true
        bind:
          create_host_path: false
```

Mount only a trusted project tree. Keep credentials, Docker sockets, backups and Zentauri state outside it. Both the service and Docker daemon must see the same absolute path. Bind sources must exist strictly below the project's directory. Symlinked paths and paths outside it fail validation.

The project directory affects Compose path resolution, including relative build contexts. Zentauri does not copy repository files into that tree. Implicit environment-file loading is disabled. A read-only mapping for the Zentauri service does not make a workload mount read-only. Add `:ro` in the workload's own Compose file where appropriate.

## Control updates and image pulls

Save the settings by reviewing and applying the stack. Automatic changes are optional. A review of a manual deployment does not approve each future image or commit. Restrict changes to trusted sources and back up application data before enabling automation.

| Image pull policy | What happens when Compose runs |
| --- | --- |
| Default | Save and rollback follow Compose. Redeployment, webhooks and automatic deployment request a pull. |
| Always pull | Compose requests images at every deployment, including a manual save. |
| Use Compose policy | Zentauri leaves the command-line pull override unset. Check each service in your YAML. |
| Never pull | Compose uses local images. A missing image can make deployment fail. |

### Git polling

Set the poll interval to 1–10080 minutes. Zero disables Git polling. Ordinarily a changed remote commit triggers deployment. **Reapply on every poll** also runs Compose for an unchanged commit. This can start stopped services or replace containers, especially when pulling a mutable image tag. Reapplying does not force Docker to recreate every container.

### Editor image polling

Enable **Poll tagged images and deploy updates automatically** on a managed editor project. Choose 1–10080 minutes and either **Default** or **Always pull**. The first suggested interval is 60 minutes.

The local default context supports up to 24 image-based services per project. At least one image must have a mutable tag. Digest-pinned images are skipped in tag checks. Builds and providers are unsupported. Polling verifies the saved model against current Docker service membership, replica counts, image references and Compose hashes. Stopped, unhealthy, protected or one-off members, a pending failed deployment or inconsistent evidence prevent automatic application.

A detected tag change triggers a pull and reapplication of the entire project. If the registry, local tags or Buildx cannot supply the required evidence, inspect the deployment message. **Pull and reapply on every poll** skips the preliminary digest comparison and can trigger a deployment every interval. It keeps the project checks in place. Rollback cannot recover a previous tag's bytes. Pin a known digest when exact image recovery matters.

### Limit automatic changes by time

Enter a UTC interval such as `22:00-03:00`. It includes 22:00 and excludes 03:00, crossing midnight. Leave it empty for unrestricted hours. The interval applies to polls and webhooks, including an editor webhook when the editor polling window is configured. Manual operations are subject to deployment policy and approvals. The background worker checks for due work periodically. A long deployment can delay the next check.

## Trigger a saved stack by webhook

After a successful deployment, open **Manage → Webhook**. Select the pull policy for the new URL, choose **Generate URL** and confirm. Store the displayed URL in a protected automation secret. Anyone with the full URL can trigger the approved operation. Keep it out of screenshots, shell history, access logs and source control.

Send an HTTP POST to the exact generated URL. The URL targets one saved stack. An editor hook reuses its saved files and variables. A Git hook fetches the saved reference. Request parameters cannot replace environment values, change images or override the configured pull policy. An imported definition must be deployed successfully before enabling a hook.

Generating a new URL invalidates the previous URL. **Disable webhook** revokes the active URL without changing the poll interval. Saving an editor definition, changing Git source settings or rolling back can invalidate an existing hook. Recheck the status and update the caller after such changes. A sign-in gateway can also intercept the request.

## Inspect readiness and recover

After deployment, inspect **Service readiness** on the stack. **Applied** records completion of the Compose operation. The progress strip then shows observed state changes for the current revision while this page is open. It retains up to eight changes. It refreshes roughly every five seconds during startup and every thirty seconds otherwise.

| Signal | What to check |
| --- | --- |
| Starting | Inspect startup logs and dependencies. |
| Ready | Docker reports healthy. Check the user-facing endpoint separately. |
| No healthcheck | Docker has no readiness signal. Add a suitable application check if needed. |
| Unhealthy | Open the failing replica's logs and inspection details. |
| Timed out | A healthcheck has remained in startup for at least two minutes after container startup. Refresh after investigating. |
| Apply failed | Inspect the failed revision and actual Docker members before retrying. Compose may have changed some resources. |

Use **Preview rollback** to compare the last applied revision, or review an older retained revision in the stack history. Check ports, storage and orphan handling before confirming. Rollback reuses the saved configuration, disables polling and revokes the webhook. Verify service readiness before re-enabling automation. A rollback does not restore databases, volume contents or previous image bytes behind mutable tags. Restore data separately using an application-consistent backup when required.

## Upgrade an existing installation

Before enabling an installation key, stop Zentauri and make a protected [offline backup](backup.md). Keep a recovery copy of the key separate from the archive and protect older backups, which can include plaintext. Never point an older build at converted files.

On startup Zentauri obtains the data-directory lock, checks the installation key, validates project records and processes known private inputs before serving requests. It covers the following files.

- Referenced editor base YAML, overrides and attached environment files in active, historical, imported and pending revisions.
- Saved templates and the stored external catalog snapshot.

Each eligible plaintext input is encrypted in its original directory. Zentauri synchronizes the staged file, reads it back and verifies authenticated decryption against the source bytes before replacing the original atomically. The replacement requires matching file ownership. A restart verifies already encrypted files and can resume the conversion after an interruption. File names, project IDs, assignment data and revision identifiers stay unchanged. Conversion does not execute Compose.

Git repository files, original files on the host, unreferenced directories, files in application volumes and previous backups remain untouched. Existing unreferenced revisions may still contain plaintext. Newly supplied local Git overrides and variables use the key when saved. Deployment metadata such as repository paths, project IDs and image references is still readable. Encryption of configuration files does not prevent an authorized administrator from viewing their contents through the editor.

If startup reports a damaged envelope, a missing key, unsafe links, owner mismatches or insufficient disk space, keep Zentauri stopped. Verify the original installation key and inspect the private directory permissions. Restore damaged files from the protected backup before starting again. Missing historical inputs are not regenerated. To downgrade, restore the complete matching pre-upgrade backup into a separate directory and verify it before switching services.

## Reproduce the checks

- `cargo test --locked deploy::` checks source validation, permissions, review freshness, webhook rotation, health and scheduled editor application with simulated Docker responses.
- `node scripts/test_stack_ui.cjs` uses Playwright Chromium with synthetic responses and a built bundle. It checks a 20-container stack, narrow layouts, catalog selection, import gates, Git configuration and webhook controls.
- `python3 -B scripts/test_stack_upgrade.py target/debug/zentauri` creates a temporary pre-vault installation, checks conversion, resumes an interrupted upgrade and tests damaged input, incorrect keys and unsafe links. It uses no Docker socket.
- `python3 -B scripts/test_stacks.py target/debug/zentauri` requires a test Docker host, Docker Compose, Git, OpenSSL and a cached `node:24-bookworm-slim` image. It uses disposable labeled resources and a private loopback Git fixture. Review the [stack verification procedure](stacks.md#verify-the-installation) first.
