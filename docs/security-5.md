# Security Center

Use **Settings** after signing in. The account panels are personal. Global administrators also see the permissions preview. Risk review and rotation require the packaged controller on the unrestricted local environment named `default`.

## Add a second factor

1. Keep the installation vault key in your recovery plan. Confirm the controller and phone clocks are correct. Use HTTPS or the local loopback address.
2. In **Two-factor authentication**, enter your local account password and choose **Set up authenticator**.
3. Scan the QR code in a TOTP authenticator or enter the displayed secret manually. Use six digits, SHA-1 and a 30-second period.
4. Save all eight recovery codes offline, separately from your password. Changing tabs hides setup details and clears the password field. Each code works once. Anyone who can read the QR code or setup secret can generate future codes.
5. Check **I saved the recovery codes**, enter the current six-digit code and choose **Verify and enable**. Setup expires after ten minutes. Signing in stays unchanged until verification succeeds.
6. In a separate browser, sign in with your password and the next fresh code. A code used during setup is already spent. The server accepts one adjacent time step for clock drift and rejects previously accepted steps.

Changing the factor signs out other browser sessions. Local password sign-in requires the factor after activation. Registered passkeys, external identity providers and existing API tokens have their own authentication mechanisms. Review them separately under [Sessions and passkeys](security-center.md).

### Lost device

Enter an unused recovery code instead of the six digits. Under **Settings**, check the remaining count. To replace the authenticator, enter your password and a fresh code or another unused recovery code, choose **Disable two-factor authentication**, then enroll again. Keep at least two recovery codes available for a lost-device scenario. A password reset alone preserves the second factor.

Keep the controller recovery material and another trusted administrator available. A restore can bring back earlier factors, recovery codes, API tokens and grants. Recheck them and rotate affected credentials after recovery. Repeated failed codes are throttled for one minute.

## Identify unfamiliar sign-ins

**Sign-in history** shows up to 30 successful sign-ins per account. Zentauri compares a hash of the browser identification string against the recent history. It stores a short browser and platform description and a timestamp. The first entry establishes a baseline. A different browser raises a notice in the workspace. Select **Dismiss** after review. Browser updates can trigger a notice and two devices can look identical.

If the notice is unexpected, revoke unrecognized sessions, change your password, review passkeys and API tokens, then check the audit history. A dismissed notice remains in the history.

## Review and grant access

1. Choose **Effective permissions → Review user access**, then select an account.
2. Review team and environment-group memberships, direct roles, effective browser roles, ID restrictions and individual resource grants. A shared-only role applies to the listed resources. Global administrators can control the entire installation.
3. When temporary local Docker administration is necessary, use a local global administrator account, select an eligible user, set **Duration in minutes** between 5 and 240, enter your password and choose **Grant temporary admin**.
4. Select **Refresh access** and verify the deadline. The user can refresh their workspace to see newly enabled controls. **Revoke temporary access** ends the grant early.

Temporary administration applies to browser sessions on `default`. The server checks expiry on each authorization. Personal API tokens retain their ordinary roles. Global administrator privileges are separate. Existing resource restrictions block elevation. Explicit account edits can remove a grant. Removing administrator rights from its issuer also prevents the grant from applying.

Temporary Docker control is powerful. A user may make persistent changes during the approved period. Expiry cannot undo changes already made.

## Inspect risks

Choose **Container and stack risks**, select a single container or Compose stack and run the review. Stack review checks the current members in sequence. Expand a service to see the findings and suggested actions. For example, inspect a privileged service for the exact devices it requires, review writable system mounts and Docker socket access, and check extra capabilities, host namespaces and broad listener bindings. Read each finding before modifying a service. A low rating only covers the checks performed.

## Find secret consumers and rotate a value

A local global administrator can use **Shared secrets → Secret consumers and rotation** with an enabled installation vault.

1. Choose the shared secret. Re-enter your password and select **Find consumers**. The controller checks up to 512 containers on `default` for exact environment values, including stopped containers. It returns names, variable keys and eligibility. Review results carefully because unrelated variables can have the same value.
2. Prepare the replacement at the credential issuer. Keep both values temporarily valid when the provider supports overlap. Arrange a backup and a maintenance window. Containers restart in the process.
3. Check one to eight eligible running standalone services. Compose, Swarm, protected, privileged, stopped and unsupported containers need manual updates at their source. A moved or missing image tag also requires review. File secrets, values embedded in URLs, remote environments and vault values consumed outside Docker are outside this search.
4. Enter a different single-line replacement value of at most 4 KiB without surrounding whitespace. Type the secret name and choose **Rotate selected services**. The server rechecks the reviewed consumers and applies the change one service at a time.
5. Each replacement must stay running and pass its Docker health check when configured. Without a health check, the test covers two seconds of startup. A failure stops the sequence and attempts to roll back earlier replacements. If recovery is incomplete, inspect container history immediately. The vault entry changes after all selected replacements pass.
6. Verify real application access, manually update other consumers and Compose sources, then retire the previous credential at the issuer. Old recovery containers and backups may retain earlier environment values. Review and remove obsolete recovery points when safe.

A running container with the new environment cannot prove that the external provider accepted the credential. Rotation cannot roll back provider-side changes or writes to application data.

## Verification

The Rust tests cover grant expiry, one-use recovery codes and exact environment matching. The opt-in packaged browser test (`scripts/test_portal.cjs`) uses a temporary controller, generated credentials and a labeled local fixture. The local 5.0.0 image passed factor enrollment, authenticator and recovery-code replay rejection, temporary grants and live revocation, browser permission preview, risk reporting, stale rotation rejection, failed replacement recovery and successful health-checked rotation. The tests used generated TOTP codes. Physical authenticator apps, remote providers, multi-host operation and application-specific credential issuers were outside this run. It requires a local Docker Engine, a built Zentauri image, a cached Python fixture image and Playwright Chromium.
