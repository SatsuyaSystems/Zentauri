# Install Zentauri on a phone or desktop

Zentauri can open in its own window from the home screen, dock or app launcher. Installing it adds a shortcut to this controller. You still need the running controller, network access and a valid Zentauri session.

## Choose a stable address

- On the Docker host, open the loopback address, usually `http://127.0.0.1:7878/`.
- On your phone or another computer, first set up [Network access](https.md). Connect to the trusted network, verify the home certificate authority and use a trusted HTTPS address such as `https://zentauri.local:8443/`. Use the local hostname when it works across address changes.
- On a server, open your configured HTTPS URL. An ordinary HTTP LAN address does not enable the installation prompt or service worker. Resolve certificate warnings before continuing.

## Install

1. Open the desired address in a regular browser window and sign in.
2. In **Settings → Install Zentauri**, choose **Install app** if your browser offers the prompt. Confirm in the system dialog.
3. If there is no button, open your browser menu and look for **Install app** or **Add to Home screen**. On iPhone or iPad, open the page in Safari, use **Share → Add to Home Screen**, then confirm.
4. Launch Zentauri from its new icon. Confirm the expected controller opens. Some browsers require a fresh sign-in.

The installation belongs to that browser profile and address. Different hostnames, ports or protocols can open separate sessions. If you permanently change the dashboard URL, install it again from the new address. Never put access keys or setup tokens in a saved URL.

## Network and privacy

The app requests the dashboard from the controller every time it opens. The service worker has no offline storage or queued commands. It handles only navigation to the front page. Authenticated API requests, terminals, logs and downloads go directly to the network. The browser may keep ordinary site preferences and static assets. Sign out before giving another person access to the device.

If the app cannot connect, check that the host is awake, the controller is running, the trusted connection is active and the address works in a browser. After a controller update, reopen the window to load the latest UI.

## Remove

Use the browser or device's app removal controls. Removing the shortcut leaves the Docker installation, containers and saved controller settings intact. To revoke access from a lost device, terminate its Zentauri sessions from a trusted device.
