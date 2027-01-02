# Image monitor and Update Center

To update Zentauri itself, use the controller section at the top of Update Center or apply your local build with Compose. The following checks cover Docker workloads.

Open **Update Center** as a global administrator and select a Docker environment. Scanning is off by default. Viewing the page loads local inventory and saved results. Registry lookups occur only for tags you explicitly check or monitor.

## Compare tags

Choose **Check** beside a tag, or select up to 32 tags and choose **Check selected**. The search and status filters narrow the list. **Select visible** fills available slots from the filtered list. **Clear** empties the selection. The server requires an existing local repository tag with a single registry digest, access to the registry and Docker Buildx. See the [tag check requirements](images.md).

- **Changed** means the digest behind the registry tag differs from the last local comparison. This can also indicate a rollback.
- **Current** means the local digest matched the registry manifest or one of its listed platform manifests when checked.
- **Failed** indicates an unavailable digest, registry policy, Buildx issue or failed registry access. A failed check gives no freshness guarantee.
- **Unchecked** means no result is stored for that name.

These are results of the last comparison. Check again after pulling an image or changing a tag. Digest comparisons do not scan for vulnerabilities or verify publisher signatures. A running container may use an older image even when the local tag is current.

## Schedule checks

Select the exact tags, open **Monitor settings** and set an interval from 1 to 168 hours. Saving replaces the monitored list for this environment. Only these tags will be sent to their registries. A manual check does not change the schedule. The server stores settings and recent comparison results in `updates.json` under its private data directory.

The first check is due at the next available scheduler pass. The scheduler checks one due environment per pass with up to four tag lookups concurrently. Long scans, maintenance or other scheduled jobs may delay a pass. Reload saved settings and results with the refresh button. **Disable monitor** cancels future comparisons and retains previous results. Up to 128 results per environment are kept, with monitored tags retained first.

Enable notifications only after configuring and testing delivery channels. Scheduled checks send a summary when the comparison changes, a new difference appears, a check begins failing or a previous problem clears. Messages include the environment name and counts. They omit image names, digests and raw command output. Delivery is best effort.

## Update or roll back containers

The interactive update form preselects volume backups. For local editor stacks, **Safe update** can guard deployments, including scheduled updates. Review [the backup, health check and rollback steps](insights.md#guard-an-update) before enabling it. Save bind-mounted data separately.

Choose up to eight standalone containers and select **Update** or **Rollback**. Review the confirmation dialog, image pull choice and rollback availability. Updates can interrupt service. Rollback does not restore changes in mounted data. A separately managed Compose or Swarm workload must be updated through its project. Protected, recovery and paused containers are excluded. The server checks the selected IDs and configuration again before changing workloads. Server policy can disable these controls.

## Verify the monitor

With the public `python:3.13-alpine` tag already cached locally, use the following opt-in test. A trusted Buildx executable can be passed as a second argument when the plugin is installed only in a user-specific directory.

```sh
python3 -B scripts/test_updates.py target/release/zentauri
```

The test uses a separate loopback installation, queries the public Python tag manually and on schedule, and checks restart persistence, access restrictions, disabling and unchanged local image state. It has no notification channels configured.
