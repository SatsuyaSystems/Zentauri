# Local Docker tools

The packaged service exposes the English web interface on [loopback](http://127.0.0.1:7878). Use **Connect Docker** to leave the demo and configure an administrator. The advanced tools below require that administrator on an unrestricted engine. Maintenance mode, Git-only deployment or admission policies can hide or disable controls. Restrict administrator access to people trusted to control the Docker host. See [operating requirements](operations.md) and [role limits](../README.md#access-and-identity).

## Containers

Open a container from the list to see its overview, resource usage and deployment details. **Logs**, **Stats**, **Inspect**, **Console** and **Attach** each have their own URL. Use the browser Back button to return to the previous view. For GPU access on new or existing standalone containers, see [NVIDIA direct](workloads.md#nvidia-direct-gpu-0).

For a running container, choose **Console**, select a shell installed in that image and click **Connect**. The terminal runs through Docker exec as the container's configured user. It uses a same-origin WebSocket with a browser session. Personal API tokens cannot open a terminal. Opening a session is logged. Terminal input and output are not recorded by Zentauri. Exiting the shell ends the session. Disconnects, sign-out, permission changes and idle timeouts close the connection. Processes that detach can continue running. Six simultaneous sessions, 15 minutes without input and one hour total per session are the limits.

Use **Edit or duplicate** to change a standalone container, change its name, create a webhook, or replace its image. Review **Recovery points** before deleting an old writable layer. [Container updates and rollback](workloads.md) explains what persists. GPU selection requires Docker to support the requested GPU. A working host driver alone does not establish that the engine is configured for GPU access.

**Attach** connects directly to the running primary process. Use **Console** for an independent shell. Input sent through Attach can change or interrupt the application. Access to each connection type is controlled separately.

Select up to eight container checkboxes and choose **Live logs**. For a larger stack, open **Live logs** and select up to eight sources by service or container. The viewer merges the latest 300 timestamped lines per container every three seconds. Pause to read, copy or filter the results. Application logs can include secrets. This sampled view can miss output from a busy container between refreshes.

**Export Compose** accepts up to 32 containers. **Generate Compose** is available for an eligible stack. Review placeholders, networking and storage before deploying any generated file. To work with the original project instead, see [existing resources](external.md) and [stack editing](stacks.md).

## Images, cleanup and registries

- [GPU Center, Image Explorer and advanced Docker tools](docker-v1.md) covers device testing, version comparisons, optional offline Trivy scanning, local folder uploads with `.dockerignore` and builds from public HTTPS repositories or archives.
- **Build image** accepts a typed or uploaded Dockerfile. Add specific files to the build context and set the relative path used in each COPY instruction. Zentauri packages those files and the displayed Dockerfile into a regular-file tar stream. The Dockerfile is limited to 1 MiB. Select up to 256 additional files and 1 GiB in total. Relative names must be unique and under 100 UTF-8 bytes. Builds can use network access. Review every command and referenced registry before submitting. Files from the user's project directory are never sent implicitly.
- **Tag** creates another tag on the selected engine. **Push** publishes the selected tag to its registry after the tag is typed for confirmation. Verify the destination and the registry account on this server.
- **Export** downloads a Docker save archive. **Import archive** accepts a trusted Docker save archive up to 8 GiB. Loading can replace existing tags. The server stages each transfer using disk space in the private data directory. Leave space for the archive and extracted layers. The optional NGINX configuration streams the authenticated archive route up to 8 GiB. Normal JSON routes retain a 2 MiB limit. Exports above 128 MiB require direct file saving, available in Chromium-based browsers on HTTPS or localhost. Allow enough space for the archive. Progress reports transferred bytes separately from Docker processing.
- **Cleanup** opens a searchable table of unused images, sorted by size. The header checkbox selects visible rows. Use **Review selected** to check selections across filters and the estimate of space that could be freed. It includes all tags on a candidate and excludes images referenced by stopped or running containers. Select up to 100 images and type REMOVE. Zentauri checks the selection again and uses Docker removal without force. A partial failure can leave some tags removed. Shared layers, build cache and Docker garbage collection affect actual space reclaimed. Volumes, containers and networks are left alone.
- **Registries → Browse registry** pages through a Registry v2 catalog or repository tag list using the last item as a cursor. Choose **Test access** to check connectivity or repository access. Use **Copy remote tag** to create a new tag for the same manifest in that repository. It requires global administration, registry push permission and support for manifest reads and writes. Existing tags are checked before writing. A concurrent change can still race on providers that ignore conditional writes. The browser never deletes by manifest digest. For Docker Hub, enter a repository such as `library/nginx`. Registry catalog support and authentication differ between providers. The browser supports Docker Hub and HTTPS endpoints with basic authentication or anonymous access. A registry on loopback is queried over HTTP without credentials. Loopback refers to the server's own network namespace. A containerized Zentauri service and the host have different loopback interfaces.
- See [Update Center](updates.md) to enable checks for selected tags. A scan changes no running container.

### Remote tag changes

In **Registries → Browse registry**, select a repository and choose **Rename** or **Remove** next to a tag. Global administrators must preview the change and type the complete original reference, including the registry. A single-use preview expires in two minutes and binds the repository, tag names, action, environment and verified manifest SHA-256. A moved tag requires a new preview.

Zentauri requires tag-level deletion advertised by `OPTIONS` in the `Allow` header, matching strong ETags and an enforced `If-Match` check on `HEAD`. It only sends `DELETE` to a tag URL, with `If-Match`. Registries that only support digest deletion are incompatible. The registry must honor conditional writes to protect against concurrent updates.

Renaming copies the manifest to an unused tag in the same repository with `If-None-Match: *`, verifies both names, then removes the original. This is not atomic. If deletion is denied or verification fails, refresh and check both names before retrying. Existing local images stay intact, but future pulls of the old name may fail.

Run `python3 -B scripts/test_registry_tags.py target/debug/zentauri` to exercise temporary loopback registry fixtures, including unsupported requests, shared digests, changed tags and insufficient permissions.

### Cleanup rules

Review **Images → Cleanup** before enabling a schedule. Choose dangling images, all unused images or build cache. Minimum image age is based on creation time. Enter excluded image name or ID prefixes on separate lines. The preview flags potential local builds using missing registry digests. Both manual and scheduled cleanup exclude images used by running or stopped containers, including rollback points, and images labeled `io.zentauri.protected=true`.

**Automatic cleanup is off by default.** Each environment can have one rule, checked every 1 to 168 hours with a minimum age of one day. Type `SCHEDULE` to activate it. The first run waits the full interval. Automatic image removal only considers images with a single reference and the explicit label `io.zentauri.cleanup=true`, up to 20 per run. It uses the immutable image ID. Search and manual selection do not change the schedule. The server verifies the Docker engine ID before processing and retains the latest result in `image-cleanup.json`. Disable the schedule before changing environments.

Build-cache cleanup uses Docker's dangling build-cache prune with an age filter and optional retained size. The dry preview shows engine-wide estimates before filters. Docker reports final cache reclamation when available. Image cleanup compares Docker's total reported image storage before and after the operation. Shared layers, concurrent jobs and asynchronous collection affect the difference.

### Verification

Run `python3 -B scripts/test_registry_browser.py` for offline registry pagination and manifest tests. The opt-in `python3 -B scripts/test_image_tools.py target/debug/zentauri` requires a local Docker daemon, the cached `node:24-bookworm-slim` image and Node.js 24. It uses temporary Docker fixtures, a loopback Registry v2 test service and a private application directory. No global pruning is performed.

## Networks and volumes

**Networks → Network map** groups containers by their active Docker endpoints. Select a network and a running container to attach or detach. Use a user-defined network for a static address or alias. Disconnecting an endpoint can interrupt service. Compose can replace manual changes at deployment. The editor supports bridge, macvlan, ipvlan and overlay, CIDR, gateway, IP range, internal mode, IPv6 and parent interfaces as supported by Docker. Overlay requires a suitable Swarm. Review subnet and parent interface choices against the host configuration.

Use the [file browser and volume backup guide](storage.md) for individual files, NFS, SMB, schedules and restoration. [Scheduled configuration backups](config-backup.md) are separate from volume backups.

## Access and automation

**Users & teams → Container access** limits an existing user's environment role to an explicit list of full container IDs. A restriction also limits inherited team grants to operator or viewer. A scoped user sees only those containers, no other inventory, global events or history, and can operate on a whole service only when all of its current targeted IDs are allowed. A replaced container needs a new grant. No checkbox selected means no containers are visible. **Remove restriction** restores the whole environment role. Global administrators bypass these restrictions. Access to a service with host mounts or sensitive logs can disclose more than its own data.

Local users create personal credentials in **Settings → Personal API tokens**. Save each token once in a private credential store. Up to ten live credentials can be issued per account, each valid for up to 90 days. Tokens inherit the owner's current permissions, survive server restarts and are revoked on password reset or account removal. Only hashes are persisted. A bearer token cannot manage tokens or open the PTY. Keep browser cookies and bearer authentication separate.

The example below queries the default environment with a token already provided in the shell's `ZENTAURI_TOKEN` variable. The header is supplied on stdin.

```sh
printf 'Authorization: Bearer %s\n' "$ZENTAURI_TOKEN" | curl -fsS -H @- \
  -H 'X-Zentauri: 1' -H 'Content-Type: application/json' \
  --data '{"context":"default","op":"snapshot","args":{}}' \
  http://127.0.0.1:7878/api/action
```

**Settings → Alert delivery** supports Discord webhooks, Telegram bot credentials and email over SMTP with TLS. Enter an explicit destination. Saved secrets are private server configuration in `automation.json`, readable to the service and included in configuration backups. A test sends one real notification. Monitoring reports transitions and recoveries for [configured environments](monitoring.md). The image monitor can independently send change alerts. No channels are configured by default. Delivery is best effort, with no persistent queue. Review permission to disclose environment names and image references to each destination.
