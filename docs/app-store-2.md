# App Store

Open **Tools → App Store** as a global administrator on the local Docker host. Each installation is an ordinary Compose stack. You can inspect logs, restart a service, change the Compose file and review previous revisions under **Stacks**.

## Install an app

1. Search by app name, category or repository. Each card shows the proposed loopback port and image. If the stack name or port is taken, Zentauri suggests another.
2. Select **Install** to accept the defaults or **Customize** to change the stack name, tag, address, host port, restart policy, storage, environment or resource limits. A multi-service recipe lists its companion images before deployment.
3. For a different image tag, custom directory, extra environment variables or access beyond loopback, use **Stack editor**. Review the prefilled Compose definition, private environment file, ports and host paths before deploying.
4. Save any generated credentials and open **Manage stack** to check startup. You can leave during deployment. A saved project that failed to start can be retried from **Stacks**.
5. For a web app, use **Open app** in the App Store or Dashboard. Some apps need several minutes to initialize. Create the first administrator locally before making a setup page reachable from other devices.

**Install** previews a new project and checks each expected service, mount and published port. An unexpected replacement, extra service, device or privilege stops the one-click operation. The final save includes the reviewed configuration. Docker still needs access to the image registries and enough free space to download and start the services.

## Original recipes and first connection

See the [expanded app catalog](app-catalog.md) for additional recipes, shared databases, changelogs and proxy setup. The port column shows the starting TCP port on the Docker host. Use the actual port displayed after installation.

| App | Port | First steps |
| --- | ---: | --- |
| Jellyfin | 8096 | Complete the web wizard. Copy media into the dedicated `media` folder and add `/media` as a read-only library. Configuration and cache are stored separately. |
| Immich | 2283 | Register the first user as administrator. The generated password belongs to PostgreSQL. The server and machine learning service use matching image tags. Valkey and PostgreSQL with VectorChord stay internal. |
| Nextcloud | 8080 | Create an administrator in the setup page. Database settings are supplied automatically. The displayed password belongs to the MariaDB app account. A separate generated root password stays in the stack environment file. Redis and MariaDB stay internal. |
| Vaultwarden | 8081 | Register locally, then set `SIGNUPS_ALLOWED=false` in the service environment if you want to close registration. Configure the external `DOMAIN` and trusted HTTPS before remote use. |
| Grafana | 3000 | Sign in as `admin` with the generated password and add a data source. The default installation stores dashboards and preferences in Grafana’s data directory. |
| Home Assistant | 8123 | Create an owner account, then add integrations manually. This bridge-mode installation has no host network, privileged mode or USB devices. Some discovery protocols and radios need additional configuration. |
| Nginx | 8181 | Open the default site. Edit `data/index.html` on the host. The site is read-only inside the container. |
| PostgreSQL | 5432 | Connect as `postgres` to the `postgres` database with the generated password. |
| MongoDB | 27017 | Use `root`, the generated password and the `admin` authentication database. The separate `config` folder holds configuration data. |
| MariaDB | 3306 | Connect as `root` with the generated password and create a dedicated application user. |
| Redis | 6380 | Authenticate as `default` with the generated password. Append-only persistence is enabled. |
| Valkey | 6381 | Authenticate as `default` with the generated password. Append-only persistence is enabled. |
| Uptime Kuma | 3001 | Create the first administrator, then add a monitor. |
| Ollama | 11434 | Connect a local Ollama client and download a model. The preset starts in CPU mode. |

The Immich recipe follows the [Immich v4.0.1 Compose configuration](https://github.com/immich-app/immich/blob/v4.0.1/docker/docker-compose.yml), including the PostgreSQL 19 storage layout. Changing the Immich tag alone cannot migrate an older database. Consult the [Immich installation guide](https://docs.immich.app/install/docker-compose/) before changing major versions. Nextcloud follows the [official MariaDB and Redis example](https://github.com/nextcloud/docker/blob/master/.examples/docker-compose/with-nginx-proxy/mariadb/apache/compose.yaml) with the app published on loopback. Setup and background processing options are documented by [Nextcloud](https://github.com/nextcloud/docker).

## Ports, links and network access

A loopback binding such as `127.0.0.1:8096` is reachable from the Docker host. On another computer or phone its loopback address points to that device. The installed list only offers web links for a matching running service, a live published port and a compatible browser address on the default environment. Database ports are shown as connection information. An app's own login and transport settings are independent of Zentauri's network access.

**Find port** starts after the number in the host port field. It considers TCP mappings of running and stopped Docker containers. On a packaged local controller it also checks listening host TCP ports with a temporary read-only helper using the current controller image, host networking, no mounts and no capabilities. The helper exits automatically and returns only TCP port numbers. If unavailable, the form indicates that only Docker bindings were checked. No port is reserved. A different program can claim it before deployment.

Use a trusted HTTPS reverse proxy for browser access over the network. Choosing **All IPv4 interfaces** can expose the service on every host network. Check firewall rules, proxy settings and allowed hostnames first. Nextcloud may require a trusted domain when you add a hostname.

## Storage, limits and credentials

The default is `/srv/zentauri/apps/<stack>/`. Zentauri creates only the required new subdirectories on first deployment and refuses an occupied app directory. The form shows every destination. A custom root requires you to create the listed subdirectories with appropriate ownership first. Choosing Docker volumes creates a separate project-owned volume per mount. Changing the mount location does not copy existing data.

| Recipe | Directories under the installation root |
| --- | --- |
| Jellyfin | `data` for configuration, `cache`, `media` |
| Immich | `data` for uploads, `cache`, `models`, `database`, `queue` |
| Nextcloud | `data` for the application and files, `database`, `queue` |
| MongoDB | `data`, `config` |
| Other recipes | `data` |

CPU and memory limits are empty unless required by host policy. A limit applies separately to every service. For example, a 1 GiB memory limit on a three-service stack allows up to 1 GiB for each service. Ensure there is enough total capacity, especially for photo processing and model downloads.

Generated passwords and optional variable values go into the stack's private `.env` file. Administrators can recover them in the stack editor. Changing an initialization password in the Compose configuration does not necessarily change it inside an existing database. Follow the application's password rotation procedure.

## Reuse a template

- In **Customize → Save as shared template**, choose a unique lowercase template name. The preset retains the image tag, restart policy, resource limits and choice of managed folder or Docker volume. It excludes custom paths, manually supplied variables, credentials and network exposure. Reusing the preset generates a new name, available port and credentials. Check these values and re-enter custom settings before deploying.
- In **Shared templates → Add Compose template**, enter a reusable Compose file. Administrators who can access the library can read the entire file. Reference variables instead of embedding secrets. **Use template** opens the stack editor so you can supply values and review the plan.
- For Git sources, overrides and editing existing shared definitions, use **Stacks → App Store → Saved templates**. Removing a template leaves deployed stacks intact.

## Versions, backups and removal

**Customize → Image tag** offers the preset tag, known local tags for that repository and suggested release channels. You can also type a compatible tag. A different tag opens the stack editor for review. Check application-specific migration rules before changing major versions. A mutable tag can point to different image contents over time.

**Installed apps → Version history** shows saved tags and times from recognized applied editor revisions. **Manage stack → Deployment history** opens the rollback workflow. Rolling back Compose configuration cannot reverse a database schema change or restore deleted files. Back up persistent data and the stack configuration together before upgrading. Include host directories separately if your backup selection only covers Docker volumes. For a consistent database backup, use the application's export procedure or stop the services before copying data.

**Remove → Stop and review** stops the complete app, including dependencies. Cancellation leaves it stopped. Verify the listed containers, revision count, folders or volumes, network and schedules. Confirm the exact stack name and the data deletion checkbox to proceed. This also erases the app's dedicated media folder even if the application mounted it read-only. Move unique files elsewhere first.

Permanent removal requires an exact match between the stored recipe, project membership, stopped containers and verified storage. A custom or shared resource can prevent removal. Inspect it under **Stacks**. Ordinary stack removal keeps persistent data.

## Verification

Run the focused checks from the repository root with Node 24 and Docker Compose available.

```sh
node --experimental-strip-types --test web/quickInstall.test.ts web/stackCatalog.test.ts
node --experimental-strip-types scripts/test_app_catalog.mjs
```

The Compose check resolves all 59 presets with managed folders, explicit volumes and custom directories. It does not pull or start third-party images. With a packaged local image and Playwright installed, `scripts/test_app_preview.cjs` submits 118 real deployment previews for the default and volume modes. It checks the service and access plans and stops before saving. The opt-in packaged browser test in `scripts/test_app2.cjs` exercises a temporary Nginx installation and removal on a local Docker host with the required images and Playwright installed. A successful configuration check alone does not establish that an image is downloadable, that a service will initialize on a particular architecture, or that a third-party migration is supported.
