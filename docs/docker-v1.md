# Docker tools for a single host

This guide covers the advanced Linux container editor, GPU Center, local networks, temporary volumes, build sources and Image Explorer. Use a global administrator account. Read-only views remain available under some policies that block changes. The active Docker environment is visible in the top bar. Check it before submitting any form.

## Configure an existing container

1. Open **Containers** and select the container by name. Check its full ID and the image reference. A tracked resource and an externally started resource can both use the standalone editor.
2. Select **Edit or duplicate**. Use **Edit** to keep the current service name. Use **Duplicate** to create a different container alongside it. Review reused mounts, ports and credentials before starting a copy.
3. Review the sections below. Existing Docker settings that you leave alone pass through to the replacement. Editing an entire list, such as extra hosts, replaces that list.
4. Review the change summary. **Apply in place** is available for eligible CPU, hard memory and restart-policy changes. Other settings generally need a replacement with a new container ID. Type the requested name and confirm.
5. Check the original application endpoint, health, port bindings and logs. A process can be running before its application is ready. For a failed deployment, see [rollback and recovery](workloads.md).

For a container that belongs to a Compose project, change the service definition in the owning stack. A manual change outside that project could disappear on the next deployment. An auto-removing container, a protected container and a recovery point are ineligible for standalone editing.

### Runtime, memory and networking

| Where | Setting | Example and effect |
| --- | --- | --- |
| Resources | Memory reservation | `128` MiB asks Docker to apply a softer target under memory pressure. Enter at least 6 MiB and keep it at or below the hard limit. |
| Resources | Memory limit | `512` MiB sets a hard limit. Exceeding it can terminate the process. |
| Resources | Shared memory | `256` MiB sets the size of `/dev/shm`. Use an integer of at least 1 MiB. Check the application’s actual shared-memory use before increasing the value. |
| Network | Extra hosts | Enter `internal.example=host-gateway` or `api.example=192.0.2.10` on separate lines. IPv6 literals are also supported. Docker injects these names into the container’s hosts file. |
| Runtime | Runtime | Use a runtime registered with this daemon, such as `runc`. Clear the override to let Docker select its default. |
| Runtime | Namespaced sysctls | Use one `key=value` per line. For example, `net.ipv4.ip_forward=0` applies to a private network namespace. The editor rejects host-network sysctls, host-IPC sysctls and unrelated host kernel settings. |
| Access | Prevent new privileges | Adds Docker’s `no-new-privileges` security option. Applications that depend on acquiring extra privileges at launch can fail. |
| Access | Privileged mode | Enables extensive host access. Review the image, command, devices, capabilities and writable mounts. Enter `PRIVILEGED` separately to authorize a privileged creation, edit or duplicate. |

**Docker command preview** on the creation screen displays a simplified standalone command after a valid name and image are entered. The preview intentionally omits environment values, process arguments, mount paths, labels, port mappings and several other overrides. Copy it for review, then supply the missing settings before using it independently. The application submits its validated settings through the Docker API.

## Update with volume backups

Open **Update image** for one eligible standalone container or select up to eight in the container list. When Docker reports attached volumes, the form shows their names and **Back up Docker volumes before updating**. This option starts unchecked.

1. Check available disk space in Zentauri’s data directory. Review the displayed names, especially volumes shared with other services.
2. For a database, make a consistent application-level dump or arrange a maintenance window. The volume helper reads live files. It cannot coordinate transactions across files, databases or volumes.
3. Choose whether to pull the selected tag. Enable volume backup, review the target names, and complete the confirmation.
4. Zentauri inspects the exact target IDs, collects Docker volume names and archives each distinct volume once before pulling an image or replacing a container. Bind mounts, container writable layers and non-volume mounts are outside this backup.
5. A backup failure cancels the update. Any completed archives remain available. Check **Volumes** and the failed volume’s permissions, size and driver. Custom mount types, including temporary tmpfs volumes, are ineligible for this archive helper.
6. Verify startup and application data. A container rollback restores the previous container without reversing volume writes. Use the [volume backup guide](storage.md) to restore an archive to a separate volume. Verify that copy before redirecting the application.

The pre-update archives are manual snapshots. Scheduled retention does not expire them. Review and retire old archives when they are no longer needed.

## Choose a GPU and verify access

Open **Host → GPU Center** on the local Linux socket. Select **Show on dashboard** to add the optional metrics panel for this environment in this browser. The service enumerates PCI devices and block devices visible under its own `/sys`. A restricted service container can see fewer devices than the host. A device in this inventory does not imply access from an application container.

The native driver can provide live utilization, VRAM, temperature, power and driver details through `nvidia-smi`. Without that utility inside the service, Zentauri falls back to driver inventory where available. To verify actual Docker access, use **Isolated device test**.

1. Select **Docker GPU runtime** for an installed NVIDIA container runtime or **NVIDIA direct** for a compatible x86-64 Linux host with GPU 0. Check the physical device and the requested access.
2. Check that the exact helper image printed on screen is already cached locally. This test never pulls an image. The test image for this version is `node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202`.
3. Approve access and select **Start device test**. The temporary container has no network, a read-only root filesystem and a two-minute lifetime. The runtime test requests all GPUs. The direct test maps three NVIDIA device nodes and four read-only driver files.
4. Check **GPU access verified** and the reported device, then select **Stop test**. Closing the page leaves the test running until its timeout. A test failure can indicate an unavailable helper, incompatible libraries, missing runtime or denied device access.

To assign a device to a workload, use **Containers → Create container → Resources** or **Edit or duplicate → Resources**. Select all GPUs, a count, specific IDs, or the direct preset. With Docker runtime requests you can select capabilities including compute, utility, video, graphics, display and compat32. Select only those your application needs. Custom multi-request configurations require their original deployment workflow.

The direct preset targets GPU 0 and expects a compatible glibc image. Review the [standalone container guide](workloads.md) for precise file paths and the Compose alternative. Verify `nvidia-smi` in the application container, then run a small workload using the application’s own CUDA libraries. Device visibility alone cannot validate a specific CUDA framework.

## Create a dual-stack network

In **Networks → Create network**, choose a unique name and driver. The network creation endpoint uses Docker API v1.47. Start with **bridge** on a local Docker host. Macvlan and ipvlan require a parent interface. An internal network restricts external connectivity.

Enable the address families you need. Leave an entire family’s settings empty for Docker-managed allocation or specify the subnet explicitly. The following example illustrates the field syntax. Choose unused addresses appropriate for your host.

| Field | IPv4 | IPv6 |
| --- | --- | --- |
| Subnet | `172.30.0.0/16` | `fd77:19aa:12::/64` |
| Gateway | `172.30.0.1` | `fd77:19aa:12::1` |
| Allocation range | `172.30.10.0/24` | `fd77:19aa:12:0:1::/80` |
| Excluded addresses | `router=172.30.0.2` | `router=fd77:19aa:12::2` |

Use the network address at the start of each CIDR block. The allocation range must fall inside the subnet. List each auxiliary address once as `name=address` on a separate line. A gateway and a reserved address cannot be identical. A gateway, allocation range or exclusion requires a subnet in the same family.

Driver options and labels accept one unique `key=value` per line, up to 128 entries per field. For example, `com.docker.network.driver.mtu=1450` is a bridge **driver option**. Use `team=development` as a **label**. The prefixes `com.docker.`, `org.docker.` and `io.zentauri.` are reserved for labels. Review the network in **Network map** before connecting a running service.

## Create persistent or temporary storage

Choose **Volumes → Create volume**. Enter a unique volume name, then select the storage type.

- **Local** creates a persistent Docker-managed volume. Use this for data that must survive a container replacement.
- **tmpfs** creates a named local-driver mount backed by temporary memory. Enter a size ceiling in MiB and a three-digit octal permission such as `700` or `750`. The mount uses `nosuid,nodev`. The named volume definition can remain after its contents disappear. Data disappears when the last mount closes, including on reboot. Memory pages can reach swap.
- **Custom driver and options** requires an installed driver, a reviewed set of `key=value` options and confirmation of the volume name. The local driver accepts constrained tmpfs, NFS and CIFS settings. Host directory binds belong in a workload’s storage section. Avoid putting credentials in labels and options because Docker may expose them through inspection.

Use **Network volume** for the separate NFS and SMB forms. Creation verifies that Docker returned the expected new volume. An unsupported driver may still fail at mount time. Test with disposable data before attaching a production service.

## Build from a folder or URL

Go to **Images → Build image**. Enter a destination tag that can safely be replaced. All builds can execute commands and contact the network. Examine every build stage and base image first.

### Local folder

1. Choose **Local folder** and select a directory containing a root `Dockerfile` of at most 1 MiB. File selection stays in the browser until submission.
2. Zentauri reads the root `Dockerfile.dockerignore` if present, falling back to `.dockerignore`. Use one pattern per line. The last matching rule wins. Use `!` to include an earlier exclusion and `**` as a complete path segment. Unsupported patterns require manual file selection. The browser also skips common private paths such as `.git`, `.ssh`, `.env` and private-key files.
3. Inspect the displayed Dockerfile and filter the file list. Remove any extra credentials or private assets. The name-based exclusions cannot identify every secret. Review the count and total size, then check the approval box. Editing the selection invalidates approval.
4. The picker accepts up to 10,000 files before exclusions. The ignore file is limited to 64 KiB and 512 rules. The final archive supports the Dockerfile and up to 256 additional files, paths of at most 99 UTF-8 bytes and 1 GiB including tar overhead. Use **Dockerfile and selected files** to assemble a smaller context.
5. Review the command preview and submit. `context.tar` in the preview represents the packaged upload. Leave the transfer page open until Docker finishes. Check **Images** for the resulting tag and local ID.

### Public HTTPS repository or archive

Choose **Public HTTPS repository or archive**. Supply an HTTPS URL ending in `.git`, optionally with `#revision:subfolder`, or a `.tar`, `.tar.gz`, `.tgz`, `.tar.xz` or `.tar.bz2` archive. Enter a relative Dockerfile path within that context. Prefer a commit ID to a moving revision when repeatability matters.

Only public hostnames resolving to public addresses pass the initial check. Embedded credentials, query strings, explicit ports and IP literals are unsupported. Docker’s builder fetches the source independently, so verify that you trust the origin, redirects and code. Type the complete destination tag to submit. A failed build can reflect a restricted network, missing BuildKit support, inaccessible source or incorrect path.

## Inspect and compare images

Open **Images → Image Explorer**. Choose an image under **A**. Select a different local image under **B** for comparison. Tags pointing at the same Docker ID share an entry. Use the full image IDs to confirm that you are comparing the intended builds.

- **Metadata** shows OS, architecture, size, default user, exposed ports, volume targets, executable names, hidden argument counts and environment or label keys. Choose the differences filter to focus on changed fields. Hidden values can differ even when the visible rows match.
- **Filesystem layers** shows filesystem digests and common layers. A shared layer can contribute to the displayed size of multiple images.
- **Build history** shows recognized operation types, reported sizes and creation times where available. Empty metadata steps need no corresponding filesystem layer. Raw command lines and environment values stay hidden.

Before replacing a container, compare the image it currently uses with the newly pulled local tag. Check entrypoint, architecture, user, exposed ports and data paths. A compatible summary cannot guarantee a compatible database schema or runtime behavior.

## Optional offline vulnerability scanner

Open **Operations → Security Scanner** to check local availability, then **Image Explorer** to scan a selected ID. This feature requires an administrator-provided Trivy executable and a pre-populated offline database. It is optional and disabled when installation data is missing. The application does not install Trivy, fetch its database or upload an image to a scanning service.

For the supplied Linux Compose installation, arrange a trusted executable compatible with the service container and a current cache on the host. The optional overlay defaults to the following files.

- `/srv/zentauri/trivy/bin/trivy` must be executable.
- `/srv/zentauri/trivy/cache/db/trivy.db` must be nonempty.
- `/srv/zentauri/trivy/cache/db/metadata.json` must contain a parseable `UpdatedAt` timestamp.

Set `ZENTAURI_TRIVY_HOST_BINARY` and `ZENTAURI_TRIVY_HOST_CACHE` to override the overlay’s host paths. Verify your source, binaries, compatibility and update process separately. The top-level `trivy` directory is excluded from offline Zentauri backups. Provision it separately after a restore.

Apply the overlay during a maintenance window. Keep any other active Compose overrides in the command. This replaces the Zentauri service when its mounts change.

```sh
docker compose -f compose.yaml -f compose.trivy.yaml config --quiet
docker compose -f compose.yaml -f compose.trivy.yaml up -d --no-deps zentauri
```

The overlay mounts the executable and cache read-only under `/opt/zentauri`. Native deployments can set `ZENTAURI_TRIVY_BINARY` and `ZENTAURI_TRIVY_CACHE` directly. The scanner process must be supported by this Linux x86-64 or ARM64 host.

1. Confirm the database timestamp and select the intended immutable image ID. Ensure free space for a private Docker save archive plus temporary scanner files.
2. Choose **Scan selected image**. One scan can run at a time. The server stages up to 8 GiB under its data directory, invokes Trivy in offline package vulnerability mode and denies new sockets to the scanner child process.
3. Review critical and high findings first. Filter by severity and compare installed and fixed versions. The report includes package issues only, with up to 1,000 detailed findings. Counts can exceed the detail list. An empty result with no supported package targets provides little assurance.
4. Update the source image, rebuild, and repeat the scan against its new full ID. Record the database date with the result.

A missing executable, incompatible binary, outdated database structure, excessive archive or report size, or timeout can prevent a completed scan. An unavailable or failed scan conveys no result about the image. Keep the offline database current using your existing trusted distribution process.
