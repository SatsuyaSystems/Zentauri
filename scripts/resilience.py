"""Local storage identities, per-project measurements and recovery rehearsals.
The packaged controller invokes one bounded action. No deployment contents or
Docker error messages are returned to the browser.
"""
from contextlib import closing
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import operations as ops
import recovery as rec
from inspector import safe_path

ROOT = Path("/data")
APP_ROOT = "/srv/zentauri/apps"
GUARDS = "drive-guards.json"
IDENTIFIER = re.compile("[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}")
PROBLEM = "Check your mounted location, storage permissions and Docker state."


class Problem(ValueError):
    pass


def require(ok, msg=PROBLEM):
    if not ok:
        raise Problem(msg)


def valid(path):
    if not isinstance(path, str) or not safe_path(path):
        return False
    if path.startswith("/srv/zentauri/"):
        return path.split("/")[3] in ("apps", "games", "migrations")
    return not ops.overlaps(path, "/srv/zentauri")


def sha(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",",":")).encode()).hexdigest()


def read_guards():
    path = ROOT / GUARDS
    if not os.path.lexists(path):
        return []
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as f:
        rows = json.load(f)
    require(isinstance(rows, list) and len(rows) <= 24 and all(
        valid(i["path"]) and re.fullmatch("[a-f0-9]{64}", i["identity"]) for i in rows),
        "The storage guard file is invalid. Restore a verified configuration.")
    return rows


def write_guards(rows):
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as f:
        f.write(json.dumps(rows, sort_keys=True).encode())
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, ROOT / GUARDS)
    rec.backup.sync_dir(ROOT)


IDENTITIES = r"""
import json,os,signal
signal.alarm(12)
data={}
for line in open("/proc/self/mountinfo"):
    left,right=line.split(" - ",1)
    parts=left.split()
    path=parts[4]
    if not path.startswith("/locations/"):continue
    st=os.stat(path)
    if not os.path.isdir(path):raise ValueError()
    fs=os.statvfs(path)
    filesystem,source=right.split()[:2]
    import hashlib
    # Keep the underlying mount source private. Paths may contain a share name.
    raw=[filesystem,source,parts[3],fs.f_fsid,st.st_ino]
    data[path.split("/")[-1]]=dict(identity=hashlib.sha256(json.dumps(raw).encode()).hexdigest(),
                                   filesystem=filesystem,inode=st.st_ino,available=fs.f_bavail*fs.f_frsize)
print(json.dumps(data))
"""


def mounts(locations):
    if not locations:
        return []
    require(len(locations) <= 24 and all(valid(i) for i in locations))
    # --mount (unlike -v) fails if the source is missing instead of creating it.
    sources = [f"type=bind,src={path},dst=/locations/{n},readonly,bind-recursive=disabled"
               for n, path in enumerate(locations)]
    try:
        values = ops.helper(IDENTITIES, [], sources, ["--network=none"], 20)
        return [values[str(n)] for n in range(len(sources))]
    except Exception as e:
        raise Problem("Cannot verify a storage location. Reconnect its drive or share and try again.") from e


def verify(args):
    saved = read_guards()
    if not saved:
        return {}
    paths = list(args.get("paths", []))
    for cid in args.get("ids", []):
        paths += [m["Source"] for m in ops.inspect(cid)["Mounts"] if m["Type"] == "bind"]
    paths = [os.path.normpath(p) for p in paths if p and p.startswith("/")]
    matches = [r for r in saved if any(ops.overlaps(r["path"], p) for p in paths)]
    if not matches:
        return {}
    current = mounts([r["path"] for r in matches])
    require(all(v["identity"] == r["identity"] for r,v in zip(matches,current)),
            "A storage identity changed. Reconnect the original drive or share. See Recovery → Storage.")
    return {}


def guard(args):
    rows = read_guards()
    verb = args.get("verb")
    path = args.get("path")
    if verb == "status":
        return {"locations":rows}
    require(valid(path), "Choose a dedicated absolute folder outside system and controller data.")
    if verb == "remove":
        row = next((r for r in rows if r["path"] == path), None)
        require(row and row["identity"] == args.get("identity") and args.get("confirm") == path,
                "Verify the current registration and type its full path.")
        rows.remove(row)
        write_guards(rows)
        return {"locations":rows}
    if verb in ("probe","save"):
        found, = mounts([path])
        if verb == "probe":
            return found
        kind = args.get("kind")
        fs = found["filesystem"]
        require(kind in ("local","smb","nfs"))
        require((kind != "smb" or fs in ("cifs","smb3")) and (kind != "nfs" or fs in ("nfs","nfs4")),
                "The folder is not on the expected share type. Verify the host mount.")
        require(args.get("identity") == found["identity"] and args.get("confirm") == path,
                "Review this location again and type its full path.")
        require(len(rows) < 24 and not any(r["path"] == path for r in rows),
                "Location already protected or the registration limit was reached.")
        rows.append(dict(path=path,kind=kind,filesystem=fs,identity=found["identity"]))
        write_guards(rows)
        return {"locations":rows}
    raise Problem(PROBLEM)


SCAN = r"""
import hashlib,json,os,signal,stat,sys
signal.alarm(100)
root="/files"
duplicates=sys.argv[1]=="duplicates"
seen=set()
groups={}
large=[]
size=0
count=0
partial=False
def fail(e):
    global partial
    partial=True
for here,dirs,files,fd in os.fwalk(root,onerror=fail,follow_symlinks=False):
    count+=len(files)+len(dirs)
    if count>100000:
        partial=True
        break
    for name in files:
        try:
            st=os.stat(name,dir_fd=fd,follow_symlinks=False)
        except OSError:
            partial=True
            continue
        if not stat.S_ISREG(st.st_mode) or st.st_ino in seen:continue
        seen.add(st.st_ino)
        path=os.path.relpath(os.path.join(here,name),root)
        size+=st.st_blocks*512
        large.append((st.st_size,path))
        if len(large)>100:large=sorted(large,reverse=True)[:20]
        if duplicates and st.st_size>0 and st.st_nlink==1:
            groups.setdefault(st.st_size,[]).append((path,st))
dupes=[]
budget=1024**3
for length in sorted(groups,reverse=True):
    rows=groups[length]
    if len(rows)<2:continue
    hashes={}
    for path,before in rows:
        if length>budget:
            partial=True
            continue
        budget-=length
        fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
        try:
            parts=path.split("/")
            for name in parts[:-1]:
                child=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
                os.close(fd)
                fd=child
            with os.fdopen(os.open(parts[-1],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd),"rb") as f:
                st=os.fstat(f.fileno())
                if (st.st_ino,st.st_size,st.st_mtime_ns)!=(before.st_ino,length,before.st_mtime_ns):
                    partial=True
                    continue
                digest=hashlib.file_digest(f,"sha256").digest()
                if os.fstat(f.fileno()).st_mtime_ns!=st.st_mtime_ns:
                    partial=True
                    continue
                hashes.setdefault(digest,[]).append(path)
        except OSError:partial=True
        finally:os.close(fd)
    for paths in hashes.values():
        if len(paths)>1 and len(dupes)<25:
            dupes.append(dict(bytes=length,paths=paths[:10],count=len(paths)))
fs=os.statvfs(root)
print(json.dumps(dict(size=size,free=fs.f_bavail*fs.f_frsize,partial=partial,
                      largest=sorted(large,reverse=True)[:20],duplicates=dupes)))
"""


def forecast(key, current, now):
    with closing(sqlite3.connect(ROOT/"resilience.sqlite3", timeout=5)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS samples (target TEXT, bucket INTEGER, size INTEGER, PRIMARY KEY(target,bucket))")
        db.execute("DELETE FROM samples WHERE bucket<? OR bucket>?", (now-90*86400, now))
        rows = db.execute("SELECT bucket,size FROM samples WHERE target=? AND bucket<? ORDER BY bucket",
                          (key,now//3600*3600)).fetchall()
        if not current['partial']:
            db.execute("INSERT OR REPLACE INTO samples VALUES(?,?,?)",
                       (key, now//3600*3600, current["size"]))
    if current["partial"] or not rows:
        return dict(samples=len(rows))
    growth = current['size']-rows[-1][1]
    result = dict(samples=len(rows)+1,growth=growth,
                  rapid=growth>max(64*1024**2, rows[-1][1]*0.3))
    if now-rows[0][0]>=86400:
        daily=(current["size"]-rows[0][1])*86400/(now-rows[0][0])
        if daily>0:
            result.update(daily=daily,days=round(current["free"]/daily,1))
    return result


def sources(c):
    return [m["Source"] for m in c.get("Mounts",[]) if m["Type"]=="bind" and valid(m.get("Source"))]


def measure(args):
    cid=args.get("id")
    c=ops.inspect(cid)
    path=args.get("path")
    require(path in sources(c) and not rec.protected(c["Config"].get("Labels") or {}),
            "Select a current application bind mount.")
    verify({"paths":[path]})
    try:
        data=ops.helper(SCAN,["duplicates" if args.get("duplicates") else "size"],
                        [f"type=bind,src={path},dst=/files,readonly,bind-recursive=disabled"],
                        ["--network=none"],115)
    except Exception as e:
        raise Problem("Cannot measure this folder. Inspect its permissions and size.") from e
    data.update(forecast(sha(path),data,int(time.time())))
    return data


def move(args):
    name=args["name"]
    dest=args["destination"]
    require(isinstance(name,str) and IDENTIFIER.fullmatch(name) and args["confirm"]==name)
    require(valid(dest) and re.fullmatch("/[a-zA-Z0-9_./-]+",dest)
            and not ops.overlaps(dest,"/srv/zentauri"), "Choose a dedicated folder on another mounted drive.")
    src=APP_ROOT+"/"+name
    require(any(dest.startswith(row["path"]+"/") for row in read_guards()),
            "Protect the destination parent under Storage first.")
    verify({"paths":[src,dest]})
    entries=ops.read("/containers/json?all=1")
    project=[c for c in entries if (c.get("Labels") or {}).get(rec.PROJECT)==name]
    require(project and sorted(args["ids"])==sorted(c["Id"] for c in project),
            "Application membership changed. Refresh first.")
    for row in entries:
        if row["Id"].startswith(ops.socket.gethostname()):continue
        if row in project:
            require(row["State"] in ("created","exited") and not rec.protected(row.get("Labels") or {}),
                    "Stop the complete application before moving its data.")
        for m in row["Mounts"]:
            if m["Type"]!="bind":continue
            path=m["Source"]
            require(not ops.overlaps(path,dest), "The destination is already attached.")
            if ops.overlaps(path,src):
                require(row in project and path.startswith(src+"/"), "Application storage is shared. Move cancelled.")
    require(any(path.startswith(src+"/") for row in project for path in sources(row)),
            "No default application folder was found.")
    original=mounts([src])[0]
    try:
        result=ops.helper(ops.COPY,[],
             [f"type=bind,src={src},dst=/from,readonly,bind-recursive=disabled",
              f"type=bind,src={dest},dst=/to,bind-recursive=disabled"],
             ["--network=none","--cap-add=CHOWN","--cap-add=FOWNER","--cap-add=DAC_OVERRIDE"],1830)
    except Exception as e:
        raise Problem("Cannot verify the copy. Use an existing empty destination and regular files without links. Source retained.") from e
    verify({"paths":[src,dest]})
    require(original["identity"]==mounts([src])[0]["identity"], "Source drive changed. Deployment cancelled.")
    expected={row["Names"][0]:sorted(dest+path[len(src):] for path in sources(row) if path.startswith(src+"/")) for row in project}
    remember("move:"+name,dict(destination=dest,expected=expected,identity=original["identity"],inode=original["inode"]))
    return result


def database():
    db = sqlite3.connect(ROOT / "resilience.sqlite3", timeout=5)
    db.execute("CREATE TABLE IF NOT EXISTS reports (name TEXT PRIMARY KEY, payload TEXT NOT NULL, stamp INTEGER)")
    return db


def remember(key, value):
    with closing(database()) as db, db:
        db.execute("INSERT OR REPLACE INTO reports VALUES (?,?,?)", (key,json.dumps(value),int(time.time())))
        db.execute("DELETE FROM reports WHERE stamp < ?", (int(time.time()) - 90*86400,))


def reports():
    with closing(database()) as db, db:
        return {key:json.loads(data) for key,data in db.execute("SELECT name,payload FROM reports")}


def health(args):
    name = args["name"]
    receipt = reports().get("move:"+name)
    require(receipt and receipt["destination"] == args.get("destination"), "No recent verified move for that location.")
    dest = receipt["destination"]
    verify({"paths":[dest]})
    found = {}
    for c in ops.read("/containers/json?all=1"):
        if (c.get("Labels") or {}).get(rec.PROJECT) != name:
            continue
        row = ops.inspect(c["Id"])
        if not ready(row, int(time.time())):
            return dict(healthy=False)
        found[row["Name"]] = sorted(path for path in sources(row) if path.startswith(dest+"/"))
    return dict(healthy=found == receipt["expected"])


def retire(args):
    # A reversible rename into private storage, never recursive deletion.
    name = args["name"]
    require(IDENTIFIER.fullmatch(name) and args.get("confirm") == name)
    receipt = reports().get("move:"+name)
    require(receipt and health(args)["healthy"], "Check the new stack and wait for every container to be healthy.")
    src = APP_ROOT+"/"+name
    verify({"paths":[src]})
    for row in ops.read("/containers/json?all=1"):
        if row["Id"].startswith(ops.socket.gethostname()):
            continue
        require(not any(m["Type"]=="bind" and ops.overlaps(src,m["Source"]) for m in row["Mounts"]),
                "A container still references this source.")
    path = ROOT/"apps"/name
    require(path.resolve() == path and path.is_dir() and mounts([src])[0]["identity"]==receipt["identity"]
            and path.stat().st_ino == receipt["inode"], "The source directory changed. Inspect it manually.")
    root = ROOT/"retired-apps"
    rec.private_dir(root)
    folder = name+"-"+secrets.token_hex(8)
    path.rename(root/folder)
    remember("move:"+name, None)
    return dict(path="/srv/zentauri/retired-apps/"+folder)


def orphans(host):
    root = ROOT/"apps"
    if not root.is_dir() or root.resolve() != root:
        return []
    used = [m["Source"] for row in host.containers.values() if not row["Id"].startswith(ops.socket.gethostname())
            for m in row["Mounts"] if m["Type"]=="bind"]
    return sorted("/srv/zentauri/apps/"+p.name for p in root.iterdir()
                  if p.is_dir() and not p.is_symlink() and IDENTIFIER.fullmatch(p.name)
                  and not any(ops.overlaps("/srv/zentauri/apps/"+p.name, u) for u in used))


def ready(c, now):
    from datetime import datetime
    state=c["State"]
    if state["Status"]!="running" or state.get("Restarting") or state.get("Paused"):
        return False
    if state.get("Health"):
        return state["Health"]["Status"]=="healthy"
    return now-datetime.fromisoformat(state["StartedAt"].replace("Z","+00:00")).timestamp() >= 60


def state():
    path=ROOT/"resilience.json"
    if not os.path.lexists(path):
        return dict(rules={}, schedule={}, events=[], evidence=[])
    return json.loads(rec.read(path))


def persist(data):
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as f:
        f.write(rec.encode(data))
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name,ROOT/"resilience.json")
    rec.backup.sync_dir(ROOT)


def record(data, entry):
    data["events"] = [dict(time=int(time.time()),**entry),*data["events"]][:100]


def eligible(c):
    labels = c["Config"].get("Labels") or {}
    return (not rec.protected(labels) and not c["Id"].startswith(ops.socket.gethostname())
            and not c["HostConfig"]["AutoRemove"] and "com.docker.swarm.service.id" not in labels
            and not c["Name"].lstrip("/").startswith(("zentauri-stage-","zentauri-rollback-")))


def policy(args):
    data=state()
    cid=args["id"]
    when=args["when"]
    require(when in ("off","unhealthy","loop"))
    if when=="off":
        previous=data["rules"].pop(cid,None)
        require(previous and previous["name"]==args.get("confirm"), "Check the rule and confirm its target.")
    else:
        row=ops.inspect(cid)
        name=row["Name"].lstrip("/")
        require(eligible(row) and name==args.get("confirm") and row["State"]["Status"] in ("running","restarting"),
                "Confirm the current running container by name.")
        if when=="unhealthy":
            require(row["State"].get("Health"), "A Docker health check is required for this repair.")
        limit=args["limit"]
        require(type(limit)==int and 1<=limit<=10 and len(data["rules"])<64, "Choose 1–10 retries and at most 64 rules.")
        require(cid not in data["rules"], "Remove the previous rule before approving a new action.")
        data["rules"][cid]=dict(id=cid,name=name,when=when,limit=limit,baseline=row["RestartCount"],
                                since=int(time.time()), failures=0,held=False)
    record(data,dict(id=cid,name=args.get("confirm"),action=when,ok=True))
    persist(data)
    return {}


def observe(rule,row,now):
    if rule["held"] or not eligible(row) or row["Name"].lstrip("/")!=rule["name"] or row["State"]["Status"] not in ("running","restarting"):
        return
    if rule["when"]=="loop":
        count=row["RestartCount"]
        if now-rule["since"]>300 or now<rule["since"] or count<rule["baseline"]:
            rule.update(baseline=count,since=now)
        rule["failures"]=count-rule["baseline"]
        action="stop"
    elif rule["when"]=="unhealthy":
        status=row["State"].get("Health",{}).get("Status")
        rule["failures"]=rule["failures"]+1 if status=="unhealthy" else 0
        action="restart"
    else:
        return
    if rule["failures"]>=rule["limit"]:
        # Latch before attempting an action. A controller restart cannot retry it.
        rule["held"]=True
        return dict(id=rule["id"],name=rule["name"],action=action)


def tick():
    data=state()
    now=int(time.time())
    repairs=[]
    for cid,rule in data["rules"].items():
        if len(repairs)>=3:
            break
        if rule["held"]:
            continue
        try:
            row=ops.inspect(cid)
        except Exception:
            continue
        request=observe(rule,row,now)
        if request:
            record(data,dict(**request,ok=None))
            repairs.append(request)
    due=bool(data["schedule"] and data["schedule"]["next"]<=now)
    if due:
        data["schedule"]["next"]=now+data["schedule"]["hours"]*3600
    if data["rules"] or due:
        persist(data)
    if data.get("track") and now-data.get("tracked",0)>=300:
        try:
            host=rec.Host()
            applications(host,[],reports(),now)
            data["tracked"]=now
            persist(data)
        except Exception:
            pass
    return dict(repairs=repairs,drill=due)


def resume(args):
    rule=state()["rules"].get(args["id"])
    require(rule and rule["held"] and rule["name"]==args.get("confirm"),"Confirm a paused rule and its container.")
    row=ops.inspect(rule["id"])
    require(eligible(row) and row["Name"].lstrip("/")==rule["name"])
    status=row["State"]["Status"]
    require(status in ("exited","created","running"),"Wait until Docker settles before resuming.")
    return dict(id=rule["id"],name=rule["name"],action="rearm" if status=="running" else "start")


def result(args):
    data=state()
    rule=data["rules"].get(args["id"])
    if rule and args.get("ok") and args["action"] in ("start","rearm"):
        row=ops.inspect(args["id"])
        rule.update(held=False,baseline=row["RestartCount"],since=int(time.time()),failures=0)
    record(data,args)
    persist(data)
    return {}


def points():
    result=[]
    damaged=0
    if rec.STORE.is_dir():
        rec.private_dir(rec.STORE)
        for directory in rec.STORE.iterdir():
            if re.fullmatch(rec.ID,directory.name):
                try:
                    result.append(rec.summary(rec.manifest(directory.name)))
                except (OSError,ValueError,TypeError,KeyError,rec.Problem):
                    damaged+=1
    return sorted(result,key=lambda p:-p["time"]),damaged


def closure(rows,key):
    keys=set()
    todo=[key]
    while todo:
        current=todo.pop()
        if current not in keys:
            keys.add(current)
            todo.extend(rows[current]["deps"])
    return sorted(keys)


def applications(host,backups,cache,now):
    result=[]
    rows=host.items
    grouped=set(k for row in rows.values() if row["kind"]=="stack" for k in row["deps"])
    for key,row in rows.items():
        if row["kind"] not in ("container","stack") or key in grouped:
            continue
        keys=closure(rows,key)
        members=[host.raw[k] for k in keys if k.startswith("container:")]
        if not members:
            continue
        warnings=set(w for k in keys for w in rows[k]["warnings"])
        for k in keys:
            if k.startswith(("folder:","volume:")) and any("container:"+v not in keys for v in host.users.get(k,[])):
                warnings.add("Shared outside this application · "+k)
        project=host.raw[key] if row["kind"]=="stack" else None
        version=""
        if project and project.get("history"):
            version=project["history"][0]["revision"]
        paths={}
        for c in members:
            for path in sources(c):
                paths[path]=c["Id"]
        working=all(ready(c,now) for c in members) and not (project and (project.get("pending") or project.get("message")))
        good=cache.get("good:"+key)
        if working:
            images={c["Name"].lstrip("/"):c["Image"] for c in members}
            fingerprint=sha([[c["Id"],c["Image"],c["HostConfig"],c["Config"]] for c in members])
            good=dict(time=now,revision=version,images=images,fingerprint=fingerprint)
            remember("good:"+key,good)
        missing=list(keys)
        point=None
        for backup in backups:
            stored={item["key"]:item for item in backup["items"]}
            if key not in stored:
                continue
            saved=closure(stored,key)
            absent=sorted(set(keys)-set(saved))
            # Prefer the newest complete unit over an incomplete snapshot.
            if not point or (missing and len(absent)<len(missing)):
                missing=absent
                point={k:backup[k] for k in ("id","label","time","size")}
                point.update(keys=saved,warnings=sorted({w for k in saved for w in stored[k]["warnings"]}))
            if not missing:
                break
        result.append(dict(key=key,name=row["name"],keys=keys,warnings=sorted(warnings),
                           paths=[dict(path=k,id=v) for k,v in sorted(paths.items())],
                           ids=[c["Id"] for c in members],working=working,good=good,
                           missing=missing,point=point,stale=bool(point and now-point["time"]>7*86400),
                           movable=bool(project and version and any(p.startswith("/srv/zentauri/apps/"+row["name"]+"/") for p in paths)),
                           move=cache.get("move:"+row["name"]) if project else None))
    return sorted(result,key=lambda item:item["key"])


def status():
    host=rec.Host()
    backups,damaged=points()
    now=int(time.time())
    data=state()
    apps=applications(host,backups,reports(),now)
    targets=[]
    for name,row in host.containers.items():
        if eligible(row) and row["State"]["Status"] in ("running","restarting"):
            targets.append(dict(id=row["Id"],name=name,restarts=row["RestartCount"],
                                restarting=row["State"]["Status"]=="restarting",health=row["State"].get("Health",{}).get("Status")))
    return dict(apps=apps,damaged=damaged,orphans=orphans(host),locations=read_guards(),
                rules=list(data["rules"].values()),targets=targets,events=data["events"],
                evidence=data["evidence"],schedule=data["schedule"],track=bool(data.get("track")))



def schedule(args):
    data=state()
    if "track" in args:
        data["track"]=args.get("track") is True
    else:
        hours=args.get("hours")
        require(hours in (0,24,168), "Choose a daily or weekly drill.")
        if hours:
            key=args["key"]
            require(isinstance(key,str) and key.startswith(("container:","stack:")) and key in rec.Host().items)
            data["schedule"]=dict(key=key,hours=hours,next=int(time.time())+hours*3600)
        else:
            data["schedule"]={}
    persist(data)
    return {}


def rehearse(host,doc,keys):
    """Test restores offline. The saved images are never installed or executed."""
    import tarfile
    import subprocess
    count=0
    for key in keys:
        entry=doc["records"][key]
        path=rec.STORE/doc["id"]/rec.digest(key)
        if "sha256" in entry:
            require(rec.checksum(path)==entry["sha256"],"An archive has changed.")
        if key.startswith(("volume:","folder:")):
            with rec.backup.regular_file(path) as stream:
                subprocess.run([*rec.DOCKER,"run","--rm","--pull=never","--network=none",
                    "--read-only","--cap-drop=ALL","--cap-add=CHOWN","--cap-add=FOWNER","--cap-add=DAC_OVERRIDE",
                    "--security-opt=no-new-privileges:true","--pids-limit=24","--memory=384m","--cpus=0.6",
                    "--label=io.zentauri.protected=true","--entrypoint=python3",
                    "--tmpfs=/files:rw,noexec,nosuid,nodev,size=256m","-i",host.image,
                    "-IBc","import runpy,signal,sys;signal.alarm(165);sys.argv=['recovery_data.py','restore'];"
                    "runpy.run_path('/usr/local/lib/zentauri/recovery_data.py',run_name='__main__')"],
                    timeout=180,stdin=stream,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env=rec.ENV,check=True)
            count+=1
        elif key.startswith("container:"):
            image=entry["data"]["image"]
            require(re.fullmatch(r"sha256:[a-f0-9]{64}",image))
            with rec.backup.regular_file(path) as stream,tarfile.open(fileobj=stream,mode="r:") as archive:
                files={m.name.removeprefix("./"):m for m in archive if m.isfile()}
                manifest=files["manifest.json"]
                require(manifest.size<1024*1024)
                images=json.load(archive.extractfile(manifest))
                # Containerd stores an index digest in the commit response. The
                # Docker archive manifest references its platform config instead.
                require(images and len(images)<=100)
                for row in images:
                    config=files[row["Config"]]
                    require(config.size<8*1024*1024 and all(layer in files for layer in row["Layers"]))
                    payload=archive.extractfile(config).read()
                    require(hashlib.sha256(payload).hexdigest() in config.name)
                    require(len(json.loads(payload)["rootfs"]["diff_ids"])==len(row["Layers"]))
        elif key.startswith("network:"):
            require(entry["data"]["Driver"]=="bridge")
        elif key.startswith("stack:") and entry["data"]:
            require(entry["data"]["project"]["name"]==key.split(":",1)[1])
    return count


def drill(args,scheduled=False):
    data=state()
    key=data["schedule"]["key"] if scheduled else args["key"]
    require(isinstance(key,str) and key.startswith(("container:","stack:")) and len(key)<=280)
    evidence=dict(id="",key=key,time=int(time.time()),passed=False,filesystems=0,
                  message="No matching recovery point. Save a complete application first.")
    try:
        host=rec.Host()
        backups,_=points()
        current=closure(host.items,key) if key in host.items else []
        for point in backups:
            if not scheduled and point["id"]!=args.get("id"):
                continue
            rows={row["key"]:row for row in point["items"]}
            if key not in rows:
                continue
            evidence["id"]=point["id"]
            keys=closure(rows,key)
            if set(current)-set(keys):
                evidence["message"]="This point omits a current dependency. Capture a fresh unit."
                if scheduled:
                    continue
                break
            evidence["message"]="Drill failed. Check image structure, checksums and the 256 MiB temporary restore limit per folder or volume."
            with (rec.STORE/".lock").open("a") as lock:
                fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
                evidence["filesystems"]=rehearse(host,rec.manifest(point["id"]),keys)
            evidence["passed"]=True
            evidence["message"]="Archive checks passed. Data restored to isolated temporary storage."
            if any(rows[k]["warnings"] for k in keys):
                evidence["message"]+=" External resources were excluded."
            break
    except Exception:
        pass
    data["evidence"]=[evidence,*data["evidence"]][:100]
    persist(data)
    return evidence


def run(op,args):
    if op=="tick":return tick()
    if op=="status":return status()
    if op=="scheduled":return drill({},True)
    return {"guard":guard,"verify":verify,"measure":measure,"move":move,"health":health,
            "retire":retire,"policy":policy,"resume":resume,"result":result,"schedule":schedule,"drill":drill}[op](args)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        output=run(sys.argv[1],json.load(sys.stdin))
    except Problem as e:
        output=dict(error=str(e))
    except Exception:
        output=dict(error=PROBLEM)
    print(json.dumps(output))

