# Fleet health and monitoring

For the 30-day CPU, memory, restart and event timeline per container ID, see [Daily Docker operations](local-v1.md). The aggregate dashboard chart has a shorter retention period.

Open **Environments** to check authorized hosts side by side. Use the filters to find hosts by name, group, tag or health. The page checks two contexts at a time. **Check health** repeats the inspection. **Discover contexts** refreshes the list of authorized contexts configured on the server. A stopped container alone does not count as an incident.

The dashboard retains up to 24 hours of aggregate CPU and memory samples for each context. Browser refreshes update the live chart. The server persists at most one point every 30 seconds. Gaps larger than three minutes break the chart line. History is pruned when the context is read again. Use a new context name for a replacement host.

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
