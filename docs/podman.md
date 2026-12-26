# Optional local Podman connection

This Linux integration registers an existing Podman Unix socket as a [Docker CLI context](https://docs.docker.com/engine/manage-resources/contexts/) for Zentauri. It uses Podman's [Docker compatibility API](https://docs.podman.io/en/latest/markdown/podman-system-service.1.html). The script checks whether the installed Docker CLI can negotiate the API and list containers. It leaves service installation, activation, permissions and the active Docker context unchanged.

Use only a trusted socket. Access grants control over workloads and files available to the account running the Podman service. Prefer rootless Podman and keep its API local. When exposing a second context, review Zentauri grants and ensure installation administrators are trusted on both engines.

## Native Zentauri

Run these commands under the same account as Zentauri, with the Podman service already available. Supply the actual socket path if it differs from the standard rootless location.

```sh
python3 -B scripts/podman_context.py \
  --socket "$XDG_RUNTIME_DIR/podman/podman.sock" \
  --config "$PWD/.zentauri/docker" --name podman-local
DOCKER_CONFIG="$PWD/.zentauri/docker" ./target/release/zentauri
```

Use a dedicated Zentauri Docker configuration. Switching this directory also changes the contexts, CLI plugins and registry credentials visible to the service. Keep the same path for future starts. The script refuses to reuse an existing name with a different endpoint.

## Containerized Zentauri

Only if you want to grant access, add a separate local Compose override file alongside `compose.yaml`. The following example retains the standard Docker socket and adds a rootless Podman socket at a fixed path inside Zentauri.

```yaml
services:
  zentauri:
    volumes:
      - type: bind
        source: ${XDG_RUNTIME_DIR:?Set the rootless runtime directory}/podman/podman.sock
        target: /run/zentauri-podman.sock
        bind:
          create_host_path: false
```

Save this as `compose.podman.local.yaml`. Applying the override recreates the Zentauri container. Use the same Compose files for future updates and keep the new host path stable.

```sh
docker compose -f compose.yaml -f compose.podman.local.yaml up -d --no-build --wait
docker compose -f compose.yaml -f compose.podman.local.yaml exec -T zentauri \
  python3 -B - --socket /run/zentauri-podman.sock --config /data/docker --name podman-local \
  < scripts/podman_context.py
```

In Zentauri choose **Environments → Discover contexts**, then select **podman-local**. Verify inventory and logs using a disposable workload before enabling any changes. The script performs read-only probes against a Docker-compatible endpoint. It cannot certify that the server is Podman. Context activation is explicit and the service still sees its existing Docker environment.

## Limits and verification

Compatibility depends on Docker CLI and Podman versions, host permissions, user namespaces and mandatory access controls. Podman documents Docker API v1.40 compatibility. Newer clients may require a newer API. Test any Compose, metrics, console, networking, registry, file helper and recreation operations separately. Swarm and Docker-specific API features are outside this integration.

`python3 -B scripts/test_podman_context.py` uses the real local Docker socket and a temporary CLI configuration to exercise context registration, repeated verification, rejection of network addresses and collision handling. This test does not run Podman. A live Podman engine is still required to establish compatibility for a deployment.
