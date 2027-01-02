# Marketplace

Use **Marketplace** as a local controller administrator to assemble an editable Compose project. Use **App Store** for individual guided installs. Marketplace stacks follow the regular stack lifecycle, including backups and removal. They do not automatically qualify for App Store data deletion.

## Review a bundle

1. Open a bundle and choose an unused **Stack name**. The parent defaults to `/srv/zentauri/apps`. Change it to a dedicated directory accessible to Docker on this host. Confirm expected mounts in [Recovery](resilience.md) before deploying.
2. Read the setup instructions and review images, service dependencies, bind mounts, ports and required environment variables. Host ports bind to loopback. A container reaching another service should use its service name and internal port. No CPU or memory limit is added automatically.
3. Open **Compose preview**, then **Open stack editor**. JSON is valid Compose input. Resolve any host port conflict, set required values in the environment editor and review the deployment plan. Use unique secrets and pin trusted image versions or digests. Avoid putting secrets in the template.
4. Prepare writable paths for each image's user. Start the stack and finish setup at the published web address. Check the [Application Center](applications.md) for all service states. Start order alone cannot guarantee readiness. Before upgrades, back up related data together.

| Bundle | Services and setup |
| --- | --- |
| Media Center | Jellyfin, Sonarr, Radarr and [Seerr](https://docs.seerr.dev/getting-started/docker/) for media requests. Connect each service and supply media separately. |
| Development | Gitea with PostgreSQL and a separate Redis service. Set the database password before deployment. |
| Monitoring | Grafana, Prometheus and Uptime Kuma. Configure data sources, monitored endpoints and scrape targets after launch. |
| Personal Cloud | Nextcloud, MariaDB and Redis. Set the application database and MariaDB root passwords independently. |
| Smart Home | Home Assistant, Mosquitto and [Zigbee2MQTT](https://www.zigbee2mqtt.io/guide/installation/02_docker.html). Prepare broker authentication, identify the coordinator and set the serial path. |
| AI Workspace | Ollama, [Open WebUI](https://docs.openwebui.com/getting-started/quick-start/) and Qdrant. Set the WebUI secret key and select models separately. |

## Build and sign a catalog

In **Template builder**, enter a service identifier, tagged image, loopback and container ports and an optional persistent target. Add setup notes and an optional PNG or JPEG up to 1 MB. Remove private details from screenshots. Choose **Review template** to edit the stack or **Export unsigned catalog** for a JSON starting point.

Set a publisher name and increasing positive integer version. A catalog contains at most 64 unique app names and 3 MB total including embedded screenshots. Recheck the exported file before signing. Keep the signing key private. With an existing Ed25519 signing key, sign the exact file bytes using an Ed25519-capable OpenSSL installation.

```sh
openssl pkeyutl -sign -inkey publisher.pem -rawin -in catalog.json -out catalog.sig
openssl base64 -A -in catalog.sig
```

Distribute the raw 32-byte public key in base64 through an independently trusted channel. The form expects raw key bytes rather than a PEM certificate. Editing whitespace after signing invalidates the signature.

## Verify a catalog

On HTTPS or localhost, open **Community catalogs**. Select the file and paste the public key and detached signature. Confirm the publisher, version and template before opening the editor. Known older versions for the same key are rejected using this browser's saved version. Clearing browser storage removes that history. A valid signature authenticates the file against the supplied key. It cannot certify image contents or future tag updates. Verification neither pulls images nor deploys services.
