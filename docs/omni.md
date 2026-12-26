# Talos provisioning through Sidero Omni

Open **Kubernetes → Omni provisioning** as a global administrator. This view works independently of the [Kubernetes connection](kubernetes.md). It lists existing Omni cluster names and server-approved templates. The demo uses local sample data. An unconfigured server makes no Omni requests.

## Provisioning boundary

**Leave creation disabled unless your infrastructure independently prevents changes to existing resources.** [Omni template sync](https://docs.siderolabs.com/omni/cluster-management/lock-clusters-and-machines) can update resources and unlock existing clusters. The [Omni template API](https://pkg.go.dev/github.com/siderolabs/omni/client/pkg/template#SyncResult) also supports deletion during reconciliation. Between a dry run and sync, another client could create or change the same resources.

Use an externally enforced create-only endpoint that permits the required reads and creations and rejects updates, teardown and deletion. Verify those restrictions independently before enabling creation. Zentauri cannot check the upstream enforcement or make the two requests atomic. A normal Omni account with broad write privileges is unsafe for this mode. If you cannot enforce this boundary, use a read-only service account and leave creation off.

## Server configuration

Mount the files and directory read-only to the server. Use an operator-verified `omnictl` release compatible with your Omni instance. This optional binary and its credentials are supplied by the administrator. The browser cannot supply a path, endpoint, credential, YAML document or CLI option.

| Environment variable | Server-side value |
| --- | --- |
| `ZENTAURI_OMNI_TEMPLATES` | Absolute catalog directory, such as `/etc/zentauri/omni/templates`. Unset to disable Omni. |
| `ZENTAURI_OMNI_CLI` | Absolute path to a trusted executable, such as `/opt/omni/omnictl`. |
| `ZENTAURI_OMNI_ENDPOINT` | HTTPS origin with a trusted certificate. No path, query or embedded credentials. |
| `ZENTAURI_OMNI_KEY_FILE` | Absolute path to a private file containing the raw Omni service account key. |
| `ZENTAURI_OMNI_CREATE_ONLY` | Leave unset for review only. Setting `1` acknowledges external create-only enforcement and enables submission. This flag cannot configure protection in Omni. |

Use regular files and a real directory. Symbolic links at those paths are rejected. Each invocation receives a private temporary home, `OMNI_ENDPOINT` and `OMNI_SERVICE_ACCOUNT_KEY`. Restrict access to server processes and account credentials. See [Sidero's service account guidance](https://docs.siderolabs.com/omni/cluster-management/export-audit-logs) for credential handling. Operators share a service identity in Omni. Zentauri records the administrator, target name and outcome of each review and creation request in its audit log.

Git-only deployment, restricted Compose, required resource limits, a registry allowlist or maintenance mode prevent creation. Maintenance mode also prevents template review.

## Publish a template

Review the selected [Omni machine classes](https://www.siderolabs.com/blog/automatic-cluster-scaling-with-omni) and their infrastructure providers first. Provisioning can incur costs and install Talos on matched hardware. Place one JSON file per cluster in the catalog. For example, `edge.json` could contain the following configuration.

```json
{
  "name": "edge",
  "talos": "v1.14.8",
  "kubernetes": "v1.37.4",
  "controlPlane": { "name": "control", "size": 3 },
  "workers": { "name": "compute", "size": 4 }
}
```

Choose supported versions and existing machine classes for your environment. The name must match the filename stem. Cluster and class names use lowercase letters, digits and internal hyphens, up to 63 characters. Versions use `vMAJOR.MINOR.PATCH`. Choose 1, 3, 5 or 7 control-plane machines and 1–1,000 workers. Files are limited to 64 KiB. Unknown fields, patches, includes and arbitrary resource definitions are rejected.

## Review and submit

1. Select **Review template**. Zentauri renders a private, fixed set of Cluster, ControlPlane and Workers documents and runs [Omni validation](https://github.com/siderolabs/docs/blob/main/skills/siderolabs/SKILL.md) with `omnictl cluster template validate --file cluster.yaml`.
2. Zentauri checks `omnictl get clusters -o json` and requests `omnictl cluster template sync --file cluster.yaml --dry-run`. The [Omni operations API](https://pkg.go.dev/github.com/siderolabs/omni/client/pkg/template/operations) defines dry-run behavior. Verify your installed client supports the flag before use.
3. Check the versions, machine classes, counts and template SHA-256 digest. If creation is enabled, type the exact cluster name and select **Create cluster**. The server requires a single-use review valid for five minutes and bound to the template, generated documents, endpoint and service credential. Validation, inventory and the dry run repeat before the final sync.
4. Check provisioning and readiness in Omni. Failures or timeouts can leave partial changes. Inspect Omni before any retry. Zentauri does not automatically retry, roll back, fetch credentials or change existing clusters. To manage the new cluster, separately configure an approved kubeconfig context.

### Compatibility and testing

Inventory expects COSI JSON records with cluster IDs in `metadata.id` and type `Clusters.omni.sidero.dev` in the default namespace. The dry run must report exactly three creation lines on standard output, beginning with `* creating` or `* would create`. Only the named cluster and its `-control-planes` and `-workers` machine sets are accepted. Unknown formats, missing actions, extra changes and mismatched targets block submission. CLI output is bounded and raw diagnostics are withheld. A different CLI release may require compatibility work.

The automated checks use a simulated CLI and a loopback-only server. They cover inventory, input restrictions, unsafe plans, stale templates, name conflicts, one-use reviews, permissions and audit. They do not verify a live Omni account, a particular `omnictl` release or your upstream enforcement.

```sh
cargo test --locked omni::
cargo build --locked
python3 -B scripts/test_omni.py target/debug/zentauri
```
