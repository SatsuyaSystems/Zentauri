# App proxy

Open **Settings → Network access → App proxy** to share a local web application with devices on a trusted subnet. Each route has a name such as `photos.home.arpa` and an HTTPS URL. The proxy starts disabled. DNS is a separate opt-in setting.

## Before you start

- Use the standard Compose installation, the **default** Docker environment and an unrestricted global administrator account in an interactive browser session. This feature requires the managed home companion.
- [Enable Network access](https.md) and check the selected adapter and address. Verify the home CA fingerprint before trusting its public certificate on any client.
- Choose an HTTP application with a published TCP port. For a container that listens on port 80, use a Compose mapping such as `127.0.0.1:8085:80`. Test the origin on the Docker host with `curl -I http://127.0.0.1:8085/`.
- **Keep the origin private.** A port already published on `0.0.0.0` may be reachable directly. Using the proxy does not change that mapping. Proxy login and TLS apply only to the proxy URL. Never share a Docker API, database or privileged management endpoint.

## Publish a web app

1. Confirm the trusted network address. Leave the app HTTPS port at `9443` unless another service uses it. The controller keeps its own separate HTTPS port.
2. Enter a short lowercase **App name or domain** such as `photos` or a [full domain you control](network-center.md) and choose the matching container and host port under **HTTP target**. The list shows the published port first and the container port second. Only TCP mappings on IPv4 loopback or all IPv4 interfaces are eligible. Protected containers, host networking, low host ports and reserved management ports are excluded. Check that the selected service actually speaks plain HTTP.
3. **Require proxy login** starts selected for new routes. Set an app-specific username and a unique password of at least 12 characters. This is a separate HTTP Basic login. The proxy removes its login header before forwarding the request. An application that needs its own HTTP Authorization header may require you to turn off proxy login. Only do that when everyone on this subnet may reach the application.
4. Choose **Add route** for more apps, up to eight in total. Each label must be unique. Select **Enable app proxy** or **Save routes**. Saving replaces the app listener and can interrupt active app connections.
5. Configure name resolution below. Open the saved route, for example `https://photos.home.arpa:9443/`, and verify the certificate. Use the complete name and port. The app listener requires the matching TLS server name and HTTP host. Browsing to the IP alone will fail.

The gateway supports WebSocket upgrades and forwards the external host, HTTPS scheme and client address. If your application builds links to its old URL, set its external URL to the full HTTPS address. Do not rely on client-supplied headers as proof of identity. The upstream connection to the local published port uses HTTP. Request bodies are limited to 1 GiB.

## Resolve the names

With **Serve local DNS** off, add one A record per route to your existing local DNS server. For a single computer, a hosts file entry also works. Replace the documentation address below with the trusted IPv4 address shown by Zentauri.

```text
192.0.2.10 photos.home.arpa
```

With **Serve local DNS** on, the companion answers A queries for active names on the selected address over UDP and TCP. It defaults to port `5354`. Configure a conditional forwarder for the individual app names on your existing resolver. For example, a dnsmasq rule for the example address is `server=/photos.home.arpa/192.0.2.10#5354`. If you already use `home.arpa` for other devices, keep those records on your existing resolver.

The listener does not resolve internet names or provide DHCP. Do not use it as the sole DNS server on a device. Zentauri never edits your router, resolver, firewall or hosts files. Never forward the proxy or DNS port to the internet.

## Pause, change or remove

- **Disable proxy** closes both app listeners and retains saved routes. To erase one route, remove the row and save. Removing the last row gives you **Remove all routes**. Neither action modifies the application containers.
- Leave the password blank to keep it for the same app name and username. Set a new password if either name changes. The companion keeps password hashes and route settings in `identity/sites.json` inside the home directory, normally `/srv/zentauri/network`. Protect this directory with the [home identity backup](backup.md#home-network-identity).
- Disabling **Network access** also closes the app proxy. Re-enabling the same network can resume saved routes. A different trusted network requires you to review and save again. A DHCP change on the same network moves the listeners and certificates to the new address. Update any external resolver records, forwarder destinations or hosts files.
- Each route is tied to a specific container ID and pair of ports. A replacement container requires reselection, even if its name and port match. The controller checks running bindings about every ten seconds. If it stops confirming them, the companion closes routes after a 25-second lease and its next poll. **Disable a route before repurposing its port.** Port checks are periodic and a newly bound service could receive traffic during that interval.

## Troubleshooting

- **Waiting** means the trusted network or the original target is unavailable. Check Network access, confirm that the container is running, then refresh. Reselect any replaced target and save.
- **Port unavailable** means the chosen address and port cannot be bound. Use distinct high ports for controller HTTPS, app HTTPS and DNS. DNS needs both TCP and UDP. A failed save attempts to restore the previous routes.
- **Name does not resolve** means the client needs a hosts entry or local DNS rule. Test a configured listener with `dig @192.0.2.10 -p 5354 photos.home.arpa A` using your actual address.
- **502 Bad Gateway** usually means the local HTTP port is unavailable or the wrong protocol was selected. Test the origin on loopback and verify its published port before saving again.
