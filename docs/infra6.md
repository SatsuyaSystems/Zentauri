# Monitoring Pro, Update lab and Homelab

These tools use the **default** Docker context on an unrestricted packaged controller. Sign in as a global administrator. Keep the controller storage and Docker socket private. Host integration is optional. No host service or network listener is installed by these pages.

## Investigate a service

1. Open **Monitoring Pro**, pick a container and select the last hour, day, week or 30 days. Use **Custom range** to focus on an incident. Times in this view use your browser's local clock. Select **Refresh** after editing the dates.
2. Expand **Customize dashboard** to hide or show individual panels. This preference stays in the browser. Refreshing every 30 seconds follows a relative window while the page is visible.
3. Review the incident summary. Each bucket reports the highest recorded CPU and memory and flags any unhealthy or stopped samples. A new alert appears on a restart increase, health failure, stop, memory use reaching 90% of the current configured limit or an unusual CPU spike. A spike must exceed both 50% CPU and three times the median of up to 24 preceding buckets with at least six observations.
4. Open **Timeline** to correlate signals, retained Docker events, recent activity and the most recent managed stack deployment. **Include logs** reads up to 300 timestamped lines from Docker for the selected interval. Individual lines are shortened for display. **Hide logs** removes those lines from the view. Treat output as sensitive.
5. Check current processes and connections. CPU per process is the host process table's lifetime average. Memory includes resident bytes per process. Shared pages can be counted more than once. Process command arguments are omitted. **Observe connections** reads established TCP connections from the selected network namespace and resolves peers when the current shared network inventory identifies them.

The timeline stores approximately minute-level samples for up to 30 days, keyed by container ID. A replacement starts a separate history. Gaps can occur when collection stops or metrics are unavailable. Network charts derive average rates between retained counter readings and skip counter resets. They show aggregate throughput. A peer connection does not establish how many bytes that peer transferred.

After six complete buckets, sizing guidance adds 25% headroom to the observed CPU 95th percentile and peak memory. Validate these estimates during a representative load test. Zentauri never applies these suggestions automatically. Block I/O totals use Linux major and minor device numbers. Device latency is an optional live host measurement from completed I/O counters. Idle devices may have no reading.

## Rehearse a Compose project

Open **Update lab → Stack test**. Pull the intended candidate tags locally in Images. Select the running project and choose **Review services**. Review the actual and candidate image IDs, Compose dependencies and release metadata. Supported image labels can link to the publisher's GitHub releases. The source reference comes from the image. Verify the publisher before following any upgrade instructions.

- Use a project with one running container per service and up to four services. Resolve dependency cycles, missing services and stopped members first. Protected services, privileged containers, host and shared network namespaces, device mappings and one-off tasks are excluded.
- Rehearsals use Docker's isolated internal bridge mode with service aliases. No guest ports are published. Live ports, host devices and production mounts are never attached. The candidates receive configuration including service environment overrides. Only approve trusted images.
- Each service needs a POSIX shell and a command that can run without root privileges, Linux capabilities or writes to the image filesystem. Copies additionally need tar. Each clone is limited to one CPU, 768 MiB and 128 processes. A single isolated bridge models service discovery. Custom network segmentation, static addresses and external dependencies can change behavior.
- Supported mounts include plain local volumes and recognized app or game data folders. They are copied into temporary memory with a project-wide limit of 256 MiB and 20,000 entries. The maximum is four mounts per service. Nested or system destinations, links, special files and unmatched image volumes are rejected. Live copies may be inconsistent during writes.
- A database warning uses image-name heuristics. Review migrations for every service, including apps with embedded databases. Take a consistent backup and verify a restore on independent storage before any live upgrade.

Approve the temporary copy, type the project name and select **Test stack**. The controller starts the candidates in dependency order, checks process stability and waits for configured Docker health checks. A short successful startup does not exercise all application behavior. The controller removes its clones and temporary network after the test. An interrupted controller can leave resources behind. Inspect the protected rehearsal labels and the temporary network before removing any leftovers.

For a standalone service or database restore exercise, see [Update lab and recovery](update-lab.md).

## Switch an HTTP route from blue to green

1. Keep the current **blue** service running behind [App proxy](sites.md). Deploy **green** as an independent Compose project with the desired image IDs, its own data and a different loopback port. Prevent duplicate writes, external jobs and notifications while both are running.
2. Verify green directly. Ensure every image matches its local candidate, every Docker health check passes and the chosen service answers plain HTTP at the root path.
3. Review green in **Stack test**. To approve both actions together, confirm the temporary copy and project name, then select **Plan automatic handoff after test**. Alternatively, finish the test first and open **Blue-green handoff** within 30 minutes. Only the most recent successful test is retained.
4. Choose the active blue route and the green HTTP target. Verify both names and ports. Type the route label to approve the switch. Any requested isolated test must succeed first. The controller checks the tested project and proxy revisions, probes the green origin, changes the route and performs three further checks roughly three seconds apart.
5. Verify the app from a client. Keep blue available until you are satisfied. If a readiness check fails, the controller attempts to restore blue. If the route changes concurrently, the network becomes unavailable or the controller stops, inspect **App proxy** and restore the old target manually. The checks cover the green origin, not end-to-end DNS, TLS or client behavior. Existing connections may close.

Only a route changes. Images, deployments and data remain on the host. A route rollback cannot undo a migration, a queue delivery or a data write. Restore data separately when necessary.

## Hold automatic image updates

In **Update lab → Release policy**, set an observation delay from 0 to 2,160 hours. Each new immutable registry digest is timed from the first qualifying automatic check while the delay is active. The publisher's release date is not used. Unknown digests are held when a delay is configured. The local observation cache retains up to 4,096 digests.

Enter exact image references or full sha256 digests, one per line, to exclude specific versions. For example, an exclusion of postgres:17 pauses the whole tag while a digest exclusion allows a future digest on that tag. Type **POLICY** and save. Use zero hours and an empty list to turn off both rules.

These gates apply to automatic standalone image rules and editor-based stack image polling in the default context. A blocked candidate holds the stack poll. Forced polls pause while a policy is active. Manual actions, Git deployments and external deployment tools have separate controls. A registry tag can change between the check and the pull. Pin immutable images for stricter reproducibility.

## Connect a Linux host

**Homelab → Hardware** reads the latest optional snapshot from [Host Manager](host-manager.md). Run the reviewed helper from a trusted source checkout on the Docker host. Use the actual host directory mounted at /data.

    python3 -IB scripts/host_metrics.py --root /srv/zentauri

The helper inventories USB devices, disks, partitions, filesystem types, mount points, temperatures, fan speeds and disk I/O where available. Host utilities and device permissions determine coverage. No device serial number or complete process list is sent to the browser. Repeat the command with a local timer every 30 to 60 seconds for live data. Readings older than 150 seconds cannot authorize hardware operations.

To attach USB, select the device and an eligible standalone container, review the path, then type the container name. Confirming recreates the container with read and write access to that device. Back up writable-layer data first. USB addresses can change or be reassigned on reconnect. Check the physical device again after replugging it. Use the container editor to remove the mapping.

## Allow named host actions

The helper defaults to observation only. Optional action aliases live in a separate private host policy. Choose a trusted directory outside the controller's data directory. Keep both the policy and the helper inaccessible to untrusted writers. Set the policy owner to the account running the helper and permissions to 0600. A sample policy follows.

    {
      "games": ["mygame"],
      "wake": {"media": "02:00:00:00:00:01"},
      "shares": {"library": "/mnt/library"}
    }

    python3 -IB scripts/host_metrics.py --root /srv/zentauri --policy /etc/zentauri/host-policy.json

- **Wake device** sends a UDP broadcast on port 9 to the configured MAC. Enable Wake-on-LAN on the destination. A successful send cannot confirm that a machine woke up.
- Configure SMB or NFS on the host first. Use an existing directory directly under /mnt with a matching cifs, nfs or nfs4 entry in /etc/fstab. Store credentials in a private host file. Test the mount locally with the helper account. The interface offers **Mount share** or **Unmount share** as appropriate. Stop consumers before unmounting. No forced unmount is used.
- **Shares & wake** requires the exact alias. The next helper run claims one request, rechecks the local allowlist and rejects requests older than 90 seconds. Refresh to see the last outcome. Revoke an action by removing its alias from the host policy. Never run privileged helper code from an app-writable directory.

For a local Network UPS Tools device, add the option --ups desk. This only displays charge and status. To explicitly permit an operating system shutdown, the host operator can additionally set --poweroff-below to a percentage from 1 to 50. On each run, the helper requests systemd poweroff if the battery is at or below the threshold with confirmed on-battery status and no online, test, calibration or off state. Verify the status source and shutdown sequence locally before enabling it. An incorrect signal could shut down the entire host. Coordinate with existing UPS automation.

## Schedule an operating profile

Open **Homelab → Profiles**. Choose Night, Gaming, Power Saving or Budget. Select a daily UTC window, including an overnight window if desired. Gaming can instead follow a configured process name. The helper matches exact Linux comm names of up to 15 characters. It reports a boolean, never command-line arguments. A stale snapshot ends the gaming trigger.

Select only services safe to pause, stop or limit. Preview the changes, verify the names and type **SCHEDULE**. The scheduler normally evaluates the trigger about once a minute. It waits during maintenance and respects manual profile changes. A schedule manages only one active profile. At the end it requests Normal and skips independently changed services. If an operation fails, inspect the active state in Host Manager and restore Normal manually before replacing the schedule. Refresh after the next scheduler pass.

## Verification boundaries

Automated tests cover metric calculations, policy age and exclusions, route preservation, stale approvals, simulated host requests, mount allowlists and mocked UPS shutdown decisions. The opt-in controller test uses disposable local Docker containers and temporary controller data. Physical USB assignment, real network shares, waking another machine, power loss and a live trusted-network route switch require separate validation on suitable hardware. No additional Docker host is required for these local pages.

