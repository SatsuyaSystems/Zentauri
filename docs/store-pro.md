# App Store Pro

The App Store offers 59 built-in recipes. **Install** creates a new local stack. **Customize** lets you change its name, image tag, address, port, resource limits, storage, environment and supported database settings. Standard installs bind to loopback and use folders under `/srv/zentauri/apps/<stack>/`. CPU and memory limits start empty unless the controller requires them. The Stack editor opens with the chosen settings and the generated environment already filled in.

## Organize and deploy a group

Use the heart on a recipe to mark a favorite. Choose a rating from 1 to 5 or choose **Rate** to clear it. **Personal filters** shows favorites or sorts rated recipes by score. These are personal choices saved in this browser for the current account and Docker environment.

1. Choose **App groups**. Select two to eight apps in deployment order. Each appears once.
2. Enter a group name and choose **Save group** to reuse the list on this browser. The saved list contains only the name and recipe choices. Ports, host paths and credentials are determined on each run.
3. Optionally enter a lowercase stack prefix. For example, `demo` turns `nginx` into `demo-nginx`. Keep **Zentauri app directory** for host folders or select **Docker volume** for separate named volumes.
4. Choose **Review group** and inspect the order, tags, loopback ports, supporting services and storage. Packaged local installs also check host listeners. No port is reserved. A changed plan requires another review.
5. Choose **Deploy group**. The browser submits one new stack at a time through the standard Compose preview and save flow. You can switch pages. Keep the tab open. Return to **App groups** to stop after the current app. Detailed deployment progress appears under **Operations → Task Manager**.
6. Verify each stack under **Installed apps**. Administrators can retrieve generated credentials from each stack's private environment. Back up the data directories or volumes separately.

A group is a deployment queue. Each stack has its own lifecycle, network, database dependencies and storage. If one fails, later entries wait for a new run and completed stacks remain available. Inspect the failed stack before retrying. Closing or reloading the tab interrupts the queue. An operation already accepted by the controller may still finish.

## Guided installs

**Customize** includes a three-part guide for Immich, Nextcloud, WordPress, Jellyfin, Grafana, Gitea, Home Assistant and Vaultwarden.

- **Prerequisites** compares suggested memory with reported host capacity and any selected limit. It shows local image availability for companion services. Recommendations are estimates, and the guide never applies a resource cap.
- **Storage plan** lists the persistent directories for each service. Back up related data together. A local image can still need a registry pull during deployment.
- **First launch** describes the app's initial setup. Configure authentication locally before opening access to a network.

When using **Custom host directory**, you can choose a saved location. Zentauri adds the stack name to that path. Create the listed directories on the selected Docker host and verify the intended disk is mounted before deployment. Review non-default network, storage and environment settings in the Stack editor.

## Give each app a database and login

| App | Bundled default | Shared database |
| --- | --- | --- |
| WordPress | MariaDB | MariaDB or MySQL |
| Nextcloud | MariaDB and Redis | MariaDB or MySQL, with Redis retained |
| Grafana | SQLite | PostgreSQL |
| Gitea | SQLite | PostgreSQL |

An existing database must be running on a user-defined Docker network. **Customize → Database** lists eligible containers and networks. Choose the correct host and network. Other containers on that network may reach the app. A user-defined network alone does not enforce database isolation.

For a **local MariaDB or PostgreSQL stack installed by Zentauri**, a global administrator can use **Managed database account** with an unrestricted browser session.

1. Enter the final application stack name first. Select the database's default Compose network.
2. Choose **Check database**. The controller checks the requested app, Docker ID, stack ownership, running state, database image and network. It checks for a matching login and database without modifying them.
3. Inspect the generated account identifier and type the application stack name. Choose **Create database and user**. This changes the database immediately. The app and stack name determine the identifier on that server. The database and login share this identifier.
4. The new password is filled into the form. Check the stack configuration and save it. The generated Compose file references the app's private environment. Keep database credentials out of shared templates.
5. If you cancel before saving, the database and login remain. Select the same app, stack name and database to check again. **Rotate password** changes the existing login immediately and can interrupt clients. Update any affected consumers separately. Rotation does not change an already deployed stack.

PostgreSQL receives a login without server administration privileges and a database owned by that login. MariaDB receives grants on its own database. Existing server defaults, roles and grants still apply. The controller uses fixed client commands in the database container and sends statements over standard input. Protect database logs and backups as sensitive material. Conflicting or partial accounts need manual inspection. The tool never drops a database or user.

For an external database or a different network, prepare an empty database and a dedicated account yourself, then enter its credentials. The Stack editor removes the bundled database service and uses the selected external network. Back up the shared database separately. Full app removal is unavailable for shared database stacks.

## Verify a community catalog

1. Obtain the catalog URL or JSON file and get its SHA-256 checksum from a trusted independent source. A publisher can calculate the value with `sha256sum catalog.json`.
2. Open **External catalog → Manage external source**. Select the file or a public HTTPS URL.
3. Enter the 64 hexadecimal characters under **Publisher SHA-256**. The controller compares the exact file bytes before saving. Formatting and trailing newlines affect the result.
4. Check the stored origin, checksum and import date. Replacing a pinned snapshot requires a checksum. The previous checksum is reused on refresh unless you enter a new one. A mismatch leaves the previous snapshot intact.
5. Review the resolved permissions and deployment files before installing. A checksum proves that a file matches the supplied digest. Publisher identity depends on where you obtained that digest. The check does not authenticate referenced images or future Git commits.

Unpinned imports remain available and are labeled accordingly. Catalogs are shared by deployment administrators. Use public credential-free URLs and omit secrets from uploaded JSON. See [catalog formats and import limits](app-catalog.md).

## Import a container or host Compose file

**Import configuration → From container** generates a portable template from one container's redacted Compose export. Review the image, restart policy, resource limits and internal ports. Command arguments, entrypoint and environment values use required placeholders. Host paths, port publications, network associations, devices, labels and elevated privileges are excluded. Review required storage and any image-declared volumes before launching. Save the reviewed template for other administrators or send it to the Stack editor.

**From host** is available on the default environment. Mount one explicit project directory read-only in the controller. Give the controller process read access to selected files and search access on their parent directories. Set `ZENTAURI_BROWSE_ROOT` to that mount's path inside the controller. An example Compose service fragment follows.

```yaml
services:
  zentauri:
    environment:
      ZENTAURI_BROWSE_ROOT: /projects
    volumes:
      - /srv/example-projects:/projects:ro
```

Keep all existing mounts, including the Docker socket and the private data directory. Recreate the controller to apply this change. Select a YAML file under the approved root. The read-only browser rejects links and special files. It checks the selected revision before reading. Only the chosen UTF-8 file is copied into the editor. Supply any additional files, rewrite relative paths and provide environment values separately. Importing a copy does not adopt the original running stack.

## Before updating

Open **Installed apps → Check compatibility**, enter a proposed image tag and review the local comparison. It flags major changes, downgrades, ambiguous tags, companion image changes and shared database backup needs. The comparison does not pull an image, execute a migration or certify compatibility. Check the release notes, actual registry digest and restore procedure before updating. Roll back application files and database data together when a schema change requires it.

## Verification

Run the focused planner, export and compatibility tests with `node --experimental-strip-types web/AppPro.test.ts`. Rust tests cover exact-byte catalog pinning and generated database identifiers.

The opt-in packaged checks use Playwright, a local controller image, `postgres:16-alpine` and `mariadb:11`. Run them on a test Docker host. They create temporary projects, publish loopback ports and remove their own containers, networks and volumes when finished.

```sh
node --experimental-strip-types scripts/test_app_pro.cjs zentauri:6.0.0
node scripts/test_app_group.cjs zentauri:6.0.0
node scripts/test_app_import.cjs zentauri:6.0.0
```

All three packaged checks passed locally. The first covered catalog pinning and mismatch rejection, favorites, ratings, mobile group planning, redacted template generation, dedicated database accounts, duplicate refusal, credential rotation and TCP sign-in. The second deployed PostgreSQL and MariaDB from one group in the browser, then checked deployment order and separate storage. The third tested a temporary read-only project mount, file filtering, stale revisions, link rejection and transfer of the reviewed Compose file to the Stack editor. These checks do not cover every app startup, private catalog provider, external database, data migration or multi-host deployment.
