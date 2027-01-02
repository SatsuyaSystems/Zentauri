# Personalize the workspace

Use **Dashboard → Customize dashboard** to arrange the workspace. Changes apply immediately. They are saved in this browser for the current account and environment. Clearing site data removes these preferences. A second device has its own layout.

## Dashboard widgets

Drag a row into position or use **Move up** and **Move down**. Use **Hide** to remove a section and **Show** to bring it back. **Reset layout** restores the original order and visibility. Select **Done** to return to the dashboard. Some sections only appear when an administrator is signed in or when an application has been installed.

## Launcher and favorites

Open **Workspace → Launcher**. Search by container name, stack, image or folder. Star a container in the launcher or container list. Select **Favorites** in the launcher to show starred entries only.

- Select the pencil to name a folder, add a note, enter a web address or choose an icon. Reuse an existing folder name to group entries together. Remove the folder name to return the entry to **Unsorted**.
- Leave the address blank for suggestions from common published web ports on running containers of the local environment. These are suggestions, not service discovery. Check the destination before signing in. Remote environments and loopback-only ports viewed over LAN may require an explicit address. Adding a link does not publish a port or create a reverse proxy.
- Supply an HTTP or HTTPS address without embedded credentials, query string or fragment. For example, enter the HTTPS address of a site configured in [App proxy](sites.md). Do not enter private tokens or sensitive paths. The browser stores the address in local storage.
- Upload a PNG, JPEG or WebP of at most 64 KiB. When no icon is set, Zentauri uses the recognized image or a fallback. **Reset** followed by **Save** clears the folder, icon and override for that container.
- Open tabs follow container IDs. Launcher settings and favorites follow the stack, service and container name across a recreation. Open the launcher once before replacing older containers to migrate saved preferences. Recheck the link and notes when you reuse a name. Keep sensitive information out of browser preferences.

See [Home and the Docker workspace](workspace-4.md) for a separate household view, custom sidebar, docked logs, side-by-side comparison, bulk changes and diagnostics.

## Container tabs and terminal

Open several containers from the list or **Ctrl+K** (**Cmd+K** on macOS). The row below the top bar remembers up to twelve containers. Select a name to open its overview or close the tab with the cross. Closing a tab leaves the container running. Tabs are shortcuts and do not preserve unsaved form state.

On an unrestricted live environment, global administrators with console access can select **Docked terminal** in the top bar. Select a running, unprotected container and connect using the same options as the regular console. The terminal stays mounted while you navigate. Minimize to hide the output and expand to resume. Changing the container, closing the dock, switching environments, signing out or reloading the page ends the connection. Idle and permission checks still apply. The dock does not reconnect automatically. Use the container's separate **Attach** view for the main process.

## Quick navigation

Search for a page, stack or container, or type **Logs** followed by a container name. When [Workbench](workbench.md) is available, search for **Move storage**, **Crash report**, **Uptime & rules** or **Docker run**. Use the arrow keys to select a result and press Enter. Search opens a view without executing changes.

## Language

Under **Settings → Preferences → Language**, choose **English** (default) or **Deutsch**. Finish any edits first. The page reloads and the selection applies across environments in the same browser. German covers navigation and many common controls. Untranslated labels, guides and diagnostic messages can still appear in English. Names, log output and configuration files keep their original content.

