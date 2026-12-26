# Kubernetes and Helm

Kubernetes is opt-in. Only global Zentauri administrators can use it, including inventory and logs. All administrators share the credentials in the selected kubeconfig context. The cluster sees that identity. Zentauri records the administrator, operation, scoped context and target in its audit log for changes and pod log requests.

## Connect a cluster

1. Prepare a dedicated [kubeconfig](https://kubernetes.io/docs/concepts/configuration/organize-cluster-access-kubeconfig/) containing only approved contexts. Keep their names stable. A kubeconfig can invoke executable credential plugins, so accept files only from trusted operators.
2. Make the file readable by the server, preferably through a read-only mount. Set `ZENTAURI_KUBECONFIG` to its absolute path **inside** the server. Unset the variable to disable access. Zentauri ignores the ambient default context and only accepts a named context from this file.
3. Optionally mount a trusted directory of packaged charts and set `ZENTAURI_HELM_CHARTS`. Review the charts and their dependencies before publishing them. Keep this directory read-only to the service.
4. Restart Zentauri, open **Kubernetes**, then verify the context and active namespace before making changes.

For example, merge these settings into your existing Compose service, keeping its current data and Docker mounts.

```yaml
services:
  zentauri:
    environment:
      ZENTAURI_KUBECONFIG: /etc/zentauri/kubeconfig
      ZENTAURI_HELM_CHARTS: /etc/zentauri/charts
    volumes:
      - ./cluster/config:/etc/zentauri/kubeconfig:ro
      - ./cluster/charts:/etc/zentauri/charts:ro
```

The project image includes `kubectl` and `helm`. For a native installation, install compatible versions on the service's trusted `PATH`. Provide a writable temporary directory. Each request gets a private temporary home. CLI processes inherit the server's executable search path and receive a clean environment with Helm plugins and kuberc disabled. Use embedded certificate data or mount referenced files where the kubeconfig expects them. Plugins requiring ambient cloud credentials, a login prompt or a user home directory may fail.

## Choose permissions

Grant the service account only the permissions it needs. Listing active namespaces requires cluster-wide namespace list access. Grant namespaced list access for the resource groups you need. Add pod reads and `pods/log` access for logs. Changes need the matching Kubernetes verbs, including scale subresource access for scaling, workload patches for restarts, and namespace patch access for Pod Security labels. Helm also needs access to its release records, which can include sensitive values. Limit that access to explicitly approved namespaces.

Workload creation can grant indirect access to secrets, service accounts and hosts. Enforce admission policies in the cluster and only accept trusted manifests, chart packages and overrides. The namespace picker cannot constrain the resources a privileged chart can create. A connected administrator can also change the namespace security labels if the cluster permits it.

Zentauri makes Kubernetes and Helm read-only whenever Git-only deployment, restricted Compose, required limits or a registry allowlist is active. These settings correspond to `ZENTAURI_GIT_ONLY=1`, `ZENTAURI_RESTRICT_COMPOSE=1`, `ZENTAURI_REQUIRE_LIMITS=1` and a configured `ZENTAURI_REGISTRIES`. The demo uses read-only fixtures in the browser.

## Inspect and change resources

Inventory includes Deployments, StatefulSets, DaemonSets, pods, Services, Ingresses, NetworkPolicies, persistent volume claims and resource quotas. The Events view shows up to 100 recent events with reasons and targets. Inventory omits raw manifests, environment variables, annotations, Helm values and event messages. **Container logs may contain credentials.** Logs are limited to the last 300 lines and 256 KiB for one container.

Scale a Deployment or StatefulSet from 0 to 10,000 desired replicas. The previous replica count must still match. Restart requests use the workload's rollout strategy and also support DaemonSets. Check readiness afterwards. A successful request means the cluster accepted the change.

**Set quota** opens an editable [ResourceQuota](https://kubernetes.io/docs/concepts/policy/resource-quotas/) manifest. Pod Security controls set the namespace's `enforce`, `audit` and `warn` labels to either `baseline` or `restricted`. Changing all three can block new pods or reduce protection. Review [Pod Security Admission](https://kubernetes.io/docs/concepts/security/pod-security-admission/) before changing an existing namespace.

### Apply YAML

Separate documents with `---`. A submission can contain up to 50 resources and 512 KiB. Each resource must have a unique kind and name pair. Omit the namespace or use the selected namespace in every document.

| API | Supported kinds |
| --- | --- |
| `apps/v1` | Deployment, StatefulSet, DaemonSet |
| `v1` | Service, PersistentVolumeClaim, ResourceQuota, ConfigMap |
| `networking.k8s.io/v1` | Ingress, NetworkPolicy |
| `batch/v1` | Job, CronJob |

Review the YAML and the resource names returned after the [server-side dry run](https://kubernetes.io/docs/reference/kubectl/generated/kubectl_apply/). Type the namespace to confirm. The review is bound to the context, namespace, original YAML and normalized documents for up to ten minutes. Re-run the review after edits or a server restart. Zentauri repeats the dry run before server-side apply, uses the `zentauri` field manager and never forces conflicts. Multiple resources can be partially applied. Refresh before retrying.

### Helm releases

Helm lists up to 500 releases and shows up to 100 revisions. Install and upgrade accept only regular `.tgz` files in the server catalog. Supply up to 256 KiB of optional values YAML. Avoid secrets in values. Helm persists release data in the cluster. Type the release name to confirm.

- [Install](https://helm.sh/docs/helm/helm_install/) skips CRD installation. Provision required CRDs separately.
- [Upgrade](https://helm.sh/docs/helm/helm_upgrade/) resets old values. Re-enter every override you need.
- [Rollback](https://helm.sh/docs/helm/helm_rollback/) requires a nonempty catalog and a prior install or upgrade recorded by this Zentauri installation. Zentauri compares the stored digest against the historical rendered manifest before requesting rollback. Retain the `helm/` directory under `ZENTAURI_DATA` in backups. It holds digests only. Release records and configuration remain sensitive, so protect them against unauthorized writes.

Hooks are disabled for all three operations. A rollback can restore resources from a package that has since left the catalog. Clearing the catalog disables Helm changes. Verify release state after any failure or timeout, including failures writing a rollback record.

## Verification

CLI output is capped at 12 MiB. Kubernetes commands time out after 60 seconds and Helm commands after 190 seconds. Zentauri runs at most six cluster commands concurrently and serializes changes. Error responses suppress raw CLI diagnostics to protect cluster data.

To exercise the API without cluster access, build a local binary and run the isolated loopback test. It gives the process a temporary configuration and a private executable path containing only simulated Kubernetes and Helm commands.

```sh
cargo test --locked kube::
cargo build --locked
python3 -B scripts/test_kube.py target/debug/zentauri
```

For an additional compatibility check, supply the paths to trusted local `kubectl` and `helm` executables. The second test launches a temporary HTTP server bound to loopback, generates a kubeconfig pointing to it and builds a local fixture chart. It ignores any existing kubeconfig. It was exercised with kubectl 1.37.4 and Helm 3.19.0.

```sh
python3 -B scripts/test_kube_cli.py target/debug/zentauri "$(command -v kubectl)" "$(command -v helm)"
```

This runs the actual clients through resource discovery, filtered inventory, log requests, namespace labels, restart and scale, multi-document YAML review and apply, Helm packaging, rendering, install, upgrade, history and rollback. The fixture checks dry-run parameters and holds resources and Helm release records in memory. It does not simulate cluster schema validation, admission controllers, RBAC, TLS, scheduling or workload readiness. Validate those separately in your own staging environment.
