# Fleet health and monitoring

Open [Monitoring Pro](infra6.md) for a custom interval, current processes, memory breakdown, peer connections and a combined event timeline.

For the 30-day CPU, memory, restart and event timeline per container ID, see [Daily Docker operations](local-v1.md). The aggregate dashboard chart has a shorter retention period.

Open **Environments** to check authorized hosts side by side. Use the filters to find hosts by name, group, tag or health. The page checks two contexts at a time. **Check health** repeats the inspection. **Discover contexts** refreshes the list of authorized contexts configured on the server. A stopped container alone does not count as an incident.

The dashboard retains up to 24 hours of aggregate CPU and memory samples for each context. Browser refreshes update the live chart. The server persists at most one point every 30 seconds. Gaps larger than three minutes break the chart line. History is pruned when the context is read again. Use a new context name for a replacement host.

## Compare a container over time

Open **Insights → History** on the default environment. Compare equal time windows by immutable container ID. Enable optional six-hour writable layer sampling under **Storage explorer**. See [measurements and limitations](insights.md).

## Connect a Docker host with Zentauri Agent

Open **Environments → Add environment** in a global administrator browser session on the unrestricted Compose installation. The controller connects to the target over TLS 1.3. You do not need to publish the Docker daemon or make the dashboard reachable from the target.

### Prepare the target

Use a trusted Linux Docker host with a stable IPv4 address. Allow the chosen TCP port only from the controller on a private management network or VPN. The default agent port is 9001. Use a Docker-aware firewall and check the effective rules. The controller needs outbound connectivity to that address. Check the clocks on both machines before issuing certificates.

Build the separate image from the matching source checkout on the target machine.

```sh
python3 scripts/build_release.py --agent-only
```

The release script reads the controller version from Cargo.toml. The agent crate has an independent source version. Unchanged agent sources, dependency locks, Dockerfile and platform reuse the recorded local image ID with the new release tag. Changed inputs or a missing image trigger a Buildx build. BuildKit can still reuse unchanged layers on the first run. The local cache file is `target/agent-image.json`. To set a build limit on recent Buildx versions, set `ZENTAURI_BUILD_CPU_PERCENT=60` and optionally `ZENTAURI_BUILD_MEMORY=8g`.

Pending setup commands use the current controller release. Updating the controller does not replace running agents on other hosts. Keep their original identity directory and controller binding when upgrading them.

Alternatively, transfer a saved image for the target architecture over a trusted channel. To create that file on a machine that has already built the image, run `docker image save zentauri-agent:6.0.0 | gzip > zentauri-agent-6.0.0-linux-amd64.tar.gz` for Linux amd64. Confirm its checksum against an independent trusted copy. Then load it on the target.

```sh
docker image load -i zentauri-agent-6.0.0-linux-amd64.tar.gz
```

### Link once

1. Choose an unused environment name, the target host's IPv4 address and the published port. Review existing access grants before choosing a name.
2. Select **Generate install command**. Zentauri creates a unique client key locally. Only the public certificate is embedded in the command. **Resume setup** brings you back to an unfinished link.
3. Run **Copy command** on the trusted target using Docker privileges. The command starts a bridge container, binds the chosen host address and stores its identity under `/srv/zentauri/agent`. It also prints the public agent code. To retrieve it again, run `docker exec zentauri-agent zentauri-agent code`.
4. Copy the complete `zt1.` code from that terminal. Paste it under **Verify the agent** and choose **Verify & connect**. The controller validates the agent identity and tests the Docker connection before creating a persistent Docker context.
5. Open **Environments**, check the endpoint and health, then select **Switch**. Review team grants and resource access. You can inspect certificate fingerprints by selecting the agent endpoint.

### Protect the identity

The agent has no unauthenticated registration route. It validates the client certificate and checks the exact pinned certificate before opening the Unix socket. Plain HTTP, clients without the paired private key and other controller identities cannot use that connection. Multiple authorized users and requests can share one controller. The pairing identifies a cryptographic credential. A clone with the same private key can act as that controller.

Keep `/srv/zentauri/docker` on the controller and `/srv/zentauri/agent` on the target private. The controller Docker directory holds context private keys and pending setup files. Its offline archives can include those credentials. The target directory holds the server key and the original binding. Protect backups of both independently. Never paste a private key in the agent code field. Treat a connected controller as a privileged administrator of the target host. See [Docker daemon access protection](https://docs.docker.com/engine/security/protect-access/).

### Disconnect, replace or recover

Stop and remove the target agent before removing its controller entry. To immediately revoke access, block the port and stop the agent. **Disconnect** deletes the matching local Docker context and its managed credentials. It leaves containers, volumes and the target identity in place. Dropping the controller connection cannot invalidate copies of its credentials. Discarding an unfinished setup also leaves any target container in place.

Recreating the container with its original state and settings keeps the original binding. A different owner or host address will fail startup. There is no remote takeover or reset. For a replacement controller, changed address, lost credentials or certificate rotation, retire the old connection, keep a protected offline copy of the old identity if needed and provision an empty agent directory on the target. Use a fresh environment name and generate a new command. Recheck all permissions, automation and stack records before resuming management. Plan rotation before either certificate expires, within five years of setup.

If connection fails, check the exact address, published port, firewall, system clock, socket permissions and image tag. Look at `docker logs zentauri-agent` on the target. Check for an existing identity before trying to start a new agent. Never disable certificate verification to resolve an error.


## Collect without an open browser

`ZENTAURI_MONITOR_CONTEXTS` accepts a comma-separated list of up to 64 Docker context names. The supplied Compose file selects `default`. The native executable has no contexts selected by default. Set an empty string to disable background reads. Only list known, trusted Docker environments accessible from the service.

After administrator setup, the worker waits one minute between sweeps and reads each selected context sequentially. A slow or unreachable context can delay subsequent readings. Concurrent inventory requests share in-flight data. Maintenance mode suspends the worker.

Changes in the observed health state appear in Activity and the [audit log](audit.md). The optional syslog export receives the same events. Alerts include an unreachable engine, incomplete inventory, unhealthy containers, restart loops, dead containers, or aggregate container CPU or memory at 90% of host capacity or higher. These are point-in-time measurements. A recovery is recorded once the problem clears. An initial healthy reading does not produce an audit entry.

## Optional metrics export

Set `ZENTAURI_METRICS_TOKEN_FILE` to an absolute path to a private file containing an independent random bearer token, 32 to 1,024 printable ASCII characters without spaces. Use a secret manager and mount only that file read-only. Configure at least one monitored context and restart the service. When disabled, the endpoint returns HTTP 404. Missing, duplicate or incorrect authorization is rejected.

A Prometheus scrape job can use the following configuration behind the HTTPS gateway. Use a trusted certificate or supply the trusted CA for a private deployment. Keep access within a trusted management network. The optional OIDC gateway requires a separate private scrape path because it requires a browser session on every route.

```yaml
scrape_configs:
  - job_name: zentauri
    scheme: https
    metrics_path: /metrics
    scrape_interval: 60s
    authorization:
      type: Bearer
      credentials_file: /run/secrets/zentauri-metrics
    static_configs:
      - targets: ["console.example.org:8443"]
```

Metrics expose selected context names and aggregate values only. Scraping reads a cache. It never runs Docker commands. The first collection may take over a minute. Check the sample timestamp for freshness.

| Metric | Measurement |
| --- | --- |
| `zentauri_monitored_contexts` | Total selected contexts |
| `zentauri_engine_up` | 1 for a successful inventory, 0 for an inaccessible engine |
| `zentauri_sample_timestamp_seconds` | Last attempted collection, Unix seconds |
| `zentauri_containers` | Total containers |
| `zentauri_containers_running` | Running containers |
| `zentauri_containers_unhealthy` | Containers marked unhealthy, restarting or dead |
| `zentauri_container_cpu_ratio` | Aggregate CPU divided by host logical CPU capacity |
| `zentauri_container_memory_bytes` | Aggregate Docker-reported container usage |
| `zentauri_host_memory_bytes` | Docker host memory capacity |

The exporter omits resource gauges for incomplete measurements and omits container counts for unreachable engines. The liveness probe at `/healthz` checks the HTTP service independently of engine availability.
