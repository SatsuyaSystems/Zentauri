# Running Docker on one machine

Use this guide to investigate a problem, plan a change and check the result. The examples use a local Docker Engine and an interactive global administrator account. Some views are also available to people with narrower rights. The demo uses simulated resources and hides the live Operations and Backups pages.

## Start with the dashboard

1. Check the environment in the upper left. A Docker ID is meaningful on its own engine. The same image tag can point to different content on different engines.
2. Open **Dashboard**. The first charts summarize the environment. The quick links surface current health or exit issues, the busiest running container by CPU, the number of containers with a known image change and the latest local configuration snapshot.
3. Select the CPU leader to inspect its measurements. A sample can exceed 100% when the process uses more than one CPU core. Missing metrics are different from an idle process.
4. Open **GPU Center** to inspect devices or run a deliberate test. Device discovery alone does not demonstrate that a particular CUDA application can run inside a container. See [GPU selection and testing](#/docs/docker-v1).
5. If an inventory warning appears, refresh before deleting or recreating anything. A container may have finished during discovery. Check the daemon and the permissions of the selected context if the warning persists.

## Keep the lists useful

- In **Containers**, select a state or source, search by name, image, port or Compose metadata, and click a heading to sort. Uptime compares Docker start times, including across day and hour boundaries. Stopped containers form a separate group.
- Use the star beside the name to pin frequent entries. A pin identifies a container by ID. A new container with the old name needs a new pin.
- **View options** changes the visible columns and row density. At narrow widths some columns disappear automatically. Open the resource for all available details.
- In **Settings → Hide containers by Docker label**, enter a key such as `com.example.helper` or an exact match such as `com.example.helper=true`. Choose **Apply filter**. **Show hidden** temporarily includes the matches in the list. Clear the saved rule in Settings. Other screens still include these resources in counts and diagnostics.
- The preference stays in this browser under the current account and Docker context. Avoid using passwords, tokens or private configuration in label values. The rule cannot restrict API access. To grant or remove real permissions, use [resource access](#/docs/access-v1).
- On **Images**, **Networks** and **Volumes**, use the page size, sorting, favorites and compact rows. **Unused only** requires a complete inventory. A stopped container can still reference an image, network or volume. Unknown usage blocks bulk cleanup.
- Select candidates, choose **Review removal** and read the complete selection before typing `REMOVE`. The server verifies each identity again. Separate removals can succeed or fail independently. Removing a tag may free no space because layers are shared. Removing a volume can permanently destroy data.

## Read the update indicators

Container and stack rows link to **Update Center**. The list compares a container's saved image ID to the tag on this host. A registry result is a separate check. An image ID and a manifest digest have different meanings.

| Indicator | What to check |
| --- | --- |
| Recreate required | The local tag already points to another ID. Inspect the replacement image and plan downtime. |
| Update available | A recent registry comparison found a different manifest. Check release notes, architecture and rollback requirements. |
| Checked current | The most recent check matched. This is a point-in-time measurement. |
| Check expired | The stored check is older than 24 hours. Run another comparison. |
| Check failed | Check access, authentication, rate limits and tag existence. |
| Unknown | A local ID, image reference or registry result is missing. Do not infer that the software is current. |

A multi-container row highlights the highest-priority recorded state. Hover for the service names and follow the link to review individual containers. An image check alone does not change a running container.

## Investigate an incident

1. Open [Operations](#/operations) and choose **Docker Doctor**. Start with unhealthy probes, repeated restarts, dead processes or a non-zero exit. A failure from a completed development job can be expected. Confirm what the service is supposed to do.
2. Select an incident to open the corresponding container. **Logs** shows application output. **Inspect** includes Docker state. **Stats** adds recent processes and history. **Hide guidance** removes informational rows such as missing health signals.
3. Compare the time of the incident to **Notifications**, recent deployments and the Docker event timeline. A high restart count covers the current container's life. Check whether it is increasing.
4. Use **Port Manager** and **Dependency Map** before restarting a database or shared service. A volume or network can be shared across stacks.
5. Check Docker's reported storage size and reclaimable estimates. Use **Images → Cleanup** for a reviewed selection. Layer sharing can make the estimate larger than the actual gain.
6. If inspection is insufficient, read the [Console](#/docs/console) and [Attach](#/docs/attach) guides. A shell starts a new process. Sending input through Attach can change or interrupt the application already running as PID 1.

### Read recorded history

Open **Containers → name → Stats**. Choose one hour, 24 hours, seven days or 30 days. The history is tied to the complete Docker ID and context. Stopping a container keeps the recorded data. Recreating it gives the replacement its own history. A browser does not need to be open when the context is monitored.

Zentauri records at most one sample per minute and context from inventory reads in `timeline.sqlite3`. Compose monitors `default`. Native installations can set `ZENTAURI_MONITOR_CONTEXTS=default`. Sampling pauses with the service and background monitoring is suspended in maintenance mode. Data older than 30 days is pruned on the next recording pass.

Longer windows group samples into time buckets and display peak CPU and memory. Point to a bar for its time, running state and available counters. RX and TX are cumulative counts, so avoid reading them as transfer rates. Gaps can indicate stopped containers, unavailable statistics or missed observations. Recorded events depend on what the daemon still reports. The separate live chart samples while the page is open.

## Ports, networks and files

**Port Manager** reads configured port bindings and live publications. Enter `8080` to check that exact host port or filter by a container name or host address. Choose TCP, UDP or SCTP. IPv4 and IPv6 bindings can appear on separate rows. A dynamic host port is resolved after startup. A configured binding on a stopped container can conflict when it next starts.

A loopback binding such as `127.0.0.1` differs from a wildcard such as `0.0.0.0` or `::`. Exposure also depends on routing and firewall rules. A result of no matching publication is not a reservation. Host networking, operating system services and applications outside Docker can still use the port.

**Dependency Map** places the selected container between its networks and named volumes. Select an edge resource to inspect it or choose a peer to follow the relationship. Sharing a bridge does not prove that two programs communicate. The map cannot infer database schemas, bind mount contents or every application dependency.

**Project files** displays one explicitly mounted, read-only host directory. The default installation exposes no folder here. Choose a directory intended for all global administrators and avoid secrets, Docker state and the Zentauri data directory.

```sh
export ZENTAURI_PROJECTS_DIR=/srv/example-projects
docker compose -f compose.yaml -f compose.projects.yaml up -d --no-build zentauri
```

Use the same Compose files for later service updates. Check the read-only mount and test a harmless small file. Use **Preview** for UTF-8 files up to 1 MiB or **Download** for binary files. Symlinks and special devices cannot be opened. Disable access by recreating the service without the overlay. For editable Docker volumes, follow [Volume files](#/docs/storage).

## Plan a controlled replacement

**Command preview** in a container overview displays Docker equivalents for common operations using the immutable ID. It runs nothing. Verify the CLI context before using a copied command. Creation and build previews intentionally leave out sensitive inputs.

1. Check the old image, compare versions in **Image Explorer** and review the service's ports, volumes and bind mounts. **Security Scanner** needs a trusted Trivy executable and a populated local database. An unavailable scanner gives no assurance about vulnerabilities.
2. For a database, create and verify an application-consistent backup. Live Docker volume archives are a useful extra copy. They exclude bind mounts and changes stored only in a container's writable layer.
3. For standalone containers, choose the update action and review the pull and backup settings. For Compose, work from the source definition in **Stacks**. Inspect the reviewed changes and health transition before proceeding to another service.
4. Confirm service health, logs and a real request to the application. A running process without a healthcheck may still be starting. If the replacement fails, inspect **Containers → Recovery points**. An older image cannot reverse a schema change or recover overwritten files.

### Opt into automatic updates

**Operations → Auto updates** is for eligible standalone containers on the unrestricted local `default` environment. Rules are initially absent. The check needs Docker Buildx and a local repository digest from a registry pull or push. A purely local build without a registry digest cannot be compared. Choose a mutable image tag, an interval from 1 to 720 hours and the desired volume backup option. Type the exact container name to enable checks. **Check & apply** can perform an immediate replacement.

A future image inherits preserved container settings, including existing host permissions and mounts. Only enable rules for trusted images. A check verifies the old ID, name, image and running state. A stopped workload is skipped. A changed local tag or registry digest can cause a pull and replacement. If required backups fail the update cannot proceed. The rule follows only a replacement returned by this workflow. An unrelated container with the same name does not inherit approval. Disable stale rules and review the new container explicitly.

The worker processes due rules in sequence. Paused monitoring, registry failures or an interrupted replacement require review. Check the audit log and recovery points before retrying. For stacks, use the separate [editor and Git automation](#/docs/stack-v1) controls.

## Track tasks and notifications

- **Task Manager** lists recent changes and image transfers started in the current tab. The operation name, state, duration and transfer progress remain available during that page session. Request bodies, passwords and file data stay out of the list. Keep the tab open during transfers.
- **Notifications** combines recent Docker events, failed actions and inventory warnings. Select a linked event to open the affected logs. Marking events read is a browser preference and leaves the server audit trail intact.
- **Audit log** contains the server's recorded actions across sessions. Review it for scheduled checks and other users' operations. For ongoing monitoring see [Background health and alerts](#/docs/monitoring).

## Verify recovery before relying on automation

Start in **Backups**. Store a private copy of the installation key separately from encrypted exports. Use a disposable recovery directory and the correct key to verify the archive. Keep automatic jobs disabled until you have checked the restored accounts, services and data. A configuration snapshot and an application backup solve different recovery problems. See the [Backup Center guide](#/docs/backup-v1) for the exact contents and restore procedure.
