# Database Center and Migration Center

Use these pages as an unrestricted administrator of the packaged controller on the default Docker host. Data remains on that host unless you export it or configure an archive destination. Every recovery point, dump and extracted file can contain secrets. Restrict access to /srv/zentauri and its backups.

## Connect a local database

Open **Database Center** and choose a trusted, running container. The list includes supported containers created outside Zentauri. The image name must end in postgres, mariadb, mysql, mongo or redis before its tag or digest. Protected containers are omitted. No published database port is required.

Zentauri runs fixed commands using clients inside the selected container. Standard images and their normal startup environment are expected. Check client availability, the standard internal port or socket and the original initialization credentials if an operation fails. A rotated database password, a secret supplied exclusively by file, a custom client installation or an alternate authentication plugin can prevent access.

- **PostgreSQL** uses psql and the POSTGRES_USER and POSTGRES_PASSWORD environment. Tables in the public schema are supported.
- **MariaDB and MySQL** use their native clients and root credentials from MARIADB_ROOT_PASSWORD or MYSQL_ROOT_PASSWORD. Make sure the image includes its dump utility.
- **MongoDB** uses mongosh and, when configured, MONGO_INITDB_ROOT_USERNAME and MONGO_INITDB_ROOT_PASSWORD. Native backups require mongodump and mongorestore. Creating a database also creates a collection named data.
- **Redis** uses redis-cli and optionally REDIS_PASSWORD. Database indexes 0 through 15 reflect the usual standalone setup. Redis databases are preallocated. Use Browse to scan keys and inspect string values, type, memory and expiry. Cluster and custom database layouts are outside this workflow.

## Inspect data and performance

1. Select the database in **Browse**. The bar length compares its reported storage with the largest database on this server. Redis compares key counts. Refresh databases after external changes.
2. Filter the listed tables, collections or current Redis key scan. Select **Browse** on an item. SQL and MongoDB show 100 records per page. Rows can move between pages while writers are active. Use **Columns** for SQL data types and nullability.
3. **Export visible JSON** downloads only the visible result. SQL clients return display strings and some native values lose type information, including nulls, timestamps, binary fields and MongoDB object IDs. For recovery use native dumps or full backups.
4. Open **Activity** to inspect connections or slow operations. SQL and MongoDB report live operations running for at least one second. Redis shows timing from up to 100 slow log entries. Query text is withheld. This view does not retain historical SQL statements.

The database browser limits results to 2 MiB. Narrow queries when inspecting wide tables. Named SQL objects use letters, digits and underscores, beginning with a letter or underscore. Use native clients for quoted names, advanced types and other schemas.

## Write data deliberately

The workspace opens in read-only mode. Turn it off and type the exact container name before a write. Successful changes restore read-only mode. Review the selected database and table before continuing. Database writes act immediately. Back up the data before changes.

**SQL editor** supports a single SELECT, optional equality comparison, ORDER BY and LIMIT up to 200 rows. The editor rebuilds an allowed statement and uses a read-only transaction. In write mode a single simple INSERT with text or integer values is also supported. Examples for an existing notes table follow.

```sql
SELECT id, title FROM notes WHERE id = 1 ORDER BY title LIMIT 20
```

```sql
INSERT INTO notes (id, title) VALUES (2, 'Example')
```

Functions, joins, arbitrary SQL scripts, shell commands and schema changes are outside the editor. For migrations requiring transactions or dependencies, use your database tools.

**Import data** accepts an array with 1 to 200 JSON objects, up to 400 KiB. Use the same scalar fields in each SQL row. Select an existing SQL table first. MongoDB can create a collection during insertion. Redis accepts one object with string fields key and value and keeps existing keys intact. Some engines can partially apply a batch before reporting a constraint violation. Inspect the destination before retrying.

**Administration** creates or deletes application databases on SQL servers and MongoDB. Type the database name a second time before deletion. System databases are protected. Deleted data needs a separate backup for recovery.

Use a dedicated account beginning with zt_ and a short lowercase suffix. Copy the generated password immediately. Passwords are displayed once. Protect query results and exported records as private data.

- SQL readers can select data. Writers can also insert, update and delete. PostgreSQL grants apply to current public tables and writer sequence access. MariaDB and MySQL grants apply to the selected database and use the percent host pattern. Check network exposure first. Revocation removes database-specific grants. The login, inherited roles and default PUBLIC privileges can remain.
- MongoDB readers and writers receive the selected database's read or readWrite role. Removing an account drops it from that database.
- Redis ACL users are scoped to keys beginning with the account name and a colon. ACL rules apply across the server. Arrange ACL persistence separately. Removal deletes the ACL user.

## Back up and recover one table

In Browse, open a table or collection and select **Back up table** or **Back up collection**. PostgreSQL creates a custom dump, MariaDB and MySQL create SQL exports without triggers, and MongoDB creates a native archive. Files are stored privately below /srv/zentauri/recovery-points/table-dumps. Transfer them separately when moving a host.

In **Table backups**, choose a dump created by this installation for the exact container. Type a new database name twice and authorize the change. Zentauri verifies the saved receipt and checksum, creates a new database and restores there. The source remains available. Check the restored rows and constraints before merging anything. Missing schema dependencies can prevent a complete restore and leave a new, partial database. A recreated container has a different identity. Keep native dumps for independent recovery using matching tools. For Redis, use a consistent backup of its persistent data.

## Protect and compare changes

Open **Migration Center → Protection** and type POLICY to enable or disable pre-change snapshots. Supported local stack saves, removals, moves and rollbacks, container edits and removals, app or game purges and network or volume removals create an installation recovery point before submission. A failed checkpoint blocks that request. Failed or cancelled operations may still leave a point.

These checkpoints contain controller configuration, deployment records, user and audit state and applicable history. Keep the installation key separately. Back up images, container files, volumes and live database contents through their own workflows. Background jobs, changes made directly in Docker and operations outside the selected actions are outside this policy. Monitor free space and remove superseded points through **Backups**.

Use **Compare** for changes between signed recovery points. A different resource record or payload checksum counts as changed. For file-level differences in incremental snapshots, choose encrypted incremental archives and unlock the same repository used in **Backups → Incremental archives**. Select the earlier and later snapshots. The list shows added bytes per snapshot and up to 500 changes. A compressed volume or table dump appears as one archive file.

In **Recover files**, choose the backup date, volume or folder and filter by part of a path. Up to 300 regular files appear at a time. **Recover copy** extracts the chosen file to a new private name below /srv/zentauri/recovery-points/recovered-files. Inspect the copy before replacing anything. Directories, links and device nodes cannot be extracted individually. To recover a file from a repository snapshot, use the [incremental archive browser](#/docs/archive-center).

## Move one application

1. In **Backups → Recovery points**, capture the application with all containers, networks, volumes and eligible bind folders. Include a managed stack to carry its saved project inputs. Keep your original Compose files, source repositories, independent database backups and all external dependencies.
2. Open **Migration Center → Export app**. Choose the recovery point, a unique lowercase package name and a long passphrase. Confirm the name. The export verifies each payload and writes an encrypted Restic directory. A container snapshot includes its image and writable layer. It does not publish an image tag to a registry.
3. Save the original fingerprint and passphrase separately. Transfer the complete directory under /srv/zentauri/recovery-points/transfers to the same parent on the destination. Preserve private ownership and permissions. Never share credentials in issue reports or chat logs. Treat the package like administrator access to its workloads.
4. On the destination open **Import app**. Supply the package name, passphrase and fingerprint received from the source administrator through an independent, trusted channel. Inspect the source and item list. A matching fingerprint identifies the same package. It cannot establish trust in an unknown author.
5. Keep the original paths and host ports for a managed project. To change them, map each supported folder to a separate destination and review port bindings and exposure. Remapping creates a runtime-only point. Recreate Compose definitions separately and update embedded service URLs, firewall rules and dependent clients. Check for name, port, subnet and path collisions before recovery.
6. Confirm the trusted source and stage the point. In **Backups** review the new plan, including any affected existing containers, before restoring selected resources. Test access and data before retiring the old host.

Supported bind folders include /srv/zentauri/games/NAME and /srv/zentauri/apps/NAME with a data, config, media, cache, queue, models or database subdirectory. Privileged containers, extra capabilities, mapped devices, external storage and host namespaces can prevent export. Export and import run in the background while the controller stays up. Allow space for both staging and final copies. Keep the source fingerprint before restarting the controller.

## Move a whole controller offline

Follow **Migration Center → Move a host**. For a full recovery use an encrypted archive including the installation key. An app package has a different format.

1. Capture the required workloads and managed data. Run an archive backup with those recovery points selected. Include logical database exports where applicable. Test the restore. Save the full 64-character snapshot ID and passphrase separately.
2. Pause writers, make the final backup and stop the old controller before cutover. Copy the complete local repository, a trusted installer and the matching tagged Zentauri controller image to the new host. Keep independent copies of host-level settings, network identity, TLS material, external secrets, application files and anything excluded from the archive.
3. On a fresh machine install Docker Engine and Compose, then load the trusted image with docker load. Place the root-readable repository in a private directory outside /srv/zentauri. Allow free space for the staged snapshot and the recovered state. No previous Compose project, Zentauri configuration or data directory may exist.
4. Run bash install.sh, choose **3 · Restore**, provide the locally loaded tag and repository path, and enter the full snapshot ID. Confirm RESTORE only for your own trusted source. Enter the passphrase at the hidden prompt. For an already verified staging directory containing zentauri.json and controller, answer no to the encrypted repository prompt.
5. The helper has no network or Docker socket. It verifies and prepares the controller state. The installer then starts the controller with the normal loopback defaults. Archived administrators and automation regain access. Review network settings, monitoring and schedules before reconnecting clients.
6. Sign in with an archived account. Inspect the staged recovery points in Backups. Restore workloads separately and replay the optional logical dumps under /srv/zentauri/recovery-points/offline-databases with matching tools. Test application health and client access before removing the old installation.

If preparation fails, the installer stops before startup. Check disk capacity, source permissions, passphrase, snapshot ID and image version. Inspect the destination and preserve any partial data before retrying on a fresh target. Keep the old host offline while verifying the new one. For rollback, stop the new host before restarting the old one and reconcile any writes that happened after cutover.

