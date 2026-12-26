# LDAP and Active Directory

A server operator can enable **LDAP / Active Directory** in the login form. Each successful directory sign-in synchronizes a single external identity into pre-existing Zentauri teams. This requires LDAPS with a trusted server certificate and the OpenLDAP `ldapsearch` client. The Docker image includes it.

Start with a working local administrator. Create the target teams in **Users & teams**, assign only the required environment roles and test the connection with an unprivileged user. Configure [HTTPS](https.md) first. Use a dedicated reader account with permission to search the selected subtree and read account names and direct `memberOf` attributes. Directory users must be able to read their own account name. Choose an immutable login attribute unique across the entire subtree.

## Server settings

Set `ZENTAURI_LDAP_FILE` to an absolute path to this JSON configuration, readable by the service.

```json
{
  "endpoint": "ldaps://dc01.example.org:636",
  "base": "OU=Staff,DC=example,DC=org",
  "reader": "CN=Zentauri Reader,OU=Accounts,DC=example,DC=org",
  "passwordFile": "/run/ldap/reader-password",
  "caFile": "/run/ldap/ca.pem",
  "attribute": "sAMAccountName",
  "syncMinutes": 15,
  "mapping": {
    "issuer": "corporate",
    "groups": {
      "CN=Platform Support,OU=Groups,DC=example,DC=org": "Platform operators",
      "CN=Platform Observers,OU=Groups,DC=example,DC=org": "Readers"
    }
  }
}
```

The password file contains only the reader password, with no trailing newline. Use mode `0400` or `0600` and the UID of the service. In a rootful Docker installation with all capabilities dropped, provision the mounted files for UID 0 inside the container. Store these files outside the project. This is an example Compose overlay, loaded in addition to the base and HTTPS files.

```yaml
services:
  zentauri:
    environment:
      ZENTAURI_LDAP_FILE: /run/ldap/connection.json
    volumes:
      - /srv/zentauri-private/ldap:/run/ldap:ro
```

## Authentication and synchronization

The reader searches for one account by `uid`, `sAMAccountName` or `userPrincipalName`. Multiple matches fail. For either Active Directory attribute the reader also needs permission to read `userAccountControl`. Zentauri rejects sign-in if that value is unavailable, invalid or includes Microsoft's [ACCOUNTDISABLE flag](https://learn.microsoft.com/en-us/troubleshoot/windows-server/active-directory/useraccountcontrol-manipulate-account-properties). Generic `uid` directories have no corresponding account flag check.

Zentauri binds again with the returned distinguished name and the submitted password, reading just that account. The confirming identity must match. The password travels to OpenLDAP through a pipe. The client requires a trusted server certificate with a matching subject alternative name. See [ldapsearch options](https://manpages.debian.org/trixie/ldap-utils/ldapsearch.1.en.html) and [OpenLDAP certificate verification](https://manpages.debian.org/trixie/libldap-common/ldap.conf.5.en.html).

Use exact, case-sensitive group values as returned in LDIF. Nested group expansion and domain-wide scheduled imports are outside this connector. OpenLDAP requires a membership attribute such as the memberof overlay. An empty set of mapped memberships denies sign-in. Team names must already exist. Keep each provider's issuer stable and unique. Switching identity providers requires an explicit account migration. External identities cannot adopt a local account with the same name or acquire a global administrator role by group claim.

The server rate-limits directory attempts per username, peer and service. Check the directory's own lockout rules before enabling this feature.

## Scheduled membership checks

`syncMinutes` defaults to 15. Use a whole number of minutes or set it to `0` to disable background checks. Interactive sign-in always checks membership. Restart Zentauri after changing the configuration.

The scheduler checks previously provisioned users of the configured `ldap.<issuer>` only. It never imports new users or creates sessions. Every minute outside maintenance mode, it picks up to 24 due accounts, starting with the least recently checked. Up to four reader queries run at once with a seven-second timeout per query. All existing accounts are due after restart. Large directories, slow queries and outages can delay revocation beyond the configured interval.

| Reader result | Effect on local access |
| --- | --- |
| Same mapped memberships | Existing sessions continue. |
| Changed mapped memberships | Replace team memberships and invalidate all sessions for that identity. |
| Missing account, case change in the canonical name, disabled AD account or no mapped groups | Clear memberships and revoke all sessions. The local identity stays reserved. |
| A mapped team is missing in Zentauri | Clear memberships, revoke sessions and report a failed check. |
| Reader failure, timeout, invalid response, multiple matches or unreadable AD flags | Preserve prior access and report a failed check. |

Review `directory.reconcile` in **Audit log** for changes and failures. Successful checks with unchanged access are silent. Verify reader permissions carefully. An LDAP server can return an empty successful result when an account or its group attributes are hidden by access rules.

Password changes and generic directory lockouts do not immediately end existing sessions. For urgent revocation, disable upstream access and remove the user's access in Zentauri. Use [the identity proxy](sso.md) for continuously asserted membership.

## Isolated acceptance test

On Debian or Ubuntu, use `ldap-utils`, OpenSSL and an extracted `slapd` package compatible with the host. The server does not have to be installed system-wide. Supply the root of the extracted package as the second argument. The script runs an ephemeral directory on loopback with a private test CA and synthetic identities, with no live Docker access.

```sh
python3 -B scripts/test_identity.py target/release/zentauri /path/to/extracted-slapd --scheduled
```

Allow about two minutes for the scheduled test. It checks group removal, a deleted account, an ambiguous search and the resulting audit records. Omit `--scheduled` for the faster interactive sign-in and proxy checks. The AD account flags are covered by Rust tests using synthetic directory responses.
