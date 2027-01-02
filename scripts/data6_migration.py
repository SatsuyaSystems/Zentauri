"""Portable app recovery points. Never execute, mount or activate incoming content."""
import copy
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import tempfile
import tarfile
import time
from types import SimpleNamespace

import sys
sys.path.insert(0,str(Path(__file__).resolve().parent))
import archives
import backup
import recovery as rec
from recovery import require, Problem

PACKAGES=rec.STORE/"transfers"
TAG="zentauri-app-v1"
PORTABLE={"container","volume","stack","folder","network"}


def checkpoint(event):
    # Reuse the normal verified installation points and the normal Restore flow.
    host=SimpleNamespace(items={rec.MANAGER:rec.item("installation","zentauri","Configuration before "+event)},
                         raw={rec.MANAGER:None})
    uid=rec.capture(host,[rec.MANAGER],"Before "+event)
    rec.verify(rec.manifest(uid),[rec.MANAGER])
    return dict(id=uid)


def points():
    result=[]
    for path in rec.STORE.iterdir():
        if re.fullmatch(rec.ID,path.name):
            try:result.append(rec.summary(rec.manifest(path.name)))
            except (OSError,ValueError,TypeError,KeyError,Problem):continue
    return sorted(result,key=lambda d:-d["time"])


def differences(a):
    if a.get("mode")=="archive":
        rec.private_dir(archives.BASE)
        env=archives.connection(a)
        snaps=archives.timeline(env)["snapshots"]
        ids=[a.get(n,"") for n in ("id","other")]
        require(ids[0]!=ids[1] and set(ids)<={s["id"] for s in snaps},"Choose two snapshots.")
        rows=[]
        with tempfile.TemporaryFile(dir=archives.BASE) as result:
            archives.restic(env,"diff","--json",*ids,output=result)
            result.seek(0)
            for raw in result:
                entry=json.loads(raw)
                if entry.get("message_type")=="change":
                    rows.append(dict(path=entry["path"],change=entry["modifier"]))
                    if len(rows)>500:break
        return dict(rows=rows[:500],more=len(rows)>500)
    left,right=[rec.manifest(a[n])["records"] for n in ("id","other")]
    rows=[]
    for key in sorted(left.keys()|right.keys()):
        if left.get(key)==right.get(key):continue
        reason="Added" if key not in left else "Removed" if key not in right else "Changed"
        rows.append(dict(path=key,change=reason))
    return dict(rows=rows,more=False)


def files(a,extract):
    doc=rec.manifest(a["id"])
    key=a["key"]
    require(key.startswith(("folder:","volume:")) and key in doc["records"],"Choose a folder or volume.")
    rec.verify(doc,[key])
    out=[]
    query=a.get("search","").casefold()
    require(len(query)<=256)
    with backup.regular_file(rec.STORE/doc["id"]/rec.digest(key)) as raw,tarfile.open(fileobj=raw,mode="r|gz") as archive:
        for member in archive:
            path=Path(member.name)
            if (not member.isreg() or not path.parts or path.is_absolute() or ".." in path.parts
                    or not str(path).isprintable() or len(str(path))>2048):continue
            if extract:
                if str(path)!=a.get("path"):continue
                root=rec.STORE/"recovered-files"
                rec.private_dir(root)
                dest=root/(secrets.token_hex(12)+"-"+re.sub(r"[^a-zA-Z0-9._-]","_",path.name)[:100])
                with tempfile.TemporaryDirectory(dir=root) as work:
                    tmp=Path(work)/"file"
                    with archive.extractfile(member) as source,backup.private_file(tmp) as output:
                        shutil.copyfileobj(source,output,1024**2)
                    require(tmp.stat().st_size==member.size)
                    backup.publish(tmp,dest)
                return dict(path="/srv/zentauri/"+str(dest.relative_to(rec.ROOT)),size=member.size)
            if query in str(path).casefold():
                if len(out)==300:return dict(files=out,more=True)
                out.append(dict(path=str(path),size=member.size))
    require(not extract,"Select an existing regular file.")
    return dict(files=out,more=False)


def validate(doc):
    records=doc["records"]
    keys=set()
    ports={}
    folders=[]
    require(doc["format"]==1 and len(records)<=500 and any(k.startswith("container:") for k in records),
            "Choose a recovery point with at least one container and all its dependencies.")
    for row in doc["items"]:
        kind,name,key=row["kind"],row["name"],row["key"]
        require(kind in PORTABLE and key==kind+":"+name and key not in keys and key in records,
                "Application exports exclude controller state. Capture that in an encrypted full archive.")
        keys.add(key)
        require(not row["warnings"] or kind=="stack","Back up all dependencies. External bind mounts and custom networks are unsupported.")
        require(set(row["deps"])<=records.keys(),"This point is incomplete. Include all dependencies when creating it.")
        payload=records[key]
        require(("sha256" in payload)==(kind in {"container","folder","volume"}))
        if kind=="folder":
            require(rec.eligible_folder(name))
            folders.append(name)
        else:
            require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*",name))
        if kind!="container":continue
        data=payload["data"]
        host=data["host"]
        require(not host.get("Privileged") and not host.get("Devices") and not host.get("VolumesFrom")
                and not host.get("CapAdd") and not rec.protected(data["config"].get("Labels"))
                and all(host.get(k)!="host" for k in ("NetworkMode","PidMode","IpcMode")),
                "Privileged containers, extra capabilities, host namespaces and devices are not portable.")
        for mount in data["mounts"]:
            if mount["Type"]=="volume":require("volume:"+mount["Name"] in records)
            elif mount["Type"]=="bind":require("folder:"+mount["Source"] in records,"Include every managed data folder.")
            else:require(mount["Type"]=="tmpfs")
        for target,rules in (host.get("PortBindings") or {}).items():
            for n,rule in enumerate(rules or []):
                if str(rule.get("HostPort","")).isdigit():
                    ports[f"{name}/{target}/{n}"]=dict(ip=rule.get("HostIp",""),port=str(rule["HostPort"]))
    require(keys==records.keys())
    return dict(ports=ports,folders=folders)


def rewrite(doc,a):
    config=validate(doc)
    paths={k:v for k,v in a.get("folders",{}).items() if k!=v}
    ports={k:str(v) for k,v in a.get("ports",{}).items() if str(v)!=config["ports"].get(k,{}).get("port")}
    require(paths.keys()<=set(config["folders"]) and all(rec.eligible_folder(v) for v in paths.values()),
            "Use dedicated directories under /srv/zentauri/apps or /srv/zentauri/games.")
    require(len({paths.get(p,p) for p in config["folders"]})==len(config["folders"]),"Each data folder needs its own path.")
    require(ports.keys()<=config["ports"].keys() and all(re.fullmatch("[1-9][0-9]{0,4}",v) and int(v)<=65535 for v in ports.values()),
            "Use host ports between 1 and 65535.")
    if not paths and not ports:return
    require(a.get("runtimeOnly") is True,"A remapped stack requires a runtime-only import.")
    keys={"folder:"+k:"folder:"+v for k,v in paths.items()}
    for row in doc["items"]:
        current=doc["records"][row["key"]]
        row["key"]=keys.get(row["key"],row["key"])
        row["deps"]=[keys.get(k,k) for k in row["deps"]]
        if row["kind"]=="folder":row["name"]=paths.get(row["name"],row["name"])
        if row["kind"]=="stack":
            current["data"]=None
            row.update(detail="Runtime only",warnings=["Recreate the Compose definition with the new paths and ports."])
        if row["kind"]!="container":continue
        data=current["data"]
        host=data["host"]
        for mount in data["mounts"]+(host.get("Mounts") or []):
            if mount.get("Type")=="bind":mount["Source"]=paths.get(mount["Source"],mount["Source"])
        if host.get("Binds"):
            def mapped(v):
                first,sep,last=v.partition(":")
                return paths.get(first,first)+sep+last
            host["Binds"]=[mapped(v) for v in host["Binds"]]
        for target,rules in (host.get("PortBindings") or {}).items():
            for n,rule in enumerate(rules or []):
                key=f"{row['name']}/{target}/{n}"
                if key in ports:rule["HostPort"]=ports[key]
    doc["records"]={keys.get(k,k):v for k,v in doc["records"].items()}
    validate(doc)


def package(a,preview):
    name=a.get("repository","")
    require(archives.SAFE.fullmatch(name),"Enter a lowercase package name, 1–48 characters.")
    rec.private_dir(PACKAGES)
    path=PACKAGES/name
    require(path.resolve()==path)
    rec.private_dir(archives.BASE)
    env=archives.connection(dict(a,target="local"))
    env["RESTIC_REPOSITORY"]=str(path)
    if not preview:require(a.get("confirm")==name,"Type the package name to confirm.")
    if not preview and a["action"]=="export":
        doc=rec.manifest(a["id"])
        validate(doc)
        require(not path.exists(),"Choose a new package name.")
        with tempfile.TemporaryDirectory(dir=PACKAGES) as work,tempfile.TemporaryDirectory(dir=PACKAGES) as private:
            src=Path(work)
            archives.copy_point(doc["id"],src)
            src=src/doc["id"]
            # The original signature only validates on the source. Never export its key.
            (src/"manifest.json").unlink()
            rec.write(src/"manifest.json",rec.encode(doc))
            dest=Path(private)/"repo"
            env["RESTIC_REPOSITORY"]=str(dest)
            archives.restic(env,"init","--repository-version","2")
            archives.restic(env,"backup","--host","zentauri","--tag",TAG,".",cwd=src)
            archives.restic(env,"check","--read-data")
            backup.publish(dest,path)
        return dict(fingerprint=rec.digest(doc),path="/srv/zentauri/"+str(path.relative_to(rec.ROOT)),
                    message="Encrypted package verified. Keep its fingerprint and passphrase separately.")
    require(path.is_dir(),"Copy the complete package directory to this host first.")
    # Restic repositories must never follow a link to another local resource.
    for root,dirs,entries in os.walk(path,followlinks=False):
        for d in dirs:require(not (Path(root)/d).is_symlink())
        for v in entries:
            file=Path(root)/v
            require(not file.is_symlink() and file.is_file() and file.stat().st_nlink==1)
    snaps=json.loads(archives.restic(env,"snapshots","--json","--tag",TAG))
    require(len(snaps)==1 and archives.FULL.fullmatch(snaps[0]["id"]),"Choose an application package.")
    sid=snaps[0]["id"]
    with tempfile.TemporaryFile(dir=PACKAGES) as tmp:
        archives.restic(env,"dump",sid,"/manifest.json",output=tmp)
        require(tmp.tell()<16*1024**2,"Package manifest too large.")
        tmp.seek(0)
        doc=json.load(tmp)
    require(hmac.compare_digest(rec.digest(doc),a.get("fingerprint","")),
            "Fingerprint mismatch. Use the original fingerprint supplied by the source administrator.")
    config=validate(doc)
    if preview:return dict(**config,**rec.summary(doc))
    require(a.get("action")=="import" and a.get("trusted") is True,"Confirm you trust the original host and images.")
    staged=copy.deepcopy(doc)
    rewrite(staged,a)
    staged.update(id=secrets.token_hex(16),label=("Imported · "+name),time=int(time.time()),size=0)
    with tempfile.TemporaryDirectory(dir=rec.STORE) as work:
        base=Path(work)
        for old,new in zip(doc["items"],staged["items"]):
            entry=doc["records"][old["key"]]
            if "sha256" not in entry:continue
            out=base/rec.digest(new["key"])
            with backup.private_file(out) as dest:
                archives.restic(env,"dump",sid,"/"+rec.digest(old["key"]),output=dest)
            require(rec.checksum(out)==entry["sha256"])
            staged["size"]+=out.stat().st_size
        rec.write(base/"manifest.json",rec.encode(dict(staged,signature=rec.signature(staged))))
        backup.publish(base,rec.STORE/staged["id"])
    return dict(id=staged["id"],message="Recovery point staged. Review it in Backups before restoring any workloads.")


def run(op,a):
    rec.private_dir(rec.STORE)
    if op=="checkpoint":return checkpoint(a["event"])
    if op=="data6.migrations":return dict(points=points(),targets=archives.targets())
    if op=="data6.diff":return differences(a)
    if op in ("data6.browse","data6.extract"):return files(a,op=="data6.extract")
    if op in ("data6.preview","data6.transfer"):return package(a,op=="data6.preview")
    raise Problem("Unknown migration operation.")



def offline(source,target,uid,password):
    """Run only from the installer inside a disposable, offline helper."""
    backup.directory(source)
    backup.directory(target)
    require(not any(target.iterdir()),"Choose an empty controller directory.")
    if uid:
        require(archives.FULL.fullmatch(uid) and 12<=len(password.encode())<=256,
                "Provide the full 64-character snapshot ID and passphrase.")
    with tempfile.TemporaryDirectory(dir=target) as tmp:
        stage=Path(tmp)/"prepared"
        stage.mkdir(mode=0o700)
        if uid:
            env=dict(PATH=os.environ["PATH"],HOME="/tmp",RESTIC_REPOSITORY=str(source),
                     RESTIC_PASSWORD=password,GOMAXPROCS="2")
            snapshots=json.loads(archives.restic(env,"--no-lock","snapshots","--json","--tag",archives.TAG))
            require(uid in {s["id"] for s in snapshots},"This snapshot is not in the supplied repository.")
            source=Path(tmp)/"snapshot"
            archives.restic(env,"--no-lock","restore","--verify",uid,"--target",str(source))
        archives.prepare(source,stage)
        if (source/"databases").is_dir():
            out=stage/"recovery-points"
            rec.private_dir(out)
            shutil.copytree(source/"databases",out/"offline-databases")
            shutil.copyfile(source/"zentauri.json",out/"offline-manifest.json")
        for child in sorted(stage.iterdir(),key=lambda p:p.name=="access.json"):
            child.rename(target/child.name)
    backup.check_state(target)


if __name__=="__main__":
    os.umask(0o077)
    try:
        require(sys.argv[1:]==["prepare"] and not Path("/var/run/docker.sock").exists())
        offline(Path("/source"),Path("/restore"),sys.stdin.readline().rstrip("\n"),sys.stdin.readline().rstrip("\n"))
    except Exception:
        sys.exit("Offline verification failed. Check image version, source, permissions, snapshot ID, passphrase and disk space.")
    print("Verified controller and recovery points prepared.")

