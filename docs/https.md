# HTTPS and OpenID Connect

Use the supplied Compose overlays when you have a host name and a valid certificate for the management service. A private address and a dedicated DNS name are recommended. The basic installation stays on loopback. No certificate, client credential or upstream identity is supplied by Zentauri.

## HTTPS

1. Use Docker Compose 2.24.4 or newer. Confirm you have a recent backup and access to the first administrator. Use the same Compose project and [existing data directory](operations.md#start-and-verify-the-service).
2. Place the certificate chain and its matching private key in a dedicated directory outside the repository. Use the filenames `fullchain.pem` and `privkey.pem`. Expose only these files to the gateway. Restrict key access to its user. Use actual files, or mount symlink targets in the same private directory.
3. Set the following variables for Compose. Substitute the host UID and GID allowed to read the key. The default listener is `127.0.0.1:8443`. For remote use, review the firewall and set `ZENTAURI_HTTPS_BIND` to the intended private host IP. Do not bind the backend port directly.

```sh
export ZENTAURI_TLS_DIR=/srv/zentauri-private/tls
export ZENTAURI_PROXY_UID="$(id -u)"
export ZENTAURI_PROXY_GID="$(id -g)"
export ZENTAURI_HTTPS_BIND=127.0.0.1
export ZENTAURI_HTTPS_PORT=8443
export COMPOSE_FILE=compose.yaml:compose.https.yaml
docker compose config --quiet
docker compose up --no-build -d --wait --wait-timeout 90
docker compose ps
```

Open the matching HTTPS origin and check the certificate, sign-in and dashboard. Confirm that only the TLS port is published. `compose.https.yaml` [removes the original port mapping](https://docs.docker.com/reference/compose-file/merge/#reset-value), forces Secure session cookies, and adds a pinned NGINX gateway. The gateway strips identity assertions from clients and sends HSTS for one year. Use a dedicated hostname that will continue to support HTTPS. HSTS applies to all ports on that hostname.

Persist the chosen Compose file list and non-secret settings for future operations. Starting only the base file will switch back to local HTTP. Renew certificates through the site's certificate manager, verify new files with `docker compose exec -T gateway nginx -t`, and reload with `docker compose exec -T gateway nginx -s reload` when valid.

## Optional OIDC gateway

For Keycloak, Microsoft Entra ID or Okta, use the [provider profiles and team maps](providers.md). Those profiles supply the issuer and scopes through Compose env files. Skip the generic exports below when using a profile.

Complete local setup and create [teams and grants](groups.md) before enabling the identity gateway. Register a confidential OpenID Connect client with the exact callback `https://console.example.org:8443/oauth2/callback` for the example below. Require the authorization code flow with PKCE S256. Use a provider that issues a verified email, an immutable subject and an explicit groups claim. Limit access to the relevant enterprise application. Review how group revocation and upstream session lifetimes affect access.

```sh
export ZENTAURI_IDENTITY_DIR=/srv/zentauri-private/identity
export ZENTAURI_OIDC_ISSUER=https://login.example.org/realms/platform
export ZENTAURI_OIDC_CLIENT=zentauri
export ZENTAURI_ORIGIN=https://console.example.org:8443
export ZENTAURI_EMAIL_DOMAIN=example.org
export ZENTAURI_GROUP_CLAIM=groups
export ZENTAURI_OIDC_SCOPES="openid email profile groups"
export COMPOSE_FILE=compose.yaml:compose.https.yaml:compose.oidc.yaml
```

These settings also support provider-specific claim and scope names. For an Entra tenant use the tenant's issuer URL and group object IDs from the configured groups claim. For providers such as Keycloak, map approved memberships to the groups claim. Confirm that each subject is a valid Zentauri username. Avoid mutable usernames or a reused issuer identifier.

Create a new private directory with mode `0700` owned by the operator whose UID the gateway and identity containers use. Supply the following files from the secret manager. Mounts are read-only and use separate files for each service. Avoid trailing newlines in secrets.

| File | Contents |
| --- | --- |
| `client-secret` | Raw OAuth client secret from the provider |
| `cookie-secret` | A fresh independent 32-byte random key in the proxy's supported format |
| `proxy-secret` | Independent random secret, for example 64 hexadecimal characters |
| `proxy-header.conf` | A single NGINX directive setting the same proxy secret |
| `groups.json` | A unique issuer label and exact external group to local team mapping |

The gateway and OAuth2 Proxy can read files owned by their configured UID with mode `0400`. The app in the base Compose service runs as UID 0 with all capabilities dropped. It must also be able to read the two individually mounted files `proxy-secret` and `groups.json`. Use a secret manager with per-container UID mapping, or root-owned files with mode `0400` on a rootful engine. Adjust these ownership assumptions for user namespace remapping or rootless Docker.

For example, the generated gateway directive for a hex secret has this form. Replace the placeholder through trusted provisioning. Do not paste arbitrary unescaped strings into NGINX configuration.

```nginx
proxy_set_header X-Zentauri-Secret "REPLACE_WITH_THE_HEX_VALUE_FROM_PROXY_SECRET";
```

A sample mapping follows. Use group identifiers without commas. Each destination team must already exist.

```json
{"issuer":"corporate","groups":{"operations":"Platform operators","readers":"Readers"}}
```

Run `docker compose config --quiet` and `docker compose up --no-build -d --wait --wait-timeout 90`. Test sign-in from a fresh browser session using a non-administrator account. After gateway authentication, choose **Sign in with SSO**. Check assigned roles and try an unauthorized operation. Local administration remains available behind the gateway. Verify recovery access before disabling any other login channel.

The entire site goes through authentication, including webhooks. Use Git polling or an independently secured webhook route. A gateway redirect is unsuitable for unattended deployments. Identity headers are rechecked every request. Claims may be cached until the OAuth2 Proxy session expires. Sign out of both the application and the upstream session to end access. Rotate secrets by recreating affected containers. See [gateway verification](gateway-tests.md) and [trusted proxy integration](sso.md).
