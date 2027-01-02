"""Host-network companion. Only a root-owned Unix socket accepts configuration."""
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import sys
import time

from discovery import Advertisement, INTERFACE, LABEL, discover
from gateway import Gateway, Problem, check_port, ready, write_private
from sites import Manager

CONTROL = Path("/run/zentauri-home/control.sock")
IDENTITY = Path("/var/lib/zentauri-home/identity")
FIELDS = {"enabled", "interface", "networkId", "port", "hostname", "revision"}
HEX = re.compile(r"[a-f0-9]{32}")
INTERVAL = 5


def valid(config):
    return (isinstance(config, dict) and set(config) == FIELDS
            and type(config["enabled"]) is bool and type(config["port"]) is int
            and 1024 <= config["port"] <= 65535 and config["port"] != 7878
            and all(isinstance(config[key], str) for key in FIELDS - {"enabled", "port"})
            and HEX.fullmatch(config["revision"]) and LABEL.fullmatch(config["hostname"])
            and ((not config["enabled"] and not config["interface"] and not config["networkId"])
                 or (INTERFACE.fullmatch(config["interface"]) and HEX.fullmatch(config["networkId"]))))


def load_settings(path):
    if not path.exists():
        return dict(enabled=False, interface="", networkId="", port=8443,
                    hostname="zentauri.local", revision="0" * 32)
    config = json.loads(path.read_bytes())
    if not valid(config):
        raise Problem("Invalid home access settings. Access is closed.")
    return config


class Controller:
    def __init__(self, directory, settings=None):
        self.directory = directory
        self.settings = settings or directory / "settings.json"
        self.config = load_settings(self.settings)
        self.sites = Manager(directory, self.settings.parent)
        self.links = []
        self.proxy = self.ad = None
        self.state, self.message = "disabled", ""
        self.retry_ad = 0

    def stop(self, graceful=False):
        self.sites.stop()
        proxy, ad = self.proxy, self.ad
        self.proxy = self.ad = None
        if proxy:
            proxy.close(graceful)
        if ad:
            try:
                ad.close()
            except Exception:
                print("Could not withdraw the old local name.", file=sys.stderr)

    def publish(self):
        if self.ad or time.monotonic() < self.retry_ad:
            return
        try:
            self.ad = Advertisement(self.proxy.ip, self.proxy.name, self.proxy.port)
        except Exception:
            self.retry_ad = time.monotonic() + 60

    def scan(self):
        try:
            self.links = discover()
        except (OSError, KeyError, ValueError, TimeoutError):
            self.links = []

    def selected(self, config):
        return next((n for n in self.links if n["networkId"] and n["name"] == config["interface"]
                     and n["networkId"] == config["networkId"]), None)

    def active(self):
        return self.proxy and self.proxy.process.poll() is None

    def reconcile(self, config, editing=False, renew=False):
        if not config["enabled"]:
            self.stop(graceful=editing)
            self.state, self.message = "disabled", ""
            return
        link = self.selected(config)
        if not link or not ready():
            message = ("Waiting for the saved network. Choose another adapter to switch networks." if not link
                       else "Waiting for the initialized controller on 127.0.0.1:7878.")
            if editing:
                raise Problem(message)
            self.stop()
            self.state, self.message = "waiting", message
            return
        address = (link["address"], config["port"])
        current = self.proxy
        same = self.active() and address == (current.ip, current.port)
        if not same and not editing:
            self.stop()
        if (not same or current.name != config["hostname"] or renew
                or current.expiry <= time.time() + 30 * 86400 and time.time() >= current.renew_at):
            if not same:
                check_port(*address)
            replacement = Gateway(self.directory, link, config["hostname"], config["port"], renew)
            # Avoid repeated issuance near the end of the CA lifetime.
            replacement.renew_at = min(replacement.expiry, time.time() + 86400)
            self.stop(graceful=editing)
            try:
                replacement.start()
            except Exception:
                replacement.close()
                raise
            self.proxy = replacement
            self.retry_ad = 0
        self.publish()
        self.state = "active"
        self.message = ("" if self.ad else
                        "Local name unavailable. Use the IP address or choose another name.")

    def tick(self):
        try:
            self.scan()
            self.reconcile(self.config)
        except Exception as error:
            self.stop()
            self.state = "error"
            self.message = str(error) if isinstance(error, Problem) else "Cannot start home access. Check the home service."
            print("Home access paused:", type(error).__name__, file=sys.stderr)
        # An app port conflict must never take down the controller UI.
        self.sites.tick(self.selected(self.config) if self.active() else None)

    def status(self):
        result = dict(self.config, interfaces=self.links, available=True, state=self.state,
                      message=self.message, mdns=bool(self.ad), url="", ipUrl="")
        if self.active() and self.state == "active":
            result.update(self.proxy.urls)
            result["certificate"] = self.proxy.certificate
            if not self.ad:
                result["url"] = ""
                del result["qr"]
        return result

    def action(self, request):
        if not isinstance(request, dict) or set(request) != {"op", "args"} or not isinstance(request["args"], dict):
            raise Problem("Invalid home access request.")
        op, args = request["op"], request["args"]
        if op in ("sites.status", "sites.save", "sites.sync"):
            if op == "sites.save":
                self.tick()
            return self.sites.action(op, args, self.selected(self.config) if self.active() else None,
                                     self.config["revision"])
        if op in ("home.status", "home.scan") and not args:
            if op == "home.scan":
                self.tick()
            return self.status()
        if args.get("revision") != self.config["revision"]:
            raise Problem("Network settings changed. Refresh and review your changes.")
        renew = op == "home.renew"
        if renew and set(args) == {"revision"} and self.config["enabled"]:
            candidate = self.config.copy()
        elif op == "home.save" and valid(args):
            candidate = args.copy() if args["enabled"] else dict(self.config, enabled=False)
        else:
            raise Problem("Invalid home access settings.")
        candidate["revision"] = secrets.token_hex(16)
        try:
            self.scan()
            self.reconcile(candidate, editing=True, renew=renew)
            write_private(self.settings, json.dumps(candidate).encode())
            self.config = candidate
        except Exception:
            # A failed bind, stale selection or disk error must not grant access
            # to a new network. Re-evaluate the previously committed settings.
            self.tick()
            raise
        return self.status()


def respond(conn, controller):
    conn.settimeout(1)
    try:
        line = conn.makefile("rb").readline(32769)
        if len(line) > 32768 or not line.endswith(b"\n"):
            raise Problem("Invalid control request.")
        reply = controller.action(json.loads(line))
    except Problem as error:
        reply = {"error": str(error)}
    except Exception as error:
        print("Home request failed:", type(error).__name__, file=sys.stderr)
        reply = {"error": "Could not apply network settings. Check the home service."}
    conn.sendall(json.dumps(reply).encode() + b"\n")


def serve():
    os.umask(0o077)
    IDENTITY.mkdir(mode=0o700, exist_ok=True)
    if IDENTITY.is_symlink() or IDENTITY.stat().st_uid != 0 or IDENTITY.stat().st_mode & 0o077:
        raise Problem("The identity directory must be private and owned by the service.")
    with (IDENTITY / "service.lock").open("a") as lock, socket.socket(socket.AF_UNIX) as control:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        settings = CONTROL.parent / "settings.json" if os.getenv("ZENTAURI_MANAGED_HOME") == "1" else None
        controller = Controller(IDENTITY, settings)
        CONTROL.unlink(missing_ok=True)
        control.bind(str(CONTROL))
        control.listen(8)
        control.settimeout(1)
        running = True

        def shutdown(*_):
            nonlocal running
            running = False

        signal.signal(signal.SIGTERM, shutdown)
        signal.signal(signal.SIGINT, shutdown)
        try:
            next_poll = 0
            while running:
                if time.monotonic() >= next_poll:
                    controller.tick()
                    next_poll = time.monotonic() + INTERVAL
                try:
                    conn, _ = control.accept()
                    with conn:
                        respond(conn, controller)
                except (TimeoutError, BrokenPipeError, ConnectionResetError):
                    pass
        finally:
            controller.stop()
            CONTROL.unlink(missing_ok=True)


def call(op="home.status", args=None):
    with socket.socket(socket.AF_UNIX) as conn:
        conn.settimeout(15)
        conn.connect(str(CONTROL))
        conn.sendall(json.dumps({"op": op, "args": args or {}}).encode() + b"\n")
        return json.loads(conn.makefile("rb").readline(131072))


if __name__ == "__main__":
    if sys.argv[1:] == ["--check"]:
        sys.exit(0 if call().get("available") is True else 1)
    serve()
