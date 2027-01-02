# Storage protection and application recovery

Open **Recovery** as an administrator on the unrestricted packaged controller, using the default Docker environment. The page has four sections. **Applications** groups live resources into recovery units, **Drills** rehearses saved data, **Storage** protects locations and measures files, and **Repairs** controls individual container recovery rules.

## Protect a drive or mounted share

1. Mount the SSD, USB drive, SMB share or NFS export on the host. Configure mounting and credentials in the host operating system. Confirm the expected data is visible before registration.
2. Open **Recovery → Storage**, enter an existing, dedicated directory such as `/mnt/nas/apps` and choose the matching location type.
3. Choose **Check folder**. Check the detected filesystem, available bytes and identity against the intended location. Type the full path and choose **Protect location**.
4. Configure bind mounts under that directory. The saved shortcuts in **Files → Storage locations** are personal browser preferences. Storage protection applies on the controller, including to other administrators.
5. Use **Verify** after reconnecting a drive. If the identity changes, inspect the host mount first. For an intentional replacement, restore and validate your data, remove the old registration by typing its path and register the replacement.

Zentauri uses a short-lived offline helper with a read-only mount and records a fingerprint of the mount source, filesystem, mount root and directory identity. SMB and NFS registrations also check the reported filesystem type. Registration creates no host directory. A missing drive, different filesystem, replaced folder, changed share identity or failed check blocks matching operations. Disconnecting an unrelated location does not block other applications.

Protection covers local container and stack starts, restarts, Compose deployments, managed workload updates and recovery of matching bind mounts through Zentauri. Stop operations remain available. Register the actual Docker host path. Docker restart policies, manual CLI changes, remote environments, named volumes, symlink aliases and operations already running outside the controller can bypass these checks. A successful check cannot prevent a drive from disappearing later. A changed device name or server-side directory ID can require re-registration even when the data is correct. Keep host mount ordering and backups in place.

## Track capacity and review unused data

Select an application and bind mount under **Storage**. **Measure folder** reports allocated blocks, free space on the filesystem and the 20 largest regular files by apparent size. The optional duplicate scan compares file contents with SHA-256, skips hard links and reports up to 25 groups with ten sample paths each. It never removes files.

The scan skips symbolic links and nested mounts. It is limited to 100,000 entries, a 1 GiB comparison budget and a short runtime. Partial results may omit inaccessible or changing files. Complete readings are retained in hourly buckets for 90 days. Repeat a measurement after at least a day to estimate when the folder's average growth would exhaust current free space. A rise exceeding both 64 MiB and 30% of the previous sample is highlighted. Other workloads on the same filesystem can change the actual date.

**Possibly unused folders** lists application directories without a current container reference. A stopped service, detached project, retired deployment or host process may still rely on them. Review these paths manually before cleanup.

## Move a managed application

The assisted move supports deployed, local App Store editor projects with standard generated JSON bind mounts and no overrides, webhook, guarded update or automatic updates. For a standalone container use **Workbench** to migrate an individual mount. Keep Git and external Compose projects under their original source management.

1. Save a recovery point and validate it. Make an independent backup for any excluded data.
2. Register the destination parent under **Storage**. On the host, create an empty, dedicated destination below it. Stop the entire stack and suspend external automation.
3. Select the application, expand **Move application to another drive** and enter the new folder. Choose **Review move**, inspect the paths and revision, then type the stack name.
4. **Copy, verify and deploy** copies the standard application directory, verifies content against a second source read and the destination, and applies a reviewed Compose revision. Existing source files are retained. Linked files, shared source directories, special files, extended attributes and occupied destinations can prevent copying.
5. Check the service and its records in the application itself. Run **Check new deployment** after Docker reports healthy containers or after one minute of stable running time without a health check. Every expected member must use the destination. Only then can you choose **Retire original folder**. Retirement moves the source to a private, uniquely named directory under `/srv/zentauri/retired-apps` and leaves its contents intact.

If copying fails, inspect the destination manually before retrying. If deployment fails, inspect the stack and retained source. Keep a separate backup of nonstandard host paths after the move. Older revisions still reference the original path. Rolling back a Compose revision cannot synchronize writes made after cutover.

## Cover and restore an application

Select **Applications → Review**. Zentauri follows the current stack, containers, supported local bridge networks, local Docker volumes, managed game folders and standard App Store data directories. This includes database sidecars and their supported storage. It highlights missing dependencies, external files, shared resources and copies older than seven days. The view prefers the newest complete point over a newer partial copy. Use **Backups → Recovery points** to select another snapshot, a deleted application or individual resources.

1. Select **Review application backup** and inspect the stop list and exclusions. Confirm the application name. Pending jobs continue in **Backups**. During capture the selected running containers and supported storage consumers stop temporarily.
2. Refresh the application view after completion. Review omissions and test the saved data in **Drills**. Keep separate database exports for logical recovery and shared or external database services.
3. Select **Review application restore**. Inspect the resource changes and planned downtime. Type the name to confirm. The recovery service validates the point and live selection, saves a safety point for existing resources and applies the saved unit. Review the job in **Backups** and check the application after it starts.

Restoring a container alone replaces its writable layer and settings. It cannot reverse writes to mounted databases, external services, volumes, shared directories or APIs. Restoring those files separately can discard newer transactions and affect other applications. Stop external writers before restoring shared storage. An external Compose group stores runtime state only. Keep the original Compose source separately.

**Last working configuration** records the latest observed healthy state, image IDs, configuration fingerprint and available managed revision. For containers without a health check, the fallback is one minute of running time. Opening Recovery updates observations. Optional background health history repeats every five minutes. Use the recorded revision in the stack history to review a rollback. A fingerprint is diagnostic evidence and contains no restorable files.

## Rehearse a point

**Run drill** checks the installation-bound manifest, saved checksums, image archive metadata and local network records. Each saved folder or volume is restored into fresh temporary storage in a disposable, offline helper. It has no Docker socket or live application mount. The limit per restore is 256 MiB of expanded data and roughly three minutes. A failed drill can mean the data exceeds this budget. Use a separate staging system for larger restores.

The drill never runs backed-up application code. It cannot establish database consistency, application readiness or the availability of omitted resources. Use the logical database tests in **Backups → Incremental archives** in addition to checking your application after a full restore.

Schedule one daily or weekly drill for the newest point covering the selected application's current dependencies. Selecting another schedule replaces the previous one. Review timestamps, point IDs and results in **Drill history**, which retains the latest 100 attempts.

## Approve a repair

Select a specific running container under **Repairs**. Review its restart count and health. Type the container name to approve one rule for that immutable ID.

- **Stop after repeated Docker retries** counts Docker restart attempts within five-minute observation windows. Choose a limit from 1 to 10. The controller requests a stop when the limit is reached.
- **Restart once after unhealthy checks** requires a Docker health check. Choose 1 to 10 consecutive unhealthy observations. A healthy or starting state resets the counter.

Each rule pauses before attempting its action. Inspect the logs, storage and repair history after a failure. **Resume container and rule** starts a stopped target and resets the counters. A running target is rearmed without another restart. Removing a rule leaves the container unchanged. A replacement container has a new ID and requires fresh approval. The scheduler samples periodically and can miss short failures. Maintenance mode pauses automatic checks and repairs. The last 100 approval and repair events are retained.

The controller stores registrations in `drive-guards.json`, rules and drill evidence in `resilience.json` and short-lived measurements, working observations and move receipts in `resilience.sqlite3` under its data directory. Configuration backups include registrations and rules. The measurement database is disposable. After moving to another host, verify locations and review every restored rule before enabling automation.

