# Back up and restore Zentauri

For individual or combined Docker rollback and offline controller activation, see [Recovery points](backup-v1.md#create-a-recovery-point). For encrypted local configuration snapshots and password-protected exports, open the [Backup Center](backup-v1.md). For scheduled uploads while the server is running, see [S3 configuration backups](config-backup.md). Online archives cover a smaller set of files. Unlock a portable export before using the restore procedure below.

Use `scripts/backup.py` for an **offline backup of an initialized Zentauri installation**. It needs Linux, Python 3.11 or newer and a local filesystem supporting `flock`, directory syncing and `renameat2(RENAME_NOREPLACE)`. No Python packages or Docker access are required for directory backups.

**Plan a maintenance window.** Stop Zentauri and any other process writing into the files being backed up, including workloads using relative bind mounts there. The dashboard, API, Git polling and webhooks are unavailable while the server is stopped. Running Docker workloads normally continue independently. The utility checks the server's exclusive `access.lock` and holds it through publication. Other writers can ignore that lock. Never remove the lock file to force a backup.

## Scope and confidentiality

The archive contains accounts, password hashes, teams, environment groups, roles, runtime policies in `governance.json`, metric history, Helm release fingerprints, local audit history, deployment records, retained checkout directories and other regular files under `ZENTAURI_DATA`. The Compose installation also stores Docker configuration in this directory. The tool skips the transient setup code, lock file, installation key and top-level `trivy/`, `controller-updates/`, `agent/`, `apps/`, `network/`, `recovery-points/`, `games/` and `game-archives/` directories, then creates a fresh lock on restore. **Save the original installation key separately.** The standard Compose service keeps it at `/srv/zentauri/installation.key`. A copy of the marker `vault.check` without its matching key prevents startup. In-memory sessions expire on restart.

**Gzip compression provides no encryption or authentication.** Use a private, encrypted backup location outside the project, authenticate copies before restoring, restrict operator access and keep a protected off-host copy. Keep encryption keys separately. Compose files, Docker registry credentials and private keys may be present. Only restore trusted snapshots. Restored Docker configuration, deployment files, accounts and webhook hashes affect future access to your hosts.

Back up the service configuration, proxy and SSO secrets, external Docker contexts and credentials, SSH material and credential helpers separately. Save the Zentauri version and deployment settings alongside each snapshot. Use application-consistent backups for managed databases, Docker volumes and bind mounts. This tool neither snapshots the Docker engine nor rolls back running workloads.

## Accounts and editor history

Backups of the controller can contain passkey registrations, sharing rules, encrypted shared secrets and account password hashes. Keep the installation key in a separate protected location. A restore can bring back older users and keys. Check them before opening access to other devices. The controller reads the data format marker before first setup and refuses an unknown format. Retain the pre-upgrade backup if a downgrade becomes necessary.

The small-file editor's version history and trash are separate working data. Back up application files and game worlds independently. An editor revision cannot replace database dumps or a consistent application backup.

## Home network identity

The Linux Compose companion keeps the [home HTTPS](https.md#home-network-access) settings in `control/settings.json` and the certificate authority (CA) and server certificate with their keys in `identity/` under `ZENTAURI_HOME_DIR`. Both directories are private. The default parent is `/srv/zentauri/network`. The CA private key is separate from the controller's `installation.key`. Backup Center, S3 configuration backups and `scripts/backup.py` all exclude this companion directory. Exclude the transient `control/control.sock` from copies. Keep both PEM bundles private.

1. While access is active, open **Settings → Network access** on the controller host. Record the CA's SHA-256 fingerprint separately so you can verify it after recovery. If access has never been enabled, there is no CA to save.
2. Before moving to another host, choose **Disable network access** and **Save changes**. Verify **Disabled** before making the migration copy. An enabled configuration can start listening again as soon as the saved network matches.
3. Run `docker compose stop zentauri`. Copy the entire companion directory to encrypted, access-controlled storage, preserving numeric ownership and permissions. Anyone with the CA private key could issue certificates trusted by your devices. Only share the public certificate with clients.
4. For a routine backup on the original machine, run `docker compose start zentauri` and check its status. For a migration, keep the old instance offline.

Restore only a trusted copy while the companion is stopped. On a replacement host, use a copy saved with network access disabled or start with a fresh identity. Keep the companion stopped during controller recovery. Before restarting it, compare the restored CA fingerprint with your record. For the default location, the following command prints the fingerprint and validity dates. **Never send `issuer.pem` to a device. It contains the private key.**

```sh
sudo openssl x509 -in /srv/zentauri/network/identity/issuer.pem -noout -fingerprint -sha256 -dates
```

Once the local controller and companion are ready, verify the interface, subnet and router again. Check the displayed CA fingerprint after enabling access.

If the identity is missing or compromised, retire the old CA from client trust stores. Use a fresh identity in a new private directory, enable access locally, verify the new fingerprint and install the new public certificate on each device. Never restore a suspected compromised key.

## App Store data

New app folders under `/srv/zentauri/apps/` and the private `network/` directory are excluded from manager archives. Keep separate backups of app data, any custom directories, explicitly selected volumes and both network certificate bundles. Stop writers or use application-native backups for databases. Restore the original app paths and ownership before redeploying a saved definition. Existing volumes remain in use until you explicitly migrate them.

## Game worlds

The default host path is `/srv/zentauri/games/<stack>`. Inside the Zentauri service this is `/data/games/<stack>`. Online configuration snapshots and offline manager backups include `game-schedules.json` and `game-maintenance.json` when present. Both skip the live `games/` directory and the separate `game-archives/` directory. A saved Compose definition records the mount and settings, so a redeploy with missing data can start an empty world.

### Create and verify a game backup

1. Open **Game servers**, select the server and check **Game data**. The displayed source is the dedicated host folder or local Docker volume. Check the game version, loader and installed mods before an upgrade. Only the displayed mount is captured. Save the stack definition, secrets and any additional data mounts separately.
2. Ask players to leave, save the world and stop the server cleanly. Stop any other writers using this storage. **Backups → Create backup** captures all supported files below the game mount. A live backup can fail when files change or miss progress the game has yet to flush.
3. Choose **Verify** to compare the stored size and SHA-256 digest. **Download** saves a gzip-compressed tar file. Protect this unencrypted copy away from the Docker host. It can contain private player records, credentials, scripts and mods. Check the digest after transfer and test the save with matching game software in an isolated project.
4. To keep automatic copies, select **Automatic backups**, choose an interval from 1 to 168 hours and retain 1 to 30 scheduled copies. The first run is due at the next available storage check. A successful scheduled backup prunes older scheduled copies of this game. Manual copies and pre-restore snapshots stay until you explicitly delete them. Scheduled backups leave the server running. Check the last result and allow extra space for independent manual copies.

Local archives live under `/srv/zentauri/game-archives/` in the Compose installation. To migrate the archive library, stop Zentauri and copy that entire directory with its private permissions and `index.json` together. A server keeps its history across a container replacement on the same Docker context, game and storage. Switching host paths or recreating a named volume changes the storage identity. Save the individual archive off-host before changing storage. Recheck the schedule after renaming or replacing a server.

### Restore a game

1. Stop the server and all writers. Keep them stopped until the restore has finished. Check free space for both a compressed backup of the current data and a second unpacked game tree.
2. Open **Game servers → Backups**, choose **Verify**, then **Restore** on the desired snapshot. Confirm the current container name. Zentauri checks the archive again and saves an independent backup of the current data before unpacking the requested snapshot. It replaces the contents of the selected mount, including files that are absent from the backup. The server stays stopped.
3. On success, check ownership, settings and the expected world files in **Files** before starting. Check logs, player progress and mods before inviting players back. To undo the restore, repeat these steps with the pre-restore backup.
4. If the operation is interrupted, keep the server stopped. Preserve the current tree, the most recent backup and any `.zt-restore-*` working directory. Inspect them on the host before resuming. Unresolved restore directories block further game snapshots to keep an incomplete tree out of retention.

The helper accepts up to 200,000 entries and 50 GiB of source file contents per archive. It rejects special files, hard-linked files, absolute links and links pointing outside the tree. Each transfer has a ten-minute time limit. Backups preserve numeric ownership and ordinary permission bits. For a manually downloaded archive or a migration to new storage, restore a trusted copy into a separate empty directory with the proper owner, check the files, then attach that directory at the original game mount. Keep the original data until the recovered server has been verified.

Keep manager archives and restore destinations outside game folders. The manager restore tool rejects top-level `games` and `game-archives` entries. During a controller migration, keep games stopped while moving the host data directory. Restore their data separately before starting any stacks.

To exercise recovery on an isolated local Docker fixture, use a built native server and the cached Python helper from [Volume files](storage.md). Run `python3 -B scripts/test_game_storage.py target/debug/zentauri --scheduled`. The test creates temporary containers, an image tag, a folder and a named volume. It checks corrupted archives, a failed final Docker inspection, restoration, automatic retention and cleanup. It uses synthetic files. Check actual game compatibility with a separate recovery drill.

## Local installation

Run commands from the project directory as the service account. Use the actual absolute data path and an existing encrypted filesystem for backups. Use a private destination parent such as a directory created with mode `0700`. The tool rejects group- or world-writable parents without the sticky bit because another writer could replace the staging directory. The following commands assume the server has already stopped.

```sh
umask 077
state="${ZENTAURI_DATA:-$PWD/.zentauri}"
backups="$HOME/zentauri-backups"
mkdir -p "$backups"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
archive="$backups/$stamp.tar.gz"
python3 -B scripts/backup.py create "$state" "$archive"
```

A successful command prints the published path. Restart the original instance after the backup completes. A restore drill can then run in an isolated directory without starting a second server.

```sh
restored="$backups/check-$stamp"
python3 -B scripts/backup.py restore "$archive" "$restored"
```

Use a new destination each time. The restore refuses even an empty existing directory. For a vault-enabled installation, supply the original external `ZENTAURI_KEY_FILE` or copy the original local key into the restored directory with mode `0600` and set `ZENTAURI_LOCAL_VAULT=1`. See [key recovery](backup-v1.md#restore-in-isolation). To switch installations, stop the original server first and set `ZENTAURI_DATA` to the freshly restored directory. Update any external paths that referenced the old directory. Keep the original data untouched until recovery is verified.

## Docker Compose host directory

The default bind mount maps `/srv/zentauri` on the Docker host to `/data` in the container. For earlier installations, see [migrating a named volume](operations.md#migrate-a-named-volume). The example assumes rootful Docker, a trusted copy of the utility and a private backup filesystem outside the data directory. Back up external secrets under `/srv/zentauri-private` separately.

```sh
set -eu
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
backups=/srv/zentauri-backups
sudo mkdir -p -m 0700 "$backups"
archive="$backups/$stamp.tar.gz"
docker compose stop zentauri
sudo python3 -B scripts/backup.py create /srv/zentauri "$archive"
docker compose start zentauri
```

If the backup fails, inspect the error and restart the original service once it is safe to do so. To check the archive, restore it into an unused sibling directory while keeping the current data intact.

```sh
sudo python3 -B scripts/backup.py restore "$archive" "/srv/zentauri-restored-$stamp"
```

For local key storage, recover the original key from your separate secure copy and place it at `/srv/zentauri-restored-$stamp/installation.key`, readable only by the service account. For an external key, confirm its read-only mount. Before switching directories, stop both Compose services and any games using the [game world paths](#game-worlds). Rename the current directory to a private rollback path and move the restored directory to `/srv/zentauri`. Confirm ownership and mode `0700` on the controller directory. Restore game worlds separately and preserve each game's permissions. Start only the local controller with `ZENTAURI_MAINTENANCE=1 docker compose up --no-build -d --wait zentauri` and follow the checklist below.

## Verify recovery

1. Confirm the snapshot is from the intended environment and version. Check application settings, credential paths, context names, absolute mounts and Git repositories before allowing access to real engines. Polling and automatic policy repairs can resume on the first scheduled sweep. Set `ZENTAURI_MAINTENANCE=1` for the first start of an initialized restore.
2. Keep the old instance offline. Start one recovered instance behind the usual access controls. Sign in with a local administrator, verify users and roles, inspect audit history and review deployment revisions and policy bindings. Maintenance mode disables automatic jobs, webhooks, external sign-in and resource changes. Login, audit and inventory caches may still update on disk. If the app requests initial setup, stop it and check the data path.
3. Reconcile resource state with Docker before deploying. Restore workload data through its own recovery procedure. Check automation settings before disabling maintenance mode. For the base Linux Compose installation, run `ZENTAURI_MAINTENANCE=0 docker compose up --no-build -d --wait zentauri` to resume local operation. Revoke obsolete accounts and rotate any credentials or webhook tokens that the snapshot may have re-enabled.
4. Review the [home network identity](#home-network-identity). Once any saved network access may safely resume, enable access again in **Settings → Network access**. Check status locally before connecting another device.
5. To roll back the cutover, stop the recovered instance and reselect the old data directory or original Compose configuration. Changes made after the snapshot require separate reconciliation.

## Format, safeguards and limits

The utility writes a private GNU tar archive under a `zentauri-v1` prefix. It stages outputs beside the destination, syncs them and publishes them without replacing an existing path. It checks gzip integrity, entry types, paths and the presence of an administrator. This structural check does not validate password hashes, deployment semantics or application compatibility. Use the matching restore command for this format.

Directories use mode `0700` and files use `0600` or `0700` when owner-executable. Restores use the calling account. Original owners, ACLs, extended attributes and timestamps are omitted. Links, special files, unsupported path characters and nested output archives are refused. Review Git checkout symlinks before the maintenance window. Use canonical paths and trusted parent directories. Leave sufficient disk space for the full staged output. Limits are 100,000 entries, 16 GiB of file contents, 16 MiB for `access.json`, 64 path components below the archive root and fewer than 4,096 UTF-8 bytes per archive path.

Run the isolated tests from the project root. They use synthetic temporary state and do not contact Docker.

```sh
python3 -B -m unittest discover -s scripts -p 'test_backup.py' -v
```

## Native recovery drill

Build the native release, then run the drill from the project root.

```sh
python3 -B scripts/test_recovery.py
```

The script starts `target/release/zentauri` on temporary loopback ports. It creates synthetic users, teams, group permissions and audit events, checks the live backup lock, stops the server and restores an offline archive into a fresh directory. It verifies the restored state through the HTTP API, checks that old sessions and maintenance writes are rejected, then restarts normally and tests access changes. A temporary command supplies synthetic context names. No Docker engine or existing installation is used. The script removes the temporary state and archive on exit.

### Retiring a game server

**Game servers → Manage → Remove** permanently deletes the selected game's mounted data, matching game archives and schedules after review and name confirmation. Download any saves you need before confirming. Independent volume archives, recovery points and offline copies have their own retention. Normal stack removal continues to preserve persistent data.
