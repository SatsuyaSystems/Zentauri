"""Packaged local controller only. Return measurements, never environment values or logs."""
import http.client
import json
import os
import re
import socket
import subprocess
import sys
import time


class Docker(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(self.timeout)
        self.sock.connect("/var/run/docker.sock")


def read(path, limit=33554432, binary=False):
    conn = Docker("localhost", timeout=35)
    try:
        conn.request("GET", "/v1.44" + path)
        response = conn.getresponse()
        if response.status != 200:
            raise ValueError("Docker resource unavailable")
        data = response.read(limit + 1)
        if binary:
            return data[:limit]
        if len(data) > limit:
            raise ValueError("Docker response too large")
        return json.loads(data)
    finally:
        conn.close()


def safe_path(path):
    if not path or len(path) > 1024 or not re.fullmatch(r"/[a-zA-Z0-9._ +/@-]+", path):
        return False
    parts = path.split("/")[1:]
    return (len(parts) >= 2 and not any(p in ("", ".", "..") for p in parts)
            and parts[0] not in {"dev", "proc", "sys", "run", "etc", "boot", "root"}
            and not any(path == p or path.startswith(p + "/")
                        for p in ("/var/run", "/var/lib/docker", "/var/lib/containerd",
                                  "/srv/zentauri/network"))
            and path not in {"/srv/zentauri", "/var/lib"})


SCAN = """
import os, stat, json, time, signal
signal.alarm(38)
def fail(err):
    raise err
def size(root):
    # Allocated blocks, no symlink traversal, count hard links once per source.
    total = 0
    seen = set()
    for path, dirs, names, fd in os.fwalk(root, onerror=fail, follow_symlinks=False):
        for name in ['.', *names]:
            info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if info.st_nlink > 1 and not stat.S_ISDIR(info.st_mode):
                key = (info.st_dev, info.st_ino)
                if key in seen:
                    continue
                seen.add(key)
            total += info.st_blocks * 512
    return total
results = {}
for root in os.listdir('/scan'):
    try:
        results[root] = size('/scan/' + root)
    except OSError:
        pass
print(json.dumps(results))
"""


def measure(rows):
    paths = sorted({m["source"] for row in rows for m in row["mounts"]
                    if m["kind"] == "bind" and safe_path(m["source"])})
    if not paths:
        return
    me = read("/containers/" + socket.gethostname() + "/json")
    image = me["Image"]
    if not re.fullmatch("sha256:[a-f0-9]{64}", image):
        raise ValueError("Unknown controller image")
    measured = {}
    deadline = time.monotonic() + 42
    for start in range(0, min(len(paths), 128), 16):
        if time.monotonic() >= deadline:
            break
        batch = paths[start:start + 16]
        args = ["docker", "--context", "default", "run", "--rm", "--pull=never",
                "--network=none", "--read-only", "--cap-drop=ALL", "--pids-limit=16",
                "--security-opt=no-new-privileges", "--cpus=0.5", "--memory=128m",
                "--entrypoint=python3"]
        for i, path in enumerate(batch):
            args.extend(["--mount", f"type=bind,src={path},dst=/scan/{i},readonly,bind-recursive=disabled"])
        try:
            values = json.loads(subprocess.check_output(
                [*args, image, "-IBc", SCAN], timeout=max(1, deadline - time.monotonic()),
                stderr=subprocess.DEVNULL))
            measured.update({path: values.get(str(i)) for i, path in enumerate(batch)})
        except (subprocess.SubprocessError, ValueError):
            continue
    for row in rows:
        for m in row["mounts"]:
            if m["kind"] == "bind":
                m["size"] = measured.get(m["source"])


def overview(scan=False, inventory=False):
    data = {"Containers": read("/containers/json?all=1")} if inventory else read("/system/df")
    volumes = {v["Name"]: (v.get("UsageData") or {}).get("Size", -1)
               for v in data.get("Volumes") or []}
    builds = data.get("BuildCache") or []
    rows = []
    for c in data.get("Containers") or []:
        mounts = []
        for m in c.get("Mounts") or []:
            kind = m["Type"]
            source = (m.get("Name") if kind == "volume" else m.get("Source")) or ""
            size = volumes.get(source, -1) if kind == "volume" else -1
            mounts.append(dict(kind=kind, source=source, target=m["Destination"],
                               size=size if size >= 0 else None, writable=m.get("RW", False)))
        nets = (c.get("NetworkSettings") or {}).get("Networks") or {}
        rows.append(dict(id=c["Id"], name=(c.get("Names") or [c["Id"][:12]])[0].lstrip("/"),
                         state=c["State"], status=c["Status"], image=c["Image"],
                         stack=(c.get("Labels") or {}).get("com.docker.compose.project", ""),
                         writable=c.get("SizeRw"), mounts=mounts,
                         ports=[f"{p.get('IP', '*')}:{p['PublicPort']} → {p['PrivatePort']}/{p['Type']}"
                                for p in c.get("Ports") or [] if p.get("PublicPort")],
                         networks={k: v.get("IPAddress") or v.get("GlobalIPv6Address") or ""
                                   for k, v in nets.items() if v}))
    if scan:
        measure(rows)
    networks = [dict(name=n["Name"], driver=n["Driver"], internal=n["Internal"],
                     subnets=[s["Subnet"] for s in (n.get("IPAM") or {}).get("Config") or [] if s.get("Subnet")])
                for n in read("/networks")]
    return dict(rows=rows, networks=networks, layers=data.get("LayersSize"),
                volumes=sum(max(s, 0) for s in volumes.values()),
                unknownVolumes=sum(s < 0 for s in volumes.values()),
                cache=sum(b["Size"] for b in builds),
                unused=sum(b["Size"] for b in builds if not b.get("InUse") and not b.get("Shared")),
                at=int(time.time()))


def diagnose(cid):
    if not re.fullmatch("[a-f0-9]{64}", cid):
        raise ValueError("Invalid container")
    c = read(f"/containers/{cid}/json")
    if c["Id"] != cid:
        raise ValueError("Container changed")
    state, host = c["State"], c["HostConfig"]
    checks = []
    def add(level, title, action):
        checks.append(dict(level=level, title=title, action=action))
    if state.get("OOMKilled"):
        add("error", "Docker recorded an out-of-memory kill", "Compare peak memory with the container limit and host pressure before increasing the limit.")
    elif state.get("ExitCode") == 137:
        add("warning", "Exit 137 · forced termination", "Check stop timeouts, manual kills and host memory events. Docker did not confirm an OOM kill.")
    elif state.get("ExitCode") in (126, 127):
        add("error", "Entrypoint could not run", "Check the executable path, architecture, execute bit and mounts covering the command.")
    elif state.get("ExitCode"):
        add("warning", "Process exited with code " + str(state["ExitCode"]), "Check the last application logs and compare the last working configuration.")
    if state.get("Restarting") or c.get("RestartCount", 0) >= 3:
        add("warning", "Repeated restarts", "Compare restart times with dependency readiness and recent deployments.")
    if (state.get("Health") or {}).get("Status") == "unhealthy":
        add("error", "Health check is failing", "Test the probe inside the container. Check the internal port and startup grace period.")
    if host.get("Privileged"):
        add("warning", "Privileged container", "Review whether the service can use specific devices or capabilities instead.")
    if any(m.get("Source", "").endswith("/docker.sock") for m in c.get("Mounts", [])):
        add("info", "Docker socket mounted", "Confirm that this workload needs control of the Docker daemon.")
    available = True
    evidence = (state.get("Error") or "").lower()
    try:
        evidence += "\n" + read(f"/containers/{cid}/logs?stdout=1&stderr=1&tail=200",
                               524288, True).decode(errors="replace").lower()
    except (ValueError, OSError, http.client.HTTPException):
        available = False
    for patterns, title, advice in [
        (("no space left on device", "disk quota exceeded"), "Storage pressure", "Check free space, quotas and inodes on the affected mount."),
        (("address already in use", "port is already allocated"), "Port conflict", "Compare published ports and host listeners, then choose a free port."),
        (("permission denied", "read-only file system"), "Write or access denied", "Compare the process UID and GID with mount permissions and read-only flags."),
        (("connection refused", "no such host", "name resolution"), "Dependency unreachable", "Check service names, shared networks and the internal port."),
        (("exec format error",), "Executable format mismatch", "Verify the image architecture and entrypoint interpreter."),
    ]:
        if any(p in evidence for p in patterns):
            add("warning", title + " · possible match", advice)
    return dict(checks=checks, logs=available, state=state["Status"],
                memory=host.get("Memory", 0), restarts=c.get("RestartCount", 0))


if __name__ == "__main__":
    op = sys.argv[1]
    result = diagnose(sys.argv[2]) if op == "inspector.diagnose" else overview(op == "inspector.measure", op == "inventory")
    print(json.dumps(result, separators=(",", ":")))

