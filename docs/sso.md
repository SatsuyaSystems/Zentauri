# Single sign-on through a trusted proxy

For the built-in OpenID Connect client, see [native OpenID sign-in](access-v1.md#connect-a-native-openid-provider). This guide describes the separate trusted gateway.

Zentauri accepts a username from a reverse proxy that authenticates each browser request. The gateway handles OAuth 2.0, OpenID Connect or directory integration such as LDAP or Active Directory. Zentauri uses its own users, teams and environment roles. Use pre-provisioned accounts by default. To enable automatic provisioning, supply an explicit mapping as described in the [OIDC gateway guide](https.md). The optional [LDAPS connector](directory.md) works independently.

## Set up the trust boundary

1. Complete local administrator setup on a private interface. Add an account for each authorized proxy identity and assign its roles. Use a unique, stable username from a verified claim. Matching ignores ASCII case. Keep names within 64 characters, starting with a letter or digit and using letters, digits or `.-_+@`. Never let a user choose the claim that maps to a privileged account.
2. Keep the Rust service reachable only by the proxy and trusted administrators. Use loopback on a dedicated host or a private network with restrictive firewall rules and encrypted transport between hosts. Serve the browser over HTTPS. Anyone who can reach the backend and supply the shared secret can impersonate **any provisioned user**.
3. Generate one secret for this installation. Give the app read access to the first file and NGINX read access to the second. Use private directories, keep both files out of the web root and source control, and exclude headers and configuration dumps from logs.

```sh
umask 077
openssl rand -hex 32 > /run/secrets/zentauri-sso
printf 'proxy_set_header X-Zentauri-Secret "%s";\n' \
  "$(cat /run/secrets/zentauri-sso)" > /run/secrets/zentauri-nginx.conf
```

Set the following environment variables for Zentauri and restart it.

```sh
export ZENTAURI_BIND=127.0.0.1:7878
export ZENTAURI_SECURE_COOKIE=1
export ZENTAURI_SSO_SECRET_FILE=/run/secrets/zentauri-sso
```

The app reads the file at startup. It accepts a single line of 32–4096 visible ASCII characters with an optional LF or CRLF ending. Invalid files prevent startup. Unset `ZENTAURI_SSO_SECRET_FILE` to disable proxy sign-in. To rotate the secret, replace both files, restart Zentauri and reload NGINX.

## Example NGINX configuration

Add these locations to a dedicated TLS server block. This example assumes an existing authentication gateway at `127.0.0.1:4180`. Its `/verify` endpoint must validate the `gateway_session` cookie and return a 2xx response with one `X-Authenticated-User` header for an authorized identity. It must return 401 or 403 otherwise. Adapt the endpoint, cookie and response header to your gateway. Configure its sign-in and callback routes separately. The example expects a signed-in gateway session.

```nginx
location = /_verify_identity {
    internal;
    proxy_pass http://127.0.0.1:4180/verify;
    proxy_pass_request_headers off;
    proxy_pass_request_body off;
    proxy_set_header Content-Length "";
    proxy_set_header Cookie "gateway_session=$cookie_gateway_session";
}

location / {
    auth_request /_verify_identity;
    auth_request_set $zentauri_user $upstream_http_x_authenticated_user;
    proxy_set_header X-Zentauri-User $zentauri_user;
    proxy_set_header X-Zentauri-Groups "";
    include /run/secrets/zentauri-nginx.conf;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 610s;
    proxy_pass http://127.0.0.1:7878;
}
```

NGINX must have the [auth request module](https://nginx.org/en/docs/http/ngx_http_auth_request_module.html). Use [proxy_set_header](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header) to overwrite both identity headers before forwarding to Zentauri. Never copy either value from the incoming browser headers. Preserve the browser's `Origin` and `X-Zentauri` headers. The app supplies its own request marker. This example also gates deployment webhooks, so automated callers need a separate restricted route if they cannot authenticate through the gateway. Exclude webhook URLs from access logs because they contain bearer tokens.

## Mapped proxy accounts

Set `ZENTAURI_SSO_MAPPING_FILE` only if the proxy supplies reliable group assertions. The file is the `groups.json` described in the [OIDC guide](https.md). When enabled, replace the empty groups header in the example with the verified gateway group list. Overwrite client values on every request. Use a single comma-separated header and stable provider identifiers. An unmapped identity is refused, including any local user of the same name. The first successful authentication provisions an external account. Later requests require the asserted team set to match the synchronized memberships. Sign in again to synchronize changed claims.

## Sign in and verify

After gateway authentication, choose **Sign in with SSO**. The browser sends `POST /api/sso` with `X-Zentauri: 1`. The proxy supplies `X-Zentauri-Secret` and `X-Zentauri-User`. Missing, repeated or invalid assertions cannot start an SSO session. With mapping disabled, the user must already exist. Local password sign-in remains available. Keep the proxy's access checks on all browser routes, including local sign-in.

The application issues a Secure, HttpOnly, SameSite=Strict cookie. Browser sessions expire after 12 hours by default or on server restart. Global administrators can change the lifetime in [Account security](access-v1.md#change-a-password-or-session-duration). SSO requests also require a valid assertion for the same identity. Signing out of Zentauri ends the app session. Sign out of the gateway separately to terminate its session.

Test with an existing low-privilege user. Confirm that only assigned environments appear, that an unprovisioned identity cannot sign in, and that ending the gateway session blocks further API access. Switch identities and confirm a previous user's cookie cannot grant access to their resources.
