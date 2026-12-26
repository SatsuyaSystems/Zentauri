# Git deployment approvals

An operations team can export approved changes from its IT service management system to a private JSON file. Zentauri checks that file for manual Git deployment, redeployment, webhook and polling requests. The operator owns this file. Application users cannot issue approvals in the web interface.

Enable both settings in the server environment and restart the service.

```text
ZENTAURI_GIT_ONLY=1
ZENTAURI_CHANGE_FILE=/run/changes/approved.json
```

Mount the parent directory read-only into the server. Keep it separate from application state, the source tree and all managed workloads. Restrict write access to the trusted publisher. Replace the file atomically within the directory so the service sees revocations. Use a regular file owned by the service account, mode `0400` or `0600`, up to 1 MiB, with no symbolic or hard links. Use an empty array to freeze all new deployments.

## Export format

The following example uses a fictitious repository, ticket and commit. Supply the entire lowercase Git commit ID, an exact HTTPS repository URL in the [credential matching format](git.md#matching-and-rotation), and explicit timestamps with a timezone. The ticket supports up to 80 ASCII letters, digits, hyphens, underscores and periods.

```json
[
  {
    "ticket": "CHG-1082",
    "context": "default",
    "stack": "storefront",
    "repository": "https://git.example.org/platform/storefront.git",
    "branch": "main",
    "file": "compose.yaml",
    "commit": "0123456789abcdef0123456789abcdef01234567",
    "start": "2027-01-15T22:00:00Z",
    "end": "2027-01-15T23:30:00Z"
  }
]
```

The service checks the actual commit after checkout. Exactly one grant must match all fields at the current time. The start is inclusive and the end exclusive. The service rechecks the grant after Compose validation. A missing, malformed, expired or ambiguous grant blocks deployment. Automatic updates must also satisfy the stack's recurring UTC window. The settings file must be valid at startup. The revision history shows the accepted ticket and the full commit on hover.

## Operating limits

- Existing containers continue to run after a grant expires. A grant can allow repeated redeployments during the window. Removing it cannot interrupt a deployment that already passed the last check.
- Git-only mode prevents a direct rollback. Revert on the trusted branch and approve the resulting commit. Use immutable image digests, reviewed Compose files and controlled inputs. A commit ID does not cover mutable image tags, data, environment variables or external dependencies.
- These approvals govern Compose deployment. Resource removal and lifecycle operations retain their existing permissions. Restrict administrator access separately. Review the [policy coverage](policy.md).
- A webhook can trigger a clone before the grant is evaluated. Protect webhook URLs and limit request rates. Keep clocks synchronized.

Run `python3 -B scripts/test_gitops.py target/release/zentauri` to check approvals, an unapproved branch update, revocation during validation, history and a missing export against a temporary private Git repository.
