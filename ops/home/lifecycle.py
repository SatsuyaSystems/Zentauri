"""Local controller only. Manage exactly one owned, host-network HTTPS companion."""
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

from gateway import Problem, write_private
from home import CONTROL, call, load_settings, valid

ROOT = CONTROL.parent
SETTINGS = ROOT / "settings.json"
DATA = "/var/lib/zentauri-home"
LABEL = "io.zentauri.managed-home"
ISOLATE = ("--network=host", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges:true",
           "--pids-limit=48", "--memory=192m", "--cpus=0.5", "--init", "--pull=never",
           "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=24m", "--entrypoint=python3")


def docker(*args):
    # No Docker context, credentials, proxy or remote endpoint from the controller.
    return subprocess.run(
        ["docker", "--host=unix:///var/run/docker.sock", *args],
        env={"PATH": os.environ["PATH"], "DOCKER_CONFIG": "/run/empty-docker-config"},
        check=True, capture_output=True, timeout=8, text=True,
    ).stdout.strip()


def inspect(container):
    return json.loads(docker("container", "inspect", container))[0]


def source(info, destination):
    return next((m["Source"] for m in info["Mounts"]
                 if m["Destination"] == destination and m["Type"] == "bind" and m["RW"]), None)


class Engine:
    def __init__(self):
        info = inspect(socket_hostname())
        project = info["Config"]["Labels"]["com.docker.compose.project"]
        control = source(info, str(ROOT))
        if (not control or not control.endswith("/control") or "," in control
                or not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project)):
            raise Problem("Use the standard Compose project and its private control directory.")
        self.directory = str(Path(control).parent)
        self.name = project + "-home-1"
        self.image = info["Image"]

    def current(self):
        cid = docker("container", "ls", "-aq", "--no-trunc", "--filter", f"name=^/{self.name}$")
        if not cid:
            return None
        info = inspect(cid)
        if (info["Name"] != "/" + self.name
                or info["Config"]["Labels"].get(LABEL) != self.name
                or source(info, DATA) != self.directory
                or source(info, str(ROOT)) != self.directory + "/control"):
            raise Problem("The home container name is in use. Check for an older Compose service.")
        return info

    def scan(self):
        # No mounts, listener or saved state. Only run when the user requests discovery.
        return json.loads(docker("run", "--rm", *ISOLATE, self.image, "-B", "-c",
                                 "import discovery,json; print(json.dumps(discovery.discover()))"))

    def ensure(self, info):
        if info and info["Image"] != self.image:
            remove(info)
            info = None
        if not info:
            cid = docker(
                "create", *ISOLATE, "--name", self.name, "--label", LABEL + "=" + self.name,
                "--restart=unless-stopped", "--log-driver=local", "--log-opt=max-size=5m",
                "--log-opt=max-file=2", "--health-cmd=python3 -B /app/home.py --check",
                "--health-start-period=5s", "--health-interval=30s", "--health-timeout=10s",
                "--env=ZENTAURI_MANAGED_HOME=1",
                "--mount", f"type=bind,source={self.directory},target={DATA}",
                "--mount", f"type=bind,source={self.directory}/control,target={ROOT}",
                self.image, "-B", "-u", "/app/home.py",
            )
        elif info["State"]["Running"]:
            return
        else:
            cid = info["Id"]
        docker("start", cid)


def socket_hostname():
    hostname = os.uname().nodename
    if not re.fullmatch("[0-9a-f]{12,64}", hostname):
        raise Problem("Use Docker's default controller hostname for home network access.")
    return hostname


def remove(info):
    if info:
        # Never remove by name. A replacement could have claimed the name.
        docker("rm", "--force", info["Id"])


def contact(op, args):
    for _ in range(40):
        try:
            return call(op, args)
        except (FileNotFoundError, ConnectionRefusedError):
            time.sleep(0.1)
    raise Problem("The home container did not start. Check its Docker logs.")


def offline(config, interfaces=None):
    return dict(config, available=True, state="disabled", interfaces=interfaces or [],
                message="", mdns=False, url="", ipUrl="")


def manage(op, args):
    config = load_settings(SETTINGS)
    enabled = config["enabled"]
    if op == "home.status" and not enabled:
        return offline(config)
    if op == "home.scan" and not enabled:
        return offline(config, Engine().scan())
    if op in ("startup", "shutdown") and not SETTINGS.exists():
        return {}
    if op in ("home.save", "home.renew"):
        if args.get("revision") != config["revision"]:
            raise Problem("Network settings changed. Refresh and review your changes.")
        if op == "home.save" and not valid(args):
            raise Problem("Invalid home access settings.")
        if op == "home.renew" and not enabled:
            raise Problem("Enable network access before renewing the certificate.")
    engine = Engine()
    info = engine.current()
    if op == "shutdown" or op == "startup" and not enabled:
        remove(info)
        return {}
    if op == "home.save" and not args["enabled"]:
        if enabled:
            # Stop the listener before committing disabled status, including
            # when the companion socket is broken. Never report a live port as off.
            if info and info["State"]["Running"]:
                docker("stop", "--timeout=4", info["Id"])
            config = dict(config, enabled=False, revision=secrets.token_hex(16))
            write_private(SETTINGS, json.dumps(config).encode())
        remove(info)
        return offline(config)
    if op == "startup":
        engine.ensure(info)
        return {}
    if op in ("home.status", "home.scan"):
        if info and info["State"]["Running"]:
            try:
                return call(op)
            except OSError:
                pass
        return dict(offline(config), state="error",
                    message="Home service unavailable. Disable access and enable it again to recover.")
    try:
        engine.ensure(info)
        return contact(op, args)
    finally:
        # A stale trust selection, busy port or failed launch must leave no idle service.
        if not enabled and not load_settings(SETTINGS)["enabled"]:
            remove(engine.current())


def main():
    os.umask(0o077)
    request = json.load(sys.stdin)
    ROOT.chmod(0o700)
    lock = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return manage(request["op"], request.get("args", {}))
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Problem as error:
        print(json.dumps({"error": str(error)}))
    except Exception as error:
        print("Home lifecycle failed:", type(error).__name__, file=sys.stderr)
        print(json.dumps({"error": "Check the local Docker engine, home directory and container logs."}))
