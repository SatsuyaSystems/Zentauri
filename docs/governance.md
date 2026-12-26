# Fleet governance

Global administrators can monitor and repair the restart policy, CPU limit and memory limit of selected Linux containers. A policy tracks one exact container name on one Docker context or a small [environment group](groups.md). **Monitoring is the default.** Each policy has its own setting for scheduled automatic repair.

[Deployment policies](policy.md) check requests before deployment. Fleet policies compare selected settings of existing containers with the desired values you have explicitly saved. They do not enforce registry trust, inspect images for vulnerabilities or manage Kubernetes and Swarm workloads.

## Start with monitoring

1. Confirm that each target Docker context points to the intended host. Open **Governance → New policy**.
2. Enter a unique policy name such as `web-runtime` and an exact container name such as `nginx-proxy`. Use letters, digits, periods, underscores and hyphens, starting with a letter or digit. Policy names allow up to 64 characters.
3. Choose an environment or a group of one to eight contexts. The same container name must exist in each selected environment. Set the interval between checks from 5 to 1440 minutes.
4. Choose at least one desired value. Leave other fields unchanged. For a first check, select **unless-stopped** as the restart policy and leave automatic repair off.
5. Select **Preview changes**. Verify the environment, container ID, state and proposed changes on every row. Hover over the short ID to see the full ID. If the preview matches your intent, type the policy name and select **Save policy**.

Previewing, saving and **Scan now** only inspect Docker. Use **Refresh policy results** to load the latest scan results. A policy can cover only one container in each context. A container ID can belong to just one policy, including when two contexts point at the same host. Zentauri accepts up to 64 policies.

| Result | Meaning |
| --- | --- |
| Compliant | All selected settings matched during the last scan. |
| Drift | At least one setting differed. The old and desired values appear together. |
| Blocked | A check or repair failed, or a target is ineligible. Review the message and rescan. |
| Unchecked | No result is cached yet. Run a scan or wait for the next scheduled check. |

## Repair safely

Select **Repair** on a single row. Review the host, workload and values again, then type the container name. Zentauri checks the current state and pinned ID, passes only changed options to [Docker container update](https://docs.docker.com/reference/cli/docker/container/update/), then verifies the result. A failed or timed-out operation may have changed the container. Run a fresh scan before attempting another update.

- The restart setting accepts `no`, `always`, `unless-stopped` and `on-failure`. Choosing `on-failure` replaces any existing finite retry count with Docker's default retry behavior.
- CPU limits accept 0.01–256 cores with up to three decimal places. A tight limit can throttle the service.
- Memory limits accept 16–1048576 MiB. Lowering a running container's limit can terminate processes. Check usage and available capacity first. Docker can reject a request when existing swap or reservation limits conflict. Zentauri leaves those settings alone.

Zentauri never starts, stops, recreates or removes containers through governance. It excludes containers labeled `io.zentauri.protected=true`, auto-remove containers, Swarm tasks, non-Linux containers and states other than running, exited or created. Workload updates can affect latency and availability. Test on a disposable workload before enabling repairs on production systems.

## Scheduled repair

Edit a policy, enable **Automatically repair drift on scheduled checks**, preview and confirm. Only selected settings on explicitly bound IDs are eligible. If repair would impose a limit on a running container with unlimited memory or reduce an existing live memory limit, **the entire target requires manual repair**, including any CPU or restart drift on that target.

The scheduler checks for due policies about once per minute. A manual scan restarts that policy's interval. Older results take priority. Each sweep starts at most four repairs and stops taking new work after 15 seconds. A slow operation can finish later. Deferred changes are reconsidered at subsequent checks. Partial fleet updates are possible. Check each environment and the audit log.

Use **Pause automatic repair** to keep monitoring while suspending scheduled updates. Removing a policy leaves Docker settings unchanged. Server-wide `ZENTAURI_GIT_ONLY=1` blocks manual and automatic repairs. Previously enabled policies can resume when this setting is disabled.

## Replacement, recovery and audit

Zentauri saves the exact set of environments and full container IDs in `governance.json` in the private data directory. Group membership changes block application across that policy until the original scope matches again or the policy is edited and reviewed. Recreating a named container blocks repair for that target until you preview and save the new binding. Compose redeployments can replace containers or override live settings. Keep the durable desired state in your Compose source too.

Include `governance.json` in [backups](backup.md). Scan results live in memory. After a restart, the first scheduled sweep may immediately repair drift for previously enabled policies. Restore with `ZENTAURI_MAINTENANCE=1` until you have checked bindings and automation settings. Review **Audit log** for policy changes, manual repairs, scheduled repair attempts and blocked scheduled checks. Successful monitoring scans without changes produce no scheduled repair event.

Run `cargo test --locked governance::` to exercise this workflow with simulated Docker responses and temporary policy storage.
