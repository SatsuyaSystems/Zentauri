# Sessions, passkeys and shared secrets

See [Security Center](security-5.md) for two-factor authentication, sign-in history, temporary administration, effective permissions, risk reviews and secret rotation.

## Review browser sessions

Open **Settings → Active sessions** to see your sign-ins, their start times and a rough browser and platform description. The labels come from the browser and do not verify a device's identity. Use **Revoke session** to end another session. Use **Sign out** for the current one. API tokens are managed separately. Restarting the controller invalidates in-memory sessions.

## Register a passkey

1. Keep a working local password. Use a current browser with WebAuthn JSON support on a trusted HTTPS hostname or on localhost. A numeric IP address is unsuitable. On a home network, first follow the [certificate setup](https.md).
2. Sign in with your local account. Under **Settings → Passkeys**, enter your current password and a recognizable key name. Select **Add passkey** and verify with your device.
3. In a separate browser window, visit exactly the same scheme, hostname and port. Select **Sign in with a passkey** and approve the request. Confirm the new session appears before closing your original one.

Zentauri requires discoverable credentials and user verification. The controller stores public registration data and counters. Challenges are single-use and expire after two minutes. The authenticator controls the private key. This is a sign-in option for local accounts. LDAP and single sign-on continue to use their configured providers.

Use **Remove passkey** with your password to remove a registration. Remove the credential on the device separately. If a device is lost, also revoke its sessions. A password change invalidates prior registrations for this account. Keep a recovery password available. Restoring old controller data can also restore old credentials and registrations. Review accounts and passkeys after a restore.

## Shared secrets

On an unrestricted packaged installation with the installation vault enabled, a locally authenticated global administrator can open **Settings → Shared secrets**. Enter the current administrator password and a new name and value. Select **Save secret**. Names accept letters, digits, dot, underscore and dash. Use a neutral name because labels are visible to other authorized local administrators. Values can be up to 8 KiB.

Each reveal, addition or deletion requires the password again. Revealed text hides after 30 seconds or when the tab changes visibility. On the local environment, use **Find consumers** and [review the rotation procedure](security-5.md) before changing an existing value. For manual rotation, save a new entry, update the consuming service, verify it and remove the previous entry. Saving an entry does not inject it into a running container, rewrite Compose or rotate provider credentials.

The installation key protects stored values. Retain the key separately from encrypted controller backups. Review the [configuration backup guide](config-backup.md) before migration. An administrator with full control of Docker or the host can also control the installation.

## Time-limited sharing

When granting resource access, set the expiry in local time or leave it empty for a permanent grant. Recheck the affected user's inventory after changing access. Expiration affects this grant only. Another grant, team membership or environment role may still provide access. Removing a grant does not change a game's own password or access list.
