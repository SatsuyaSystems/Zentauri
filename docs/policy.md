# Deployment policies

Only grant global administrator access to people you trust with control of the Docker host. Review repositories, dependencies and future changes before enabling Git deployments, polling or webhooks. These optional checks help trusted operators catch configuration mistakes. **They provide no security boundary for untrusted Compose files or tenants.**

## Enable checks

Set environment variables on the Rust service and restart it. All settings are optional and apply across the server's Docker contexts. For example, a team that publishes prebuilt images to a private registry might use the following configuration.

```sh
export ZENTAURI_GIT_ONLY=1
export ZENTAURI_RESTRICT_COMPOSE=1
export ZENTAURI_REQUIRE_LIMITS=1
export ZENTAURI_REGISTRIES=registry.example.org:5000,ghcr.io
```

| Variable | Effect |
| --- | --- |
| `ZENTAURI_GIT_ONLY=1` | Allow stack deployments from Git only. Block direct container creation, editor deployments, non-Git redeployment and rollback. Revert changes in Git to restore a previous version. |
| `ZENTAURI_RESTRICT_COMPOSE=1` | Apply the Compose restrictions below. Also block selecting the host network when creating a standalone container. |
| `ZENTAURI_REQUIRE_LIMITS=1` | Require positive CPU and memory limits for every service and both fields on standalone container creation. This checks for explicit limits. It sets no fleet-wide quota. |
| `ZENTAURI_REGISTRIES` | Limit image references for container creation, pulls, [image update checks](images.md), Compose services and image mounts to the listed registries. An unset or empty value permits any registry. |

Use `0` or unset a toggle to disable it. Invalid registry entries and invalid values for the restriction or limits toggles prevent startup. The browser demo simulates deployments without calling the Docker engine or these checks.

## Registry matching

List exact hosts separated by commas. Include the port when the image reference specifies one. Omit schemes, path prefixes, wildcards and credentials. Host matching ignores ASCII case. A different port or subdomain requires another entry.

Zentauri follows [Docker image naming](https://docs.docker.com/reference/cli/docker/image/tag/) and [registry normalization](https://github.com/distribution/reference/blob/main/normalize.go) for common references. Both `nginx:stable` and `team/api:v1` refer to `docker.io`. Zentauri treats `index.docker.io` as its legacy alias. For internal registries, use a qualified domain name or an explicit port, such as `registry:5000/team/api`. A bare lowercase namespace such as `registry/team/api` uses Docker Hub. The allowlist rejects bare image digests and ambiguous ID-like references.

Registry matching checks the requested name. A matching name does not prove the provenance of a cached image, verify signatures or constrain redirects, mirrors or network traffic. Pin reviewed images by digest and enforce trust at the registry and engine as needed.

## Compose checks

With any restriction, resource limit requirement or registry list enabled, Zentauri runs [Docker Compose config](https://docs.docker.com/reference/cli/docker/compose/config/) with `--format json` before applying the project. This includes manual saves, redeployments, polling, webhooks and rollbacks. Unsupported or invalid JSON, output above 8 MiB and validation lasting more than 30 seconds reject deployment. The resolved JSON can contain secrets. Zentauri processes it in memory and keeps it out of command diagnostics. Protect the original Compose files, revision directories and backups separately.

- All three checks reject jobs and pre-start containers. Restricted mode and registry filtering require an image per service and reject builds, external providers and model downloads.
- Restricted mode rejects privileged containers, Docker API socket injection, added capabilities, devices and GPU requests, shared host namespaces, custom runtimes and lifecycle hooks. Security options are limited to enabling `no-new-privileges`.
- Restricted mode permits project-local volumes and temporary memory mounts. Bind mounts, external volumes, volume driver options, configs and secrets are rejected. Networks must use the bridge driver without external resources or driver options. Explicit network modes are limited to `bridge` and `none`.
- Resource checks accept service-level `cpus` and `mem_limit`, or `deploy.resources.limits.cpus` and `deploy.resources.limits.memory`. Verify effective enforcement on the target engine.

For example, the following service uses explicit limits and an approved registry from the sample configuration. Replace its image with one your team has published.

```yaml
services:
  web:
    image: registry.example.org:5000/team/web:v1
    cpus: "0.5"
    mem_limit: 128m
    restart: unless-stopped
    ports:
      - "127.0.0.1:8181:80"
```

## Operational limits

Compose resolves variables, files and includes before Zentauri can inspect the resulting model. The subsequent deployment reads the project again. Protect the service's filesystem, Docker credentials, Git branches and webhook URLs. Published ports, application behavior, existing volumes and future Compose features require separate review.

These admission checks do not change existing resources. Independent [runtime policies](governance.md) can monitor and optionally repair CPU, memory and restart settings on explicitly selected containers. Starting or restarting existing containers and making changes directly through Docker bypass deployment validation. Test policies on a disposable environment before enabling them across production contexts.
