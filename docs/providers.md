# OIDC provider profiles

Choose **one** profile for the [HTTPS gateway](https.md). Each profile supplies an issuer, scopes and a groups claim for OAuth2 Proxy's generic OIDC provider. Pair it with a site file and a copy of the corresponding team map. These files configure Zentauri's gateway. Register the application separately with your identity provider.

| Profile | Example issuer | ID token group values |
| --- | --- | --- |
| [Keycloak](../ops/providers/keycloak.env) | `https://sso.example.org/realms/platform` | [Full group paths](../ops/providers/keycloak.groups.json) |
| [Microsoft Entra ID](../ops/providers/entra.env) | `https://login.microsoftonline.com/{tenant-guid}/v2.0` | [Assigned group object IDs](../ops/providers/entra.groups.json) |
| [Okta](../ops/providers/okta.env) | `https://company.okta.com` | [Filtered group names](../ops/providers/okta.groups.json) |

## Prepare the site

1. Complete local administrator setup, verify recovery access and configure [HTTPS, ownership and secret files](https.md). Create the local teams **Readers** and **Platform operators** and grant each only its required [environment roles](groups.md). Alternatively, change the destination teams in your copy of the map.
2. Copy [site.env.example](../ops/providers/site.env.example) outside the repository to `/srv/zentauri-private/site.env`. Keep that directory private. Check the proxy UID and GID, bind address, port and paths. Set `ZENTAURI_ORIGIN` to the browser's exact HTTPS origin without a trailing slash, e.g. `https://console.example.org:8443`. Set `ZENTAURI_EMAIL_DOMAIN` to a managed domain, e.g. `example.org`. Keep the listener on loopback unless you have arranged secure remote access.
3. Register a confidential **Web** client with authorization code flow and PKCE S256. For that example origin, the only callback is `https://console.example.org:8443/oauth2/callback`. Use the externally visible port. Avoid wildcard callbacks. Require MFA and restrict application assignment at the provider, including a recovery operator who can reach the local sign-in page behind the gateway.
4. Put the **public** client ID in `ZENTAURI_OIDC_CLIENT` in the site file. Have your secret manager write the **secret value** without a newline to `client-secret` in the identity directory. Provision separate `cookie-secret`, `proxy-secret` and `proxy-header.conf` files as described in the [gateway guide](https.md#optional-oidc-gateway). Never put secrets in these profiles, shell arguments or version control.
5. Copy the chosen map to `groups.json` in the identity directory. Give its `issuer` field a unique, stable local label for this identity source. The label is distinct from the OIDC issuer URL. Never reuse a previous label for a different tenant or realm. Replace the sample group keys with exact, case-sensitive provider values. Confirm the application can read both `groups.json` and `proxy-secret`.

When switching identity sources, plan an account migration. Rotate the gateway cookie key and recreate the affected services so old sessions cannot cross the change. Recheck local recovery access first.

### Keycloak

Set `KEYCLOAK_HOST` to the external host with any required port and base path, such as `sso.example.org/auth`, without a scheme or trailing slash. Set `KEYCLOAK_REALM` to the realm name, such as `platform`. Compare the resulting issuer with the realm's discovery metadata. Follow the [Keycloak OIDC guide](https://www.keycloak.org/securing-apps/oidc-layers) and [server administration guide](https://www.keycloak.org/docs/latest/server_admin/).

- Enable **Client authentication** and **Standard flow**, require S256 and disable unused grants. Enable realm email verification, including an appropriate verification policy for brokered accounts. Confirm the ID token contains a stable `sub`, managed `email` and `email_verified: true`.
- On the client's dedicated scope, create a [Group Membership mapper](https://www.keycloak.org/admin-api/protocol-mappers) with **Token Claim Name** set to `groups`. Enable **Full group path** and **Add to ID token**. This dedicated mapper needs no optional `groups` scope. The sample matches `/zentauri/readers` and `/zentauri/operators`. Keep group names administrator-controlled and free of commas and embedded slashes. Check the total list of emitted groups before deployment.

### Microsoft Entra ID

Use a single-tenant app in the Azure public cloud. Set `ENTRA_TENANT_ID` to its **Directory (tenant) ID** GUID and `ZENTAURI_OIDC_CLIENT` to its **Application (client) ID**. Use the client secret **value**. Avoid the secret ID, directory aliases such as `common`, and multitenant sign-in. See [Microsoft's tenant-specific OIDC endpoints](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc).

- Require user assignment on the enterprise application. Assign the approved groups. Under **Token configuration**, add a groups claim for **Groups assigned to the application** and emit **Group ID** in ID tokens. Replace both sample GUIDs in the map. Only direct memberships qualify in this mode. Check [Entra's group configuration and licensing](https://learn.microsoft.com/en-us/entra/identity/hybrid/connect/how-to-connect-fed-group-claims).
- The profile requests `openid email profile`. Configure groups as claims. Over 200 JWT group memberships can cause an overage marker in place of a list. This gateway does not expand overage through Microsoft Graph. Keep assignments small. A missing group list prevents mapped SSO.
- Entra's [ID token claims reference](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference) describes `sub` as pairwise per application. Changing the registration can change usernames. Some subject values begin with punctuation and fail the username rule below. Entra's `email` can be absent or mutable, and requesting it does not establish mailbox verification. Limit access to assigned managed accounts with an independently verified address. If your tenant cannot guarantee that or cannot supply compatible subjects, use an approved identity broker before enabling this profile.

### Okta

Set `OKTA_DOMAIN` to the organization's issuer host, such as `company.okta.com`. This profile targets the [org authorization server](https://developer.okta.com/docs/concepts/auth-servers/). A custom server such as `/oauth2/default` requires separate issuer, scopes, access policies and claims.

- Create an OIDC Web Application, require the client secret and restrict assignments. For Okta-managed groups, add an [ID token group filter](https://developer.okta.com/docs/guides/customize-tokens-groups-claim/main/) named `groups`. Select **Matches regex** with `^Zentauri-(Readers|Operators)$` for the supplied map. The profile requests the `groups` scope. Keep these group names unique and controlled by administrators.
- Check the [email claims](https://developer.okta.com/docs/concepts/oauth-claims/) and enforce mailbox verification in your organization's enrollment and email-change process. Okta [cautions against relying on the flag alone](https://developer.okta.com/docs/guides/submit-app-prereq/main/).

## Verify and enable

Run from the repository root with the existing Compose project name. Use a clean shell because exported variables override env-file settings. Pass the site file first and exactly one profile second. Keep these same file arguments for subsequent operations.

```sh
profile=keycloak  # or entra or okta
docker compose --env-file /srv/zentauri-private/site.env --env-file "ops/providers/$profile.env" \
  -f compose.yaml -f compose.https.yaml -f compose.oidc.yaml config --quiet
```

Before starting, check the following with a test identity in your provider's administrative tools. Keep tokens out of logs and public token decoders.

- The discovered issuer matches exactly. The client ID is an intended ID token audience. The gateway uses the stable OIDC `sub` as its username. Zentauri accepts 1–64 ASCII characters matching `^[A-Za-z0-9][A-Za-z0-9._+@-]{0,63}$`. Existing local names and identities from other providers cannot be claimed. Avoid rewriting subjects or using email addresses as identity keys.
- Require a verified, managed mailbox upstream. The [OAuth2 Proxy claim extractor](https://github.com/oauth2-proxy/oauth2-proxy/blob/master/providers/provider_data.go) rejects an explicit false verification claim by default, but an absent flag can pass. Domain filtering alone cannot prove ownership. Keep TLS, issuer and nonce validation enabled.
- All group values are trustworthy, short and free of commas and surrounding whitespace. The proxy uses a comma-separated header. A comma in **any** emitted name can create unintended memberships. The app rejects headers above 8192 bytes and the gateway or session cookie may impose smaller limits. Check users with many memberships.

```sh
docker compose --env-file /srv/zentauri-private/site.env --env-file "ops/providers/$profile.env" \
  -f compose.yaml -f compose.https.yaml -f compose.oidc.yaml up --no-build -d --wait --wait-timeout 90
```

Use a fresh browser session and select **Sign in with SSO**. Confirm that a reader can view only the assigned environments, cannot manage users and has no global administration rights. Test an unassigned identity and a group removal after a fresh upstream login. Gateway cookies can retain older claims for up to an hour. End both sessions, restrict upstream access and remove the synchronized account for urgent revocation. Local credentials remain a separate sign-in method behind gateway authentication.

Run `python3 -B scripts/test_providers.py` for an offline check of all three Compose profiles and example maps. The [isolated OIDC callback test](gateway-tests.md#end-to-end-oidc-login) uses a synthetic provider. Neither check validates live tenant configuration.
