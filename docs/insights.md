# Inspect and update local workloads

Use **Tools → Insights** from the default Docker environment. These views require a browser session as a global administrator on an unrestricted, packaged Compose controller. The controller reads the local Docker socket. It does not send log excerpts to a remote diagnostic service.

## Track disk usage

1. Open **Storage explorer**. Expand a row to distinguish its writable layer, named volumes and host bind mounts. Filter by container, image, stack name or source path.
2. Select **Measure bind mounts** only when a scan is appropriate. A short-lived, read-only helper based on the controller image reads allocated blocks. It has no network and does not follow symlinks. The scan limits the number of sources and run time. It can cause disk I/O. Restricted system paths, inaccessible files, missing mounts and timed-out scans remain unknown.
3. Identical bind sources appear once in the summary. Nested folders, shared mounts, shared image layers and cached build records can overlap. Do not add the cards together to estimate physical disk use. The unused build cache estimate excludes records Docker marks shared or in use.
4. To keep measurements while the page is closed, enable **six-hour sampling**. The controller records writable size per container ID on each inventory read and during scheduled samples. It retains up to 30 days in the local timeline. A background sample never walks host bind folders.
5. For a cache budget, select **Smart cleanup** or open **Images → Cleanup**. Choose **Build cache**, an age of at least one day and a budget in decimal GB. Set the schedule interval and confirm. For example, 10 GB and seven days requests cleanup above 10 GB of cache and protects recent entries. Docker may keep more. Zero uses age alone. This schedule replaces any other cleanup schedule for the environment. Nothing runs automatically until a schedule is saved.

## Follow a network

Open **Network map**. Search by container name, IP, published port or network. Select a network to see the attached services. A service attached to a second network has a shortcut to it. Published ports are host mappings. They are separate from the internal address on each network. Select **Manage connections** to review changes before connecting or disconnecting a container.

## Diagnose and compare

Open **Diagnostics** on a container or in Insights. A diagnosis checks exit status, out-of-memory reports, restarts, health checks, privileged mode, socket mounts and common error messages. It examines up to 200 recent log lines locally with a 512 KiB limit. Some logging drivers cannot return logs. A match can refer to an older problem. Confirm the timing and cause in **Logs** before editing settings.

Open **History** to compare consecutive windows of one hour, one day, seven days or fourteen days. CPU is the mean of available samples and memory is the peak. Network totals add positive counter changes within each window. Gaps and resets can reduce the measured total. The charts show the underlying counters. Missing readings stay blank. A replacement has a new Docker ID and starts a separate history.

## Generate Compose

Expand the container in Storage explorer and choose **Generate Compose**, or select several standalone containers in **Containers** and use the Compose export. Choose **Open in stack editor** to prefill the YAML without deploying it, or download a copy. Enter a unique stack name. Review images, networks, paths and variable placeholders. Supply secret values separately. Review the project in **Stacks** before deploying. Exporting YAML alone leaves running containers unchanged.

## Guard an update

- For standalone containers, **Update** preselects volume backups. Confirm that enough space is available. The previous container is retained for rollback. A failed startup or health check triggers an attempt to restore the previous container.
- For a local **Compose editor** project, enable **Safe update** under **Images** and review the deployment. Updates check the running services against both configurations, archive writable Docker volumes once each and record previous local image IDs. Compose waits up to 120 seconds for startup. When the deployment fails, Zentauri attempts to reapply the previous saved configuration with those exact images and no pull. Check the reported outcome and verify the service. A first installation has no previous revision.
- Keep one running container per service and the same set of service names, with at most 32 services. Safe update is unavailable with pending changes, Git projects, enforced deployment policies or required approvals. Disable it explicitly before changes to the service layout. Configure meaningful health checks so Docker can detect a broken application.
- Volume snapshots are taken while applications are running. Quiesce writes or use the application's own database backup when consistency matters. Make a separate recovery point for bind mounts, including App Store data. Restarting an older image cannot undo a database migration. Application data is never overwritten automatically. If rollback fails, check logs and backups before another deployment.
