# App catalog

The App Store offers 59 built-in recipes. Start in **Tools → App Store** on the default Docker environment. Search by app name, category, image or description. **Customize** shows published ports, image tags, data destinations, optional limits and companion services. Use **Stack editor** to inspect the Compose definition before installing.

See [App Store basics](app-store-2.md) for credentials, ports, backups and permanent removal. This guide covers the expanded catalog, reusable profiles, database choices and proxy setup.

## Choose a recipe

- **Web and productivity** includes WordPress, Linkding, Memos, Actual Budget, Draw.io, Excalidraw and FreshRSS.
- **Development** includes Gitea, Mailpit, WireMock, Distribution Registry, Gotenberg, Adminer, phpMyAdmin, IT Tools, PlantUML, Kroki, Swagger UI and HTTPBin.
- **Data and monitoring** includes Qdrant, InfluxDB, RabbitMQ, NATS, Memcached, Whoami, Tautulli and OpenSpeedTest alongside the original database and monitoring recipes.
- **Media and files** includes File Browser, Navidrome, Audiobookshelf, Komga, Calibre Web, Kavita, Syncthing, Sonarr, Radarr, Lidarr, Prowlarr, Bazarr, Transmission, SABnzbd and PairDrop.
- **Home and AI** includes Mealie, Heimdall and Open WebUI alongside Home Assistant and Ollama.

Every recipe publishes one TCP port on loopback by default. Some applications also offer internal service ports. Mailpit exposes its web inbox and HTTP API, while its SMTP listener is reachable on port 1025 from the stack network. RabbitMQ exposes its management console and keeps AMQP internal on 5672. Gitea offers HTTP cloning. Additional protocols, discovery, peer connections and device access may need explicit configuration in the stack editor.

**Before sharing a service**, finish account setup, change any vendor default passwords, configure authentication and review the application's network behavior. For applications with generated administrator credentials, save the password shown after installation. Some applications generate their own first-run secrets. Check the service logs from **Stacks** when prompted.

Apps such as Excalidraw and IT Tools have no server-side persistence in the preset. Export anything important from the browser. The storage preview lists directories or volumes only for recipes that need them. New media apps use separate libraries. Add existing content explicitly through the stack editor, keeping original libraries read-only where possible. Do not select full removal for an installation containing files you want to keep.

### First-run examples

| App | Getting started |
| --- | --- |
| WordPress | Finish the site installation in the browser. A private MariaDB service waits for a successful health check before WordPress starts. Its database password and root password are generated separately. |
| Gitea | Select SQLite in the installer or provide the shared PostgreSQL connection before deployment. Review the external URL for HTTP cloning. |
| Open WebUI | Create an administrator and configure an accessible model endpoint. A model service and downloads are separate from this UI. |
| Actual Budget | Use localhost or a trusted HTTPS hostname. Complete the initial password setup before importing budgets. |
| Calibre Web | Populate the folder mapped to `/books` with a compatible Calibre library and point the app to it. |
| Navidrome | Copy music to the directory mapped to `/music`. The app sees that directory read-only. |
| File Browser | Review startup logs for first-run credentials. The file browser sees its dedicated `/srv` mount. |
| Qdrant | Use the HTTP API on the assigned loopback port. Configure authentication before sharing the endpoint. |
| Tautulli | Connect an existing Plex server in its setup wizard. |
| Syncthing | Pair your devices in the web interface. Configure additional sync ports only where needed. |

Several images use the [LinuxServer.io image conventions](https://docs.linuxserver.io/). Their templates start with `PUID=1000`, `PGID=1000` and `TZ=Etc/UTC`. Set appropriate values for your host under **Environment variables** before attaching existing files. Check each application's documentation for setup requirements, compatible architectures and version migrations.

## Use an existing database

WordPress and Nextcloud normally deploy MariaDB with the app. Nextcloud also uses Redis. Grafana and Gitea can use SQLite without a separate database container. To reuse an existing server instead, prepare an empty database with its own restricted user and password.

1. Open **Customize → Database**. The selector lists running MySQL or MariaDB containers for WordPress and Nextcloud, and PostgreSQL containers for Grafana and Gitea. A server connected to several user-defined networks has one choice per network.
2. Select the intended container and network. Enter the database name, user and password. The default internal database port must be available on that network.
3. Choose **Stack editor**. Review the existing external network and the main service's connection variables. The private environment file carries the password. A dedicated database container and its storage are omitted. Nextcloud retains its private Redis service.
4. Confirm the application can reach the database and that this account can initialize the schema. Back up the database separately from the stack and application files.

The selector recognizes standard image names. It cannot verify credentials, database privileges, application compatibility or nonstandard ports. Joining an existing network lets other members reach the application's internal ports. Only use a trusted network. Shared installations can be stopped or removed under **Stacks**. The App Store disables full removal for them to protect the external database.

## Import a catalog

Choose **External catalog → Manage external source**. Upload local JSON or use a public HTTPS URL with no credentials, query string or redirect. The shared snapshot accepts up to 300 entries and 1 MiB. Confirm the source and review any warnings before replacing the snapshot. A local file is appropriate for a catalog on an internal network. Avoid secrets in the entire file, including comments and metadata.

A minimal image entry looks like this.

```json
{
  "templates": [
    {
      "type": 1,
      "title": "Static site",
      "image": "nginx:stable-alpine",
      "ports": ["8181:80/tcp"]
    }
  ]
}
```

Select **Configure** to review access and supply required variables. Continue into the stack editor to check each file or Git reference. Unsupported settings are flagged. Imported definitions bypass the built-in one-click workflow and require a separate deployment review. Replacing or removing the snapshot leaves saved templates and running projects intact.

## Reuse an installed app

Open **Installed apps → Save as template**, choose a unique lowercase name and select **Save preset**. The shared preset retains the recognized image tag, storage type, restart policy and numeric limits. Reuse it under **Shared templates**. Each new install starts with local access, a fresh stack name, fresh credentials and dedicated storage.

Existing data, custom files, environment values and database connections stay out of the preset. A custom root becomes a fresh managed directory. Choose an external database again when needed. For a manually authored Compose definition use **Add Compose template** and keep secrets in the deployment environment.

## Check changes before an update

Open **Installed apps → Version history** for saved image tags and times. **Release notes → Load latest notes from GitHub** requests the latest published release for the built-in project when available. This is an explicit outbound request. It uses a fixed public project from the bundled catalog. Your installation names, custom registries, credentials and app settings are excluded.

The upstream release may use a different version scheme from its Docker image. Check **Upstream changelog** for release history, particularly for vendor-maintained containers, moving tags and projects that publish outside GitHub. Make a backup before applying image or schema changes.

## Add an HTTPS route

1. Enable trusted network access in Settings. Finish initial app setup on the Docker host. Keep the web app bound to loopback.
2. Under **Installed apps**, select **Set up proxy**. The shortcut is available for a matching running web app on the default environment with a local published port above 1023.
3. Review the proposed `.home.arpa` hostname and target. Choose a separate proxy login with a password of at least 12 characters. Review the existing proxy and DNS state, then acknowledge trusted network access.
4. Select **Add HTTPS route**. Zentauri adds the route with the saved proxy and network revisions. It keeps existing route credentials and DNS settings. If disabled routes already exist, review them under **App proxy** before enabling access.

Use **App proxy** to inspect route health, update the target after a container replacement and remove obsolete routes. Configure local DNS and trust the local certificate authority on client devices. Some apps need their external base URL, proxy headers or trusted hosts adjusted. API clients that supply their own HTTP Authorization header may be incompatible with an additional proxy login.

## Test coverage

The recipe tests verify names, generated credentials, storage isolation, default loopback ports, service plans and the shared database and proxy safeguards. The local Compose validation script checks all 59 recipes in three storage modes. This resolves configuration without pulling or launching third-party images. The packaged deployment-preview script additionally checks the controller's review for managed directories and named volumes.

These checks do not establish registry availability, initialization, authentication, interoperation with an external server, or support for every platform. Before moving production data, test the exact image tag, migration path, network and backup recovery procedure in an isolated project.
