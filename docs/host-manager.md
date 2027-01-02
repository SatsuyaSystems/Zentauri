# Host Manager

See [Homelab](infra6.md) to schedule a profile, configure game detection, inspect disks and USB devices or allow named host actions.

Open **Host Manager** on the default environment of an unrestricted packaged controller as a global administrator. These controls affect the shared Docker host. Coordinate changes with other users.

## Preview and restore a profile

1. Select the profile and, where required, one to eight running containers. Check each group by application and select individual services. Protected workloads, automatically removed containers and Swarm tasks are ineligible.
2. Select **Preview changes**. Check container names, states, planned actions and limits. Type the profile name exactly and select **Apply profile**. Zentauri rechecks identity and state before making changes.
3. When finished, preview **Normal**. It only attempts to reverse changes it recorded. A missing, replaced, independently restarted or modified resource can be marked **skip**. Review skipped resources manually before confirming. The saved plan is retired after returning to Normal.
4. If a batch fails midway, refresh and preview Normal to inspect remaining changes. Do not retry a stop or manually replace containers until you understand the partial result.

| Profile | Effect |
| --- | --- |
| Gaming | Pauses selected services. They hold their memory, locks and sockets while paused. Clients may time out. |
| Budget | Divides the total CPU limit equally. A budget of 1 core across four containers caps each at 0.25 core. No limit is imposed by default. Existing custom CFS settings can prevent changes. |
| Power Saving | Checks for less than 1% of one core and no established TCP sessions before stopping. The sample is brief. File writes, UDP clients and background activity can still exist. Choose only services safe to stop. |
| Night | Wakes the scheduler to check already due work. It respects configured schedules and approvals. Future jobs keep their original schedules. Returning to Normal cannot undo completed jobs. |
| Maintenance | Suspends Zentauri automation including deployments, repairs, game maintenance and scheduled updates. Manual actions, Docker restart policies, previously started tasks, monitoring and controller backups can continue. |
| Normal | Resumes paused services, restarts services stopped by the profile after storage checks, and restores CPU ceilings. Unlimited CPU is restored using Docker's unlimited CFS quota. |

## Optional hardware snapshot

The helper is a one-shot Linux script. It opens no listener and uses no Docker socket. Run it on the host as an account that can read the relevant sensors and write to the controller data directory.

```sh
python3 scripts/host_metrics.py --root /srv/zentauri
```

Refresh the snapshot in Host Manager. It is marked stale after five minutes. Run the command again for a new measurement. The script replaces a private `host-metrics.json` file atomically. Use a custom installation's actual data folder for `--root`.

- RAM, swap and storage reflect the host and the filesystem containing that folder.
- Temperatures and cumulative energy counters depend on hardware monitor support. GPU board power is a device measurement. The helper maps supported compute processes to Docker cgroups and reports their GPU memory. Per-process energy remains unknown when the driver supplies only a board total.
- To request a drive health check with installed smartmontools, add `--smart /dev/sda` using your own disk. The account must have appropriate device permissions. Prefer narrowly scoped access. A passing SMART result cannot predict every failure.
- Keep host utilities and device permissions outside the controller. No helper is installed automatically.

## Validate a daemon change

Start with a copy of the active daemon configuration. In **Docker daemon configuration**, check the JSON and review the number of running containers. Download the candidate to a private folder. The browser only checks basic structure. Validate the candidate against the actual installed daemon on the host.

```sh
dockerd --validate --config-file candidate.json
python3 scripts/host_metrics.py --root /srv/zentauri --validate candidate.json
```

The second command includes the result and a short file fingerprint in the snapshot. Neither command replaces the active configuration or restarts Docker. Plan a maintenance window, back up the original, verify your console access and apply through your normal host administration process. Restore the original if Docker fails to start.
