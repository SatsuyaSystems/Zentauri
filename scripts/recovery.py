"""Local, installation-bound Docker recovery points. Invoked only by the controller."""
import fcntl
import gzip
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import sqlite3
from contextlib import closing
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backup
import config_backup

ROOT = Path("/data")
STORE = ROOT / "recovery-points"
PROJECTS = ROOT / "deployments"
DOCKER = ["docker", "--host=unix:///var/run/docker.sock"]
ENV = {"PATH": os.environ["PATH"], "DOCKER_CONFIG": "/run/empty-docker-config"}
PROJECT = "com.docker.compose.project"
ID = r"[a-f0-9]{32}"
MANAGER = "installation:zentauri"
BAD = "This recovery point is damaged or belongs to a different installation."


class Problem(Exception):
    pass


def require(condition, message=BAD):
    if not condition:
        raise Problem(message)


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def digest(value):
    return hashlib.sha256(encode(value)).hexdigest()


def emit(**data):
    print(json.dumps(data), flush=True)


def docker(*args, output=subprocess.PIPE, source=subprocess.DEVNULL):
    result = subprocess.run([*DOCKER, *args], env=ENV, check=True, stdout=output,
                            stdin=source, stderr=subprocess.DEVNULL)
    return (result.stdout or b"").decode().strip()


class Local(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(120)
        self.sock.connect("/var/run/docker.sock")


def api(path, body=None):
    connection = Local("localhost")
    try:
        # Docker 27+ supports the v1.46 API.
        connection.request("POST" if body is not None else "GET", "/v1.46/" + path,
                           encode(body) if body is not None else None, {"Content-Type": "application/json"})
        response = connection.getresponse()
        data = response.read()
        require(response.status in (200, 201, 204), "Docker rejected the operation. Check name, network, mount and port conflicts.")
        return json.loads(data) if data else {}
    finally:
        connection.close()


def read(path):
    with backup.regular_file(path) as stream:
        return stream.read()


def checksum(path):
    with backup.regular_file(path) as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def write(path, data):
    with backup.private_file(path) as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def signature(payload):
    key = read(Path(os.getenv("ZENTAURI_KEY_FILE") or ROOT / "installation.key"))
    require(len(key) == 32)
    return hmac.digest(key, b"Zentauri recovery v1\0" + encode(payload), "sha256").hex()


def manifest(uid):
    require(isinstance(uid, str) and re.fullmatch(ID, uid))
    base = backup.directory(STORE / uid)
    doc = json.loads(read(base / "manifest.json"))
    mac = doc.pop("signature")
    require(hmac.compare_digest(mac, signature(doc)) and doc["id"] == uid and doc["format"] == 1)
    return doc


def summary(doc):
    return {k: doc[k] for k in ("id", "label", "time", "size", "items")}


def private_dir(path):
    path.mkdir(mode=0o700, exist_ok=True)
    backup.directory(path)
    require(path.stat().st_uid == os.getuid() and not path.stat().st_mode & 0o077,
            "The recovery directory must be private and owned by the controller.")


def eligible_folder(path):
    return re.fullmatch(r"/srv/zentauri/(games/[a-zA-Z0-9][\w.-]*|apps/[a-zA-Z0-9][\w.-]*/(data|config|media|cache|queue|models|database))", path)


def folder_path(name):
    require(eligible_folder(name))
    path = ROOT / Path(name).relative_to("/srv/zentauri")
    require(path.resolve() == path, "Linked data folders are unsupported.")
    return path


def project_file(name):
    return PROJECTS / (hashlib.sha256(("default\0" + name).encode()).hexdigest() + ".json")


def record(name):
    path = project_file(name)
    if not path.exists():
        return None
    data = json.loads(read(path))
    require(data["context"] == "default" and data["name"] == name)
    return data


def item(kind, name, detail, deps=(), warnings=()):
    return dict(key=kind + ":" + name, kind=kind, name=name, detail=detail,
                deps=sorted(set(deps)), warnings=list(warnings))


def network_config(n):
    config = {k: n[k] for k in ("Name", "Driver", "Internal", "Attachable", "EnableIPv6",
                                 "EnableIPv4", "IPAM", "Labels", "Options") if k in n}
    if config.get("IPAM"):
        for subnet in config["IPAM"].get("Config") or []:
            subnet.pop("IPAMStatus", None)
    return config


def protected(labels):
    return (labels or {}).get("io.zentauri.protected") == "true"


class Host:
    def __init__(self):
        hostname = os.uname().nodename
        require(re.fullmatch(r"[a-f0-9]{12,64}", hostname), "Use the standard controller hostname.")
        me = api("containers/" + hostname + "/json")
        self.image = me["Image"]
        self.items, self.raw, self.users, self.blocked = {}, {}, {}, set()
        self.excluded = []
        self.add(item("installation", "zentauri", "Settings, accounts, stack sources, history and audit"), {})
        for n in api("networks"):
            name = n["Name"]
            if name in ("bridge", "host", "none"):
                continue
            if (n["Driver"] != "bridge" or n["Scope"] != "local" or n.get("ConfigOnly")
                    or n.get("ConfigFrom", {}).get("Network") or protected(n.get("Labels"))
                    or (n["Labels"] or {}).get(PROJECT) == (me["Config"]["Labels"] or {}).get(PROJECT, "-")):
                self.block("network", name)
                continue
            self.add(item("network", name, "Bridge · IPAM, labels and driver options"), n)
        for v in api("volumes").get("Volumes") or []:
            if v["Driver"] != "local" or v.get("Options") or protected(v["Labels"]):
                self.block("volume", v["Name"])
            else:
                self.add(item("volume", v["Name"], "Local volume · files and ownership"), v)
        for pattern in ("games/*", "apps/*/*"):
            for folder in ROOT.glob(pattern):
                path = "/srv/zentauri/" + str(folder.relative_to(ROOT))
                if eligible_folder(path) and folder.is_dir() and folder.resolve() == folder:
                    self.add(item("folder", path, "Host folder · files and ownership"), {})
        stacks = {}
        for file in PROJECTS.glob("*.json"):
            data = json.loads(read(file))
            if data["context"] == "default":
                stacks[data["name"]] = []
        reserved = set()
        if (ROOT / "workloads.json").exists():
            for link in json.loads(read(ROOT / "workloads.json"))["records"]:
                if link["context"] == "default":
                    reserved.update(b["id"] for b in [link.get("backup"), *link.get("older", [])] if b)
        self.containers = {}
        for row in api("containers/json?all=1"):
            c = api("containers/" + row["Id"] + "/json")
            name = c["Name"].lstrip("/")
            labels = c["Config"]["Labels"] or {}
            stack = labels.get(PROJECT)
            h = c["HostConfig"]
            self.containers[name] = c
            deps, warnings = [], []
            for mount in c["Mounts"]:
                if mount["Type"] == "volume":
                    key = "volume:" + mount["Name"]
                elif mount["Type"] == "bind":
                    key = "folder:" + mount["Source"]
                else:
                    continue
                self.users.setdefault(key, []).append(name)
                if key in self.items:
                    deps.append(key)
                else:
                    warnings.append("External storage at " + mount["Destination"] + " is referenced only.")
            for net in c["NetworkSettings"]["Networks"] or {}:
                self.users.setdefault("network:" + net, []).append(name)
                if "network:" + net in self.items:
                    deps.append("network:" + net)
                elif net not in ("bridge", "host", "none"):
                    warnings.append("Requires existing network " + net + ".")
            if (c["Id"] in reserved or protected(labels) or "com.docker.swarm.service.id" in labels
                    or name.startswith(("zentauri-stage-", "zentauri-rollback-")) or h["AutoRemove"]
                    or h.get("VolumesFrom") or h.get("Links") or h["NetworkMode"].startswith("container:")
                    or c["State"]["Status"] not in ("created", "running", "exited")):
                self.block("container", name)
                if stack:
                    self.blocked.add("stack:" + stack)
                continue
            self.add(item("container", name, c["State"]["Status"] + " · " + c["Config"]["Image"], deps, warnings), c)
            if stack:
                stacks.setdefault(stack, []).append("container:" + name)
        for name, members in stacks.items():
            project = record(name)
            if "stack:" + name in self.blocked:
                continue
            links = [k for k, v in self.raw.items() if k.startswith(("volume:", "network:"))
                     and (v.get("Labels") or {}).get(PROJECT) == name]
            self.add(item("stack", name, ("Managed" if project else "External") + f" · {len(members)} containers",
                          members + links, [] if project else ["Runtime snapshot only. Keep the external Compose files separately."]), project)

    def add(self, row, data):
        require(row["key"] not in self.items, "Duplicate Docker resource names. Resolve the conflict first.")
        self.items[row["key"]] = row
        self.raw[row["key"]] = data

    def block(self, kind, name):
        self.blocked.add(kind + ":" + name)
        self.excluded.append(kind + " · " + name)


def controller_archive(output):
    """Include the durable control plane. Copy the live SQLite database via its backup API."""
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        state = Path(temp)
        before = config_backup.visit(ROOT, state)
        for file in ROOT.iterdir():
            if file.suffix == ".json" and not (state / file.name).exists():
                write(state / file.name, read(file))
        for db in (ROOT / "timeline.sqlite3", ROOT / "capacity.sqlite3"):
            if db.exists():
                require(not db.is_symlink())
                with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as src, closing(sqlite3.connect(state / db.name)) as dst:
                    src.backup(dst)
        if (ROOT / "metrics").exists():
            backup.directory(ROOT / "metrics")
            for file in (ROOT / "metrics").iterdir():
                if file.is_file():
                    (state / "metrics").mkdir(exist_ok=True)
                    write(state / "metrics" / file.name, read(file))
        require(before == config_backup.visit(ROOT), "Configuration changed during backup. Retry when idle.")
        backup.check_state(state)
        with backup.private_file(output) as raw, gzip.GzipFile(fileobj=raw, mode="wb", compresslevel=3) as gz:
            backup.pack(state, gz)


def stage_controller(path, uid):
    name = "staged-" + uid + "-" + secrets.token_hex(4)
    with tempfile.TemporaryDirectory(dir=STORE) as temp:
        staged = Path(temp) / "controller"
        with backup.regular_file(path) as raw, gzip.GzipFile(fileobj=raw, mode="rb") as gz:
            backup.unpack(gz, staged)
        backup.publish(staged, STORE / name)
    return name


def project_data(project):
    if not project:
        return None
    import base64
    files = {}
    for path in config_backup.local_inputs(encode(project)):
        require((ROOT / path).resolve() == ROOT / path)
        files[str(path)] = base64.b64encode(read(ROOT / path)).decode()
    return dict(project=project, files=files)


def install_project(name, saved, ids):
    import base64
    project = saved["project"]
    require(project["context"] == "default" and project["name"] == name)
    for path in config_backup.local_inputs(encode(project)):
        dest = ROOT / path
        require(dest.resolve() == dest)
        dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        data = base64.b64decode(saved["files"][str(path)], validate=True)
        if dest.exists():
            require(read(dest) == data, "A saved Compose input conflicts with an existing revision.")
        else:
            write(dest, data)
    if project.get("imported"):
        project["imported"] = [ids.get(old, old) for old in project["imported"]]
    # Do not revive revoked stack webhooks.
    project["token_hash"] = (record(name) or {}).get("token_hash", "")
    with tempfile.TemporaryDirectory(dir=PROJECTS) as tmp:
        path = Path(tmp) / "record"
        write(path, encode(project))
        path.replace(project_file(name))


def transfer(host, row, archive, restoring=False):
    name = row["name"]
    mount = "volume,volume-nocopy" if row["kind"] == "volume" else "bind,bind-recursive=disabled"
    if row["kind"] == "folder":
        path = folder_path(name)
        if restoring:
            path.mkdir(mode=0o700, parents=True, exist_ok=True)
        backup.directory(path)
    else:
        require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", name))
    args = ["run", "--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
            "--security-opt=no-new-privileges:true", "--pids-limit=24", "--memory=384m", "--cpus=1",
            "--cap-add=DAC_OVERRIDE", "--label=io.zentauri.protected=true", "--entrypoint=python3",
            "--mount", "type=" + mount + ",src=" + name + ",dst=/files" + ("" if restoring else ",readonly")]
    if restoring:
        args += ["-i", "--cap-add=CHOWN", "--cap-add=FOWNER"]
    args += [host.image, "-IB", "/usr/local/lib/zentauri/recovery_data.py"]
    if restoring:
        with backup.regular_file(archive) as stream:
            docker(*args, "restore", source=stream)
    else:
        with backup.private_file(archive) as stream:
            docker(*args, "capture", output=stream)


def save_container(c, output):
    image = api("commit?pause=0&container=" + c["Id"], c["Config"])["Id"]
    if re.fullmatch("[a-f0-9]{64}", image):
        image = "sha256:" + image
    require(re.fullmatch("sha256:[a-f0-9]{64}", image))
    try:
        with backup.private_file(output) as stream:
            docker("image", "save", image, output=stream)
    finally:
        docker("image", "rm", "--no-prune", image)
    return dict(image=image, id=c["Id"], running=c["State"]["Running"], config=c["Config"],
                host=c["HostConfig"], mounts=c["Mounts"], networks=c["NetworkSettings"]["Networks"] or {})


def capture(host, keys, label):
    uid = secrets.token_hex(16)
    doc = dict(id=uid, format=1, time=int(time.time()), label=label, size=0, items=[], records={})
    with tempfile.TemporaryDirectory(dir=STORE) as temp:
        base = Path(temp)
        for i, key in enumerate(keys, 1):
            row = host.items[key]
            emit(progress=f"Saving {i} of {len(keys)} · {row['name']}")
            kind = row["kind"]
            data = host.raw[key]
            file = base / digest(key)
            if kind == "installation":
                controller_archive(file)
            elif kind == "container":
                data = save_container(data, file)
            elif kind in ("volume", "folder"):
                transfer(host, row, file)
            elif kind == "stack":
                data = project_data(data)
            elif kind == "network":
                data = network_config(data)
            entry = {"data": data}
            if file.exists():
                entry["sha256"] = checksum(file)
                doc["size"] += file.stat().st_size
                with backup.regular_file(file) as stream:
                    os.fsync(stream.fileno())
            doc["items"].append(row)
            doc["records"][key] = entry
        doc["signature"] = signature(doc)
        write(base / "manifest.json", encode(doc))
        backup.sync_dir(base)
        backup.publish(base, STORE / uid)
    return uid


def verify(doc, keys):
    for i, key in enumerate(keys, 1):
        emit(progress=f"Verifying {i} of {len(keys)} · {key}")
        entry = doc["records"][key]
        if "sha256" in entry:
            require(checksum(STORE / doc["id"] / digest(key)) == entry["sha256"])


def fingerprint(host, key):
    if key not in host.items:
        return None
    c = host.raw[key]
    if key.startswith("container:"):
        return [c["Id"], c["State"]["Status"], c["State"]["StartedAt"], c["HostConfig"],
                sorted(c["NetworkSettings"]["Networks"] or {})]
    if key.startswith("folder:"):
        d = folder_path(host.items[key]["name"]).stat()
        return [d.st_dev, d.st_ino]
    return c


def review(host, args, doc):
    action = args["action"]
    restoring = action == "restore"
    source = {r["key"]: r for r in doc["items"]} if doc else host.items
    selected = args.get("keys")
    require(isinstance(selected, list) and all(isinstance(k, str) and k in source for k in selected)
            and selected and len(selected) == len(set(selected)), "Choose available resources and refresh the plan.")
    keys = sorted(selected)
    if action in ("delete", "verify"):
        require(keys == sorted(source), "Select the whole recovery point.")
    warnings, stop, changes = set(), set(), []
    affected = set(keys)
    for key in keys:
        row = source[key]
        kind, name = row["kind"], row["name"]
        if action in ("delete", "verify"):
            changes.append(action.title() + " · " + name)
            continue
        require(key not in host.blocked, "Protected or unsupported resource · " + name)
        warnings.update(row["warnings"])
        for dep in row["deps"]:
            if dep in keys:
                continue
            if restoring and kind == "container" and dep not in host.items:
                raise Problem("Select the missing dependency first · " + dep)
            warnings.add("Outside the selection · " + dep)
            affected.add(dep)
        if kind == "container" and key in host.items:
            stop.add(name)
        if kind in ("volume", "folder"):
            stop.update(host.users.get(key, []))
        verb = "Save"
        if restoring:
            verb = "Replace" if key in host.items else "Create"
            saved = doc["records"][key]["data"]
            if kind == "installation":
                verb = "Stage offline"
                warnings.add("The running controller stays active. Activate the staged installation offline.")
            if kind == "stack":
                if not saved:
                    verb = "External group"
                else:
                    warnings.add("Restores managed revisions and automation settings. Webhook secrets stay current.")
                for member in host.items.get(key, {}).get("deps", []):
                    if member not in keys:
                        warnings.add("Current stack member stays unchanged · " + member)
            if kind == "network" and key in host.items:
                if network_config(host.raw[key]) == saved:
                    verb = "Reuse"
                else:
                    require(all("container:" + n in keys for n in host.users.get(key, [])),
                            "Select all attached containers before replacing network " + name + ".")
            if kind == "volume" and key in host.items:
                verb = "Replace files"
            if kind == "container":
                verb += " and start" if saved["running"] else " (stopped)"
        changes.append(f"{verb} · {kind} · {name}")
    if not any(k.startswith("container:") for k in keys) and all(k.startswith("stack:") for k in keys):
        require(all((doc["records"][k]["data"] if doc else host.raw[k]) for k in keys),
                "Select the member containers of the external stack.")
    for name in stop:
        require("container:" + name in host.items, "Storage is shared with a protected or unsupported container · " + name)
        affected.add("container:" + name)
    running = sorted(n for n in stop if host.containers[n]["State"]["Running"])
    plan = dict(action=action, keys=keys, changes=changes, stop=running, warnings=sorted(warnings))
    live = {k: fingerprint(host, k) for k in affected} if action in ("capture", "restore") else {}
    plan["review"] = digest([plan, live, args.get("label"), doc["id"] if doc else None])
    return plan


def recreate(name, saved):
    config = saved["config"].copy()
    config["Image"] = saved["image"]
    host = saved["host"].copy()
    # Reconnect anonymous volumes by their original Docker names.
    binds = list(host.get("Binds") or [])
    mounts = list(host.get("Mounts") or [])
    for m in saved["mounts"]:
        if m["Type"] != "volume":
            continue
        dest = m["Destination"]
        existing = next((v for v in mounts if v["Target"] == dest), None)
        if existing:
            existing["Source"] = m["Name"]
            existing.setdefault("VolumeOptions", {})["NoCopy"] = True
            continue
        if any(len(x.split(":")) > 1 and x.split(":")[1] == dest for x in binds):
            continue
        binds = [x for x in binds if x != dest]
        mounts.append(dict(Type="volume", Source=m["Name"], Target=dest, ReadOnly=not m["RW"],
                           VolumeOptions={"NoCopy": True}))
    host.update(Binds=binds, Mounts=mounts)
    endpoints = {}
    for net, options in saved["networks"].items():
        if host["NetworkMode"] == options.get("NetworkID"):
            host["NetworkMode"] = net
        if net not in ("host", "none", "bridge"):
            endpoints[net] = {k: options[k] for k in ("IPAMConfig", "Aliases", "Links", "DriverOpts", "GwPriority")
                              if options.get(k)}
    config.update(HostConfig=host, NetworkingConfig={"EndpointsConfig": endpoints})
    return api("containers/create?name=" + quote(name, safe=""), config)["Id"]


def check_locations(paths, ids):
    if not os.path.lexists(ROOT / "drive-guards.json"):
        return
    from resilience import verify as verify_storage, Problem as GuardProblem
    try:
        verify_storage({"paths": paths, "ids": ids})
    except GuardProblem as error:
        raise Problem(str(error)) from error
    except Exception as error:
        raise Problem("Storage check failed. Verify registered locations.") from error


def apply_restore(host, keys, doc, restart):
    base = STORE / doc["id"]
    def file(key):
        return base / digest(key)
    def data(key):
        return doc["records"][key]["data"]
    def group(kind):
        return [(k, k.split(":", 1)[1]) for k in keys if k.startswith(kind + ":")]
    staged = stage_controller(file(MANAGER), doc["id"]) if MANAGER in keys else None
    for key, name in group("container"):
        emit(progress="Loading saved image · " + name)
        with backup.regular_file(file(key)) as stream:
            docker("image", "load", "--quiet", source=stream)
        docker("image", "inspect", data(key)["image"], "--format={{.Id}}")
    for key, name in group("container"):
        if key in host.items:
            docker("container", "rm", host.raw[key]["Id"])
            restart.pop(name, None)
    for key, name in group("network"):
        if key in host.items:
            if network_config(host.raw[key]) == data(key):
                continue
            docker("network", "rm", host.raw[key]["Id"])
        emit(progress="Creating network · " + name)
        api("networks/create", data(key))
    for key, name in group("volume") + group("folder"):
        if key.startswith("volume:") and key not in host.items:
            api("volumes/create", dict(Name=name, Driver="local", Labels=data(key)["Labels"]))
        emit(progress="Restoring files · " + name)
        transfer(host, host.items.get(key) or next(r for r in doc["items"] if r["key"] == key),
                 file(key), restoring=True)
    ids = {}
    for key, name in group("container"):
        emit(progress="Recreating container · " + name)
        ids[data(key)["id"]] = recreate(name, data(key))
    for key, name in group("stack"):
        if data(key):
            install_project(name, data(key), ids)
    for key, name in group("container"):
        if data(key)["running"]:
            emit(progress="Starting container · " + name)
            check_locations([], [ids[data(key)["id"]]])
            docker("container", "start", ids[data(key)["id"]])
    return staged


def apply(host, args, doc, plan):
    action, keys = plan["action"], plan["keys"]
    if action == "delete":
        shutil.rmtree(STORE / doc["id"])
        return dict(id=doc["id"], message="Recovery point deleted.")
    if doc:
        verify(doc, keys)
    if action == "verify":
        return dict(id=doc["id"], message="Manifest and all file checksums verified.")
    paths = [k.split(":", 1)[1] for k in keys if k.startswith("folder:")]
    if doc:
        for k in keys:
            if k.startswith("container:"):
                paths += [m["Source"] for m in doc["records"][k]["data"]["mounts"] if m["Type"] == "bind"]
    check_locations(paths, [host.containers[name]["Id"] for name in plan["stop"]])
    restart = {}
    safety = None
    try:
        # Keep a reference to the original running state in host.raw.
        for name in plan["stop"]:
            emit(progress="Stopping · " + name)
            cid = host.containers[name]["Id"]
            docker("container", "stop", "--timeout=60", cid)
            restart[name] = cid
        if action == "capture":
            uid = capture(host, keys, args["label"])
            return dict(id=uid, message=f"Saved {len(keys)} resources.")
        current = [k for k in keys if k in host.items and k != MANAGER]
        if current:
            safety = capture(host, current, "Before rollback · " + doc["label"][:48])
        emit(progress="Restoring selected resources…")
        staged = apply_restore(host, keys, doc, restart)
        text = "Selected resources restored." if not staged else "Controller staged for offline activation. Selected Docker changes applied."
        if safety:
            text += " Previous state saved in " + safety[:10] + "."
        return dict(id=doc["id"], message=text, staged=staged)
    except Exception as error:
        if safety:
            raise Problem("Restore interrupted. Some resources may have changed. Check Docker and the safety point " + safety[:10] + ".") from error
        raise
    finally:
        failed = []
        for name, cid in restart.items():
            emit(progress="Resuming · " + name)
            try:
                check_locations([], [cid])
                docker("container", "start", cid)
            except (subprocess.CalledProcessError, Problem):
                failed.append(name)
        require(not failed, "Check these containers. They could not be restarted · " + ", ".join(failed))


def request(op, args):
    host = Host()
    if op == "recovery.list":
        points, damaged = [], []
        if STORE.exists():
            private_dir(STORE)
            for path in STORE.iterdir():
                if re.fullmatch(ID, path.name):
                    try:
                        points.append(summary(manifest(path.name)))
                    except (OSError, ValueError, Problem, KeyError, TypeError):
                        damaged.append(path.name)
        return dict(items=list(host.items.values()), points=sorted(points, key=lambda x: -x["time"]),
                    damaged=damaged, excluded=host.excluded, free=shutil.disk_usage(ROOT).free)
    require(op in ("recovery.plan", "recovery.apply"))
    action = args["action"]
    require(action in ("capture", "restore", "verify", "delete"))
    if action == "capture":
        label = args.get("label")
        require(isinstance(label, str) and label.strip() and label.isprintable() and len(label) <= 72,
                "Enter a backup name of up to 72 characters.")
        doc = None
    else:
        doc = manifest(args["id"])
    plan = review(host, args, doc)
    if op == "recovery.plan":
        return plan
    require(args["confirm"] is True and args["review"] == plan["review"],
            "This selection or the live resources changed. Review again.")
    private_dir(STORE)
    with (STORE / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return apply(host, args, doc, plan)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        emit(**request(sys.argv[1], json.load(sys.stdin)))
    except Problem as error:
        emit(error=str(error))
    except Exception:
        emit(error="Recovery operation failed. Check local Docker, permissions, available space and the affected resources.")
