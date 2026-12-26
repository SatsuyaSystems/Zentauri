# Volume files and backups

Open **Volumes** as a global administrator. Choose an unprotected volume in the toolbar. File operations affect the live Docker volume in the selected environment. This toolbar is disabled in maintenance mode, Git-only mode and restricted Compose mode.

## Files

Choose **Files** to enter folders, read Unix modes, ownership and modification times, and transfer files in chunks of up to 1 MiB. Upload creates a new file, so an existing name is refused. Rename works within the same folder and refuses existing destinations. Type the current name to delete a file or an empty directory. Removing an entry is permanent.

### Transfer or edit files

1. Use **Upload**, drag one or more files to the drop area, or choose **Upload folder** to keep relative paths. Use a new folder name. The browser sends up to 2,000 files per selection. Empty directories are omitted. Each upload is limited to 8 GiB. Transfers run serially.
2. Keep the tab open. Each chunk launches a short-lived offline helper. Very large transfers may be slow. The final name appears only after all chunks of a multi-part upload arrive. If a transfer is interrupted, review any `.zt-part-` entries before removing them. A batch that fails can leave completed files behind.
3. For downloads larger than 128 MiB use a browser supporting the native file save picker on localhost or HTTPS. Small downloads can use browser memory. A changed file revision stops the transfer. Discard any partial copy.
4. Choose **Manage** beside an entry. Use **Edit text** for UTF-8 files up to 1 MiB. Check the preview and type the file name to confirm. A successful save replaces the file, retains numeric ownership and ordinary permission bits, and clears extended attributes and special mode bits. Reload after external edits. Avoid editing files in active use.
5. For **Permissions and ownership**, supply an octal mode such as `640` and numeric UID and GID such as `1000:1000`. The operation affects the selected entry only. Incorrect values can prevent the service from starting. A folder usually requires a traversal bit for its owner.
6. Select multiple entries to move them into an existing directory, or select regular files for copying. Paths start at the volume root and omit a leading slash. Single-entry operations require a complete new relative path. Copy accepts up to 256 MiB per file. Existing targets are refused.
7. For ZIP extraction choose one archive and a new folder. Limits are 64 MiB compressed, 256 MiB unpacked and 2,000 entries. Encrypted members, links, devices and traversal paths are rejected. Inspect a partial destination before retrying after errors.

**Example.** To safely test an edit, create an empty development volume, upload `config.txt`, and copy it to `config.previous`. Modify `config.txt`, then download both files and compare the results. Test recovery using a new target volume before making changes to a production service.

A page lists up to 250 UTF-8 names in lexical order. Absolute paths, parent traversal and symlink traversal are rejected. Links and special entries have no file controls. Docker local volumes, NFS and CIFS are supported. Bind-backed volumes, custom drivers, protected volumes and arbitrary host paths are excluded. Review other processes using the volume and avoid concurrent writes, volume recreation or Docker context changes during these operations.

## Backups

**Back up now** writes a gzip-compressed tar archive into the Zentauri server's private data directory under `volume-archives/`. The helper mounts the source read-only. Files travel over the configured Docker connection. Use a trusted context and protect server storage. This directory also contains `index.json`. Copy the whole directory together for an off-host backup. Configuration-only backups cannot replace this copy.

- Quiesce writes before taking an archive. For a live database use its native backup tooling. This feature copies files over time and offers no point-in-time guarantee.
- **Schedule** starts at the next available scheduler check and repeats every 1 to 168 hours. One due archive runs per check. Checks run about once per minute when enabled, and busy operations can delay them. Schedules in `storage.json` track environment, volume name and creation timestamp. Save the schedule again if a volume is replaced.
- Keep 1 to 30 scheduled archives per volume. Older scheduled archives are removed after the next successful scheduled run. Manual archives remain until explicitly deleted. Monitor free space on the server. An interrupted process can leave incomplete `.partial` files. Inspect them while the server is stopped.
- Choose **All volumes** to find backups and schedules for a removed volume. Use **Refresh backups** to retrieve the latest run status. A failed check is retried at the next interval. Disabling a schedule keeps existing archives.
- **Restore** verifies the recorded file size and SHA-256 digest before creating a new local volume. Use an unused name and repeat it for confirmation. Inspect restored data and reconnect applications separately. The original source and existing containers are left alone. Review any partially restored volume before removing it or using a fresh name.
- Limits per archive are 200,000 entries, 50 GiB of logical file data, depth 128 and a ten-minute transfer window. The helper also has a 256 MiB memory limit. Absolute links, links escaping the root and special files cause the archive to fail. Ordinary file contents, relative links within the volume, numeric user and group IDs, basic permissions and file and folder modification times are retained. Hard links become separate files. Extended attributes, ACLs, special permission bits and sparse layout are omitted.

## Network volumes

Choose **Network volume** to register an NFS v4 export or SMB 3.0 share with the Docker local driver. Supply an IPv4 address and either an absolute NFS export path or an SMB share name. New mounts default to read-only. The Docker host must support the filesystem and be able to reach the server. Registration does not establish a connection. Confirm access on first use.

**Docker stores SMB credentials in plain text in the volume options.** Use a dedicated account with the minimum permissions required. Users with direct Docker access can inspect them. Credentials containing commas are unsupported. Zentauri uses Docker API v1.44 over the selected CLI context for volume creation. Credentials travel through stdin and stay out of process arguments and audit records.

## Helper and verification

Zentauri launches a disposable Docker container without networking, with a read-only root filesystem and a single volume mount. The default helper is `python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e`. Docker can pull it on first use. A trusted mirror can be specified with `ZENTAURI_STORAGE_HELPER` on the server process. Use a compatible Python 3.13 image pinned by digest. Registry restrictions apply to this helper.

On a test machine with the default helper image already cached, run the following from the project directory.

```sh
python3 -B scripts/test_storage.py target/release/zentauri
```

This opt-in test launches a separate native loopback server and creates disposable uniquely named Docker volumes. It registers synthetic network share settings without mounting them. It checks files, protection, archive recovery, scheduled operation after a server restart and cleanup. Live NFS and SMB servers require separate verification.
