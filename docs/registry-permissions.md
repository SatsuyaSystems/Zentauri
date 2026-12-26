# Registry permissions on a Docker host

A global administrator can open a registry in **Registries** and turn on **Restrict to selected users and teams**. Check the registry and environment shown above the selection, choose existing accounts or teams and save. An empty selection admits only global administrators. With the switch off, ordinary environment roles apply.

The restriction covers **Pull image** and **Create container** for that registry in the selected Docker context. An environment admin needs a direct selection or membership in a selected team. Team changes apply to the next request, including requests made with personal API tokens. A viewer, Helpdesk user, operator or account limited to selected container IDs gains no new ability. Global administrators retain access. Server image policy, Git-only deployment rules and maintenance controls still apply. Login, logout, registry browsing, access management and advanced workload tools retain their separate global administrator requirements.

## Credentials and image references

By default Docker uses the server account’s credentials or credential helper, shared by its contexts. To use an encrypted profile for an individual pull or an explicitly shared account for a managed deployment, see [multiple registry accounts](access-v1.md#use-more-than-one-account-at-a-registry). Saving an account never grants the user permission to pull. The rule contains no passwords. It applies even to cached images, public registries and requests without credentials. A selected user may still see a Docker error if the registry requires authentication or the credentials have expired. Logging out of the registry leaves the restriction in place. Configure **every context** that can reach the same host, including any aliases.

- Unqualified references such as `alpine` and `team/app` use Docker Hub. Rules for `docker.io`, `index.docker.io`, `registry-1.docker.io` and `registry.hub.docker.com` share a key. The Docker Hub credential key `https://index.docker.io/v1/` also matches.
- Host matching ignores case and normalizes IPv6 spelling, numeric ports and the default HTTPS port 443. Other ports remain separate. Use an explicit domain or a host with a port for private registries. A lowercase single label before a slash can denote a Docker Hub namespace.
- When any rule applies to the environment, non-global admins must use a named image. Bare hexadecimal ID prefixes and raw image IDs cannot prove the registry. Running a named local image with its previous image ID pinned still checks the name, verifies the ID and uses Docker’s no-pull mode.
- These checks govern the requested reference. They do not establish image provenance, block a local image already tagged under another registry or revoke an existing workload. Alternative DNS names, mirrors, other contexts, independent Docker clients and host access require separate controls. Use the server registry allowlist to limit other names and grant access to this host only to trusted administrators.

## API and verification

Send `registry.permissions` to `/api/action` with the Docker context and `args.name`. Use the returned `context` and opaque `version` in the subsequent save. The version is an empty string when no restriction exists. A stale save fails. An administrator can configure a host before the server has credentials.

```json
{
  "op": "registry.savePermissions",
  "context": "default",
  "args": {
    "name": "registry.example.org",
    "context": "default",
    "version": "",
    "restricted": true,
    "users": [],
    "teams": ["Operations"]
  }
}
```

To remove the restriction, refresh the version and submit `restricted` set to false with both lists empty. Rules persist in `access.json`. Removing a user or team clears its selection in the same write. An empty restricted rule stays restricted, including when a name is reused. Review these rules before downgrading to a build that lacks enforcement.

Run `cargo test access::registry::`, then `cargo build` and `python3 -B scripts/test_registry_permissions.py target/debug/zentauri`. The latter runs an isolated HTTP server, disposable users and a fake Docker CLI. It covers authorization, local pins, context boundaries, persistence, audit events and policy interactions without contacting a registry or Docker daemon.
