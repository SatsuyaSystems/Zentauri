# Update lab and recovery checks

For a complete Compose project, see [stack tests, blue-green handoff and release policy](infra6.md).

Administrators can use **Update Center → Update lab** in the default environment of an unrestricted, local Compose controller. The lab tests one running, standalone container at a time. Managed stacks, protected containers and Swarm services keep their existing deployment paths.

## Try the next image

1. Back up application data, including any bind mounts, and save a database dump when needed. Pull the desired tag on the controller's Docker host. The test uses the local image that the container's existing image reference resolves to.
2. Choose **Test an update**. Select a container and a readiness check. Process mode checks four seconds of uptime. TCP verifies a listening port. HTTP checks a plain path such as `/health`. Use the internal port. Choose a read-only endpoint. Docker health checks must also pass when available.
3. Review the trust checkbox. The image receives application settings, potentially including passwords, and temporary copies of supported data. Use a trusted image. Choose **Test update** and inspect the result, image IDs and copied bytes.
4. Testing ends with the original container still running. You can leave the result here. To deploy, confirm the container name and choose immediate installation or a one-time maintenance window.

The disposable clone uses an offline Docker network, a read-only root filesystem, temporary memory filesystems, no published ports, no host mounts, no Docker socket and no Linux capabilities. It needs a compatible shell and basic Unix tools, including tar for copied files. The clone has 1 CPU, 768 MiB of memory and a 128-process limit. It runs without a root login by default. Up to four plain local volumes or eligible managed app and game folders can be copied, totaling at most 256 MiB and 20,000 entries. Links and special files are rejected. This live copy can change during testing. The clone cannot contact external services. Applications dependent on those services can fail here even if a normal deployment would work.

## Maintenance and rollback

Select a start time within seven days of a successful test. The browser converts local time to an absolute timestamp. The 5–240 minute window controls when work may start. A running operation can finish after the window. Closing your tab is safe. Restarting the controller clears the in-memory test and any pending approval. Use **Cancel** before installation starts to withdraw approval.

Zentauri rechecks the source container, startup timestamp, settings, mounts and candidate image before switching. Changes to live file contents are outside that check. The workload update path backs up named volumes, then replaces the container with the tested image. The readiness check runs again against the live replacement. A failed check triggers a switch back to the previous container. Check the reported outcome and verify the service. Container rollback cannot undo writes to shared data, external services or database migrations. Restore those separately if needed.

## Exercise database recovery

Open **Backups → Incremental archives**. Include logical dumps while saving a snapshot. **Test restore** verifies restored files and controller state. **Test database imports** additionally restores the snapshot into staging and imports each supported database dump in a fresh offline database container. Availability depends on a compatible local Docker image. Pull only the engines you need.

| Dump       | Local test image     |
| ---------- | -------------------- |
| PostgreSQL | `postgres:16-alpine` |
| MariaDB    | `mariadb:11`         |
| MongoDB    | `mongo:8.0`          |

Tests use disposable memory storage with no published ports or live volumes. Each dump must fit within 128 MiB and its expanded form must fit the temporary filesystem. Unsupported extensions, missing roles or different server versions can cause import errors. Successful import checks database compatibility. Verify application-level behavior before relying on a recovery plan.

## Keep a second encrypted copy

Initialize another repository in **Incremental archives** with its own passphrase. Lock it and reopen the source. Select a snapshot and expand **Copy to another encrypted repository**. Choose the destination, supply its passphrase, then select **Copy snapshot**. Repeat for further destinations. Reopen each copy and test it separately. The same disk does not protect against disk loss. Store passphrases outside Zentauri. See [Archive Center](#/docs/archive-center) for supported targets and recovery on another machine.

## Review retention

Expand **Snapshot retention**. Choose daily, weekly, monthly and yearly generations to keep. Each interval accepts 1–100. **Preview retention** shows the union of retained snapshots and lists the references selected for removal. A snapshot can cover several periods. Review the IDs before typing `FORGET`. The server recomputes the plan and rejects stale approvals. This action only removes the listed snapshot references from this repository. Shared data is left in place until repository pruning. Review each destination separately.
