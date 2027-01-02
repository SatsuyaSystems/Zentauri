"""Controller-side bridge. Never pass an arbitrary URL or Docker context to the proxy."""
import fcntl
import json
import os
import re
import subprocess
import sys

from gateway import Problem
from home import call, load_settings
from lifecycle import ROOT, SETTINGS, docker

# Request just the public fields needed to identify a live port mapping.
FORMAT = ('{{.Id}} {{.Name}} {{.State.Running}} {{.HostConfig.NetworkMode}} '
          '{{if index .Config.Labels "io.zentauri.protected"}}protected{{else}}app{{end}} '
          '{{json .NetworkSettings.Ports}}')
ID = re.compile(r"[a-f0-9]{64}")


def targets(lines):
    found = {}
    for line in lines.splitlines():
        cid, name, running, network, kind, ports = line.split(" ", 5)
        if (not ID.fullmatch(cid) or running != "true" or kind != "app"
                or network in ("host", "none") or network.startswith("container:")):
            continue
        for key, bindings in (json.loads(ports) or {}).items():
            if not key.endswith("/tcp"):
                continue
            for binding in bindings or []:
                if binding["HostIp"] not in ("0.0.0.0", "127.0.0.1"):
                    continue
                port = int(binding["HostPort"])
                if port < 1024 or port in (2375, 2376, 7878):
                    continue
                internal = int(key[:-4])
                if internal in (2375, 2376):
                    continue
                target = f"{cid}:{port}:{internal}"
                found[target] = dict(id=target, name=name.lstrip("/"), port=port, internal=internal)
    return found


def catalog(ids=None):
    if ids is None:
        ids = docker("container", "ls", "--no-trunc", "-q").splitlines()
    result = {}
    for index in range(0, len(ids), 64):
        batch = [i for i in ids[index:index+64] if ID.fullmatch(i)]
        if not batch:
            continue
        try:
            records = docker("container", "inspect", "--format", FORMAT, *batch)
        except subprocess.CalledProcessError as e:
            # One deleted target must not take all other routes offline.
            records = e.stdout or ""
        result.update(targets(records))
    return result


def ask(op, args=None):
    result = call(op, args)
    if "error" in result:
        raise Problem(result["error"])
    return result


def dispatch(op, args):
    if not load_settings(SETTINGS)["enabled"]:
        (ROOT / "sites.enabled").unlink(missing_ok=True)
        if op == "sites.status":
            return {"available": False, "message": "Enable Network access before setting up the app proxy."}
        if op == "sites.sync":
            return {}
        raise Problem("Enable Network access first.")
    if op == "sites.sync":
        status = ask("sites.status")
        if status["enabled"]:
            ids = sorted({r["target"].split(":")[0] for r in status["routes"]})
            live = catalog(ids)
            ask(op, {"revision": status["revision"], "live": [
                r["target"] for r in status["routes"] if r["target"] in live]})
        return {}
    if op not in ("sites.status", "sites.save") or op == "sites.status" and args:
        raise Problem("Invalid app proxy request.")
    try:
        live = catalog()
    except (OSError, subprocess.SubprocessError):
        # A Docker outage must never block disabling the HTTPS listener.
        live = {}
    if op == "sites.save":
        if args.get("enabled") and any(r.get("target") not in live for r in args.get("routes", [])):
            raise Problem("A target changed. Refresh and select a running container with a published TCP port.")
    result = ask(op, args)
    result["targets"] = sorted(live.values(), key=lambda t: (t["name"], t["port"]))
    return result


def main():
    args = json.load(sys.stdin)
    lock = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY)
    try:
        # Serialize with home service replacement and network changes.
        fcntl.flock(lock, fcntl.LOCK_EX)
        return dispatch(sys.argv[1], args)
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Problem as error:
        print(json.dumps({"error": str(error)}))
    except Exception:
        print(json.dumps({"error": "App proxy unavailable. Check network access and Docker."}))
