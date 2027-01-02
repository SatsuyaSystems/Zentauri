"""Private protocol executed with python -I in a disposable, offline helper."""
import base64
import ctypes
import heapq
import json
import os
import signal
import stat
import sys
import tarfile

DIR = os.O_DIRECTORY | os.O_NOFOLLOW
READ = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
LIMIT = 1024 * 1024
PAGE = 250
MAX_BYTES = 50 * 1024**3
MAX_COUNT = 200000
GAME = sys.argv[2:3] == ["game"]


def check(ok, error):
    if not ok:
        raise ValueError(error)


def parts(path):
    names = path.split("/")
    check(len(names) <= 128 and all(n not in ("", ".", "..") and "\0" not in n for n in names),
          "Invalid volume path.")
    return names


def check_bind(source, app=False):
    # Docker resolves host symlinks when creating a bind. Check the actual
    # filesystem root before touching any data, including for a stopped game.
    # A separate disk may omit the mount prefix (e.g. /mnt/ssd/world -> /world).
    with open("/proc/self/mountinfo", encoding="utf-8", errors="surrogateescape") as mounts:
        points = [(row[4], row[3].replace("\\040", " ")) for row in map(str.split, mounts)
                  if row[4] in ("/volume", "/game-parent")]
    roots = [value for path, value in points if path == "/volume"]
    check(len(roots) == 1 and roots[0] != "/" and
          (source.endswith(roots[0]) or roots[0].endswith(source)),
          "The host folder must be a dedicated directory without symlinks.")
    if app:
        # A separate filesystem omits its mount prefix. Verify the actual
        # parent and leaf as well as the descriptor identity in purge_folder.
        root = roots[0]
        check(root.count("/") >= 2 and
              len(points) == 2 and root.rsplit("/", 1)[0] == dict(points).get("/game-parent") and
              root.rsplit("/", 1)[1] == source.rsplit("/", 1)[1],
              "Cannot verify the app directory.")
    parts = roots[0].split("/")[1:]
    check(parts[0] not in ("bin", "boot", "dev", "etc", "lib", "lib64", "proc", "root",
                           "run", "sbin", "sys", "usr") and
          parts[:2] not in (["srv", "zentauri-private"], ["srv", "zentauri-backups"]) and
          (parts[:2] != ["var", "lib"] or
           (len(parts) > 2 and parts[2] not in ("docker", "containerd", "kubelet", "zentauri"))) and
          (parts[:2] != ["srv", "zentauri"] or
           (not app and len(parts) == 4 and parts[2] == "games") or
           (app and len(parts) == 5 and parts[2] == "apps" and parts[4] in ("data", "config", "cache", "media", "database", "queue", "models"))),
          "Protected host directory.")


def directory(names, root=None):
    if root is not None:
        fd = os.dup(root)
    elif sys.argv[2:3] == ["host"]:
        fd = os.open(os.environ.get("ZENTAURI_READ_ROOT", "/volume"), DIR)
    else:
        fd = os.open("/volume", DIR)
    for name in names:
        child = os.open(name, DIR, dir_fd=fd)
        os.close(fd)
        fd = child
    return fd


def inherit(fd, parent):
    if GAME:
        owner = os.fstat(parent)
        os.fchown(fd, owner.st_uid, owner.st_gid)


def make_folder(fd, name, mode):
    os.mkdir(name, mode, dir_fd=fd)
    if GAME:
        with folder_source(fd, name) as folder:
            inherit(folder.fileno(), fd)


def revision(s):
    return f"{s.st_dev}.{s.st_ino}.{s.st_ctime_ns}.{s.st_size}"


def entry(fd, name):
    s = os.stat(name, dir_fd=fd, follow_symlinks=False)
    kind = ("folder" if stat.S_ISDIR(s.st_mode) else "file" if stat.S_ISREG(s.st_mode)
            else "link" if stat.S_ISLNK(s.st_mode) else "special")
    if GAME and kind == "file" and s.st_nlink != 1:
        kind = "special"
    return dict(name=name, kind=kind, size=s.st_size, modified=int(s.st_mtime),
                mode=stat.filemode(s.st_mode), owner=f"{s.st_uid}:{s.st_gid}", revision=revision(s))


def publish(fd, name, dst, target):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(fd, os.fsencode(name), dst, os.fsencode(target), 1):
        raise OSError(ctypes.get_errno(), "Cannot publish this entry.")


def write_part(fd, name, req):
    total, offset = req["size"], req["offset"]
    raw = base64.b64decode(req["data"], validate=True)
    check(0 < len(raw) <= LIMIT and 0 <= offset < total <= 8 * 1024**3 and
          offset + len(raw) <= total, "Invalid upload chunk.")
    temp = req.get("partial", "") if offset else ".zt-part-" + os.urandom(16).hex()
    check(len(temp) == 41 and temp.startswith(".zt-part-") and all(c in "0123456789abcdef" for c in temp[9:]),
          "Invalid upload reference.")
    flags = os.O_NOFOLLOW | os.O_WRONLY | os.O_NONBLOCK | os.O_APPEND
    if not offset:
        flags |= os.O_CREAT | os.O_EXCL
    with os.fdopen(os.open(temp, flags, 0o600, dir_fd=fd), "ab") as out:
        s = os.fstat(out.fileno())
        check(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_size == offset and
              (offset == 0 or revision(s) == req["revision"]), "Upload changed. Start again.")
        out.write(raw)
        out.flush()
        if offset + len(raw) == total:
            inherit(out.fileno(), fd)
        os.fsync(out.fileno())
        rev = revision(os.fstat(out.fileno()))
    check(entry(fd, temp)["revision"] == rev, "Upload changed.")
    if offset + len(raw) == total:
        publish(fd, temp, fd, name)
        return {}
    return dict(partial=temp, revision=rev)


def unpack_zip(src, fd, target):
    import zipfile
    import shutil
    import contextlib
    try:
        with zipfile.ZipFile(src) as z:
            infos = z.infolist()
            check(0 < len(infos) <= 2000 and sum(i.file_size for i in infos) <= 256 * LIMIT,
                  "Select an archive of up to 2,000 entries and 256 MiB unpacked.")
            for i in infos:
                parts(i.filename.rstrip("/"))
                check("\\" not in i.filename and not i.flag_bits & 1 and
                      stat.S_IFMT(i.external_attr >> 16) in (0, stat.S_IFREG, stat.S_IFDIR),
                      "Archive contains unsupported paths, encryption or special entries.")
            make_folder(fd, target, 0o700)
            for i in infos:
                with contextlib.ExitStack() as stack:
                    folder = os.open(target, DIR, dir_fd=fd)
                    stack.callback(os.close, folder)
                    *parents, tail = parts(i.filename.rstrip("/"))
                    for part in parents + ([tail] if i.is_dir() else []):
                        try:
                            make_folder(folder, part, 0o700)
                        except FileExistsError:
                            pass
                        folder = os.open(part, DIR, dir_fd=folder)
                        stack.callback(os.close, folder)
                    if not i.is_dir():
                        with z.open(i) as inp, os.fdopen(os.open(tail, os.O_CREAT | os.O_WRONLY |
                                os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=folder), "wb") as out:
                            shutil.copyfileobj(inp, out, 65536)
                            inherit(out.fileno(), folder)
    except (zipfile.BadZipFile, RuntimeError, NotImplementedError):
        raise ValueError("Invalid ZIP. Check for an incomplete destination.")


def modify(op, req, fd, name, info):
    import shutil
    if op in ("copy", "move", "extract"):
        *parents, target = parts(req["target"])
        dst = directory(parents)
        if op == "move":
            publish(fd, name, dst, target)
            return {}
    check(info["kind"] == "file" or op == "metadata", "Choose a regular file.")
    with os.fdopen(os.open(name, READ, dir_fd=fd), "rb") if info["kind"] == "file" else folder_source(fd, name) as src:
        s = os.fstat(src.fileno())
        check(revision(s) == info["revision"] and (stat.S_ISDIR(s.st_mode) or
              (stat.S_ISREG(s.st_mode) and s.st_nlink == 1)), "File changed or has additional hard links.")
        if op == "metadata":
            check(req["confirm"] == name, "Confirm the current file name.")
            uid, gid = (int(n) for n in req["owner"].split(":"))
            mode = int(req["mode"], 8)
            check(0 <= uid < 2**32-1 and 0 <= gid < 2**32-1 and 0 <= mode <= 0o777, "Invalid permissions.")
            os.fchown(src.fileno(), uid, gid)
            os.fchmod(src.fileno(), mode)
        elif op == "save":
            raw = base64.b64decode(req["data"], validate=True)
            check(s.st_size <= LIMIT and len(raw) <= LIMIT and req["confirm"] == name, "Confirm a text file up to 1 MiB.")
            raw.decode("utf8")
            temp = ".zt-edit-" + os.urandom(16).hex()
            with os.fdopen(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd), "wb") as out:
                out.write(raw)
                out.flush()
                os.fchown(out.fileno(), s.st_uid, s.st_gid)
                os.fchmod(out.fileno(), s.st_mode & 0o777)
                os.fsync(out.fileno())
                check(entry(fd, name)["revision"] == info["revision"], "The entry has changed.")
                os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
                if GAME:
                    return dict(revision=revision(os.fstat(out.fileno())))
        elif op == "copy":
            check(s.st_size <= 256 * LIMIT, "Copy supports files up to 256 MiB.")
            with os.fdopen(os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=dst), "wb") as out:
                remaining = s.st_size
                while remaining:
                    data = src.read(min(remaining, 65536))
                    check(data, "Source changed. Inspect the partial copy.")
                    out.write(data)
                    remaining -= len(data)
                check(revision(os.fstat(src.fileno())) == info["revision"], "Source changed. Inspect the copy.")
                inherit(out.fileno(), dst)
        else:
            check(s.st_size <= 64 * LIMIT, "Select a ZIP up to 64 MiB.")
            unpack_zip(src, dst, target)
    return {}


class folder_source:
    def __init__(self, fd, name):
        self.fd = os.open(name, DIR, dir_fd=fd)

    def fileno(self):
        return self.fd

    def __enter__(self):
        return self

    def __exit__(self, *_):
        os.close(self.fd)



def files(op):
    req = json.load(sys.stdin)
    path = req["path"]
    if GAME and op in ("WorldExport", "WorldImport"):
        return transfer_world(op, req)
    if GAME and op == "WorldList":
        return game_world_list()
    if GAME and op == "GameIcon":
        return set_icon(req)
    if GAME and op == "GameOwner":
        fd = directory([])
        st = os.fstat(fd)
        check((st.st_dev, st.st_ino) == (req["dev"], req["ino"]) and not os.listdir(fd), "The game directory changed.")
        os.fchown(fd, 1000, 1000)
        return {}
    if GAME and op == "Players":
        if req.get("report") == "map":
            return region_map(req)
        if req.get("report") == "mods":
            return mod_inventory()
        return player_stats(req)
    if op == "list":
        fd = directory(parts(path) if path else [])
        cursor = req.get("cursor", "")
        query = req.get("filter", "")
        check(isinstance(query, str) and len(query) <= 255, "Use a shorter file name filter.")
        query = query.casefold()
        with os.scandir(fd) as children:
            page = heapq.nsmallest(PAGE + 1, (e.name for e in children if e.name > cursor and
                                               query in e.name.casefold() and
                                               os.fsencode(e.name).decode("utf8", "ignore") == e.name))
        result = []
        for name in page[:PAGE]:
            try:
                result.append(entry(fd, name))
            except FileNotFoundError:
                pass
        return dict(entries=result, next=page[PAGE-1] if len(page) > PAGE else "")
    *parents, name = parts(path)
    fd = directory(parents)
    if op == "writePart":
        return write_part(fd, name, req)
    if op == "mkdir":
        make_folder(fd, name, 0o755)
    elif op == "upload":
        raw = base64.b64decode(req["data"], validate=True)
        check(len(raw) <= LIMIT, "Files must be 1 MiB or smaller.")
        out = os.open(name, os.O_CREAT | os.O_WRONLY | os.O_EXCL | os.O_NOFOLLOW, 0o644, dir_fd=fd)
        with os.fdopen(out, "wb") as stream:
            stream.write(raw)
            stream.flush()
            inherit(stream.fileno(), fd)
            os.fsync(stream.fileno())
    else:
        info = entry(fd, name)
        check(info["revision"] == req["revision"], "The entry has changed. Refresh this directory.")
        check(info["kind"] in ("file", "folder"), "Links and special entries cannot be opened or changed.")
        if op in ("save", "metadata", "copy", "move", "extract"):
            return modify(op, req, fd, name, info)
        if op == "chunk":
            offset = req["offset"]
            check(info["kind"] == "file" and 0 <= offset <= info["size"], "Invalid download offset.")
            with os.fdopen(os.open(name, READ, dir_fd=fd), "rb") as stream:
                s = os.fstat(stream.fileno())
                check(revision(s) == info["revision"] and (not GAME or s.st_nlink == 1),
                      "File changed or has additional hard links.")
                stream.seek(offset)
                raw = stream.read(LIMIT)
                check(revision(os.fstat(stream.fileno())) == info["revision"], "File changed.")
                return dict(data=base64.b64encode(raw).decode("ascii"))
        if op == "read":
            check(info["kind"] == "file" and info["size"] <= LIMIT, "Download a file of at most 1 MiB.")
            with os.fdopen(os.open(name, READ, dir_fd=fd), "rb") as stream:
                s = os.fstat(stream.fileno())
                check(stat.S_ISREG(s.st_mode) and revision(s) == info["revision"]
                      and (not GAME or s.st_nlink == 1), "File changed or has additional hard links.")
                raw = stream.read(LIMIT + 1)
                check(len(raw) == info["size"] and revision(os.fstat(stream.fileno())) == info["revision"],
                      "File changed.")
                return dict(data=base64.b64encode(raw).decode("ascii"))
        elif op == "rename":
            target, = parts(req["target"])
            # RENAME_NOREPLACE prevents a concurrent writer losing its file.
            libc = ctypes.CDLL(None, use_errno=True)
            if libc.renameat2(fd, os.fsencode(name), fd, os.fsencode(target), 1):
                raise OSError(ctypes.get_errno(), "Cannot rename this entry.")
        elif op == "remove":
            check(req["confirm"] == name, "Confirm the current file or folder name.")
            (os.rmdir if info["kind"] == "folder" else os.unlink)(name, dir_fd=fd)
        else:
            raise ValueError("Unsupported file operation.")
    return {}


def link_target(path, target):
    depth = len(parts(path)) - 1
    check(target and not target.startswith("/"), "Absolute link.")
    for name in target.split("/"):
        if name == "..":
            depth -= 1
        elif name not in ("", "."):
            depth += 1
        check(depth >= 0, "Outside link.")


def check_links(links):
    # Resolve relative links against the archive itself. Two apparently safe
    # relative targets can point outside when chained through a third path.
    for path in links:
        pending = list(reversed(parts(path)))
        resolved = []
        hops = 0
        while pending:
            part = pending.pop()
            if part == "..":
                check(resolved, "Outside link.")
                resolved.pop()
            elif part not in ("", "."):
                resolved.append(part)
                target = links.get("/".join(resolved))
                if target is not None:
                    hops += 1
                    check(hops <= 40, "Circular or excessive links.")
                    resolved.pop()
                    pending.extend(reversed(target.split("/")))


def backup():
    total = count = 0
    links = {}

    def add(fd, prefix):
        nonlocal total, count
        before = os.fstat(fd)
        with os.scandir(fd) as entries:
            for e in entries:
                count += 1
                path = prefix + e.name
                parts(path)
                check(not GAME or prefix or not e.name.startswith(".zt-restore-"),
                      "Inspect the previous restore before creating a new backup.")
                check(count <= MAX_COUNT, "Too many entries.")
                s = e.stat(follow_symlinks=False)
                info = tarfile.TarInfo(path)
                info.mode = s.st_mode & 0o777
                info.mtime = int(s.st_mtime)
                info.uid, info.gid = s.st_uid, s.st_gid
                if stat.S_ISDIR(s.st_mode):
                    info.type = tarfile.DIRTYPE
                    out.addfile(info)
                    child = os.open(e.name, DIR, dir_fd=fd)
                    try:
                        add(child, path + "/")
                    finally:
                        os.close(child)
                elif stat.S_ISLNK(s.st_mode):
                    info.type = tarfile.SYMTYPE
                    info.linkname = os.readlink(e.name, dir_fd=fd)
                    link_target(path, info.linkname)
                    if GAME:
                        links[path] = info.linkname
                    out.addfile(info)
                else:
                    check(stat.S_ISREG(s.st_mode), "Special file.")
                    check(not GAME or s.st_nlink == 1, "File has additional hard links.")
                    info.size = s.st_size
                    total += info.size
                    check(total <= MAX_BYTES, "Archive limit exceeded.")
                    with os.fdopen(os.open(e.name, READ, dir_fd=fd), "rb") as src:
                        check(revision(os.fstat(src.fileno())) == revision(s), "Entry changed.")
                        out.addfile(info, src)
                        check(revision(os.fstat(src.fileno())) == revision(s), "File changed.")
        check(not GAME or revision(before) == revision(os.fstat(fd)), "Folder changed.")
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as out:
        root = directory([])
        s = os.fstat(root)
        top = tarfile.TarInfo(".")
        top.type = tarfile.DIRTYPE
        top.mode, top.uid, top.gid, top.mtime = s.st_mode & 0o777, s.st_uid, s.st_gid, int(s.st_mtime)
        out.addfile(top)
        add(root, "")
        check_links(links)


def restore(root, source):
    check(not os.listdir(root), "Target must be empty.")
    total = count = 0
    directories = []
    links = {}

    def attributes(fd, info):
        os.fchown(fd, info.uid, info.gid)
        os.fchmod(fd, info.mode & 0o777)
        os.utime(fd, (info.mtime, info.mtime))

    # Do not extractall. Every parent must be an actual directory on the mount.
    with tarfile.open(fileobj=source, mode="r|gz", stream=True) as src:
        for info in src:
            count += 1
            total += info.size
            check(count <= MAX_COUNT + 1 and total <= MAX_BYTES, "Archive limit exceeded.")
            if count == 1:
                check(info.name == "." and info.isdir(), "Expected the volume root.")
                directories.append(([], info))
                continue
            *parents, name = parts(info.name)
            fd = directory(parents, root)
            try:
                if info.isdir():
                    os.mkdir(name, 0o700, dir_fd=fd)
                    directories.append((parents + [name], info))
                elif info.issym():
                    link_target(info.name, info.linkname)
                    if GAME:
                        links[info.name] = info.linkname
                    os.symlink(info.linkname, name, dir_fd=fd)
                    os.chown(name, info.uid, info.gid, dir_fd=fd, follow_symlinks=False)
                else:
                    check(info.isfile() and not info.issparse(), "Special file.")
                    dst = os.open(name, os.O_CREAT | os.O_WRONLY | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
                    with os.fdopen(dst, "wb") as out, src.extractfile(info) as inp:
                        while chunk := inp.read(65536):
                            out.write(chunk)
                        out.flush()
                        check(out.tell() == info.size, "Truncated file.")
                        attributes(dst, info)
                        if GAME:
                            os.fsync(dst)
            finally:
                os.close(fd)
    check(count, "Empty archive.")
    check_links(links)
    for path, info in reversed(directories):
        fd = directory(path, root)
        attributes(fd, info)
        if GAME:
            os.fsync(fd)
        os.close(fd)


def apply_root(fd, attributes):
    os.fchown(fd, attributes.st_uid, attributes.st_gid)
    os.fchmod(fd, attributes.st_mode & 0o777)
    os.utime(fd, ns=(attributes.st_atime_ns, attributes.st_mtime_ns))
    os.fsync(fd)


class RestoreStream:
    """Keep the one-byte commit decision separate from the archive bytes."""
    def __init__(self, size):
        import hashlib
        self.left = size
        self.digest = hashlib.sha256()

    def read(self, size):
        count = min(self.left, size)
        data = sys.stdin.buffer.read(count)
        check(len(data) == count, "Incomplete archive.")
        self.left -= len(data)
        self.digest.update(data)
        return data

    def authorize(self, checksum):
        while self.left:
            self.read(65536)
        check(self.digest.hexdigest() == checksum, "Archive changed during restore.")
        print("ready", flush=True)
        check(sys.stdin.buffer.read(1) == b"1", "Restore cancelled.")


def replace_world(size, checksum):
    """Unpack first, then switch the mount contents with no-replace renames.

    Docker mount roots cannot themselves be renamed. Keep every original entry
    on this filesystem until the switch succeeds. A separate safety snapshot
    is also retained by the controller, including on an interrupted restore.
    """
    import shutil

    def interrupted(*_):
        raise TimeoutError("Restore interrupted.")

    signal.signal(signal.SIGALRM, interrupted)
    root = directory([])
    previous = os.fstat(root)
    prefix = ".zt-restore-"
    original = os.listdir(root)
    check(not any(n.startswith(prefix) for n in original), "Inspect a previous restore first.")
    work = prefix + os.urandom(16).hex()
    os.mkdir(work, 0o700, dir_fd=root)
    safe_cleanup = True
    try:
        parent = directory([work], root)
        os.mkdir("incoming", 0o700, dir_fd=parent)
        os.mkdir("original", 0o700, dir_fd=parent)
        incoming = directory(["incoming"], parent)
        old = directory(["original"], parent)
        source = RestoreStream(size)
        restore(incoming, source)
        if selection is not None:
            return replace_game_file(incoming, root, selection, source, checksum)
        replacement = os.listdir(incoming)
        check(not any(n.startswith(prefix) for n in replacement), "Invalid restore data.")
        source.authorize(checksum)
        check(set(os.listdir(root)) == set(original) | {work}, "Game folder changed.")
        new_attributes = os.fstat(incoming)
        # Never let a timer interrupt a move before it can be recorded.
        signal.alarm(0)
        saved, installed = [], []
        safe_cleanup = False
        try:
            for name in original:
                publish(root, name, old, name)
                saved.append(name)
            for name in replacement:
                publish(incoming, name, root, name)
                installed.append(name)
            apply_root(root, new_attributes)
        except BaseException:
            for name in reversed(installed):
                publish(root, name, incoming, name)
            for name in reversed(saved):
                publish(old, name, root, name)
            safe_cleanup = True
            raise
        previous = new_attributes
        safe_cleanup = True
    finally:
        signal.alarm(0)
        if safe_cleanup:
            shutil.rmtree(work, dir_fd=root)
            apply_root(root, previous)


def purge_folder(source, apply):
    # Both mounts are non-recursive. Never walk through the parent mount,
    # even if a game has created links pointing at another world.
    import shutil
    check(GAME and shutil.rmtree.avoids_symlink_attacks, "Unsafe removal environment.")
    name = parts(source[1:])[-1]
    root = directory([])
    parent = os.open("/game-parent", DIR)
    current = os.fstat(root)

    def verify():
        entry = os.stat(name, dir_fd=parent, follow_symlinks=False)
        check(stat.S_ISDIR(entry.st_mode) and os.path.samestat(current, entry),
              "The host folder changed or is a mount point.")

    verify()
    identity = revision(current)
    if not apply:
        print(identity)
        return
    check(sys.stdin.read() == identity, "Game data changed.")
    for item in os.listdir(root):
        if stat.S_ISDIR(os.stat(item, dir_fd=root, follow_symlinks=False).st_mode):
            shutil.rmtree(item, dir_fd=root)
        else:
            os.unlink(item, dir_fd=root)
    verify()
    os.rmdir(name, dir_fd=parent)


op = sys.argv[1]
signal.alarm(570 if op in ("backup", "restore", "purgeGame", "purgeApp", "WorldExport", "WorldImport") else 45)
if GAME and op == "restore":
    selection = json.loads(sys.argv.pop()[7:]) if sys.argv[-1].startswith("region:") else None
    checksum = sys.argv.pop()
    size = int(sys.argv.pop())
if GAME and len(sys.argv) > 3:
    check_bind(sys.argv[3], op in ("inspectApp", "purgeApp"))
if op in ("inspectGame", "purgeGame", "inspectApp", "purgeApp"):
    purge_folder(sys.argv[3], op in ("purgeGame", "purgeApp"))
elif op == "backup":
    backup()
elif op == "restore":
    if GAME:
        replace_world(size, checksum)
    else:
        restore(directory([]), sys.stdin.buffer)
else:
    try:
        answer = files(op)
    except FileExistsError:
        answer = {"error": "An entry with that name already exists."}
    except FileNotFoundError:
        answer = {"error": "File or directory no longer exists."}
    except ValueError as exc:
        answer = {"error": str(exc)[:160]}
    except (OSError, KeyError, TypeError):
        answer = {"error": "Operation failed. Check the path, permissions and available space. Only empty directories can be removed."}
    print(json.dumps(answer))
