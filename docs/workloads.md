# Standalone containers

Global administrators can manage Linux containers created by Zentauri or launched outside it. Use **Containers → Edit or duplicate** to inspect and change a standalone container. Enrolling an existing container for tracking requires no YAML and leaves Docker untouched. Recreating it gives it a new ID and marks the replacement as managed.

The advanced editor uses the context's Docker CLI and the [Docker Engine API v1.47](https://docs.docker.com/reference/api/engine/version/v1.47/) container creation endpoint. The daemon must accept that API version, and the CLI must support `docker system dial-stdio`. Credentials, settings and commands for a new container travel over the CLI's standard input. Git-only deployment, change control, maintenance mode, restricted Compose, enforced limits, a registry allowlist or a disabled editing policy block advanced writes.

**Treat global administrators as Docker host administrators.** Bind mounts, host networking, Linux capabilities and physical devices can give workloads access to host data and processes. Review the image and all requested resources before deploying. Only expose the web interface to trusted administrators over HTTPS.

## Create, edit and duplicate

| Section | Settings |
| --- | --- |
| General | Name, image, optional pull, hostname and restart policy |
| Runtime | User, working directory, command, entrypoint, TTY, stdin, init, logging, runtime and namespaced sysctls |
| Network | Existing Docker network, fixed IPv4 and IPv6, DNS, extra hosts and published TCP or UDP ports |
| Storage | Existing named volumes and absolute host paths, with read-only or writable access |
| Environment | Environment variable and label changes |
| Resources | CPU, hard and soft memory limits, shared memory, GPUs, GPU capabilities and device mappings |
| Health | Health check command and disable option |
| Access | Read-only root filesystem, Linux capabilities, privilege escalation prevention and privileged mode |

The [Docker tools guide](docker-v1.md) includes field examples, GPU diagnostics and privilege confirmation. A changed form asks before discarding your draft. Select **Stay** to return to the editor.

Use one environment or label change per line. `MODE=production` sets an override and `-MODE` removes one. Previously stored values stay hidden. Image defaults can still apply when an override is removed. Enter each argument on its own row or use JSON arrays such as `["node","server.js"]`. Omit a command to preserve it. A new custom health check runs through the container shell every five seconds with a three-second timeout and three retries unless you change the timings. Health durations use seconds. Existing logging settings remain untouched unless edited. The local and json-file log drivers support `max-size`, `max-file` and `compress`.

Use `127.0.0.1:8080:80/tcp` to publish a port only on the Docker host's loopback interface. Without the host IP, Docker can publish on every interface. Mount entries look like `data:/app/data` or `/srv/files:/files:ro`. Bind paths refer to the Docker host. Devices use a mapping such as `/dev/video0:/dev/cam:rw`. GPU selection accepts `all`, a positive count or a list such as `device=0,1`. GPU drivers and device availability depend on the daemon host.

Leaving a section unchanged preserves the original Docker configuration, including its actual volume attachments. Editing the list of mounts, published ports or devices replaces the corresponding list. Changing the primary network keeps additional attachments. Choose a user-defined network with a compatible subnet for fixed addresses. Duplicates default to automatic addressing. DNS accepts up to three literal IP addresses. Duplicate copies the container configuration and defaults to stopped. It can reuse secrets and writable volumes. Review shared data and port conflicts before starting it. Rename changes the name in place and retains the ID.

Use the owning project to modify Compose or Swarm services. Automatic removal, paused or restarting containers, and protected containers cannot be recreated here. Shared namespaces with another container and inherited volumes through `volumes-from` also require a separate deployment workflow.

### Local images and in-place changes

**Images → Run** in the advanced editor defaults to the exact local image ID. Retagging the image in another session cannot redirect this run. Select **Pull before running** to resolve the current registry tag instead. A container created with a pinned ID stays pinned until its image reference is edited.

For CPU and memory limits and restart policy, **Apply in place** calls Docker update on the current ID. Confirm the name first. Lower memory limits can terminate processes and Docker may reject incompatible swap settings. This action produces no recovery point. Use **Recreate container** for other changes, clearing limits or retaining a rollback point.

### Create an image from a container

Choose **Create image** on the container, enter an unused repository and tag and confirm the current container name. Docker pauses a running container during capture. The new image appears in **Images**. Mounted volumes and bind-mounted files are excluded. Review other files, environment values, commands and labels before publishing or sharing. Zentauri clears Compose and Zentauri ownership label values in the captured image. Protected containers, Swarm tasks and recovery points are excluded.

### NVIDIA direct (GPU 0)

For a Compose service, open **Stacks → Manage deployment → Configuration → Compose overrides → NVIDIA direct (GPU 0)**. Enter the service name from the base file, add the override, inspect the generated mappings and deploy when ready. Each replica of that service receives the GPU. Remove the override and redeploy to stop sharing it. Check for conflicting device or volume definitions before deployment.

For an external or Git-managed Compose service, open its container overview, expand **NVIDIA direct for this service** under **Deployment** and copy the override to a separate file alongside the existing Compose configuration. Include that file in the original deployment workflow. The copy action leaves the running project unchanged.

Choose **Resources → GPU access → NVIDIA direct (GPU 0)** to give a trusted standalone container direct access to GPU 0 without an NVIDIA container runtime. This is an explicit choice (`gpu: "nvidia-direct"`). Zentauri never switches to direct access automatically.

Use an x86-64 Linux Docker host with the Debian or Ubuntu driver layout and a compatible Linux amd64 glibc image. Docker needs access to all these host paths.

| Access | Host and container paths |
| --- | --- |
| Device mappings (`rwm`) | `/dev/nvidia0`, `/dev/nvidiactl`, `/dev/nvidia-uvm` |
| Read-only file | `/usr/bin/nvidia-smi` |
| Read-only libraries in `/usr/lib/x86_64-linux-gnu/` | `libcuda.so.1`, `libnvidia-ml.so.1`, `libnvidia-ptxjitcompiler.so.1` |

The preset uses bind mounts without creating missing host paths. Rootless Docker, device permissions or incompatible libraries can prevent use. Check GPU visibility with `nvidia-smi` inside the container and verify your application's CUDA requirements separately.

The editor manages these mappings separately from other devices and mounts. Changing the GPU selection removes them on recreation. Conflicting mounts, privileged mode, a configured NVIDIA runtime or custom GPU requests can block activation. Compose export includes the actual mappings, so the destination host needs the same paths.

## Update and roll back

Select up to eight standalone containers to update or roll back together. **Pull the latest image for this tag** contacts the configured registry. Leaving it off uses the current local image. Pinned digests keep their original image. The editor compares settings with the original image's defaults when available, so new image defaults can take effect. Docker cannot distinguish explicit overrides identical to the old defaults.

Choose **Back up Docker volumes before updating** for an optional local archive of each attached Docker volume. A failed archive cancels the update before any replacement. Bind mounts are excluded. For live databases, take an application-consistent backup separately. See [volume recovery](storage.md).

Zentauri creates all candidates before stopping any original container. Each replacement then takes over the original name. Stopped containers stay stopped. A running replacement must stay running for two seconds without a restart or pass its declared health check within 90 seconds. Allow for brief downtime. Explicit rollback swaps in the previous container and makes the displaced version the new recovery point.

If startup, health checks or a later step in the batch fails, Zentauri attempts to restore the previous containers, names, running states and restart policies in reverse order. Interrupted operations, daemon failures and outside changes can prevent full recovery. Check Docker for `zentauri-stage-` and `zentauri-rollback-` containers after an interruption. Verify names, full IDs, mounts and restart policies before manual intervention.

**Back up application data independently.** Replacements use a fresh writable container layer. Files in the old layer remain with its recovery container. Rollback cannot undo writes to mounted storage, external systems, registry pulls or database migrations.

### Recovery points

Zentauri retains previous containers under unique names with their restart policies disabled. The recovery records and webhook hashes are stored in the private `workloads.json` in the data directory. Back this file up with the rest of the server state. The file contains references to Docker containers. Restoring it cannot recreate missing Docker resources.

Use **Rollback → Manage recovery points** to review retained versions. Ordinary lifecycle actions reject recovery points. Retiring a point requires its full recovery name and permanently deletes its stopped container and writable layer. The operation never forces removal or deletes volumes. Removing the latest point promotes the next older one, if present. If an operator already removed the container in Docker, retirement only clears its saved reference. Retire obsolete points to reclaim disk space.

## Container webhooks

Under **Webhook**, choose whether the update should pull the image, type the container name and enable the URL. Copy the URL immediately. Zentauri shows the secret once and stores its hash. An HTTP POST to the URL triggers an update of that one container. The URL follows successful Zentauri replacements and rollbacks by exact ID. Reusing the same container name outside Zentauri does not transfer the URL.

Anyone with the URL can trigger the update. Keep it in a secret store, exclude webhook paths from proxy access logs and rotate it after suspected disclosure. Rotation invalidates the previous URL. Revoke the URL when retiring the integration.

## Export Compose

Select up to 32 containers and choose **Export Compose**. Each selected container becomes a service in a downloadable [Compose](https://docs.docker.com/reference/compose-file/services/) draft. It references existing named volumes and networks. Replace required environment, command and health check placeholders through trusted configuration. The draft omits label values and cannot recover original build sources, dependency ordering, profiles or the complete Compose project. Check every service, host path, privilege, port and network before using it. Avoid running two writers against the same application data.

## Verification

The optional integration suite needs a local Linux Docker daemon, the Compose plugin and cached `node:24-bookworm-slim` and pinned [Python volume helper](storage.md) images. It starts an isolated loopback server and creates disposable test containers, an internal network, a volume and local images. No registry pull is required. The test removes its own resources on exit.

```sh
cargo test --locked workloads::
cargo build --locked
python3 -B scripts/test_workloads.py target/debug/zentauri
```
