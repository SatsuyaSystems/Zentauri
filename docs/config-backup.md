# Scheduled configuration backups to S3

Global administrators can upload a live configuration snapshot in **Backups → S3 uploads**. The server operator chooses one HTTPS destination and supplies its credentials. The dashboard can trigger a backup or change its schedule. It cannot change the destination, display credentials, download archives or delete objects.

Backups are off by default. A snapshot covers **the entire Zentauri server**, including all configured environments. For full data directory recovery, also keep [offline backups](backup.md) and separate application-consistent Docker volume backups.

## Configure storage

1. Use a private, encrypted bucket with an appropriate retention policy, lifecycle rules and recovery access. Restrict the uploader to creating objects under a dedicated prefix. Keep read, restore and delete permissions on a separate operator identity. Verify that the service accepts path-style S3 PUT requests, AWS Signature Version 4, and the [conditional write header](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html). The uploader will not follow redirects.
2. Provide a private JSON file outside the source tree, web root and Zentauri data directory. Use a regular file owned by the service user, mode `0400` or `0600`, inside a private directory. Do not use symlinks or hard links. Use a secret manager to supply the actual values.
3. Set `ZENTAURI_BACKUP_FILE` to the file's absolute path as seen by the server. Recreate the service with its existing project name and overlays. Verify the destination shown in Settings before uploading.

```json
{
  "endpoint": "https://s3.eu-west-1.amazonaws.com",
  "region": "eu-west-1",
  "bucket": "replace-with-private-bucket",
  "prefix": "zentauri/production",
  "accessKey": "REPLACE_WITH_ACCESS_KEY",
  "secretKey": "REPLACE_WITH_SECRET_KEY"
}
```

Use a DNS hostname or IPv4 address with optional port, without a trailing slash, path or query. Use the bucket's regional endpoint. The optional prefix accepts slash-separated components made of letters, digits, periods, underscores and hyphens. Use `sessionToken` with temporary credentials. Use `caFile` with the absolute path of a mounted CA bundle for a private certificate authority. Do not disable TLS checks. The service reopens the settings file at each run. After an atomic file replacement, recreate single-file Docker bind mounts to pick up the replacement.

An example extra Compose overlay follows. On the supplied rootful image, the file must be readable by the capability-restricted UID 0. Review UID mapping on rootless or remapped engines.

```yaml
services:
  zentauri:
    environment:
      ZENTAURI_BACKUP_FILE: /run/private/zentauri-s3.json
    volumes:
      - type: bind
        source: /srv/zentauri-private/zentauri-s3.json
        target: /run/private/zentauri-s3.json
        read_only: true
        bind:
          create_host_path: false
```

Native installations need Linux, Python 3.11+ and a recent [curl with AWS SigV4 support](https://curl.se/docs/manpage.html#--aws-sigv4). Install `scripts/config_backup.py` and `scripts/backup.py` together under `/usr/local/lib/zentauri/`. Alternatively, set `ZENTAURI_BACKUP_SCRIPT` to the absolute path of the first script. Keep both scripts protected against changes by untrusted users. The uploader provides credentials to curl through standard input. It disables the default curl config, discards HTTP response bodies and reports generic errors.

## Schedule and verify

- Select **Back up now**. Confirm that the object appears under the expected bucket and prefix. Each successful run has its own `zentauri-<unix-time>-<random-id>.tar.gz` key. Check that the bucket's encryption and retention settings actually apply.
- To automate, choose an interval from 1 to 720 hours and select **Enable schedule**. The next server check starts the first backup, normally within a minute. Subsequent runs count from the most recent success, including manual runs. An active schedule retries failed runs after 15 minutes. A busy scheduler, clock changes, server downtime or maintenance can delay uploads. One backup runs at a time.
- Refresh the status to see the last success, latest object, size and next run. Check the audit log for outcomes. **Pause schedule** disables automatic uploads. Existing objects remain in storage.

## Snapshot scope and limits

The archive can contain password hashes, access and webhook token hashes, team grants, automation credentials, inline secrets, templates and `.env` values. Gzip compression does not encrypt data. Keep the local temporary directory and storage system private.

The helper selects `access.json`, `governance.json`, `enrollment.json`, `workloads.json`, `storage.json`, `game-schedules.json`, `game-maintenance.json`, `automation.json`, `updates.json`, `image-cleanup.json`, `vault.check`, `registry-profiles.json`, managed deployment records, shared templates, the catalog snapshot, sealed application-managed Git credentials and referenced editor Compose, local Git override and environment files. A second metadata check detects concurrent configuration changes during copying and aborts an unstable run. Docker and external systems continue to operate independently throughout the copy.

Excluded items include the installation key, Docker CLI credentials and contexts, repository checkouts, user bind-mounted data, Docker volumes, `volume-archives/`, live game folders under `games/`, [game backups](backup.md#game-worlds) under `game-archives/`, temporary files, runtime metrics, audit logs, Helm receipts, retained backups, the local and S3 backup schedules, standalone update rules and the S3 credentials file. Back these up separately where appropriate. Git revision metadata is retained. Fetch a trusted repository revision after recovery before relying on its files or rollback history.

Limits are 32 MiB of selected inputs and 10,000 files. Provide at least 80 MiB of free private temporary storage outside the data directory. A capture has a 60-second timeout and curl has a 150-second transfer timeout. Ordinary completion or failure removes staging data. After a sudden host failure, check the service's temporary directory for abandoned `zentauri-config-*` directories.

## Recover

Download a trusted object through the separate recovery identity. Independently verify its provenance and integrity, then use the existing restore utility with a **new destination directory**.

```sh
python3 -B scripts/backup.py restore /private/download.tar.gz /private/zentauri-restored
```

Supply the matching [installation key](backup-v1.md#restore-in-isolation) before startup. Follow the [recovery checklist](backup.md#verify-recovery) with `ZENTAURI_MAINTENANCE=1` for the first start. Review accounts, notification credentials, policies, schedules and references to external data before enabling changes. Reconnect Docker environments and restore volume data separately. Re-enable the configuration backup schedule explicitly.

## Isolated acceptance test

Run `python3 -B scripts/test_config_backup.py target/debug/zentauri` with a current native binary, Python, OpenSSL and curl. Allow about one minute for the scheduler. The test uses an ephemeral TLS authority, loopback object receiver, synthetic state and a Docker stub. It verifies request fields, body checksum, failures, credentials handling, actual scheduled delivery, restoration with `backup.py` and startup in maintenance mode. The receiver checks the signed request format without authenticating the AWS signature. Verify interoperability with the intended storage provider during commissioning.
