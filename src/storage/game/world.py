"""Minecraft transfer extension, bundled with the offline storage helper."""


def world_name(value):
    check(isinstance(value, str) and 1 <= len(value) <= 48 and value[0].isalnum()
          and value.strip() == value and all(c.isascii() and (c.isalnum() or c in " _.-") for c in value),
          "Choose a world folder of 1–48 letters, digits, spaces, dots, underscores or hyphens.")
    return value


def zip_world(folder, output, bedrock):
    import zipfile
    import shutil
    check(entry(folder, "level.dat")["kind"] == "file", "The world needs a regular level.dat file.")
    tally = [0, 0]
    has_db = False

    def walk(fd, path, z):
        nonlocal has_db
        with os.scandir(fd) as children:
            for child in children:
                name = child.name
                key = path + name
                check("\\" not in name and len(parts(key)) <= 64, "Unsupported path in world.")
                info = entry(fd, name)
                tally[0] += 1
                check(tally[0] <= 50000, "World exceeds 50,000 entries.")
                if info["kind"] == "folder":
                    z.mkdir(key + "/")
                    with folder_source(fd, name) as sub:
                        walk(sub.fileno(), key + "/", z)
                else:
                    check(info["kind"] == "file", "World contains a special file or link.")
                    tally[1] += info["size"]
                    has_db |= key.startswith("db/")
                    check(tally[1] <= 8 * 1024**3, "World exceeds 8 GiB.")
                    with os.fdopen(os.open(name, READ, dir_fd=fd), "rb") as src:
                        s = os.fstat(src.fileno())
                        check(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and
                              revision(s) == info["revision"], "World changed during export.")
                        with z.open(key, "w", force_zip64=s.st_size >= 2**31) as dst:
                            shutil.copyfileobj(src, dst, 65536)
                        check(revision(os.fstat(src.fileno())) == info["revision"], "World changed during export.")

    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        walk(folder, "", z)
        check(has_db == bedrock, "The selected world appears to use a different Minecraft edition.")


def unzip_world(src, parent, stage, bedrock):
    import zipfile
    import shutil
    import contextlib
    try:
        with zipfile.ZipFile(src) as z:
            infos = z.infolist()
            check(0 < len(infos) <= 50000 and sum(i.file_size for i in infos) <= 8 * 1024**3,
                  "Select a ZIP with up to 50,000 entries and 8 GiB of world data.")
            names = [i.filename for i in infos if not i.is_dir()]
            levels = [n for n in names if n == "level.dat" or n.count("/") == 1 and n.endswith("/level.dat")]
            check(len(levels) == 1, "The ZIP must contain one world with level.dat at the root or in a single folder.")
            prefix = levels[0][:-len("level.dat")]
            check(any(n.startswith(prefix + "db/") for n in names) == bedrock,
                  "The archive appears to use a different Minecraft edition.")
            for i in infos:
                check(i.filename.startswith(prefix) and "\\" not in i.filename and not i.flag_bits & 1 and
                      len(parts(i.filename.rstrip("/"))) <= 64 and
                      stat.S_IFMT(i.external_attr >> 16) in (0, stat.S_IFREG, stat.S_IFDIR),
                      "Unsupported path, encryption or special entry in the world ZIP.")
            for i in infos:
                if i.filename == prefix:
                    continue
                with contextlib.ExitStack() as stack:
                    folder = os.open(stage, DIR, dir_fd=parent)
                    stack.callback(os.close, folder)
                    *parents, tail = parts(i.filename[len(prefix):].rstrip("/"))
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
        raise ValueError("Invalid or damaged ZIP file.")


def transfer_world(op, req):
    import shutil
    root = directory([])
    bedrock = req["edition"] == "bedrock"
    parent = directory(["worlds"], root) if bedrock else root
    name = world_name(req["world"])
    path, = parts(req["path"])
    check(path.lower().endswith((".zip", ".mcworld")), "Choose a ZIP or .mcworld file.")
    stage = ".zt-transfer-" + os.urandom(16).hex()
    if op == "WorldExport":
        with folder_source(parent, name) as folder:
            check(revision(os.fstat(folder.fileno())) == req["revision"], "The world folder changed.")
            tmp = os.open(stage, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=root)
            try:
                with os.fdopen(tmp, "wb") as out:
                    zip_world(folder.fileno(), out, bedrock)
                    out.flush()
                    os.fsync(out.fileno())
                    inherit(out.fileno(), root)
                publish(root, stage, root, path)
            except Exception:
                os.unlink(stage, dir_fd=root)
                raise
            return entry(root, path)
    with os.fdopen(os.open(path, READ, dir_fd=root), "rb") as src:
        s = os.fstat(src.fileno())
        check(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and revision(s) == req["revision"]
              and s.st_size <= 8 * 1024**3, "The ZIP changed or exceeds 8 GiB.")
        make_folder(parent, stage, 0o700)
        try:
            unzip_world(src, parent, stage, bedrock)
            check(revision(os.fstat(src.fileno())) == req["revision"], "The ZIP changed.")
            publish(parent, stage, parent, name)
        except Exception:
            shutil.rmtree(stage, dir_fd=parent)
            raise
        return entry(parent, name)


def player_stats(req):
    """Read the game's own persisted counters. Never return unfiltered JSON."""
    import re
    root = directory([])
    world = world_name(req["world"])
    stats = directory([world, "stats"], root)

    def read_at(fd, name):
        with os.fdopen(os.open(name, READ, dir_fd=fd), "rb") as stream:
            s = os.fstat(stream.fileno())
            check(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_size <= 2 * LIMIT,
                  "Choose a regular stats file up to 2 MiB.")
            return json.loads(stream.read(2 * LIMIT))

    names = {}
    try:
        for record in read_at(root, "usercache.json"):
            if re.fullmatch(r"[a-zA-Z0-9_]{1,16}", record["name"]):
                names[record["uuid"].lower()] = record["name"]
    except (ValueError, KeyError, TypeError, OSError, AttributeError):
        pass
    players, skipped = [], 0
    with os.scandir(stats) as children:
        items = heapq.nsmallest(501, (e.name for e in children if re.fullmatch(r"[0-9a-fA-F-]{36}\.json", e.name)))
    for filename in items[:500]:
        try:
            counters = read_at(stats, filename)["stats"]["minecraft:custom"]
            uid = filename[:-5].lower()

            def value(key):
                return max(0, min(2**53-1, int(counters.get("minecraft:" + key, 0))))

            players.append(dict(uuid=uid, name=names.get(uid, uid),
                                ticks=value("play_time") or value("play_one_minute"),
                                deaths=value("deaths"), kills=value("mob_kills"), jumps=value("jump"),
                                sessions=value("leave_game")))
        except (ValueError, KeyError, TypeError, OSError, AttributeError, OverflowError):
            skipped += 1
    return dict(players=sorted(players, key=lambda row: -row["ticks"]), skipped=skipped, limited=len(items) > 500)

def game_world_list():
    """Only direct, non-link folders with a regular level.dat qualify."""
    root = directory([])
    found = []
    with os.scandir(root) as children:
        for i, child in enumerate(children):
            check(i < 5000, "Too many entries. Organize the server folder first.")
            if not child.is_dir(follow_symlinks=False):
                continue
            try:
                world_name(child.name)
                folder = os.open(child.name, DIR, dir_fd=root)
                try:
                    if stat.S_ISREG(os.stat("level.dat", dir_fd=folder, follow_symlinks=False).st_mode):
                        found.append(entry(root, child.name))
                finally:
                    os.close(folder)
            except (OSError, ValueError):
                continue
    return dict(worlds=sorted(found, key=lambda x: x["name"]))


def region_map(req):
    """Used chunks and last save stamps from the Anvil location table."""
    import re
    folder = directory([world_name(req.get("world") or "world"), "region"])
    try:
        regions = []
        with os.scandir(folder) as entries:
            for i, item in enumerate(entries):
                check(i < 100000, "Too many entries in the region folder.")
                if re.fullmatch(r"r\.-?[0-9]{1,6}\.-?[0-9]{1,6}\.mca", item.name) and item.is_file(follow_symlinks=False):
                    regions.append(item.name)
        regions.sort(key=lambda name: sum(abs(int(i)) for i in name.split('.')[1:3]))
        region = req.get("region") or (regions[0] if regions else None)
        check(region in regions, "Choose an existing Java region.")
        fd = os.open(region, READ, dir_fd=folder)
        try:
            st = os.fstat(fd)
            check(stat.S_ISREG(st.st_mode) and st.st_nlink == 1, "Unsupported region file.")
            header = os.read(fd, 8192)
            check(len(header) == 8192, "Incomplete region header.")
            import zlib
            tiles, surface = [], {}
            for slot in range(1024):
                offset = slot * 4
                loc = int.from_bytes(header[offset:offset+4], "big")
                sector, count = loc >> 8, loc & 255
                stamp = int.from_bytes(header[4096+offset:4100+offset], "big")
                if sector >= 2 and count and (sector+count)*4096 <= st.st_size:
                    tiles.append([slot, stamp, count])
                    try:
                        point = terrain_sample(fd, sector, count)
                        if point:
                            surface[slot] = point
                    except (ValueError, KeyError, TypeError, IndexError, AttributeError, zlib.error):
                        pass
            return dict(region=region, regions=regions[:4096], total=len(regions), tiles=tiles, surface=surface)
        finally:
            os.close(fd)
    finally:
        os.close(folder)


def mod_info(handle):
    import zipfile
    import tomllib
    import re
    def clean(s):
        return s[:120] if isinstance(s,str) and re.fullmatch(r"[\w.+~^*<>=,\[\] |()\-:$}{]+",s) else ""
    with zipfile.ZipFile(handle) as jar:
        def read(name):
            info = jar.getinfo(name)
            check(info.file_size <= 262144 and info.compress_size <= 262144, "Oversized mod metadata.")
            return jar.read(info).decode()
        names = jar.namelist()
        if 'fabric.mod.json' in names:
            m = json.loads(read('fabric.mod.json'))
            deps = [{"id":clean(k),"range":clean(" | ".join(v) if isinstance(v,list) else v)}
                    for k,v in m.get('depends',{}).items()][:64]
            return dict(id=clean(m["id"]),version=clean(m["version"]),dependencies=deps,loader="Fabric",
                        serverOnly=m.get("environment")=="server")
        for filename, loader in (("META-INF/neoforge.mods.toml","NeoForge"),("META-INF/mods.toml","Forge")):
            if filename not in names:
                continue
            meta = tomllib.loads(read(filename))
            m = meta["mods"][0]
            deps = [{"id":clean(d["modId"]),"range":clean(d.get("versionRange",""))}
                    for d in meta.get("dependencies",{}).get(m["modId"],[])
                    if d.get("mandatory",True) and d.get("type","required")=="required" and d.get("side")!="SERVER"][:64]
            return dict(id=clean(m["modId"]),version=clean(m.get("version","")),dependencies=deps,loader=loader,
                        serverOnly=meta.get("clientSideOnly") is False and meta.get("serverSideOnly") is True)
    return {}


def mod_inventory():
    import hashlib
    folder = directory(["mods"])
    try:
        items = []
        total = 0
        with os.scandir(folder) as entries:
            for i, child in enumerate(entries):
                check(i < 4096, "Too many entries in the mods directory.")
                if not child.name.endswith(".jar") or not child.is_file(follow_symlinks=False):
                    continue
                fd = os.open(child.name,READ,dir_fd=folder)
                with os.fdopen(fd,"rb") as f:
                    st = os.fstat(fd)
                    total += st.st_size
                    check(stat.S_ISREG(st.st_mode) and st.st_nlink==1 and st.st_size<=128*1024**2
                          and total<=2*1024**3 and len(items)<512, "Check mod files, hard links and inventory size.")
                    digest = hashlib.file_digest(f, "sha512").hexdigest()
                    item = dict(name=child.name,sha512=digest,loader="Unidentified",dependencies=[],serverOnly=True)
                    try:
                        f.seek(0)
                        item.update(mod_info(f))
                    except Exception:
                        pass
                    items.append(item)
        return dict(mods=sorted(items,key=lambda m:m["name"]))
    finally:
        os.close(folder)



def replace_game_file(incoming, root, selection, source, checksum):
    """Replace one existing terrain or player file on the same filesystem."""
    import re
    region = selection["region"]
    player = selection.get("player") is True
    if player:
        check(re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.dat", region), "Invalid player.")
    else:
        check(re.fullmatch(r"r\.-?[0-9]{1,6}\.-?[0-9]{1,6}\.mca", region), "Invalid region.")
    path = [world_name(selection["world"]), "playerdata" if player else "region"]
    src = directory(path, incoming)
    dst = directory(path, root)
    try:
        for folder in src, dst:
            info = entry(folder, region)
            check(info["kind"] == "file" and info["size"] >= (1 if player else 8192), "Invalid game file.")
        source.authorize(checksum)
        check(entry(dst, region) == info, "Game file changed.")
        os.replace(region, region, src_dir_fd=src, dst_dir_fd=dst)
    finally:
        os.close(src)
        os.close(dst)


def set_icon(req):
    import zlib
    png = base64.b64decode(req["png"], validate=True)
    check(len(png) <= 49152 and png[:24] == b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00@\x00\x00\x00@" and
          png[-12:] == b"\x00\x00\x00\x00IEND\xaeB\x60\x82" and
          zlib.crc32(png[12:29]) == int.from_bytes(png[29:33], "big"), "Invalid 64 × 64 PNG.")
    parent = directory([])
    name = "server-icon.png"
    scratch = ".zt-icon-" + os.urandom(16).hex()
    try:
        if name in os.listdir(parent):
            check(entry(parent, name)["kind"] == "file", "Existing icon is not a regular file.")
        fd = os.open(scratch, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=parent)
        with os.fdopen(fd, "wb") as target:
            target.write(png)
            target.flush()
            inherit(fd, parent)
            os.fchmod(fd, 0o644)
            os.fsync(fd)
        os.replace(scratch, name, src_dir_fd=parent, dst_dir_fd=parent)
        return {}
    finally:
        try:
            os.unlink(scratch, dir_fd=parent)
        except FileNotFoundError:
            pass
        os.close(parent)



def terrain_sample(fd, sector, count):
    """Read one column of a modern Java Anvil chunk. Never expand external chunks."""
    import zlib
    offset = sector * 4096
    frame = os.pread(fd, 5, offset)
    length = int.from_bytes(frame[:4], "big") - 1
    if not 0 < length <= count * 4096 - 5 or frame[4] not in (1, 2, 3):
        return
    data = os.pread(fd, length, offset + 5)
    if frame[4] != 3:
        decoder = zlib.decompressobj(31 if frame[4] == 1 else 15)
        data = decoder.decompress(data, 2 * 1024 * 1024)
        if not decoder.eof:
            return

    # Decode only section palettes and block states. Bound depth, list lengths
    # and work per chunk independently of the uncompressed size.
    cur = 0
    budget = 16000
    fields = {b"sections", b"Y", b"block_states", b"palette", b"Name", b"data"}

    def take(n):
        nonlocal cur
        check(0 <= n <= len(data) - cur, "Incomplete chunk.")
        cur += n
        return data[cur-n:cur]

    def number(n):
        return int.from_bytes(take(n), "big")

    def read(kind, depth=0, keep=True):
        nonlocal budget
        budget -= 1
        check(depth <= 32 and budget > 0, "Large chunk.")
        if kind in (1, 2, 3, 4, 5, 6):
            value = take((0, 1, 2, 4, 8, 4, 8)[kind])
            return int.from_bytes(value, "big", signed=True) if keep else None
        if kind in (7, 11, 12):
            return take(number(4) * {7: 1, 11: 4, 12: 8}[kind])
        if kind == 8:
            return take(number(2))
        if kind == 9:
            child, size = number(1), number(4)
            check(size <= budget, "Large list.")
            if not keep and child in (1, 2, 3, 4, 5, 6):
                take(size * (0, 1, 2, 4, 8, 4, 8)[child])
                return
            return [read(child, depth+1, keep) for _ in range(size)]
        check(kind == 10, "Unknown tag.")
        result = {}
        while child := number(1):
            field = take(number(2))
            value = read(child, depth+1, keep and field in fields)
            if keep and field in fields:
                result[field] = value
        return result

    check(number(1) == 10, "Missing root.")
    take(number(2))
    sections = read(10)[b"sections"]
    for section in sorted(sections, key=lambda s: s[b"Y"], reverse=True):
        table = section.get(b"block_states", {})
        palette = table.get(b"palette", [])
        if not palette or len(palette) > 4096:
            continue
        width = max(4, (len(palette)-1).bit_length())
        per = 64 // width
        for y in range(15, -1, -1):
            idx = 0
            if len(palette) > 1:
                word, shift = divmod(y * 256 + 8 * 16 + 8, per)
                raw = table[b"data"][word * 8:word * 8 + 8]
                check(len(raw) == 8, "Short array.")
                idx = (int.from_bytes(raw, "big") >> (shift * width)) & ((1 << width)-1)
            block = palette[idx][b"Name"].decode("utf8")[:80]
            if block not in ("minecraft:air", "minecraft:cave_air", "minecraft:void_air"):
                return [section[b"Y"] * 16 + y, block.removeprefix("minecraft:")]
