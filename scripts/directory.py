"""Local diagnostics and no-follow file operations on dedicated storage."""
import base64
import hashlib
import fcntl
import heapq
import json
import os
import re
import secrets
import sqlite3
import stat
import time
from contextlib import closing, contextmanager, nullcontext
from pathlib import Path

ROOT = Path("/data")
SOURCES = ("apps", "games", "migrations", "library")
LIMIT = 384 * 1024
DIR = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
LIFE = 30 * 86400


def check(ok, error="Choose a regular file in a managed directory."):
    if not ok:
        raise ValueError(error)


def doctor(args):
    from operations import inspect, diagnose, dependencies, read
    c = inspect(args["id"])
    report = diagnose(c["Id"])
    checks = report["checks"]
    def add(title, action, level="warning"):
        checks.append(dict(level=level, title=title, action=action))
    host, state = c["HostConfig"], c["State"]
    if host.get("Privileged"):
        add("Privileged mode", "Exposes host devices and broad capabilities. Grant only the devices and permissions this service needs.", "error")
    if any("unconfined" in opt for opt in host.get("SecurityOpt") or []):
        add("Disabled security profile", "Use an appropriate seccomp or AppArmor profile to restrict host interactions.")
    if any(m.get("Type") == "bind" and m.get("Source","").startswith(("/etc/", "/proc/", "/sys/", "/root/", "/run/")) for m in c.get("Mounts", [])):
        add("Sensitive host path", "Review the bind source for host configuration, credentials or control sockets. Narrow access to the required files.")
    mode = host.get("NetworkMode")
    active = c["NetworkSettings"].get("Ports") or {}
    published = [v for rows in active.values() for v in rows or []]
    exposure = "No active Docker port"
    if mode == "host":
        exposure = "Host network"
        add("Host networking", "Review the application's listener and the host firewall.")
    elif mode == "none":
        add("Networking disabled", "Only the container loopback is available.")
    elif not state["Running"]:
        add("Stopped", "Check the last exit and logs before starting this container.")
    elif not published:
        add("No published port", "Other containers can use a shared network. Publish a port or configure a proxy for browser access.", "info")
    elif any(p["HostIp"] in ("0.0.0.0", "::", "") for p in published):
        exposure = "All host interfaces"
        add("Broad port binding", "Check trusted interfaces, firewall rules and router forwarding. Internet reachability is unknown.")
    elif all(p["HostIp"].startswith("127.") or p["HostIp"] == "::1" for p in published):
        exposure = "Host only"
        add("Loopback only", "A phone cannot reach this mapped port directly. Use a protected LAN proxy for a web application.", "info")
    else:
        exposure = "Selected interface"
    if host.get("IpcMode") == "host" or host.get("PidMode") == "host":
        add("Shared host namespace", "Use an isolated namespace where possible.")
    if host.get("CapAdd"):
        add("Additional capabilities", "Review each capability and drop unneeded privileges.")
    if any(v.get("Source","").endswith("docker.sock") for v in c["Mounts"]):
        add("Docker control socket", "Limit access to trusted management components.", "error")
    if any(m.get("Source") in ("/", "/etc", "/proc", "/sys", "/var/run") and m["RW"] for m in c["Mounts"]):
        add("Writable host system mount", "Remove or narrow this bind mount.", "error")
    if not host.get("ReadonlyRootfs"):
        add("Writable root filesystem", "Consider a read-only root with dedicated writable paths.", "info")
    if not c["Config"].get("User") or c["Config"]["User"].split(":")[0] in ("0","root"):
        add("Default or root user", "Check the actual process user. Some images drop privileges after startup.", "info")
    if host.get("RestartPolicy",{}).get("Name") == "always" and host.get("AutoRemove"):
        add("Conflicting lifecycle settings", "Review removal and restart behavior.")
    for port, bindings in (host.get("PortBindings") or {}).items():
        if bindings and state["Running"] and not active.get(port):
            add("Missing publication", "Review the saved port mapping against the current Docker binding.")
    for item in c.get("Mounts",[]):
        if item["Type"] == "bind" and item["Source"].startswith("/srv/zentauri/"):
            parts=item["Source"].split("/")[3:]
            if parts and parts[0] in SOURCES[:3] and ".." not in parts and not ROOT.joinpath(*parts).exists():
                add("Managed bind source unavailable", "Verify the host path and mount permissions before recreating.")
    links = next((row["dependencies"] for row in dependencies() if row["id"] == c["Id"]), [])
    dep = []
    for row in links[:20]:
        for cid in row["ids"][:8]:
            current=inspect(cid)["State"]
            health=(current.get("Health") or {}).get("Status", current["Status"])
            dep.append(dict(name=row["name"],status=health))
            if health not in ("running","healthy"):
                add("Dependency unavailable", "Check the linked service before restarting this application.")
        if not row["ids"]:
            add("Declared dependency missing", "Check Compose service names and the active project.")
    history, events = [], []
    db=ROOT/"timeline.sqlite3"
    if db.exists():
        with closing(sqlite3.connect(db.as_uri()+"?mode=ro",uri=True)) as conn:
            history=conn.execute("select at,cpu,ram from samples where ctx='default' and id=? and at>=? and ram is not null order by at desc limit 120",(c["Id"], int(time.time())-86400)).fetchall()[::-1]
            events=conn.execute("select at,kind from events where ctx='default' and id=? order by at desc limit 12",(c["Id"],)).fetchall()
    if len(history)>=6:
        third=len(history)//3
        first=sum(x[2] for x in history[:third])/third
        last=sum(x[2] for x in history[-third:])/third
        if last>first*1.35 and last-first>64*1024**2:
            add("Sustained memory growth", "Compare cache and traffic growth with memory. Check for a leak if growth continues.")
        if all((x[1] or 0)>90 for x in history[-5:]):
            add("Sustained CPU usage", "Review recent workload changes and allocated cores.")
        if host.get("Memory") and last > .9*host["Memory"]:
            add("Close to memory limit", "Inspect peak use and recent out-of-memory events.")
    return dict(checks=checks,dependencies=dep,history=history,events=events,exposure=exposure,
                state=state["Status"],exit=state["ExitCode"],oom=bool(state.get("OOMKilled")),restarts=c["RestartCount"],
                risk="High" if any(x["level"]=="error" for x in checks) or host.get("Privileged") else "Review" if any(x["level"]=="warning" for x in checks) else "Low")


LIBRARY = Path("/library")
CHANGED = "File changed. Reload before writing or restoring."
UNSUPPORTED = "Only UTF-8 text files up to 384 KiB can be edited. Links are blocked."
HISTORY_LIMIT = 768 * 1024
KEY = re.compile("[0-9a-f]{32}")


def valid_name(name):
    return (isinstance(name, str) and name not in ("", ".", "..")
            and "/" not in name and not any(ord(v) < 32 or ord(v) == 127 for v in name)
            and not any(0xd800 <= ord(v) <= 0xdfff for v in name)
            and len(name.encode()) <= 255)


def parts_of(path):
    check(isinstance(path, str) and 0 < len(path.encode()) <= 4096)
    parts = path.split("/")
    check(len(parts) <= 32 and parts[0] in SOURCES and all(map(valid_name, parts)))
    return parts


@contextmanager
def directory(parts):
    check(parts and parts[0] in SOURCES and all(map(valid_name, parts)))
    fd = os.open(LIBRARY if parts[0] == "library" else ROOT / parts[0], DIR)
    try:
        for name in parts[1:]:
            child = os.open(name, DIR, dir_fd=fd)
            os.close(fd)
            fd = child
        yield fd
    finally:
        os.close(fd)


def identity(st):
    # Include inode and change time so replacing a file with identical content,
    # changing permissions, or editing and reverting invalidates the old proof.
    return (st.st_dev, st.st_ino, st.st_ctime_ns, st.st_mtime_ns, st.st_size,
            st.st_mode, st.st_nlink, st.st_uid, st.st_gid)


def current(fd, name, st):
    check(identity(os.stat(name, dir_fd=fd, follow_symlinks=False)) == identity(st), CHANGED)


def read_file(fd, name, limit=LIMIT):
    check(valid_name(name))
    st = os.stat(name, dir_fd=fd, follow_symlinks=False)
    check(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_size <= limit, UNSUPPORTED)
    with os.fdopen(os.open(name, os.O_NOFOLLOW | os.O_RDONLY | os.O_NONBLOCK, dir_fd=fd), "rb") as h:
        check(identity(os.fstat(h.fileno())) == identity(st), CHANGED)
        data = h.read(limit + 1)
        check(len(data) == st.st_size and identity(os.fstat(h.fileno())) == identity(st), CHANGED)
    current(fd, name, st)
    proof = hashlib.sha256(repr(identity(st)).encode() + b"\0" + data).hexdigest()
    return st, data, proof


def attributes(fd, name, st):
    # Never silently remove file capabilities, ACLs or other special metadata.
    check(not stat.S_IMODE(st.st_mode) & 0o7000, "Special file permissions require host tools.")
    f = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    try:
        check(identity(os.fstat(f)) == identity(st), CHANGED)
        attrs = {}
        total = 0
        for key in os.listxattr(f):
            check(key.startswith("user."), "This file has special attributes. Edit it on the host.")
            data = os.getxattr(f, key)
            total += len(key.encode()) + len(data)
            check(total <= 65536, "This file has too many attributes. Edit it on the host.")
            attrs[key] = base64.b64encode(data).decode()
        return dict(uid=st.st_uid, gid=st.st_gid, mode=stat.S_IMODE(st.st_mode), attrs=attrs)
    finally:
        os.close(f)


def apply_metadata(fd, meta):
    uid, gid, mode, attrs = (meta[k] for k in ("uid", "gid", "mode", "attrs"))
    check(all(type(n) is int and 0 <= n < 2**32-1 for n in (uid, gid, mode))
          and mode <= 0o777 and isinstance(attrs, dict))
    st = os.fstat(fd)
    if (st.st_uid, st.st_gid) != (uid, gid):
        os.fchown(fd, uid, gid)
    for key, value in attrs.items():
        check(key.startswith("user.") and "\0" not in key)
        os.setxattr(fd, key, base64.b64decode(value, validate=True))
    os.fchmod(fd, mode)
    result = os.fstat(fd)
    check((result.st_uid, result.st_gid, stat.S_IMODE(result.st_mode)) == (uid, gid, mode)
          and set(os.listxattr(fd)) == set(attrs), "Could not preserve file permissions.")


def write_file(fd, name, content, st=None, meta=None, limit=LIMIT, backup=None):
    check(valid_name(name) and isinstance(content, bytes) and len(content) <= limit, UNSUPPORTED)
    temp = ".zentauri-" + secrets.token_hex(16)
    flags = os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_WRONLY
    with os.fdopen(os.open(temp, flags, 0o600, dir_fd=fd), "wb") as file:
        try:
            file.write(content)
            file.flush()
            if meta is not None:
                apply_metadata(file.fileno(), meta)
            os.fsync(file.fileno())
            prepared = os.fstat(file.fileno())
            current(fd, temp, prepared)
            if st is not None:
                with backup if backup is not None else nullcontext():
                    current(fd, temp, prepared)
                    current(fd, name, st)
                    os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
            else:
                # A concurrent create or trash restore must never clobber a name.
                os.link(temp, name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
        finally:
            try:
                if os.path.samestat(os.fstat(file.fileno()), os.stat(temp, dir_fd=fd, follow_symlinks=False)):
                    os.unlink(temp, dir_fd=fd)
            except FileNotFoundError:
                pass
    os.fsync(fd)


def names(fd, limit):
    with os.scandir(fd) as children:
        return heapq.nsmallest(limit, (entry.name for entry in children if valid_name(entry.name)))


def overview():
    from inspector import read
    active = {os.path.normpath(m["Source"]) for c in read("/containers/json?all=1")
              for m in c.get("Mounts") or [] if m.get("Type") == "bind" and m.get("Source")}
    items, roots = [], []
    remaining = 100000

    def fail(_):
        raise PermissionError()

    for root in SOURCES:
        try:
            with directory([root]) as fd:
                roots.append(root)
                for name in names(fd, 300):
                    try:
                        child = os.open(name, DIR, dir_fd=fd)
                    except OSError:
                        continue
                    size, partial = 0, False
                    try:
                        for _, _, files, inner in os.fwalk(".", dir_fd=child, onerror=fail, follow_symlinks=False):
                            remaining -= len(files) + 1
                            if remaining < 0:
                                partial = True
                                break
                            for f in files:
                                item = os.stat(f, dir_fd=inner, follow_symlinks=False)
                                if stat.S_ISREG(item.st_mode) and item.st_nlink == 1:
                                    size += item.st_size
                                elif stat.S_ISREG(item.st_mode):
                                    partial = True
                    except (OSError, RecursionError):
                        partial = True
                    finally:
                        os.close(child)
                    host = "/srv/zentauri/" + root + "/" + name
                    used = any(src == host or src.startswith(host + "/") or
                               host.startswith(src.rstrip("/") + "/") for src in active)
                    items.append(dict(path=root + "/" + name, size=size, partial=partial,
                                      unused=root != "library" and not used))
        except OSError:
            continue
    return dict(items=items, roots=roots)


def history_entry(fd, key, now):
    check(isinstance(key, str) and KEY.fullmatch(key))
    st, data, _ = read_file(fd, key, HISTORY_LIMIT)
    record = json.loads(data)
    check(isinstance(record, dict) and record.get("kind") in ("version", "trash")
          and type(record.get("at")) is int and record["at"] >= now - LIFE
          and st.st_mtime >= now - LIFE and len(parts_of(record.get("path"))) >= 3
          and isinstance(record.get("data"), str), "Invalid or expired file version.")
    return record, st


def versions(fd, now, listing):
    with os.scandir(fd) as entries:
        for entry in entries:
            if not KEY.fullmatch(entry.name):
                continue
            try:
                st = entry.stat(follow_symlinks=False)
                if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
                    continue
                if st.st_mtime < now - LIFE:
                    current(fd, entry.name, st)
                    os.unlink(entry.name, dir_fd=fd)
                elif listing:
                    row, _ = history_entry(fd, entry.name, now)
                    yield dict(key=entry.name, path=row["path"], kind=row["kind"], at=row["at"])
            except (OSError, ValueError, RecursionError):
                continue


def text_bytes(value):
    check(isinstance(value, str) and "\0" not in value, UNSUPPORTED)
    data = value.encode()
    check(len(data) <= LIMIT, UNSUPPORTED)
    return data


def validate(name, text):
    new = text_bytes(text)
    if name.lower().endswith(".json"):
        def reject(_):
            raise ValueError("Invalid JSON number.")
        json.loads(text, parse_constant=reject)
    if name.lower().endswith(".toml"):
        import tomllib
        tomllib.loads(text)
    return new


def files(args):
    check(isinstance(args, dict))
    history = ROOT / "file-history"
    history.mkdir(exist_ok=True, mode=0o700)
    fd = os.open(history, DIR)
    try:
        st = os.fstat(fd)
        check(st.st_uid == os.geteuid() and not (st.st_mode & 0o077),
              "File history must be a private controller directory.")
        # Requests run in separate helper processes. Lock the opened history
        # directory itself, never a caller-controlled filename or symlink.
        fcntl.flock(fd, fcntl.LOCK_EX)
        return locked_files(args, fd)
    finally:
        os.close(fd)


def locked_files(args, history):
    op, now = args.get("action"), int(time.time())
    records = heapq.nlargest(500, versions(history, now, op == "history"), key=lambda row: row["at"])
    if op == "overview":
        return overview()
    if op == "history":
        return dict(items=records)
    parts = parts_of(args.get("path"))
    if op == "list":
        with directory(parts) as fd:
            out = []
            for name in names(fd, 1500):
                try:
                    item = os.stat(name, dir_fd=fd, follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if stat.S_ISDIR(item.st_mode) or stat.S_ISREG(item.st_mode) and item.st_nlink == 1:
                    out.append(dict(name=name, folder=stat.S_ISDIR(item.st_mode), size=item.st_size))
            return dict(items=out)
    check(len(parts) >= 3)
    name = parts.pop()
    with directory(parts) as fd:
        if op in ("new", "mkdir"):
            if op == "mkdir":
                os.mkdir(name, 0o700, dir_fd=fd)
            else:
                write_file(fd, name, b"")
            return dict(ok=True)
        if op == "restore":
            key = args.get("key")
            record, previous = history_entry(history, key, now)
            check(record["path"] == args["path"], "This version belongs to a different file.")
            new = base64.b64decode(record["data"], validate=True)
            text_bytes(new.decode())
            if record["kind"] == "trash":
                write_file(fd, name, new, meta=record.get("meta"))
                current(history, key, previous)
                os.unlink(key, dir_fd=history)
                os.fsync(history)
                return dict(ok=True)
        st, old, proof = read_file(fd, name)
        text = old.decode()
        text_bytes(text)
        if op == "read":
            return dict(text=text, proof=proof)
        check(op in ("save", "trash", "restore") and args.get("proof") == proof, CHANGED)
        if op == "save":
            new = validate(name, args.get("text"))
        meta = attributes(fd, name, st)
        row = dict(path=args["path"], kind="trash" if op == "trash" else "version",
                   at=now, data=base64.b64encode(old).decode(), meta=meta)
        @contextmanager
        def backup():
            # Persist the original before publication. Discard only this request's
            # private record if the final revision check or publication fails.
            current(fd, name, st)
            version = secrets.token_hex(16)
            write_file(history, version, json.dumps(row).encode(), limit=HISTORY_LIMIT)
            saved = os.stat(version, dir_fd=history, follow_symlinks=False)
            try:
                yield
            except Exception:
                current(history, version, saved)
                os.unlink(version, dir_fd=history)
                os.fsync(history)
                raise

        if op == "trash":
            with backup():
                current(fd, name, st)
                os.unlink(name, dir_fd=fd)
            os.fsync(fd)
        else:
            write_file(fd, name, new, st, meta, backup=backup())
        return dict(ok=True)



def weather(args):
    """Fetch only the explicitly submitted location. No browser geolocation."""
    import math
    import urllib.request

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *a, **kw):
            return None

    lat, lon = (float(args[k]) for k in ("latitude", "longitude"))
    check(-90 <= lat <= 90 and -180 <= lon <= 180, "Check the latitude and longitude.")
    source = ("https://api.open-meteo.com/v1/forecast?"
              f"latitude={lat:.2f}&longitude={lon:.2f}&current=temperature_2m,wind_speed_10m")
    try:
        with urllib.request.build_opener(NoRedirect).open(source, timeout=5) as response:
            now = json.loads(response.read(16384))["current"]
            temp, wind = (float(now[k]) for k in ("temperature_2m", "wind_speed_10m"))
            check(math.isfinite(temp) and math.isfinite(wind))
            return dict(temperature=temp, wind=wind)
    except Exception:
        raise ValueError("Weather unavailable. Try again later.") from None

