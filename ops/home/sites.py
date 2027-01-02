"""HTTPS for explicitly selected app ports on the trusted home network only."""
from ipaddress import IPv4Address, IPv4Network
import json
from pathlib import Path
import re
import secrets
import tempfile
import time
import ssl

from gateway import Gateway, Problem, check_port, command, generate, issuer, write_private
from sites_dns import Dns

LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?")
USER = re.compile(r"[A-Za-z0-9_.-]{1,48}")
HASH = re.compile(r"\$6\$[A-Za-z0-9./]{1,16}\$[A-Za-z0-9./]{86}")
TARGET = re.compile(r"[a-f0-9]{64}:([1-9][0-9]{0,4}):([1-9][0-9]{0,4})")
REVISION = re.compile(r"[a-f0-9]{32}")
LEASE = 25
MAX_ROUTES = 8


def default():
    return dict(enabled=False, port=9443, dns=False, dnsPort=5354, routes=[], revision="0"*32, network="")


def validate(config):
    if (set(config) != set(default()) or not REVISION.fullmatch(config["revision"])
            or type(config["enabled"]) is not bool or type(config["dns"]) is not bool
            or not isinstance(config["network"], str)
            or not isinstance(config["routes"], list) or len(config["routes"]) > MAX_ROUTES
            or config["enabled"] and (not config["routes"] or not config["network"])):
        raise Problem("Choose up to eight app routes and review the settings.")
    for key in ("port", "dnsPort"):
        port = config[key]
        if type(port) is not int or port < 1024 or port > 65535 or port in (2375, 2376, 7878):
            raise Problem("Choose an unreserved port from 1024 to 65535.")
    if config["dns"] and config["port"] == config["dnsPort"]:
        raise Problem("HTTPS and DNS need different ports.")
    labels = set()
    for route in config["routes"]:
        if set(route) != {"label", "target", "user", "hash"}:
            raise Problem("Invalid app route.")
        label, user, digest = route["label"], route["user"], route["hash"]
        parts = label.split(".")
        if (len(label) > 63 or not all(LABEL.fullmatch(p) for p in parts)
                or len(parts) > 1 and (parts[-1].isdigit() or parts[-1] in ("localhost", "local"))
                or hostname(route) in labels):
            raise Problem("Use a unique name with lowercase letters, digits and internal hyphens.")
        labels.add(hostname(route))
        target = TARGET.fullmatch(route["target"])
        if (not target or int(target[1]) < 1024 or int(target[1]) > 65535
                or int(target[1]) in (2375, 2376, 7878) or int(target[2]) > 65535
                or int(target[2]) in (2375, 2376)):
            raise Problem("Select a published app port.")
        if (user or digest) and not (USER.fullmatch(user) and HASH.fullmatch(digest)):
            raise Problem("Check the app username and password.")


def edit(saved, args, network):
    if args.get("revision") != saved["revision"]:
        raise Problem("App proxy settings changed. Refresh and review the routes.")
    if set(args) == {"revision", "enabled"} and args["enabled"] is False:
        return dict(saved, enabled=False, revision=secrets.token_hex(16))
    if (set(args) != {"revision", "enabled", "port", "dns", "dnsPort", "routes", "networkRevision"}
            or len(args["routes"]) > MAX_ROUTES):
        raise Problem("Invalid app proxy settings.")
    routes = []
    for route in args["routes"]:
        if set(route) != {"label", "target", "user", "password"}:
            raise Problem("Check each app's route and credentials.")
        item = {key: route[key] for key in ("label", "target", "user")}
        user, password, digest = route["user"], route["password"], ""
        if user and password:
            if (not USER.fullmatch(user) or not 12 <= len(password.encode()) <= 128
                    or any(ord(char) < 32 or ord(char) == 127 for char in password)):
                raise Problem("Use a simple username and a password of 12 to 128 bytes.")
            digest = command("openssl", "passwd", "-6", "-stdin", data=password.encode()+b"\n").decode().strip()
        elif user:
            digest = next((r["hash"] for r in saved["routes"]
                           if r["user"] == user and r["label"] == item["label"]), "")
            if not digest:
                raise Problem("Enter a new password when changing the app name or username.")
        elif password:
            raise Problem("Enter an app username or remove the password.")
        routes.append(dict(item, hash=digest))
    result = dict(enabled=args["enabled"], port=args["port"], dns=args["dns"], dnsPort=args["dnsPort"],
                  routes=routes, revision=secrets.token_hex(16), network=network)
    validate(result)
    return result


def hostname(route):
    return route["label"] if "." in route["label"] else route["label"] + ".home.arpa"


def expires(path):
    date = command("openssl", "x509", "-in", path, "-enddate", "-noout").decode().strip()
    return int(ssl.cert_time_to_seconds(date.split("=", 1)[1]))


def vhost(root, ip, port, route):
    name = hostname(route)
    run = root / route["label"]
    upstream = int(TARGET.fullmatch(route["target"])[1])
    auth = ""
    if route["user"]:
        write_private(run / "password", f"{route['user']}:{route['hash']}\n".encode())
        auth = f"""
            auth_basic "Private app";
            auth_basic_user_file {run}/password;
            proxy_set_header Authorization "";"""
    return f"""
    server {{
        listen {ip}:{port} ssl;
        server_name {name};
        ssl_certificate {run}/server.crt;
        ssl_certificate_key {run}/server.key;
        if ($ssl_server_name != "{name}") {{ return 421; }}
        if ($host != "{name}") {{ return 421; }}
        location / {{{auth}
            proxy_pass http://127.0.0.1:{upstream};
            proxy_http_version 1.1;
            proxy_set_header Host {name}:{port};
            proxy_set_header X-Forwarded-Host {name}:{port};
            proxy_set_header X-Forwarded-Proto https;
            proxy_set_header X-Forwarded-Port {port};
            proxy_set_header X-Forwarded-For $remote_addr;
            proxy_set_header X-Real-IP $remote_addr;
            proxy_set_header X-Forwarded-User "";
            proxy_set_header X-Forwarded-Email "";
            proxy_set_header X-Auth-Request-User "";
            proxy_set_header X-Auth-Request-Email "";
            proxy_set_header Remote-User "";
            proxy_set_header Forwarded "";
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection $connection_upgrade;
            proxy_ignore_headers X-Accel-Redirect;
            proxy_buffering off;
            proxy_request_buffering off;
            proxy_read_timeout 1h;
        }}
    }}"""


def configuration(run, link, port, routes):
    ip = IPv4Address(link["address"])
    subnet = IPv4Network(link["subnet"])
    servers = "".join(vhost(run, ip, port, route) for route in routes)
    return f"""user root;
daemon off;
master_process off;
pid {run}/nginx.pid;
error_log /dev/stderr crit;
events {{ worker_connections 512; }}
http {{
    map $http_upgrade $connection_upgrade {{ default upgrade; "" ""; }}
    access_log off;
    server_tokens off;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_tickets off;
    client_body_temp_path {run}/body;
    proxy_temp_path {run}/proxy;
    fastcgi_temp_path {run}/fastcgi;
    uwsgi_temp_path {run}/uwsgi;
    scgi_temp_path {run}/scgi;
    client_max_body_size 1024m;
    client_body_timeout 30s;
    client_header_timeout 10s;
    keepalive_timeout 35s;
    allow {subnet};
    deny all;
    server {{
        listen {ip}:{port} ssl default_server;
        ssl_reject_handshake on;
        return 421;
    }}{servers}
}}
"""


class AppGateway(Gateway):
    def __init__(self, directory, link, port, routes):
        self.temp = tempfile.TemporaryDirectory()
        self.process = None
        self.ip, self.port, self.name = link["address"], port, hostname(routes[0])
        run = Path(self.temp.name)
        try:
            ca, public = issuer(directory)
            self.certificate = {"pem": public}
            self.expiry = expires(ca)
            for route in routes:
                folder = run / route["label"]
                folder.mkdir(mode=0o700)
                generate(ca, folder, self.ip, hostname(route))
                self.expiry = min(self.expiry, expires(folder / "server.crt"))
            config = run / "nginx.conf"
            config.write_text(configuration(run, link, port, routes))
            self.args = ("nginx", "-e", "stderr", "-c", str(config))
            command(*self.args, "-t")
        except Exception:
            self.close()
            raise


class Manager:
    def __init__(self, directory, control):
        self.directory = directory
        self.path = directory / "sites.json"
        self.marker = control / "sites.enabled"
        self.gateway = self.dns = self.key = None
        self.live, self.deadline, self.renew = [], 0, 0
        self.state, self.message = "disabled", ""
        self.config = default()
        try:
            if self.path.is_file():
                config = json.loads(self.path.read_bytes())
                validate(config)
                if config["enabled"]:
                    write_private(self.marker, b"")
                    self.state = "waiting"
                self.config = config
        except Exception:
            self.state, self.message = "error", "Cannot read the saved app routes. Access is closed."

    def stop(self):
        if self.gateway:
            self.gateway.close()
        if self.dns:
            self.dns.close()
        self.gateway = self.dns = self.key = None
        if self.config["enabled"]:
            self.state, self.message = "waiting", "Waiting for the trusted network and Docker targets."

    def reconcile(self, link):
        c = self.config
        if not c["enabled"]:
            self.stop()
            return
        if not link or c["network"] != link["networkId"]:
            self.stop()
            if link:
                self.message = "The trusted network changed. Review the routes and save to share here."
            return
        routes = [r for r in c["routes"] if r["target"] in self.live]
        if not routes or time.monotonic() >= self.deadline:
            self.stop()
            self.message = "Waiting for the controller to verify the selected running containers."
            return
        key = (c["revision"], link["address"], link["subnet"], tuple(hostname(r) for r in routes))
        if (key != self.key or self.gateway.process.poll() is not None
                or time.monotonic() > self.renew):
            self.stop()
            check_port(link["address"], c["port"])
            self.gateway = AppGateway(self.directory, link, c["port"], routes)
            self.gateway.start()
            if c["dns"]:
                self.dns = Dns(link, c["dnsPort"], set(key[-1]))
            self.key = key
            self.renew = time.monotonic() + 330*86400
        self.state = "active"
        self.message = ("Some targets are offline or have changed. Check the paused routes."
                        if len(routes) < len(c["routes"]) else "")

    def tick(self, link):
        try:
            self.reconcile(link)
        except Exception as error:
            self.stop()
            self.state = "error"
            self.message = str(error) if isinstance(error, Problem) else "Cannot start the app proxy. Check the listener ports."

    def save(self, args, link):
        previous = self.config, self.live, self.deadline
        candidate = edit(self.config, args, link["networkId"] if link else "")
        try:
            self.config = candidate
            self.live = [r["target"] for r in candidate["routes"]]
            self.deadline = time.monotonic() + LEASE
            if candidate["enabled"]:
                write_private(self.marker, b"")
            self.reconcile(link)
            write_private(self.path, json.dumps(candidate).encode())
        except Exception:
            self.stop()
            self.config, self.live, self.deadline = previous
            self.tick(link)
            raise
        finally:
            if not self.config["enabled"]:
                self.marker.unlink(missing_ok=True)
        if not candidate["enabled"]:
            self.state, self.message = "disabled", ""

    def action(self, op, args, link, revision):
        if op == "sites.save":
            if args.get("enabled") and (not link or args.get("networkRevision") != revision):
                raise Problem("Check the active trusted network and refresh before enabling app routes.")
            self.save(args, link)
        elif op == "sites.sync":
            if args.get("revision") == self.config["revision"]:
                self.live = args["live"]
                self.deadline = time.monotonic() + LEASE
                self.tick(link)
            return {}
        elif op != "sites.status" or args:
            raise Problem("Invalid app proxy operation.")
        result = {k: v for k, v in self.config.items() if k not in ("network", "routes")}
        routes = [dict(label=r["label"], target=r["target"], user=r["user"]) for r in self.config["routes"]]
        return dict(result, routes=routes, available=True, expires=getattr(self.gateway, 'expiry', None), state=self.state, message=self.message,
                    active=list(self.key[-1]) if self.key else [], networkRevision=revision,
                    address=link["address"] if link else "", interface=link["name"] if link else "")
