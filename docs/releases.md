# Install and update Zentauri from GitHub

Use a Linux x86-64 host with Docker Engine and Compose v2. A source checkout and the download use different Compose files. Run one controller per data directory.

## Guided installation

Follow the [setup tutorial](setup.md). The installer supports **Normal** and **Custom** with the same Compose template as a manual deployment. For an extracted ZIP run `bash install.sh`. For installer-based deployments run subsequent Compose commands from `~/.config/zentauri`.

## Install from a download

Obtain `compose.ghcr.yaml` from the [GitHub release](https://github.com/SatsuyaSystems/Zentauri/releases/latest). Save it as `compose.yaml` in a new directory. Review the image name, data path and loopback port. The controller controls Docker through its local socket. Only install images from a trusted publisher.

On a **fresh** installation run:

```sh
sudo mkdir -m 0700 /srv/zentauri
docker compose pull
docker compose up -d --wait
docker compose exec -T zentauri cat /data/setup-token
```

Open [Zentauri](http://127.0.0.1:7878), choose **Connect Docker** and create the administrator. The default HTTP port is loopback-only. Configure another host binding in Compose or use the optional HTTPS companion. See [operations](operations.md). Keep a separate protected copy of the installation key. Never share the setup code or your Docker configuration.

## Update from the web

1. Finish deployments and other admin operations. Check available disk space. Keep an independent [backup](backup.md).
2. As a global administrator, open **Update Center** in **default**. Choose **Check for updates**. This reads GitHub Container Registry (GHCR) when requested. It never schedules a restart.
3. Review the displayed version and digest. Choose **Install … and restart** to confirm. If the stable tag has moved, check again. The controller checks the publisher path, source and version labels and matching numbered tag, then pins the download by digest. Trust rests on the registry and its publishers. Labels do not provide a cryptographic signature.
4. A temporary protected container named `zentauri-updater-<project>` uses the running controller's immutable image ID and a separate updater entrypoint. Docker removes the helper when the job ends. It pulls the new image, stops the controller and saves an offline controller archive under `/srv/zentauri/controller-updates/`. The helper uses the Docker socket and the existing data bind. It has no network interface outside loopback. The web interface and HTTPS companion can be unavailable while the backup and health checks run. Other Docker workloads keep running.
5. The replacement uses the existing Compose project, host ports, data binds, environment settings and default network. Use a fixed published host port. Check the version and reload the page after the health check. Sign back in if necessary. Check the home URL if enabled. Keep the last working image and archive until verification is complete. Manage archive retention manually.

The archive excludes the installation key, home identity, app and game data, agent state, recovery points and previous update archives. Save these separately. See [backup scope](backup.md). A failed start triggers an attempt to restart the previous container. This cannot undo data migrations. After a power loss or failed rollback inspect `docker ps -a`, the status file in `controller-updates` and the controller logs before restarting. Never run two writers. Restore a compatible backup and key if the data format has changed.

Web updates require the standard download Compose layout, an unrestricted browser administrator and the local default context. Use the manual path for restricted policies, custom layouts, changes to the Compose file, native builds and recovery. The **local source build** uses the release script in [README](../README.md) instead of pulling GHCR.

## Manual upgrades and migration

For an existing download, back up first, review the new Compose file and preserve local settings. Run `docker compose pull` then `docker compose up -d --wait`. To pin a release, replace `:stable` with the exact published version and use this manual procedure. Switch back to `:stable` to resume web updates. Pin the previous version and restore a compatible backup for manual recovery.

To migrate a local source build, verify a published release at least as new as the running build. Keep the project name, data path, home path, environment overrides and ports. Pull the download image before stopping the old controller. Stop that controller, take an offline backup, then start the download Compose project using the same project name. Do not initialize a new data directory. Verify login, workloads and home access before retiring the old Compose file.

The agent setup command uses `ghcr.io/satsuyasystems/zentauri-agent:<controller version>`. Existing agents remain linked. Upgrade them separately with the matching tag, preserving the original state bind, network binding and controller pin.
