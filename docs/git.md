# Private Git repositories

Zentauri can fetch a private HTTPS repository on behalf of its global administrators. Choose an encrypted credential from **Settings → Git credentials**, use an operator-managed file or leave both unset for public repositories. See [Personal and shared credentials](stack-v1.md#personal-and-shared-credentials) for the UI workflow. Personal credentials are for the owner's manual requests. Shared credentials can also authorize automation.

Trust every administrator and everyone who can modify a deployed branch. Compose files can control the server and Docker host. Protect branches, require reviews and restrict each token to read access to one repository. Operator-managed credentials apply across Docker contexts and branches for their exact repository URL. They do not create user or team access rules.

## Configure the service

This section describes the optional file-based provider. A selected UI credential takes precedence.

1. Install a current Git CLI with HTTPS and the native `credential-store` helper. Use a provider account or deploy token that supports HTTPS username and password authentication. Supply the username your provider requires and the token as its password.
2. Provision a private JSON file through your secret manager. Keep it outside the checkout, web root and Zentauri data directory. Use an absolute path to a regular file, up to 1 MiB. On Unix, grant the service account read access with mode `0400` or `0600`. Symbolic links and files with multiple hard links are rejected. In a container, mount it read-only at the path visible inside the container.
3. Set `ZENTAURI_GIT_CREDENTIALS_FILE=/run/secrets/zentauri-git.json` in the Rust service environment and restart the service. Put only a path in the environment. If the server requires a private certificate authority, set `GIT_SSL_CAINFO` to an absolute path to a trusted PEM CA bundle readable by the service. Include any public roots needed for other Git servers. Certificate verification remains enabled.

The following example uses placeholders. Replace them using your secret manager.

```json
[
  {
    "repository": "https://git.example.org/platform/web.git",
    "username": "deploy-reader",
    "token": "REPLACE_WITH_REPOSITORY_READ_TOKEN"
  }
]
```

Add one object per URL. Use exactly the three keys shown. Usernames and tokens must contain 1–8192 visible ASCII characters with no spaces. Usernames cannot contain a colon. Supply raw values and let Zentauri handle escaping.

## Matching and rotation

Copy the provider's final HTTPS clone URL into both the file and the deployment form. The match includes the path, its case, the optional port and any `.git` suffix. Authenticated requests reject redirects. Use a lowercase DNS hostname or IPv4 address, an optional decimal port and slash-separated path segments containing letters, digits or `-_.~`. Omit credentials, query strings, fragments, escapes, duplicate slashes, dot segments, trailing slashes and wildcards. With the file-based provider, URLs without an exact match use anonymous access. Selecting a mismatched UI credential blocks the request.

Use **Check connection** in the deployment editor to list supported branches and tags. Select a reference or enter its short name, such as `main` or `release/stable`. Tags use a detached checkout. A tag sharing its name with a branch is unavailable. The list includes up to 10,000 supported references and a maximum of 4 MiB of Git output. Submodules are skipped. Tag deployments are unavailable when external change approvals require a branch. Protect any selected tags against rewriting. Polling a mutable tag can deploy a replacement commit.

Open **Stacks → Git sources** to search the current environment by deployment, repository or reference. **Check connection** compares the latest remote commit with the deployed commit without applying changes. **Open stack** leads to its services. **Configure → Webhook → Disable webhook** revokes the active URL immediately while keeping the polling configuration. Changing the repository, branch, tag or Compose path invalidates the existing webhook. Generate a replacement after saving the change. Each new checkout has a separate directory. For persistent data use named volumes or set up [stable project paths](stack-v1.md#keep-bind-paths-stable).

To rotate a token, atomically replace the file while preserving its private permissions. Zentauri checks the file at startup and reads it again before each clone or branch check. A malformed record, duplicate URL or unreadable file blocks startup or subsequent Git requests until corrected. Revoke the old token at the provider after verifying the new one. Changing an environment variable or an individual file bind mount may require a service restart or container recreation.

## Credential handling

The Rust service passes Git a clean repository URL. It configures [Git's path-aware helper](https://git-scm.com/docs/gitcredentials) and [redirect handling](https://git-scm.com/docs/git-config#Documentation/git-config.txt-httpfollowRedirects) for that operation only. One credential goes into a temporary [Git credential store](https://git-scm.com/docs/git-credential-store) with a private home directory. On Unix the directory has mode `0700` and the file has mode `0600`. The original file stays unchanged. Tokens are omitted from API responses, logs, command arguments, process environment and cloned repository configuration.

The optional operator file and temporary Git credential store contain plaintext secrets. Saved UI credentials use the installation encryption key. Use a dedicated service account and a private memory-backed temporary directory through `TMPDIR`. Keep that directory outside the web root, checkout and backups. Normal completion and failure remove the temporary copy. A forced process termination or filesystem failure can leave a `zentauri-fetch-*` directory. Inspect stale copies while the service is stopped. Protect backups of private source code separately. The temporary Git home and credential settings are excluded from Compose processes. A trusted Compose file can still request access to files on the Docker host. Restrict host access independently.

To check matching offline, run `cargo test --locked deploy::tests::private_git_uses_exact_project_and_an_isolated_native_helper`. It uses synthetic credentials and a local helper without contacting a repository.
