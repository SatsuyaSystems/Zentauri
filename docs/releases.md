# Install and update Zentauri from GitHub

The first target is a single Linux x86-64 Docker Engine host with Compose v2. These instructions require the release packages to have been published. A source checkout and the download use different Compose files. Run one controller per data directory.

## Guided installation

Follow the [setup tutorial](setup.md). The installer supports **Normal** and **Custom** with the same Compose template as a manual deployment. For an extracted ZIP run `bash install.sh`. For installer-based deployments run subsequent Compose commands from `~/.config/zentauri`.

## Install from a download

Obtain `compose.ghcr.yaml` from the maintainer or the matching GitHub release. Save it as `compose.yaml` in a new directory. Review the image name, data path and loopback port. The controller controls Docker through its local socket. Only install images from a trusted publisher.

For private packages, the maintainer must grant the tester read access. Sign in on the Docker host with `docker login ghcr.io -u YOUR_GITHUB_LOGIN`. At the password prompt use a personal access token (classic) with `read:packages`. Use a separate, least-privilege account. Public packages allow anonymous pulls.

On a **fresh** installation run:

```sh
sudo mkdir -m 0700 /srv/zentauri
docker compose pull
docker compose up -d --wait
docker compose exec -T zentauri cat /data/setup-token
```

Open [Zentauri](http://127.0.0.1:7878), choose **Connect Docker** and create the administrator. The default HTTP port is loopback-only. Configure another host binding in Compose or use the optional HTTPS companion. See [operations](operations.md). Keep a separate protected copy of the installation key. Never share the setup code or your Docker configuration.

The controller has its own Docker login. During private testing, use **Registries** to connect `ghcr.io` with a read-only token, or use the following command and enter the token at the prompt.

```sh
docker compose exec zentauri docker login ghcr.io -u YOUR_GITHUB_LOGIN
```

Docker can store credentials in `/srv/zentauri/docker/config.json`. Treat that directory and its backups as sensitive. The login is shared by the controller's Docker operations. Never provide a publisher token to an installation. Remove unneeded credentials and revoke test tokens after testing.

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

The agent setup command uses `ghcr.io/satsuyasystems/zentauri-agent:<controller version>`. Sign in on the target if the package is private. Existing agents remain linked. Upgrade them separately with the matching tag, preserving the original state bind, network binding and controller pin.

## Publish from a trusted checkout

No GitHub workflow is required. Review tracked files and image contents for credentials and personal information. Use a clean, dedicated checkout and Docker configuration. Keep a single publisher active. Both images include the GitHub repository source label. The first release is Linux amd64 only.

```sh
python3 -B scripts/build_release.py
python3 -B scripts/publish_release.py
```

The second command verifies the local images, controller version and agent build stamp and prints the plan. It creates a download ZIP with the installer, Compose and English instructions in `target/` alongside a SHA-256 checksum. It does not push. After testing, commit the reviewed release. Authenticate on the publishing host only with a token (classic) with `write:packages` and package access. Use `docker login ghcr.io -u YOUR_GITHUB_LOGIN` at a private terminal. When authorized, run the following command with the actual Cargo version:

```sh
python3 -B scripts/publish_release.py --publish 1.7.0
```

The publisher builds again with cache, reuses an unchanged agent and pushes its numbered tag first. It checks both numbered images by pulling their digests before pointing `zentauri:stable` at the controller digest. Different existing numbered builds are refused. Serialize manual releases because registry tag changes are not atomic across publishers. Publish `install.sh`, `compose.ghcr.yaml`, the ZIP and its checksum as GitHub Release assets for the matching tag. Keep the executable asset named `install.sh` for the one-line command. For private acceptance, test installation with a read-only account on a clean host, then publish a higher test version and verify the full update and recovery path before inviting users.

Keep both packages and the source repository private until approved. Check package access for each image independently. Repository visibility does not automatically make both packages public. See [GitHub Container Registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry) and [package access and visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility).
