# Operate an existing Docker Swarm

Global administrators can open **Swarm** on a Docker context connected to an active manager. Worker nodes and standalone engines display a connection hint. Zentauri never initializes or joins a cluster. Demo mode shows a read-only sample.

**Services** shows service mode, running and desired replicas, image and ingress ports. Select a service name to see task placement, desired state and the latest reported state. **Nodes** lists managers and workers with their availability, manager status and Engine version. Refresh the inventory or tasks to check progress. Docker controls how much task history is retained. See [Docker service tasks](https://docs.docker.com/reference/cli/docker/service/ps/).

Use **Logs** to request a timestamped snapshot from the service's tasks. Choose a tail of 100, 300 or 1,000 lines. Refresh manually for newer output. Standard output and standard error appear in separate batches. Treat logs as sensitive. Docker documents [service logs](https://docs.docker.com/reference/cli/docker/service/logs/) for services using the `json-file` or `journald` logging driver.

## Single-node services

Creating services, changing their images and removing them require an active manager with exactly one node in its inventory. The server rechecks membership before each operation.

1. Select **Create service**. Enter an unused service name and a trusted image reference with a tag or SHA-256 digest. Use an image that the node can pull and run with its default command.
2. Select 1–100 replicas. Set CPU and memory limits for each replica. Allow enough resources for every task on this node.
3. Keep the two port fields empty for a service without a published port. To publish TCP, enter both the public port and the target port inside the container. [Swarm ingress](https://docs.docker.com/reference/cli/docker/service/create/) can expose the public port on the node's network interfaces. Review firewall rules first.
4. Type the exact service name and select **Create service**. Refresh the task list to check status.

**Update image** replaces the image reference using the existing service configuration and rollout policy. A new image can access the service's existing data and secrets. **Remove service** [deletes the service](https://docs.docker.com/reference/cli/docker/service/rm/) and stops its tasks. Task-local files are lost. Preserve needed data before confirming. For services with a `com.docker.stack.namespace` label, use the owning Swarm stack to make either change.

## Change a service

Review the selected environment, service and current replica count. Type the exact service name to confirm each change. Zentauri checks the service name and ID again before sending the command.

- **Scale** sets a replicated service's desired count between 0 and 10,000. Zero stops every replica.
- **Force update** requests a rolling replacement using the current service configuration and rollout policy. A replacement can interrupt traffic. The CLI skips registry digest resolution during this request.
- **Roll back** asks Docker to restore the previous service configuration. This can change the image and replica count. It requires an available previous version and leaves persistent application data unchanged.

A successful request means the manager accepted it. Check the tasks and replica count until the rollout completes. These controls operate directly on the service. An external deployment system may overwrite them. Review Docker's [service update](https://docs.docker.com/reference/cli/docker/service/update/) and [rollback](https://docs.docker.com/reference/cli/docker/service/rollback/) behavior before changing production workloads.

Jobs are read-only. Global services have no manual replica control. Services with `io.zentauri.protected=true` on the service or its task containers cannot be changed here. All Swarm services become read-only when Git-only deployments, Compose restrictions, mandatory limits or an allowed registry list are enabled. Cluster creation and node changes remain outside this view.

For an isolated API check, run `python3 -B scripts/test_swarm.py target/debug/zentauri` with a current native binary. The test uses a temporary Docker CLI fixture, a loopback server and synthetic service records. It never initializes or contacts a real Swarm.
