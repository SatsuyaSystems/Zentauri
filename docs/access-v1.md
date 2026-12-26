# Resource access, account security and OpenID Connect

Use [Users & teams](#/users-teams) to decide who can work on a resource. Use [Settings](#/settings) to configure sign-in and control access to Docker tools. The global administrator manages both. For routine operations, a separate local account with one project grant limits how much a mistaken action can affect.

## Give someone access to one stack

For example, Alex needs to read logs and restart a project called `site`. Alex does not need the Compose source, registry credentials or permission to delete containers.

1. In **Users & teams**, choose **Add user**. Enter Alex’s username and a unique password of 12 to 1,024 characters. Leave global administrator access off and leave the environment role unassigned. Save the user.
2. To grant several people the same access, create a team and add the local accounts. Check any existing grants on the team and its environment groups before adding members.
3. Return to **Users & teams → Resource access**. Verify the environment name. Choose **stack · site** under **Share a resource**. Compare the displayed ID prefixes with the intended containers.
4. Choose **Operate** for Alex or the team. Select **Save resource grants**. Open **Current grants** to review the saved rule.
5. Sign in as Alex in a separate private window. Confirm that only the intended resources appear, logs work and destructive controls are absent. Review an actual restart only during an approved interruption.
6. To withdraw access, edit the grant and select **No direct grant** for Alex. Preserve any other users or teams that should retain access. To remove the entire rule, use **Remove** on its row. Check inherited grants if Alex still has access.

**Existing permissions matter.** A resource grant adds privileges. An existing environment administrator can retain broader access through a direct role, team or group. To limit an existing account, open **Restrict existing roles**, select the user and choose **Limit to shared resources**. This applies to the selected environment. Without a grant the restricted inventory is empty. **Restore environment roles** reactivates inherited permissions.

Legacy container ID restrictions take precedence. Review them before creating a grant that appears ineffective. An interface label filter or a hidden table column never changes authorization. Global administrators cannot be restricted with resource grants. The server checks authorization on every action, so an open tab can show stale information after a revocation. Refresh it before using the next action.

## What each level permits

| Target | View | Operate | Owner |
| --- | --- | --- | --- |
| Container | Inventory, logs, statistics and standard inspection | Start, stop, restart, pause and resume | Also update eligible standalone CPU, memory and restart settings |
| Compose stack | Assigned member containers and their diagnostics | Member controls and stack lifecycle actions | Also redeploy an eligible saved editor stack and optionally change one service’s limits or restart policy |
| Local volume | Assigned inventory entry | Unavailable | Create a server-side backup |
| User-defined bridge network | Assigned inventory entry | Unavailable | Connect or disconnect a running standalone container on which the same account has an explicit container Owner grant |

**Owner** gives specific additional actions. Grant management, unrestricted editing, terminal access, deleting arbitrary resources, downloading a delegated volume archive and restoring a volume require separate authority. A deployment owner cannot submit arbitrary Compose YAML through the delegated action. Logs and diagnostics can still contain application secrets. Review the workload before sharing read access.

Users with an Owner grant open [Stacks](#/stacks) and expand the matching row under **Shared with me**. Check the impact, supply any optional values and type the resource name exactly. Disconnecting a network can interrupt active traffic. Updating a live limit may affect a running application immediately. A volume backup reads live files. Quiesce a database or use its own backup tools when transactional consistency matters.

An owner can redeploy only eligible editor projects. Imported projects, Git sources, pending deployments and change-controlled projects require an administrator. The server checks current members, service counts and the restricted Compose policy. It rejects custom container names and unexpected network or volume identities. Saving changed service limits adds a managed override and clears the prior deployment webhook. Review the new revision and explicitly reissue any required webhook.

## When Docker replaces a resource

Zentauri records the full container or network ID. A stack grant records the exact member IDs. A local volume is identified by its name and Docker creation timestamp, because named volumes do not expose an equivalent container ID. Avoid immediately reusing volume names, particularly when timestamps have only second-level precision. Revoke a volume grant before recreating the volume.

A replacement with a different identity needs a new review. **Identity changed or missing** signals that a resource changed since approval. Compare current IDs, service names and scope before reassigning the rule. A successful delegated stack deployment refreshes that grant’s member IDs after checking the deployment. If the post-deployment check fails, an administrator must reconcile access and verify the actual workload before retrying.

Protected resources, one-off Compose jobs and Swarm-managed containers are excluded from sharing. Networks must be user-defined bridges. Volumes require a usable creation time and the local driver. A restricted snapshot omits unrelated resources, environment-wide events, deployment definitions, registry lists, host volume mountpoints and image inventories. It still exposes limited host context and details of the selected workloads.

## Change a password or session duration

A local user opens **Settings → Account security → Change password**, enters the current password and confirms the new one. Success ends all sessions for that account and revokes its personal API tokens. Update any authorized integrations with newly issued tokens. External users change passwords through their identity provider.

Global administrators can open **Session and Docker access policies**. The default browser lifetime is 720 minutes. Choose 5 to 10,080 minutes and select **Save access policies**. Reducing the limit also shortens current sessions, counted from their original issue time. Increasing the limit affects future logins. Restarting the process clears in-memory sessions.

Three independent switches control access to advanced features.

- **Exec console** permits a new interactive process in an eligible container. The selected shell must exist in the image.
- **Attach to the main process** permits a connection to the existing main process. Its input mode and terminal configuration determine whether typed input works. Sending input can affect the application.
- **Advanced workload edits and Docker tools** controls advanced mutations including live edits, container recreation and advanced Docker operations. Basic lifecycle actions still use their own role checks.

The switches restrict existing authority. Enabling one never grants a user global administration. Maintenance, Git-only deployment mode and restricted Compose policy block interactive access. Registry and limit policies can restrict edits independently of Exec or Attach. Read-only diagnostics remain available when permitted. Test the desired controls with a disposable container and the intended account.

## Connect a native OpenID provider

Zentauri supports one native OpenID Connect issuer using an OAuth 2.0 authorization code, PKCE with S256 and a confidential client. The alternative [trusted proxy integration](sso.md) has its own identity format and settings. Avoid mapping the same local username through two different identity providers.

1. Keep a working local global administrator for recovery. Create an existing Zentauri team with the minimum required access.
2. Serve the app through [HTTPS](https.md). Set `ZENTAURI_SECURE_COOKIE=1`, enable the installation key and preserve the original host and port through the reverse proxy. Use the same public origin throughout sign-in.
3. Register a confidential client with the provider. For the example origin `https://docker.example.org`, register exactly `https://docker.example.org/api/oauth/callback`. Enable Authorization Code, S256 PKCE and OpenID discovery. The issuer, key and token endpoints must be accessible from the Zentauri server. The browser needs access to the authorization endpoint.
4. For a private issuer CA, mount its public PEM certificate read-only and set `ZENTAURI_OIDC_CA_FILE` to its absolute path inside the service. This adds trust to the OpenID client only. Supply a regular file up to 128 KiB without symlinks. The certificate must match the provider’s chain. Leave the variable unset for publicly trusted issuers.
5. Open **Settings → Account security → OpenID Connect**. Enter the issuer URL exactly as advertised, the client ID and the secret. The browser origin sets the callback base. Use **Add mapping** for each authorized subject.
6. Map each exact provider `sub` claim to a unique Zentauri username and one existing team. Obtain the identifier for this specific client from the provider. An email address, preferred username or group name does not substitute for the subject. Up to 512 mappings are accepted.
7. Save, leave the local administrator session open, then choose **Sign in with OpenID Connect** in a private browser. Verify the correct permissions in that second session. A saved configuration alone does not establish that the issuer is reachable.

The login attempt has a five-minute, single-use state bound to the browser. Zentauri verifies the ID token and nonce before using the mapped identity. If the user is unknown, the issuer differs, or the provider reports a conflicting client, the login fails. The application stores the client secret encrypted and does not send it back to the settings form. Supply the secret again when saving changes.

Saving a new mapping or disabling native OpenID cancels pending sign-ins, ends existing native OpenID sessions and clears the corresponding synchronized team memberships. A successful later login reapplies the configured team. Removing an account at the provider alone does not immediately terminate an already issued Zentauri session. For an urgent revocation remove the mapping, save, and review direct grants, teams and any other accounts.

## Use more than one account at a registry

In **Settings → Account security → Registry accounts**, create a personal profile for interactive pulls. A global administrator can choose **Share with authorized administrators** to make an account eligible for background stack deployment. A shared account can be used by other authorized administrators, so prefer a narrowly scoped pull-only token.

- Choose Docker Hub, GitHub Container Registry, GitLab.com, Azure Container Registry, Amazon ECR, Harbor or a custom registry. Enter an exact host with an optional port. A repository path belongs to the image reference.
- Give profiles distinguishable names, such as **Read-only production** and **Developer pulls**. Save the username and password or access token. ECR uses username `AWS` and a current authorization password. Rotate expiring credentials before a deployment.
- In **Pull image**, select the desired profile and verify the image registry. The selected credential applies to that pull through a temporary private Docker configuration. Existing Docker logins remain unchanged.
- Choose only a shared profile for a managed deployment that should continue without an interactive user. Check the [registry permissions](registry-permissions.md) and server admission rules independently.
- To rotate, select the existing account and save the new secret. A different username, host or sharing mode requires a new profile. Reassign dependent deployments before removing the old account.

The server accepts up to 128 profiles in total and 24 per owning account. Profile labels, ownership and registry hosts are metadata. Passwords and tokens use the installation key. The account picker cannot renew a provider token automatically. A successful save validates the profile fields. Verify actual provider access with an authorized pull.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| A user still sees the entire environment | Inspect inherited roles and apply the shared-resources-only restriction where appropriate |
| A rule stopped working after recreation | Compare the Docker identity with the saved grant and review any legacy ID restriction |
| A button disappears after a policy change | Refresh the session and review global status, maintenance, server restrictions and the independent switch |
| An OpenID button never appears | Verify HTTPS origin, forwarded host, installation key, secure cookies and maintenance status |
| OpenID sign-in fails after leaving the provider | Check the exact callback, subject, clocks, issuer CA and the five-minute state lifetime |
| A registry profile is missing | Check whether it is personal or shared, whether the current administrator owns it and which registry rules apply |

## Isolated verification

With a native binary, run `python3 -B scripts/test_access_v1.py target/debug/zentauri` for the synthetic Docker API tests. Run `python3 -B scripts/test_native_oidc.py target/debug/zentauri` with OpenSSL and the Python cryptography package for a loopback HTTPS provider, signed token exchange, PKCE, mapped and unmapped identities and session revocation. Both tests create temporary users and leave the live directory untouched.
