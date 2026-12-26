# Backup Center and installation keys

Open [Backups](#/backups) as a global administrator in an authenticated browser. The center protects the Zentauri configuration. Application databases, Docker volumes and host bind mounts each require their own recovery plan. A green configuration check says nothing about database consistency.

## Decide what to capture

| Need | Use | Recovery material |
| --- | --- | --- |
| Frequent configuration snapshots on this computer | **Local snapshots** | A selected snapshot, the original installation key and a running Zentauri instance to export it |
| A protected file to keep elsewhere | **Portable backup** | The downloaded `.ztb`, its passphrase and the installation key for encrypted records inside |
| Scheduled configuration uploads to object storage | **S3 uploads** | The provider object, recovery access, the original installation key and an independently trusted integrity record |
| Initialized Zentauri state including history | [Offline backup](backup.md) with writers stopped | A trusted `.tar.gz`, the original key, service configuration and external secrets |
| Application files in one local Docker volume | [Volume backups](storage.md) | The archive, a new target volume and an application-specific recovery test |
| Game data in a dedicated host folder or Docker volume | [Game servers → Backups](backup.md#game-worlds) | A verified archive, the matching stack configuration, game version and mods |

The selected Docker environment does not limit a configuration backup. It covers the installation across environments. Local and S3 schedules are independent and initially disabled. Check both before assuming that backups are automatic. The server pauses changes and decryption during maintenance.

The default game folder `/srv/zentauri/games/<server-name>` sits beneath the installation directory. Offline and online manager backups skip both `games/` and `game-archives/`. The automatic game backup schedule in `game-schedules.json` travels with the configuration. Use **Game servers → Backups → Download** to keep an independent copy of the game data away from this host. A restored stack definition still points to its configured storage. Check that the intended files are present before redeploying a restored stack.

## Safeguard the installation key first

The standard Compose service enables `ZENTAURI_LOCAL_VAULT=1`. Its first start creates a private, random 32-byte key at `/data/installation.key`, which is `/srv/zentauri/installation.key` on the host. The server verifies a protected marker named `vault.check`. The marker is included in backups and the key is excluded. If a marker already exists and the key is missing or incorrect, startup fails. A new random key cannot unlock an existing installation.

1. Copy the original key to a protected location outside the data directory and away from the backup files. Use a separate secure storage system with restricted recovery access. Keep the binary bytes unchanged. Avoid printing the key, converting it to text, or pasting it into logs or tickets.
2. Confirm you can retrieve the copy in an isolated recovery test. A filename or a checksum cannot replace the original bytes.
3. For an external key, supply `ZENTAURI_KEY_FILE` as an absolute readable path outside the data directory. Mount that file read-only in a container. Use a regular file with one hard link and mode `0600` or `0400`. A raw key contains exactly 32 bytes. A 64-character hexadecimal string is twice that length. The explicit file takes precedence over local key generation.
4. To change the storage location, preserve the original bytes and test the new mount in an isolated restore before switching. Replacing the key value without re-encrypting all protected records prevents normal recovery.

An installation key protects newly saved sensitive inputs, including editor Compose files, managed environment files, local Git overrides and stored account secrets. When enabling the vault, Zentauri [upgrades existing inputs](stack-v1.md#upgrade-an-existing-installation) under its exclusive data lock. Referenced current, historical and pending editor files, their environment files and overrides, saved templates and the external catalog snapshot are encrypted or authenticated. Git checkout content, unreferenced files and earlier backups remain unchanged. Review old archives and rotate exposed application secrets if necessary.

This protection has limits. The running service must read the key and temporarily decrypt required inputs. A host administrator with access to the data and the local key can read both. Metadata, operational logs, Docker inspect output, running applications, bind-mounted files and external Git content can contain sensitive data. Use filesystem protections, private backups, trusted administrators and an independent external key when appropriate.

## Create and retain local snapshots

1. Open **Local snapshots**. Verify **Installation key loaded**. The first status cards show the latest completed local snapshot, retention usage and next run.
2. Set **Interval in hours** to a whole number between 1 and 720. Use 0 for manual captures only. Set **Snapshots to keep** between 1 and 90. The initial retention count is seven.
3. Select **Save schedule**. Review the displayed next time. The background scheduler checks periodically, so actual start can be later than the listed due time.
4. Select **Back up now**. Wait for the success message, then confirm a new file, capture time and size in **Local snapshots**. Use **Refresh backup status** after a scheduled run.
5. Export a copy for a separate recovery location. Keep a second copy off the computer. A disk failure can remove the application, local snapshots and locally stored key together.

The server writes authenticated encrypted snapshots under `/data/local-backups` using names like `config-<time>-<id>.ztv`. A successful capture applies the retention count, including manual captures. Lowering the count can remove older snapshots after the next success. Export anything important first. Pausing the schedule leaves the retained files in place. A local `.ztv` file cannot be uploaded to the portable unlock form.

## Download a protected copy

1. Choose **Export** beside an existing snapshot, or open **Portable backup** and select **Capture current configuration**.
2. Enter and confirm a unique passphrase of 12 to 256 UTF-8 bytes. Non-ASCII characters can occupy several bytes. Keep the passphrase in a separate trusted location.
3. Select **Download .ztb** and confirm the download actually completed. Retain the file, date, associated Zentauri version and installation-key reference.
4. Move the protected file to independent storage. Avoid retaining unprotected archives in a browser download folder.

Zentauri derives a key from the passphrase using Argon2id with a fresh salt and protects the outer file with XChaCha20-Poly1305. The passphrase travels to the server for this operation. Use trusted loopback or HTTPS. The passphrase opens the outer archive. Encrypted records inside still depend on the original installation key. Neither secret can be recovered from the other.

## Verify and unlock a portable file

Open **Portable backup → Test or unlock a backup**. Choose a trusted `.ztb` and enter its original passphrase. Leave **Download decrypted .tar.gz after verification** unchecked for a decryption test. Select **Verify and unlock**. The server authenticates and decrypts the export, and the browser receives the archive in memory. An invalid password or a damaged file fails verification. No files are restored by this operation.

To recover, enable the download option and repeat. Keep the resulting `.tar.gz` private. It contains sensitive configuration and may contain plaintext data. The upload request, including the passphrase, must fit in 40 MiB. Verify reverse-proxy limits if a request is rejected before it reaches Zentauri.

The **Recovery** page provides additional checks. When you have a trustworthy SHA-256 digest from a separate channel, compare it with the selected gzip file. The browser check supports up to 128 MiB with Web Crypto. For larger files, use the displayed Linux command. A checksum copied from the same untrusted download source offers little protection.

## Exactly what an online snapshot includes

Local captures, portable exports and S3 configuration uploads use the same allowlist. It includes the access directory, policy and workload settings, enrollment, automation and image settings, encrypted registry profiles, the key marker, deployment records, referenced editor files, templates, the catalog snapshot, sealed Git credentials and referenced local Git overrides or environment files.

It excludes the installation key, Docker CLI contexts and login files, Git checkout contents, workload bind mounts and volumes, volume archives, Helm receipts, audit history, runtime metrics, prior configuration archives, the local and S3 backup schedules and standalone automatic update rules. External OAuth gateway, LDAP, Git or S3 credential files also require separate handling. A project can retain polling or webhook settings in its deployment record. Review those before restarting normal service.

The online helper accepts up to 32 MiB of selected inputs and 10,000 files. It checks files again after copying and rejects an unstable snapshot. If it reports a concurrent edit, wait for the deployment or settings change to complete, then retry. Reserve at least 80 MiB of private temporary storage outside the data directory. Use [offline backups](backup.md) for a larger data set or for complete retained Git checkouts.

## Restore in isolation

First recover into a fresh private directory on a trusted Linux host. Keep it disconnected from the production Docker socket and networks. Run the matching version of the restore utility with Python 3.11 or newer. The archive must already be decrypted.

```sh
umask 077
python3 -B scripts/backup.py restore /private/config.tar.gz /private/zentauri-check
```

The destination must not exist, even as an empty directory. For the standard local-key configuration, supply a copy of the original key to the restored directory before startup. The following example assumes the same trusted account owns the key, restored files and native process.

```sh
install -m 0600 /secure/original-installation.key /private/zentauri-check/installation.key
ZENTAURI_DATA=/private/zentauri-check \
ZENTAURI_BIND=127.0.0.1:17878 \
ZENTAURI_LOCAL_VAULT=1 \
ZENTAURI_MAINTENANCE=1 \
target/release/zentauri
```

For an external key, replace the local-vault setting with `ZENTAURI_KEY_FILE=/secure/original-installation.key`. Use a private test machine without active Docker contexts. Maintenance prevents workload changes while permitting authorized read operations. Do not start a second live controller against the same production engine.

1. Verify the server starts without asking for initial setup. Sign in with an existing local administrator.
2. Check users, teams, restricted accounts, resource grants, retained editor inputs, encrypted account profiles, registry restrictions and policies. Restored access can revive previously revoked credentials.
3. Confirm local and S3 configuration schedules are paused after an online restore. Check all other automation settings manually. Offline archives may retain active schedules.
4. Reconnect trusted Git sources separately and fetch reviewed revisions. Confirm absolute bind paths and backup any external application data before restarting services.
5. Test volume and database recovery independently. Reconcile resource IDs, health and application data before switching the production directory. Keep the old directory and key until the new instance has passed the checks.

## Common recovery problems

| Symptom | Action |
| --- | --- |
| Installation key missing or invalid at startup | Verify the original binary file, mount path, ownership, private permissions and marker. Preserve the marker |
| Protected download opens but restored records fail | Verify that the original installation key belongs to this snapshot |
| Local schedule failed | Check free space, temporary storage, key access, file limits and concurrent settings changes |
| No local snapshots after a restore | Online archives exclude earlier local copies and schedules. Re-enable them after review |
| No S3 destination | Configure the server-side [S3 settings](config-backup.md) and check read permissions |
| Git metadata exists but revision files are missing | Fetch the trusted Git revision or restore an offline backup that includes its checkout |
| Backup completed while a database was writing | Use an application-consistent database dump or storage snapshot and test the restored database |

## Verify the feature itself

After building the web app and native binary, run `node scripts/test_access_ui.cjs target/debug/zentauri` with Playwright and Chromium available. It uses synthetic users, a Docker CLI fixture and a temporary data directory. It exercises retention, protected downloads, incorrect passphrase handling, the key check and safe recovery. Run `python3 -B scripts/test_config_backup.py target/debug/zentauri` for the separate loopback HTTPS object-storage test.
