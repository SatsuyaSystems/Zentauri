# Network Center

Use the default environment as a global administrator on a packaged, unrestricted controller. Open **Network Center**. The first view reads published ports from Docker. Network observations and tests run only on request.

## Inspect a path

1. Select an independently networked running container and choose **Observe connections**.
2. **Network membership** lists configured Docker networks. **Established TCP** shows a point-in-time view of up to 256 sockets inside that namespace. Short sessions can be missed. UDP has no comparable connection state.
3. Choose **Test TCP** beside a peer. A temporary helper with no Linux capabilities joins the selected namespace and attempts a three-second TCP connection to the inspected private IPv4 address and advertised port. It sends no application request. A successful handshake does not verify TLS, credentials or application health.
4. If a target is missing, check both containers are running, attached to the same network and advertising the expected TCP port. Host, shared and protected namespaces are excluded from source selection. A refused connection often means the process is listening only inside the peer's loopback interface.

## Plan a port

Filter **Published ports** by address, port or service. Loopback generally limits direct access to the host. A wildcard or interface binding can expose a service beyond it. Routing, firewall and reverse proxy rules require their own checks. Verify reachability from the intended client.

Enter a service name, host port and protocol, then choose **Reserve port**. Zentauri checks current listeners and existing reservations and suggests an alternative on conflict. Reservations are advisory entries in the controller. They cannot prevent another process from opening the port. App Store checks local TCP reservations when its host probe is available. Release the entry when ready to deploy and check the final binding.

## Local HTTPS and DNS

1. Enable the [trusted network](https.md) in Settings. Install the home CA only on trusted devices.
2. When customizing a loopback web application, enter an optional HTTPS route. Finish the app's initial setup. Use the review link after installation to check the exact new target and set a separate login. If you leave during deployment, open **Local DNS & HTTPS routes** from Network Center once the app is running.
3. Enter a short label such as `photos` for `photos.home.arpa`, or a full domain you control such as `photos.example.test`. Use lowercase DNS labels, at most 40 characters per label and 63 overall. Avoid names already served by another owner. The suffix `.local` is reserved for multicast discovery.
4. Confirm the network, HTTP target, port and authentication. Saving a live route issues a certificate from the local CA. This does not obtain a public certificate. Replaced containers require review.
5. **Local DNS** optionally answers for active names at the trusted host address. Configure your resolver or client to query it. Other names are never forwarded. No router record is created. For independent DNS, add a record pointing to the host instead.

The routes page shows the earliest active certificate expiry, including the CA, and warns within 45 days. Active route certificates are regenerated after about 330 days or when the trusted address changes. A CA near expiry requires you to plan redistribution of trust. Removing a route stops serving its name. Saved settings and trust material survive disabling home access.
