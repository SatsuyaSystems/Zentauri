"""Encrypted incremental archives. Never execute repository-provided commands."""
import configparser
import gzip
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backup
import recovery as rec
from recovery import require, Problem, emit

BASE = rec.STORE / "archives-v1"
NAS = Path("/mnt/zentauri-backups")
PROFILES = Path("/run/zentauri-backup/rclone.conf")
SAFE = re.compile(r"[a-z0-9][a-z0-9_-]{0,47}")
FULL = re.compile(r"[a-f0-9]{64}")
TAG = "zentauri-archive-v1"
REMOTE = {"s3": "S3", "sftp": "SFTP", "smb": "SMB"}
KINDS = {"postgres": "PostgreSQL", "mongo": "MongoDB", "mariadb": "MariaDB"}
FAIL = "Repository operation failed. Check the target, passphrase, free space and connectivity."


def targets():
    result = {"local": "Local disk"}
    if NAS.is_mount() and NAS.resolve() == NAS:
        result["nas"] = "Mounted NAS"
    if PROFILES.is_file():
        cfg = configparser.ConfigParser(interpolation=None)
        cfg.read(PROFILES)
        for name in cfg.sections():
            kind = cfg[name].get("type")
            if not SAFE.fullmatch(name) or kind not in REMOTE:
                continue
            if kind == "sftp" and not cfg[name].get("known_hosts_file"):
                continue
            result["remote-" + name] = REMOTE[kind] + " · " + name
    return result


def connection(args):
    chosen = args.get("target")
    require(chosen in targets(), "Select a configured backup destination.")
    name = args.get("repository", "")
    require(SAFE.fullmatch(name), "Use 1–48 lowercase letters, digits, underscores or hyphens.")
    password = args.get("password", "")
    require(isinstance(password, str) and 12 <= len(password.encode()) <= 256
            and not any(ord(c) < 32 for c in password), "Enter a passphrase of 12 to 256 bytes.")
    if chosen in ("local", "nas"):
        parent = BASE / "repositories" if chosen == "local" else NAS
        if chosen == "local":
            rec.private_dir(parent)
        destination = parent / name
        require(destination.resolve() == destination, "Linked repository folders are unsupported.")
        repo = str(destination)
    else:
        prefix = args.get("prefix", "")
        require(len(prefix) <= 200 and all(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}", s)
                                           for s in prefix.split("/")), "Enter a bucket, share or remote folder.")
        repo = "rclone:" + chosen[7:] + ":" + prefix + "/" + name
    return dict(PATH=os.environ["PATH"], HOME="/tmp", RESTIC_REPOSITORY=repo,
                RESTIC_PASSWORD=password, RCLONE_CONFIG=str(PROFILES), GOMAXPROCS="2")


def restic(env, *args, cwd=None, output=subprocess.PIPE):
    proc = subprocess.run(["restic", "--no-cache", *args], env=env, cwd=cwd,
                          stdout=output, stderr=subprocess.DEVNULL, stdin=subprocess.DEVNULL)
    require(proc.returncode == 0, FAIL)
    return proc.stdout


def databases():
    result = {}
    for c in rec.api("containers/json"):
        image = c["Image"].split("/")[-1].split(":")[0].split("@")[0]
        if (image in KINDS and not rec.protected(c.get("Labels") or {})
                and c["State"] == "running" and FULL.fullmatch(c["Id"])):
            result[c["Id"]] = dict(id=c["Id"], kind=image, name=c["Names"][0].lstrip("/"))
    return result


def inventory():
    points = []
    for path in rec.STORE.iterdir():
        if re.fullmatch(rec.ID, path.name):
            try:
                doc = rec.manifest(path.name)
                points.append({k: doc[k] for k in ("id", "label", "size", "time")})
            except (Problem, ValueError, OSError, KeyError):
                continue
    return dict(targets=targets(), databases=list(databases().values()),
                points=sorted(points, key=lambda x: -x["time"]))


def dump(row, folder):
    cid, kind = row["id"], row["kind"]
    details = rec.api("containers/" + cid + "/json")
    variables = dict(s.split("=", 1) for s in details["Config"]["Env"] if "=" in s)
    options, payload = [], b""
    if kind == "postgres":
        db = variables.get("POSTGRES_DB") or variables.get("POSTGRES_USER") or "postgres"
        cmd = ["sh", "-ec", 'export PGPASSWORD="${POSTGRES_PASSWORD:-}"; exec pg_dump --no-owner --no-acl '
               '--username="${POSTGRES_USER:-postgres}" --dbname="$1"', "dump", db]
    elif kind == "mariadb":
        db = variables.get("MARIADB_DATABASE") or variables.get("MYSQL_DATABASE")
        require(db, "MariaDB needs MARIADB_DATABASE or MYSQL_DATABASE in the source container.")
        cmd = ["sh", "-ec", 'export MYSQL_PWD="${MARIADB_ROOT_PASSWORD:-${MYSQL_ROOT_PASSWORD:-}}"; '
               'exec mariadb-dump --user=root --single-transaction --quick --routines --events --databases "$1"',
               "dump", db]
    else:
        db = "all"
        cmd = ["mongodump", "--archive"]
        user = variables.get("MONGO_INITDB_ROOT_USERNAME")
        if user:
            options = ["-i"]
            cmd += ["--authenticationDatabase=admin", "--username="+user, "--config=/dev/stdin"]
            payload = json.dumps({"password": variables.get("MONGO_INITDB_ROOT_PASSWORD", "")}).encode()
    require(re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,62}", db),
            "The database name is unsupported.")
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", row["name"]))
    file = folder / (row["name"] + (".archive" if kind == "mongo" else ".sql"))
    with backup.private_file(file) as output:
        p = subprocess.run([*rec.DOCKER, "exec", *options, cid, *cmd], env=rec.ENV,
                           input=payload, stdout=output, stderr=subprocess.DEVNULL, timeout=3600)
    require(p.returncode == 0 and file.stat().st_size,
            f"{KINDS[kind]} dump failed. Check the image tools, authentication and database name.")
    return dict(engine=kind, source=row["name"], database=db, file=file.name)


def copy_point(uid, folder):
    doc = rec.manifest(uid)
    rec.verify(doc, list(doc["records"]))
    dest = folder / uid
    dest.mkdir(parents=True, mode=0o700)
    files = ["manifest.json", *(rec.digest(k) for k, r in doc["records"].items() if "sha256" in r)]
    for name in files:
        with backup.regular_file(rec.STORE / uid / name) as inp, backup.private_file(dest / name) as out:
            shutil.copyfileobj(inp, out, length=1024**2)


def capture(env, args):
    points, selected = args.get("points", []), args.get("databases", [])
    require(isinstance(points, list) and isinstance(selected, list) and len(points) <= 100 and len(selected) <= 32,
            "Select up to 100 recovery points and 32 databases.")
    require(args.get("includeKey") is True, "Confirm inclusion of the installation key.")
    with tempfile.TemporaryDirectory(dir=BASE) as temp:
        stage = Path(temp)
        emit(progress="Copying controller state and SQLite history…")
        archive = stage / "controller.gz"
        rec.controller_archive(archive)
        with gzip.open(archive, "rb") as stream:
            backup.unpack(stream, stage / "controller")
        archive.unlink()
        key = rec.read(Path(os.getenv("ZENTAURI_KEY_FILE") or rec.ROOT / "installation.key"))
        require(len(key) == 32, "Installation key unavailable.")
        rec.write(stage / "controller" / "installation.key", key)
        for uid in points:
            emit(progress="Verifying and copying recovery points…")
            copy_point(uid, stage / "recovery-points")
        dumps = []
        if selected:
            (stage / "databases").mkdir(mode=0o700)
            live = databases()
            for cid in selected:
                require(cid in live, "A database container changed. Refresh first.")
                emit(progress="Exporting " + KINDS[live[cid]["kind"]] + "…")
                dumps.append(dump(live[cid], stage / "databases"))
        rec.write(stage / "zentauri.json", rec.encode(dict(version=1, databases=dumps, points=points)))
        emit(progress="Encrypting and transferring new chunks…")
        result = restic(env, "backup", "--json", "--host", "zentauri", "--tag", TAG, ".", cwd=stage)
        summary = json.loads(result.splitlines()[-1])
        return dict(id=summary["snapshot_id"], message="Incremental snapshot saved.",
                    added=summary["data_added"], total=summary["total_bytes_processed"])


def timeline(env):
    snaps = json.loads(restic(env, "snapshots", "--json", "--tag", TAG))
    return dict(snapshots=[dict(id=s["id"], time=s["time"],
                                size=s.get("summary", {}).get("total_bytes_processed"),
                                added=s.get("summary", {}).get("data_added"))
                          for s in sorted(snaps, key=lambda s: s["time"], reverse=True)])


def file_list(env, uid, search):
    require(len(search) <= 256, "Shorten the file filter.")
    files = []
    with tempfile.TemporaryFile(dir=BASE) as stream:
        restic(env, "ls", "--json", uid, output=stream)
        stream.seek(0)
        for line in stream:
            node = json.loads(line)
            name = node.get("path", "")
            if node.get("type") == "file" and search.lower() in name.lower():
                if len(files) == 300:
                    return dict(files=files, more=True)
                files.append(dict(path=name, size=node["size"]))
    return dict(files=files, more=False)


def extract(env, uid, name, out):
    require(name.startswith(("/controller/", "/databases/", "/recovery-points/")) or name == "/zentauri.json",
            "Choose a regular file from this snapshot.")
    require(len(name) <= 4096 and all(p not in ("", ".", "..") for p in name[1:].split("/")))
    require(any(row["path"] == name for row in file_list(env, uid, name)["files"]),
            "File not found in this snapshot.")
    target = out / Path(name).name
    with backup.private_file(target) as output:
        restic(env, "dump", uid, name, output=output)
    return target.name


def validate(root):
    backup.directory(root)
    for path in root.rglob("*"):
        mode = path.lstat().st_mode
        require(stat.S_ISDIR(mode) or stat.S_ISREG(mode) and path.stat().st_nlink == 1,
                "Archive links or special files are unsupported.")
    doc = json.loads(rec.read(root / "zentauri.json"))
    require(doc["version"] == 1, "Unsupported archive version.")
    state = root / "controller"
    backup.check_state(state)
    key = rec.read(state / "installation.key")
    require(len(key) == 32)
    for row in doc["databases"]:
        name = row["file"]
        require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*\.(sql|archive)", name)
                and (root/"databases"/name).is_file() and (root/"databases"/name).stat().st_size > 0)
    for uid in doc["points"]:
        require(re.fullmatch(rec.ID, uid))
        folder = root / "recovery-points" / uid
        point = json.loads(rec.read(folder / "manifest.json"))
        signed = point.pop("signature")
        expected = hmac.digest(key, b"Zentauri recovery v1\0" + rec.encode(point), "sha256").hex()
        require(point["format"] == 1 and point["id"] == uid and hmac.compare_digest(signed, expected),
                "The recovery point does not match the archived installation key.")
        for item, payload in point["records"].items():
            if "sha256" in payload:
                require(rec.checksum(folder / rec.digest(item)) == payload["sha256"],
                        "A recovery point payload failed verification.")
    return doc


# No Docker socket, host mounts, network, startup scripts or backing repository
# inside the test container. Only the restored controller and its SQLite DB.
PROBE = """
import sys, tarfile, tempfile, sqlite3
from contextlib import closing
from pathlib import Path
sys.path.insert(0, '/usr/local/lib/zentauri')
import backup
with tempfile.TemporaryDirectory() as work:
    with tarfile.open(fileobj=sys.stdin.buffer, mode='r|') as archive:
        archive.extractall(work,filter='data')
    root=Path(work)/'controller'
    backup.check_state(root)
    for db in (root / "timeline.sqlite3", root / "capacity.sqlite3"):
        if db.exists():
            with closing(sqlite3.connect(db.as_uri()+'?mode=ro', uri=True)) as conn:
                if conn.execute("PRAGMA quick_check").fetchone()[0] != 'ok':
                    raise ValueError()
"""


def probe(state):
    host = os.uname().nodename
    require(re.fullmatch("[a-f0-9]{12,64}", host), "Use the Compose controller's default hostname.")
    image = rec.api("containers/" + host + "/json")["Image"]
    require(re.fullmatch("sha256:[a-f0-9]{64}", image))
    cid = rec.docker("create", "--pull=never", "--network=none", "--read-only",
                     "--cap-drop=ALL", "--security-opt=no-new-privileges:true", "--pids-limit=64",
                     "--memory=768m", "--cpus=1", "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=512m",
                     "-i", "--entrypoint=python3", image, "-IB", "-c", PROBE)
    require(FULL.fullmatch(cid))
    try:
        with tempfile.TemporaryFile(dir=BASE) as stream:
            with tarfile.open(fileobj=stream, mode="w") as tar:
                tar.add(state, arcname="controller")
            stream.seek(0)
            p = subprocess.run([*rec.DOCKER,"start","-ai",cid], stdin=stream, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, env=rec.ENV, timeout=300)
            require(p.returncode == 0, "Isolated controller check failed. Check state and the 512 MiB test limit.")
    finally:
        rec.docker("rm", "-f", cid)


ENGINES = {
    "postgres": ("postgres:16-alpine","postgres",["/var/lib/postgresql/data"],"""
initdb --no-locale -E UTF8 -D /tmp/pg >/dev/null
pg_ctl -D /tmp/pg -o "-k /tmp -c listen_addresses=''" -l /tmp/pg.log -w start
psql -h /tmp -X -v ON_ERROR_STOP=1 -d postgres -f /tmp/import
psql -h /tmp -X -v ON_ERROR_STOP=1 -d postgres -c 'SELECT 1'
"""),
    "mongo": ("mongo:8.0","mongodb",["/data/db","/data/configdb"],"""
mkdir /tmp/db
mongod --dbpath /tmp/db --bind_ip 127.0.0.1 --logpath /tmp/mongo.log --fork --wiredTigerCacheSizeGB 0.25
mongorestore --stopOnError --archive=/tmp/import
mongosh --quiet --eval 'if(db.adminCommand({ping:1}).ok!==1)quit(1)'
"""),
    "mariadb": ("mariadb:11","mysql",["/var/lib/mysql"],"""
mariadb-install-db --no-defaults --datadir=/tmp/db --auth-root-authentication-method=normal
mariadbd --no-defaults --datadir=/tmp/db --socket=/tmp/mysql.sock --pid-file=/tmp/db.pid --skip-networking &
i=0
until mariadb-admin --no-defaults --socket=/tmp/mysql.sock -uroot ping; do
 i=$((i+1)); [ "$i" -lt 50 ] || exit 1; sleep 1
done
mariadb --no-defaults --binary-mode --socket=/tmp/mysql.sock -uroot </tmp/import
mariadb-check --no-defaults --socket=/tmp/mysql.sock -uroot --all-databases
""")
}


def replay(row, source):
    kind=row["engine"]
    image,user,folders,script=ENGINES[kind]
    require(source.stat().st_size<=128*1024**2,"Database rehearsal supports dumps up to 128 MiB.")
    emit(progress="Restoring the dump inside disposable "+KINDS[kind]+"…")
    try:
        # Shadow every declared data volume with tmpfs. Never mount host paths.
        info=json.loads(rec.docker("image","inspect",image))[0]
        require(set(info["Config"].get("Volumes") or {}).issubset(folders),"Unexpected database image volumes.")
        args=[]
        for path in ["/tmp",*folders]:
            args+=["--tmpfs",path+":rw,nosuid,nodev,noexec,size=640m,mode=1777"]
        cid=rec.docker("create","--pull=never","--network=none","--read-only","--cap-drop=ALL",
                       "--security-opt=no-new-privileges:true","--memory=1200m","--cpus=1","--pids-limit=192",
                       "--user",user,"--log-driver=none","-i",*args,"--entrypoint=/bin/sh",info["Id"],
                       "-ec","cat > /tmp/import\n"+script)
        require(FULL.fullmatch(cid))
        try:
            with backup.regular_file(source) as stream:
                subprocess.run([*rec.DOCKER,"start","-ai",cid],stdin=stream,stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL,timeout=240,check=True,env=rec.ENV)
            require(rec.docker("inspect","--format","{{.State.ExitCode}}",cid)=="0",
                    "The disposable database import failed.")
        finally:
            rec.docker("rm","-fv",cid)
    except (OSError,subprocess.SubprocessError):
        raise Problem(f"Could not restore the dump with {image}. Check the local image, capacity and dump compatibility.") from None


def retention(env,args,apply=False):
    flags=[]
    for field in ("daily","weekly","monthly","yearly"):
        n=args.get(field)
        require(type(n) is int and 1<=n<=100,"Keep between 1 and 100 generations per interval.")
        flags.extend(["--keep-"+field,str(n)])
    groups=json.loads(restic(env,"forget","--dry-run","--json","--host","zentauri","--tag",TAG,
                            "--group-by","host,tags",*flags))
    remove=sorted(s["id"] for group in groups or [] for s in group.get("remove") or [])
    retained=sorted(s["id"] for group in groups or [] for s in group.get("keep") or [])
    keep=len(retained)
    review=rec.digest([env["RESTIC_REPOSITORY"],flags,remove,retained])
    if not apply:
        return dict(remove=remove,keep=keep,review=review)
    require(remove and keep and args.get("review")==review and args.get("approval")=="FORGET",
            "Retention changed or no snapshots qualify. Preview again.")
    require(all(FULL.fullmatch(uid) for uid in remove))
    restic(env,"forget",*remove)
    return dict(message=f"Removed {len(remove)} snapshot references. Shared chunks remain until repository pruning.")


def replicate(env,args,uid):
    other=connection(args["destination"])
    require(other["RESTIC_REPOSITORY"]!=env["RESTIC_REPOSITORY"],"Choose a different destination.")
    require(any(s["id"]==uid for s in timeline(env)["snapshots"]),"Select a Zentauri snapshot.")
    other.update(RESTIC_FROM_REPOSITORY=env["RESTIC_REPOSITORY"],RESTIC_FROM_PASSWORD=env["RESTIC_PASSWORD"])
    emit(progress="Copying into the second encrypted repository…")
    restic(other,"copy",uid)
    return dict(message="Snapshot copied into the second encrypted repository.",id=uid)


def restore(env, uid, action, args):
    with tempfile.TemporaryDirectory(dir=BASE) as tmp:
        temp = Path(tmp)
        stage = temp / "out"
        stage.mkdir(mode=0o700)
        if action == "extract":
            emit(progress="Extracting the selected file…")
            filename = extract(env, uid, args.get("path", ""), stage)
            message = "File extracted to a private folder."
        else:
            emit(progress="Restoring and verifying snapshot contents…")
            restic(env, "restore", "--verify", uid, "--target", str(stage))
            doc=validate(stage)
            if action == "replay":
                require(doc["databases"],"This snapshot has no logical database dumps.")
                for row in doc["databases"]:
                    replay(row,stage/"databases"/row["file"])
                return dict(id=uid,message=f"Imported and checked {len(doc['databases'])} logical dumps in disposable engines.")
            if action == "test":
                emit(progress="Checking controller state in an isolated container…")
                probe(stage / "controller")
                return dict(id=uid, message="Snapshot verified. Isolated controller state check passed.")
            filename = ""
            message = "Recovery files staged. The live installation was left unchanged."
        out = BASE / "exports"
        rec.private_dir(out)
        name = secrets.token_hex(16)
        target = out / name
        backup.publish(stage, target)
        return dict(id=uid, message=message,
                    path=str(Path("/srv/zentauri/recovery-points/archives-v1/exports") / name / filename))


def prepare(source, target):
    """Offline only. Target is a fresh, empty bind mount, never the active controller."""
    validate(source)
    backup.directory(target)
    require(not any(target.iterdir()), "The new data directory must be empty.")
    with tempfile.TemporaryDirectory(dir=target) as work:
        new = Path(work)
        shutil.copytree(source/"controller", new, dirs_exist_ok=True)
        if (source/"recovery-points").exists():
            shutil.copytree(source/"recovery-points", new/"recovery-points")
        for child in sorted(new.iterdir(), key=lambda p:p.name == "access.json"):
            child.rename(target/child.name)
    backup.check_state(target)
    return dict(message="Controller state prepared. Check installation settings before startup.")


def run(op, args):
    rec.private_dir(rec.STORE)
    rec.private_dir(BASE)
    if op == "archives.list" and not args:
        return inventory()
    env = connection(args)
    if op == "archives.list":
        return timeline(env)
    if op=="archives.retention":
        return retention(env,args)
    uid = args.get("id", "")
    if op == "archives.files":
        require(FULL.fullmatch(uid))
        return file_list(env, uid, args.get("search", ""))
    require(op == "archives.run" and args.get("confirm") is True)
    action = args["action"]
    if action=="retain":
        return retention(env,args,True)
    if action=="replicate":
        require(FULL.fullmatch(uid))
        return replicate(env,args,uid)
    if action == "init":
        restic(env, "init", "--repository-version", "2")
        return dict(message="Encrypted repository initialized.")
    if action == "capture":
        result = capture(env, args)
        if args.get("testRestore") is True:
            try:
                restore(env, result["id"], "test", {})
            except Exception:
                raise Problem("Snapshot saved, but the automatic restore test failed. Refresh the timeline and check capacity and controller state.") from None
            result["message"] += " Automatic restore test passed."
        return result
    require(action in ("extract", "test", "stage","replay") and FULL.fullmatch(uid))
    return restore(env, uid, action, args)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        if sys.argv[1:] == ["prepare"]:
            result = prepare(Path("/source"), Path("/restore"))
        else:
            result = run(sys.argv[1], json.load(sys.stdin))
        emit(**result)
    except Problem as e:
        emit(error=str(e))
        sys.exit(1 if sys.argv[1:] == ["prepare"] else 0)
    except Exception:
        emit(error="Archive operation failed. Check storage, image tools and configuration.")
        sys.exit(1 if sys.argv[1:] == ["prepare"] else 0)
