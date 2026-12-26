# Use existing containers and Compose stacks

Open **Containers** or **Stacks** and choose **External** in the source filter. The live inventory includes running, stopped and paused containers. Refresh to see changes made from a terminal or another tool. No prior registration is required to see resources that your environment role permits.

## Add a workload in one click

An environment administrator or global administrator can select **Add to Zentauri** in a row or details view. The **Tracked** status marks this local assignment. **Release from Zentauri** reverses this assignment. Both operations are recorded in the audit log. Neither operation starts, stops, recreates, renames or relabels a container. They do not read Compose files or modify networks, ports or storage.

- A standalone assignment follows a full Docker container ID within one Docker context. Renaming a container preserves its assignment. Replacing it with a new container requires a new click.
- A Compose assignment covers every container with the exact project label in that context, including stopped replicas and one-off jobs. New members are included while at least one original container still exists. If all original IDs disappear, the name alone no longer grants membership. Choose **Review replacement** to compare the original Docker IDs with the current services and IDs. **Keep untracked** leaves Docker untouched and the project visible. **Track replacement** replaces the saved IDs only after the server verifies both sets. Releasing a project preserves any separate assignments for individual containers.
- Workloads created directly by this version carry the marker `io.zentauri.managed=true`. A stack with a saved deployment is already managed. Older unmarked standalone containers may appear as external. A management marker is for organization only. Permissions depend on the user's role and active resource grants.
- Protected resources, including the shipped management container, cannot be added. If Docker membership changes while you click, refresh the inventory and inspect the new members. Assignments are kept in `enrollment.json` in the private data directory and included in a full [backup](backup.md). Keep Docker context names stable.

## Operate existing resources

Open a project to see service groups, replica names, images, port mappings and statuses. Open a container for its details. Operators can read logs and filtered inspection data. Start, stop and restart are available for the whole project or one service. The server checks the container IDs again before issuing a lifecycle command. Start affects created or exited members, stop affects running or restarting members, and restart affects running members. Group actions skip paused containers and one-off jobs. Manage these individually if needed. A protected member blocks the group action.

These commands operate on existing containers. Compose dependencies, health conditions and startup order are not reevaluated. A removed container cannot be recreated from labels alone. Docker Compose projects are identified by `com.docker.compose.project` and services by `com.docker.compose.service`. Container names and host file paths are never used to guess a project. Swarm task containers display their Swarm service and stack separately. Use the [Swarm view](swarm.md) for manager operations.

For combined output, use **Live logs**. Projects with more than eight members open a [source selection screen](stack-v1.md#follow-several-services). Search by service, container name or ID, then select up to eight members.

## Optionally manage a Compose definition

A global administrator can open a discovered Compose stack, select **Import Compose file**, provide its trusted original base YAML, optional ordered overrides and .env values and confirm the project name. This is separate from the one-click assignment. Git-only mode disallows editor imports.

Choose **Compare with Docker** to inspect [differences by service](stack-v1.md#compare-an-existing-project). Unknown evidence blocks import. If the original files are unavailable, **Generate draft from Docker** can suggest a starting point for up to 32 containers. Restore redacted values and verify the source before use. You can always leave the definition external and choose **Track only**.

After a successful comparison, confirm the project name and choose **Verify & import**. Import saves a private copy without running Compose up. Zentauri compares the current Docker IDs, Compose project, service names, config hashes, image references and replica counts with the resolved model. It rejects protected and one-off members, build services, providers, missing labels and unsupported configurations. Compose versions, variable expansion, profiles, relative paths, scale overrides and mutable image references can affect matching. The check cannot prove byte identity or rule out runtime drift. Zentauri does not fetch files from paths advertised by container labels.

**Detach file** discards the pending import. A first **Save & deploy** or **Redeploy** rechecks the original membership and configuration. The [deployment review](stacks.md#review-before-changing-a-project) shows potential service changes before you confirm. Compose can start stopped services, recreate containers and pull updated images. Removing orphaned services requires separate consent. Stop competing deployment tools and back up application data first. After submitting that deployment, use normal deployment management. The original host file remains separate and future edits to it are not synchronized.

## Move a container to a stack

Use **Containers → Move to stack** to add a standalone container to an existing Zentauri editor stack. The same action transfers an independent service between two eligible stacks on the same host. **Add to Zentauri** only tracks the existing Docker ID.

1. Back up the data and schedule a short interruption. Docker creates a replacement container with a new ID. Files that exist only in the old writable layer will be lost. Move any important files into persistent storage first.
2. Open the source container. Choose **Move to stack**, select a **Destination stack** and choose a unique **Service name**. For a database that other services reach as `db`, check whether that name is already in use.
3. Choose **Review move**. Check the image, original ID, fixed host ports, mount destinations, network changes and warnings. Confirm that applications can use the new service address. The default destination network can give other services access to the moved container.
4. Type the current container name and choose **Move container**. Zentauri checks the reviewed definition and membership again. It creates a replacement without pulling or rebuilding the image, checks the configuration, then stops the original if necessary. A running source must pass replacement startup checks. A stopped service stays stopped.
5. Check the destination stack, logs and application data. Review container grants, webhooks, DNS and automation. Deployment webhooks for the affected stacks are disabled. Reconfigure them after checking the new definitions.

Zentauri saves the destination service in a Compose override. It preserves the other services and existing environment inputs. When the source was a managed stack, Zentauri also removes the old service from its definition. Moving the last service leaves an empty managed stack. Reused volumes are referenced as external in the destination. Keep the volumes when cleaning up the previous stack. Rolling back an old stack revision could recreate the service against the same data.

If the replacement fails, Zentauri attempts to remove it, restore the original definitions and restart a previously running source. Check both stacks before retrying. Writes to shared data cannot be reversed by a container rollback. Without an image health check, passing startup only confirms that the process stayed running briefly.

### When a move is unavailable

Use a global administrator account on a host that allows unrestricted container editing. Both stacks must have successfully deployed editor revisions matching Docker. External Compose projects, imported drafts, Git stacks, automatic image updates, pending changes, protected containers, Swarm services and multiple replicas are excluded. Transfers also reject dependencies, dynamic host ports and settings that cannot be reproduced safely, including privileged mode and device requests. For these cases, change the original project definition. Choose a new deployment review if an ID, stack revision or configuration changed.
