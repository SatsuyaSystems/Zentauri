# HTTPS and OIDC gateway tests

Run the smoke tests on a Linux host with Python 3.9+, OpenSSL, local Docker Engine and Compose 2.24.4 or newer. Cache the application image and the exact NGINX and OAuth2 Proxy images pinned in the Compose overlays first. The script selects the local default Docker context, skips builds, and disables pulls.

```sh
python3 -B scripts/test_gateway.py zentauri:1.7.0
```

Each scenario uses its own random Compose project, named data volume and temporary CA, keys and credentials. Only the gateway's TLS listener is published on a random IPv4 loopback port. The test removes the Docker socket mount and checks the rendered Compose configuration before starting containers.

- The HTTPS scenario verifies the certificate against the temporary CA, backend health, HSTS, the bundled UI, rejection of a mismatched origin, account setup, password sign-in, session cookies and rejection of client-supplied identity headers.
- The OIDC scenario runs an internal HTTPS discovery fixture and the pinned OAuth2 Proxy. It checks the sign-in challenge and the authorization redirect, including the callback URL, nonce, state, PKCE method and secure cookie.

The default smoke test stops at the authorization redirect. The script tears down each temporary project with its volumes and checks for remaining labeled resources.

## End-to-end OIDC login

For a complete gateway login using synthetic identities, install the Python `cryptography` package (for example, Debian's `python3-cryptography`) on the test host. Use the same cached images and run the opt-in OIDC scenario.

```sh
python3 -B scripts/test_gateway.py zentauri:1.7.0 --oidc-e2e
```

The test simulates user consent in Python after validating the authorization redirect. It sends the authorization code, state and CSRF cookie to the real HTTPS callback on loopback. OAuth2 Proxy exchanges the single-use code and retrieves the public signing key over the isolated Compose network. The issuer verifies the client, callback and PKCE verifier before issuing a short-lived RS256 ID token with the request nonce. An ephemeral key stays in Python memory. A dedicated Unix socket in a temporary directory connects the HTTPS issuer container to the test process. No additional host port, external identity provider or real credentials are used.

The test creates a local administrator and an **Ops** team with viewer access to `default`. It checks that the signed `ops` group gives the synthetic user exactly that access, that client-supplied identity headers cannot override the verified claims, and that the viewer cannot read the user directory. A second login supplies only an unmapped group. The test checks that changed claims block access and that a rejected SSO synchronization removes the former membership and revokes the old application session.

Before deploying, also verify your provider's registered callback, stable subject, claim names and values, group update timing, session expiry and logout. The synthetic issuer does not exercise your provider's login page, MFA, token refresh or logout behavior.
