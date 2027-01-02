# Incremental archives

Open **Backups → Incremental archives** in the default environment as a global administrator. This requires an unrestricted packaged controller, a writable local data directory and an interactive browser session. Keep using **Recovery points** to select workloads and roll them back. Use an incremental archive to retain several generations of controller state, selected recovery points and database exports in an encrypted Restic repository.

## First archive

1. Under **Recovery points**, capture the Docker resources you need. Include each stack's dependencies, volumes and supported bind folders. Review warnings about external paths and stop writers when consistency requires it. This step is optional for a controller-only archive.
2. In **Incremental archives**, choose **Create new repository**. Select a destination, enter a repository name and enter the same strong passphrase twice. Choose **Initialize repository**. Use **Open repository** for an existing repository.
3. Save the passphrase in a separate password manager. It is needed after a reload and on a replacement host. The UI holds it while the repository is open. **Close repository** clears the form. There is no password recovery.
4. Choose saved recovery points and running databases. Check **Include the installation key** and click **Save snapshot**. The job continues on the controller when you leave this page. Reopen this tab to check progress.
5. Check the timeline. Each snapshot represents a full selection. Restic reuses identical content chunks already in this repository. **Added** is new chunk data before repository overhead. Changing the selection does not delete older snapshots.
6. Select a snapshot and choose **Test restore**. Repeat this before relying on a new destination and after changing credentials.

Each snapshot includes controller settings, access records, managed deployment inputs, the installation key, available metrics and SQLite history. A database export does not include that container's deployment configuration. Include a recovery point for its stack as well. A previous recovery point retains its original capture time. Select a newly captured point to refresh workload data.

The home CA and network identity, external bind paths, remote credentials used only by the backup transport and unselected Docker data need separate protection. Keep an offline copy of your deployment Compose file, environment settings, connection profiles and [home identity](backup.md#home-network-identity).

## Destinations

**Local disk** uses `/srv/zentauri/recovery-points/archives-v1/repositories/<name>` in the standard installation. A local repository shares the host's failure domain. Keep a second copy elsewhere.

For **Mounted NAS**, mount the share on the Docker host first. Bind its backup directory to `/mnt/zentauri-backups` in the controller. Zentauri only lists it when that path is a separate mount. Confirm the share is connected before each run. Use a dedicated share with restrictive permissions.

For **S3**, **SFTP** or **SMB**, create a dedicated rclone configuration on the host. Run `rclone config --config /srv/backup-access/rclone.conf` outside the controller. Use profile names containing lowercase letters, digits, underscores or hyphens. The first character must be alphanumeric. Only profiles of type `s3`, `sftp` or `smb` are listed. For SFTP, set `known_hosts_file` to a verified file inside the mounted directory. Use container paths such as `/run/zentauri-backup/known_hosts` for all referenced files. For S3, configure the endpoint, region and bucket access. Use HTTPS for networked object storage. Give each destination only the permissions needed for its backup prefix.

Add the required bind mounts to your Compose service. Omit unused entries. Keep the existing data and Docker socket mounts.

```yaml
services:
  zentauri:
    volumes:
      - type: bind
        source: /mnt/backup-share
        target: /mnt/zentauri-backups
        bind:
          create_host_path: false
      - type: bind
        source: /srv/backup-access
        target: /run/zentauri-backup
        read_only: true
        bind:
          create_host_path: false
```

Recreate the service with the same Compose files and environment used for installation. Choose **Refresh sources**. The **Bucket, share or folder** field starts with the S3 bucket, SMB share or relative SFTP folder. For example, `private/production` and repository `primary` resolve to `private/production/primary` on that configured destination. Use simple path components without leading slashes. The browser cannot supply a connection URL, shell command or host path.

Keep rclone credentials private. A repository passphrase protects stored contents. Anyone holding that passphrase and read access can retrieve the installation key and other controller secrets.

## Logical database dumps

Zentauri lists running, unprotected containers using the standard image names. It invokes the database's own export tool inside the selected container. It uses the container's existing environment and creates no public port.

- **PostgreSQL** runs `pg_dump` for `POSTGRES_DB`, falling back to `POSTGRES_USER` or `postgres`. The plain SQL excludes role ownership and ACLs. Recreate needed roles before importing.
- **MariaDB** uses `mariadb-dump` for `MARIADB_DATABASE` or `MYSQL_DATABASE`. It includes routines and events. A single transaction provides consistency for transactional tables. Pause writes for other engines.
- **MongoDB** uses `mongodump --archive` for all available databases. A configured root account authenticates against the admin database.

The dump fails if the image lacks the tool, the matching password has changed or the credential is available only through a file-based secret. A failed export stops that snapshot. Separate dumps and recovery points are taken at different times. Quiesce related services when they need a common transaction boundary.

## Verify, extract or stage

Select **Automatically test this snapshot after saving** to run a restore check at the end of the backup job. It downloads the entire archive and needs enough free space for a temporary copy. A failed test leaves the saved snapshot in the timeline for investigation. The checkbox stays selected while this view is open.

**Test restore** restores into a private temporary directory and runs Restic's data verification. It checks the archive layout and launches a disposable controller-image container with networking disabled, no host mounts and a 512 MiB temporary filesystem. The probe checks the restored administrator records and SQLite integrity. It does not start workloads or replay logical dumps. Test large controller states and application-level imports on an isolated recovery host.

**Browse files** lists regular files, including controller files, SQL dumps, MongoDB archives and recovery-point payloads. Filter by path to narrow a list above 300 results. A recovery-point payload is one archive file. This browser does not unpack nested volume archives.

**Extract** writes one chosen file. **Stage full recovery** restores a new directory containing `controller/`, `zentauri.json`, any selected `recovery-points/` and any `databases/`. The result shows a private host path below `/srv/zentauri/recovery-points/archives-v1/exports/`. Review the unencrypted output and remove it when finished. No live workload gets overwritten.

Temporary snapshots and restore checks require free local space for the full selection, including any logical dumps. Off-host deduplication reduces transfer and repository use. It does not eliminate local staging.

## Disaster recovery on a fresh machine

1. Install Docker and obtain a compatible Zentauri image. Keep the new controller stopped. Choose an empty private data directory. Reconnect the backup destination using the same profile and passphrase.
2. Transfer a staged full recovery directory securely, or use Restic directly if the old controller is unavailable. The example uses a mounted repository. For remote storage, use `rclone:profile:bucket/folder/primary` and point `RCLONE_CONFIG` at the matching profile. Restic prompts for the passphrase.

```sh
umask 077
export RESTIC_REPOSITORY=/mnt/backup-share/primary
restic snapshots --tag zentauri-archive-v1
restic restore --verify SNAPSHOT_ID --target /srv/restore-stage
```

3. Confirm `/srv/restore-stage/zentauri.json` exists. Use the same image reference as your Compose project in `ZENTAURI_IMAGE`. The offline preparation helper requires an empty destination and no Docker socket.

```sh
install -d -m 700 /srv/zentauri
docker run --rm --network none --read-only --cap-drop ALL \
  --mount type=bind,src=/srv/restore-stage,dst=/source,readonly \
  --mount type=bind,src=/srv/zentauri,dst=/restore \
  --entrypoint python3 "$ZENTAURI_IMAGE" -IB /usr/local/lib/zentauri/archives.py prepare
```

4. Recreate the original Compose configuration, storage paths and required external secrets. If you use an external installation key file, restore that same key at the configured location. Start the new controller and sign in with a restored administrator account.
5. Review the copied recovery points. Verify each point before restoring resources. Review network subnets, image availability and host paths on the new machine. Keep restored services offline until dependencies and permissions are correct.
6. Import logical dumps into clean, compatible database instances using `psql`, `mariadb` or `mongorestore --archive`. Inspect the database names in `zentauri.json` first. Choose one recovery source per database. Avoid importing into an already restored data directory unless you have planned the merge.
7. Verify application data and client access, then re-enable jobs and network access. Remove plaintext staging data only after validating the recovery and retaining the encrypted backup.
