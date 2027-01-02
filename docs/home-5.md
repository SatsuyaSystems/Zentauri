# Zentauri Home

Open **Home** for your own launcher. **Share** creates a separate page for guests. A guest receives just the labels, addresses and service states you select. The guest page has no workspace navigation, container controls, logs or terminal. The game player portal (`ROADMAP.md`) uses its own permissions.

## Set up your dashboard

1. In **Launcher**, give each app a web address the current device can reach. Home also offers detected HTTP links for eligible containers. Addresses, notes and icons from Launcher are device-specific.
2. Open **Home → Customize**. Set a title, accent and background. Choose a PNG, JPEG or WebP under 700 KB, or select a built-in color theme. Selecting a theme clears the picture. **Save color theme** keeps up to eight named accent and surface combinations.
3. Toggle the clock, resource usage and game server widgets. Choose which app tiles to display. Drag widgets to rearrange them while customizing or use the up and down arrows. On small screens the workspace and customization controls are at the bottom.
4. Enable **Live status** per app for its current container state and available CPU and memory figures. Values follow workspace refreshes. The weather widget contacts Open-Meteo once per submission. For supported Minecraft Java servers, choose **Check players** once or **Live count · 1 min** for periodic player counts. The latter runs a read-only list command while Home is visible. It stops on error or when you leave Home.
5. Select **Done** to save the layout for your account and environment. Settings, tile order, visibility, live choices, themes and the optional background sync when you next open Home on another device. **Open Home after sign in** applies when opening the controller without a specific route. Demo settings stay local.

If another device saved changes while you were editing, reload before editing again. Your local draft may be replaced by the newest server copy. Hiding an app only changes the dashboard. Use [access controls](security-5.md) to restrict a workspace user.

## Create an app-only portal

Sharing requires a global administrator on the unrestricted packaged controller with `default` selected.

1. Open **Home → Share → Private app portal**. Choose a page title and a lifetime between 1 and 8,760 hours.
2. Under **Include service**, select one to 32 containers. Give each a guest-facing label and an HTTP or HTTPS address. Use a URL reachable from the guest device. An address beginning with localhost or 127.0.0.1 points to the guest device. Credentials, query strings and fragments are rejected.
3. Check the addresses for private information before continuing. Choose **Create private link** and copy the link immediately. The link hides after two minutes or when you switch tabs. The controller stores only a digest of the random access token. Generate a replacement if the link is lost.
4. Test the link in a private browser window. Each tile opens the selected app directly. The app still handles its own authentication. The portal does not proxy traffic, open firewall ports, change DNS or sign guests into the selected apps.
5. Create one link per household or recipient when you need separate revocation. Under **Active shares**, choose **Revoke → Confirm revocation**. Refreshing a revoked link fails. An already-open page checks again every 30 seconds.

Anyone holding a private link can use it until expiry or revocation. Use HTTPS and a trusted sharing channel. The incoming URL carries the token in its fragment. The guest page removes it from the visible address and holds it in memory for refresh requests. A full reload requires reopening the original link. Treat clipboard contents, browser history and screenshots as sensitive. Portal tokens cannot authorize the normal Docker API, the terminal, logs or controller sessions. A device already signed into the workspace retains its separate session. Use separate browser profiles on shared devices.

Revocation stops new portal reads. Recipients can retain previously displayed URLs. Protect sensitive apps at the application or network layer. Recreating a container changes its Docker ID. The old tile becomes unknown and loses its clickable link. Revoke and recreate the share to approve its replacement.

## Status pages

Use **Private status link** for an internal, expiring page. Share it only over your trusted channels. Access depends on the token, independent of the visitor’s IP address.

Choose **Public status page** only if every visitor who can reach the controller may see the selected labels and states. Publication requires an explicit confirmation. One page is available at `/#/status`. Revoke it before publishing another. Neither status variant returns app addresses, container IDs, image names, logs or administrative controls.

**Running** reflects Docker state. **Starting** indicates a pending health check. **Down** means stopped or unhealthy. **Unknown** means the approved container was unavailable during the last check. Status reads reuse a short Docker snapshot for up to 12 seconds. Availability of an external URL or a database query requires a separate application-level check.

## Notifications

**Customize → Enable desktop alerts** requests browser permission for state changes of live tiles. It applies while the Home tab is open. Browser notification policies and workspace refresh settings affect delivery.

For administrator Web Push, enable the installation vault, configure a valid push contact on the controller and recreate it through your normal Compose setup. For example, merge these lines into the existing controller service.

```yaml
services:
  zentauri:
    environment:
      ZENTAURI_PUSH_CONTACT: "mailto:admin@example.org"
```

Replace the example with your own contact. Open the installed UI over HTTPS, then **Home → Share → Web Push → Enable Web Push**. Grant notification permission. The browser registers its own subscription. The controller keeps an encrypted endpoint and VAPID private key, and supports up to eight subscriptions. The supported push services are Google FCM, Mozilla Push and Apple Web Push.

The controller samples shared service availability about once per minute. The first sample sets a baseline. Changes trigger a payload-free push to opted-in administrators. A local service worker displays a generic notice. The browser provider receives delivery metadata and the configured contact address. **Disable on all devices** removes this account’s stored subscriptions and unsubscribes the current browser. No subscription or network request to a push provider is required for the rest of Home.

## Data and tests

The controller keeps layouts in `home-prefs.json`, links in `portal.json`, notification configuration in `push.json` and recent sign-ins in `signins.json`. Treat controller backups as sensitive. Review links, expiry and subscriptions after restoring older data.

The local 5.0.0 image passed the Docker and Chromium test (`scripts/test_portal.cjs`) for 320, 390 and 1366 pixel layouts, two-browser sync, stale layout rejection, private app links, denied Docker and log access, denied exec and attach WebSockets, link revocation and public status redaction. Its temporary controller used tmpfs. The offline push test (`scripts/test_portal_helper.py`) verified VAPID signatures, empty request bodies and endpoint filtering with a simulated connection. External push delivery, phone operating-system behavior and real household app sign-ins require separate verification.
