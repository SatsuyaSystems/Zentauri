# Audit history and syslog forwarding

Global administrators can open **Audit log** to search and filter events. **Export CSV** downloads every matching event across all pages. The table shows local times and the CSV uses UTC. Zentauri retains the latest 2,000 events in `audit.json` in the data directory. Older entries roll off automatically.

Events include local sign-ins, sign-outs, account changes, Docker operations and GitOps activity. Recorded failures include rejected permissions and failed local sign-ins. Routine inventory and list reads are omitted. Synchronized identity changes, policy decisions, blocked jobs, monitoring incidents and recoveries appear alongside user actions. Treat the log as sensitive because it contains account names, resource identifiers and IP addresses.

## Clear local audit entries

Use **Clear logs** in **Audit log** to remove old local records. This action is available to global administrators signed in through the live web interface outside maintenance mode. Deletion is permanent.

1. Remove any table filters before choosing **Export CSV** if you need a complete record. Store the export privately.
2. Select **Clear logs**. Choose entries older than 7, 30 or 90 days, or choose **All existing entries**.
3. Check the preview count. The selected age applies across **all users and environments**, even when a search or table filter hides events. If the records change before confirmation, refresh the preview and review the count again.
4. For **All existing entries**, type `CLEAR` to confirm the scope. Choose **Clear entries** only when you are ready to delete those records.
5. Check the new `audit.clear` event for the administrator, scope and number removed. The new event remains visible even after clearing all previous entries.

To clear the shared event feed alone, open **Activity → Clear activity** and confirm **Clear all activity**. A global administrator can do this for the selected environment in a browser session outside maintenance mode. Both Activity and Recent activity hide earlier entries for all users, including entries outside the current filter. New events appear normally. The cutoff survives restarts. The audit log records this operation. Container logs, Docker events and historical metrics remain intact.

When you delete audit records, matching Zentauri actions also disappear from **Activity**. Docker events, container output, timeline samples, previous exports, backups and forwarded syslog records are unaffected. For a temporary clean view of one container's output, choose **Logs → Clear view** in that container.

## Enable forwarding on Unix

Forwarding is off by default. Point `ZENTAURI_SYSLOG_SOCKET` at a trusted local Unix datagram socket, then restart Zentauri. For a service with access to the host's local syslog socket, set the following variable in its environment.

```sh
export ZENTAURI_SYSLOG_SOCKET=/dev/log
```

A dedicated collector can instead supply a path such as `/run/zentauri/audit.sock`. The path must be visible to the Zentauri process and the service account must have permission to send datagrams. Containers need access to the socket inside the container. Restrict write access to the socket directory to trusted administrators. To disable forwarding, unset the variable or set it to an empty string and restart the service.

Sign in once and check your collector for the tag `zentauri` and operation `auth.login`. The collector can handle retention and delivery to a remote log service. Zentauri sends only to the configured local socket.

## Message format

Each event produces one datagram with a local syslog timestamp, the tag `zentauri[PID]` and a single JSON object. The [syslog priority](https://datatracker.ietf.org/doc/html/rfc3164#section-4.1.1) is `local0.info` (134) for success and `local0.warning` (132) for failure. A typical message looks like this.

```text
<134>Jan  1 00:00:00 zentauri[812]: {"context":"production","ip":"192.0.2.33","op":"container.start","success":true,"target":"8e0cc7942dbe","time":1767225600,"user":"alex"}
```

`time` is Unix time in seconds. `ip` identifies the connecting peer, which may be a reverse proxy, or `scheduler` for background jobs. Empty `context` and `target` values indicate that the corresponding identifier was unavailable or did not apply.

The exporter selects only these seven fields. It excludes request bodies, passwords, session cookies, webhook tokens and deployment files. It replaces unsupported identifiers, control characters, URL-shaped values and oversized identifiers with `[redacted]`. Avoid putting secrets in names or identifiers. The local audit file and syslog collector have independent access controls.

## Delivery limits

Forwarding starts with new events after startup. Each event gets one non-blocking send attempt. A full, missing or inaccessible socket can drop a message. The local audit history remains available and Zentauri retries the socket path on the next event. It reports send failures to standard error at most once per minute. If the process cannot create its sending socket at startup, it logs an error and disables forwarding until restart. There is no queue, acknowledgement or replay of older entries.
