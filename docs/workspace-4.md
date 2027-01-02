# Home and the Docker workspace

## Set up a home screen

1. Open **Launcher**. Pick a running web app, use the pencil to set its address, and choose a recognizable icon. A suggested address uses a published Docker port. A manually saved address can also point to a local reverse proxy.
2. Open **Home**. This page puts the apps available to your account on a separate screen. It has no Docker management buttons. Use **Workspace** to return to the dashboard or **Sign out** before sharing the device.
3. Select **Customize**. Choose a title, accent and optional PNG, JPEG or WebP under 700 KB. Reorder or hide tiles and decide whether to show the clock, game servers and aggregate usage of visible containers. Local administrators can request a supported Minecraft Java player count.
4. Enable **Open Home after sign in** for a tablet or a family browser. A direct link still opens the requested page. Select **Done** to sync the title, image, layout and startup selection to this account and environment. **Reset Home** restores the default layout. Launcher icons and addresses remain browser-specific.

A stopped container loses its automatically suggested address until it runs again. A saved address remains a link even when that service is down. Check manually saved links after reusing container or stack names. Clicking a tile opens another tab and does not sign you in to the target application.

For family and friends who only need selected apps, use [Home → Share](home-5.md) and each app’s own sign-in. If someone needs workspace access, create a separate account with limited resource grants. Review permissions under **Users & teams**. A viewer may have access to Docker metadata and logs. Hiding a tile or a sidebar entry cannot change access.

## Weather and privacy

On an unrestricted local controller a global administrator can expand **Weather**. Enter approximate city coordinates and choose **Load weather**. The server sends the rounded coordinates to Open-Meteo and displays temperature in Celsius and wind speed in km/h. This is a one-time request. Zentauri does not request browser location, store coordinates as a preference or poll the provider in the background. The provider can see the server's outbound IP. Leave the widget closed to avoid any request.

## Organize and compare

Use **Settings** to reorder sidebar items, change their group or hide entries. Reset the layout if a section becomes difficult to find. Account and environment permissions still determine which pages are available. The [desktop guide](desktop.md) covers favorites, tabs and the terminal.

Open **Compare** and choose a container on each side. Compare status and usage or switch to logs, filter lines and pause updates. Authorized administrators also have a configuration comparison. A docked log view is available from the top bar while you browse. The dock uses one container at a time.

For a batch edit, select up to eight standalone containers under **Containers**, then **Bulk edit**. Leave unchanged fields empty. Review CPU cores, MiB and restart policy for every target. Type **UPDATE** only when the whole preview is correct. The controller checks each target again. The batch stops at the first error. Earlier changes stay applied. Reopen the affected containers and review the current values before repeating. Manage Compose and Swarm settings in their own definitions.

## Diagnose an unreachable service

Open **Diagnostics**, select a container and check the connection summary first. A loopback-only binding explains why a phone cannot reach an app. An all-interface binding means the host accepts connections on multiple addresses, subject to routing and firewalls. This page cannot determine internet reachability.

Review dependency health, restarts, potential memory pressure and privileges. Trends require recent samples. An indication of growth warrants investigation and does not establish a leak. Follow **View logs** for application output or **Check ports** for a host-side review.

**Anonymous support report** downloads a JSON file in the browser. It includes state, exit and restart information, categories and counts of findings and CPU and memory samples. Container names, addresses, exact times, environment variables, credentials and log lines are excluded. Inspect the file before sharing. Nothing is uploaded automatically.
