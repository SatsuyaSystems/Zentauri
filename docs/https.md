# Home network HTTPS and OpenID Connect

The base Linux Compose installation keeps its controller at `http://127.0.0.1:7878`. Choose the HTTPS setup that fits your network.

| Goal | Setup | Certificate |
| --- | --- | --- |
| Use the dashboard only on its own host | Leave network access disabled | Local HTTP on loopback |
| Reach the dashboard from a phone or laptop at home | Use **Settings → Network access** with the on-demand `home` container | A private CA created for this installation |
| Serve a fixed DNS name or use an identity provider | Use the [HTTPS overlay](#https) and optional [OIDC gateway](#optional-oidc-gateway) | Supply and renew a matching certificate chain and key |

## Home network access

Use the base Compose project on a rootful Linux Docker Engine host. Fresh installs start with a single controller. Opening Settings creates no home service or certificates. **Enable network access** runs a disposable network discovery process with no mounts. Saving the trusted network creates a protected `home` container using the same installed image. It uses the host address and has no Docker socket. The controller's usual loopback URL stays available. This setup needs no upstream proxy or router configuration. **Do not forward the HTTPS port to the internet.**

1. On the controller host, sign in at [the local dashboard](http://127.0.0.1:7878) as a global administrator. Open **Settings → Network access**. Use an interactive browser session. Maintenance mode is read-only.
2. Choose **Enable network access** and select an interface. Verify the adapter, private IPv4 subnet and router if present. The list includes physical and virtual adapters. Inactive adapters and those without a usable private IPv4 subnet show a reason. Choose a unique hostname under `.local` and an unused TCP port from `1024` through `65535`, excluding `7878`. The defaults give `https://zentauri.local:8443`.
3. Check **I trust this network** and choose **Save changes**. Wait for **Active**. Leave the local page open.
4. Download the public CA certificate in PEM (`.crt`) or DER (`.cer`) format. Transfer it securely to your device and compare its SHA-256 certificate fingerprint with the one shown on the controller. Install it as a trusted root only after verification. **Keep the CA private key on the server.**
5. On the same network, scan the address QR code. If multicast DNS fails, choose **IP address** and use that HTTPS address. Confirm the certificate validates and sign in. The QR code supplies only the URL.

For client-specific trust settings, open **Help & docs → People & access → Network access at home**. You can compare the public certificate fingerprint using [OpenSSL](https://docs.openssl.org/3.3/man1/openssl-x509/). Run the line that matches your download.

```sh
openssl x509 -in zentauri-ca.crt -noout -fingerprint -sha256
openssl x509 -inform DER -in zentauri-ca.cer -noout -fingerprint -sha256
```

The companion checks the interface, private subnet, router IP and router MAC about every five seconds. If the neighbor entry is missing, it requests address resolution with a local echo to the router on that adapter. **Refresh status** repeats the check immediately. For direct links without a gateway or ARP, approval applies to the current address, link and boot. Verify the network again after a reconnect, address change or reboot. Selecting a bridge can expose the sign-in page to its containers. No other adapter is selected automatically. On routed links the companion follows DHCP changes. If the network stops matching, the listener stops. After a router or subnet change, verify and trust the new network explicitly from the host. A network can imitate these identifiers. Restrict access with a host firewall and keep administrator privileges limited.

The server certificate lasts 365 days. The companion renews it when 30 days or less remain and reissues it for a changed name or address. **Renew certificate** replaces the server certificate under the existing CA. The CA lasts ten years. When it expires, verify and trust its replacement on each client. See [home identity backup](backup.md#home-network-identity).

To turn off home access, return to the local dashboard, choose **Disable network access** and **Save changes**. Confirm **Disabled**. Zentauri removes the container. Settings and both certificates survive. Re-enabling reuses a matching, valid certificate outside the renewal window. Remove the trusted CA from retired devices.

## HTTPS

This section covers a fixed NGINX gateway. Disable home access before switching to the overlay. Running both gateways on the same port is unsupported. The fixed gateway needs a site-specific hostname and certificate and removes the base controller's loopback publication.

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
