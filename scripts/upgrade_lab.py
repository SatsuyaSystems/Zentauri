"""Local-only upgrade rehearsal. No web-provided image, command, path or URL."""
import json
import re
import subprocess
import sys
import tarfile
import time
from urllib.parse import quote
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent))
import recovery as rec
from recovery import require, Problem
import operations

ID = re.compile("[a-f0-9]{64}")
DIGEST = re.compile("sha256:[a-f0-9]{64}")
LIMIT = 256 * 1024**2
STALE = "Container or local image changed. Run a new test."
BROKEN = "The offline clone failed. Check image availability, shell, startup requirements and memory limits."


def inspect(cid):
    require(isinstance(cid,str) and ID.fullmatch(cid), STALE)
    c = rec.api("containers/"+cid+"/json")
    cfg, host = c["Config"], c["HostConfig"]
    labels = cfg.get("Labels") or {}
    require(c["Id"] == cid and c["State"]["Running"] and not host.get("Privileged")
            and not host.get("AutoRemove") and host.get("NetworkMode") != "host"
            and not (set(labels) & {"com.docker.compose.project","com.docker.swarm.service.id",
                                    "com.docker.swarm.service.name","io.zentauri.protected"})
            and not c["Name"].startswith(("/zentauri-rollback-", "/zentauri-stage-")),
            "Choose a running, unprotected standalone container outside host networking.")
    return c


def command(*args, **kwargs):
    return subprocess.run([*rec.DOCKER,*args], env=rec.ENV, check=True, timeout=90,
                          stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,**kwargs)


def safe_mounts(c, image):
    paths = {}
    total = set((image.get("Volumes") or {}).keys())
    for mount in c.get("Mounts",[]):
        path = mount["Destination"]
        require(re.fullmatch(r"/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_.-]+)*", path)
                and ".." not in path.split("/") and "." not in path.split("/")
                and path.split("/")[1] not in ("varrun","bin","sbin","usr","proc","sys","dev","etc","run","root","tmp")
                and not (path == "/var" or path.startswith("/var/run"))
                and not any(path.startswith(k+"/") or k.startswith(path+"/") for k in paths),
                "Nested, system or nonstandard mount destinations are unsupported.")
        kind = mount["Type"]
        if kind == "volume":
            vol = rec.api("volumes/"+quote(mount["Name"],safe=""))
            require(vol["Driver"] == "local" and not vol.get("Options"), "Only plain local volumes can be copied.")
        else:
            require(kind == "bind" and rec.eligible_folder(mount["Source"]),
                    "Only managed app/game data folders and local volumes can be copied.")
        paths[path] = kind
    require(len(paths)<=4 and total.issubset(paths), "Unmatched image volumes or more than four mounts.")
    return list(paths)


def candidate(args):
    c = inspect(args["id"])
    config = c["Config"]
    ref = config["Image"]
    try:
        image = rec.api("images/"+quote(ref,safe="/:@")+"/json")
    except Exception:
        raise Problem("Pull the candidate tag into the local image store first.") from None
    require(DIGEST.fullmatch(image["Id"]) and not rec.protected(image["Config"].get("Labels")),
            "Protected images cannot be rehearsed.")
    trigger = args.get("trigger","process")
    port, path = args.get("port",80), args.get("path","/")
    require(trigger in ("process","http","tcp") and type(port) is int and 1<=port<=65535
            and isinstance(path,str) and re.fullmatch(r"/[a-zA-Z0-9._/-]{0,255}",path) and "//" not in path,
            "Choose a local port and a plain HTTP path.")
    report = dict(id=c["Id"],name=c["Name"].lstrip("/"),image=image["Id"],previous=c["Image"],
                  trigger=trigger,port=port,path=path,reference=ref,
                  fingerprint=rec.digest([c["Id"],config,c["HostConfig"],c["NetworkSettings"],
                                          sorted(c["Mounts"],key=lambda m:m["Destination"]),
                                          c["State"]["StartedAt"]]))
    return c, image, report


def stream(source, target, path, budget):
    # The source archive stays in memory. Emit only regular files and directories.
    read = [*rec.DOCKER,"cp",source+":"+path+"/.","-"]
    write = [*rec.DOCKER,"exec","-i",target,"tar","-xf","-","-C",path]
    with subprocess.Popen(read,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=rec.ENV) as reader, \
         subprocess.Popen(write,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL,env=rec.ENV) as writer:
        try:
            with tarfile.open(fileobj=reader.stdout,mode="r|") as inp, \
                 tarfile.open(fileobj=writer.stdin,mode="w|") as out:
                for entry in inp:
                    name = entry.name
                    if name in (".","./") and entry.isdir():
                        continue
                    require(not name.startswith("/") and ".." not in name.split("/")
                            and (entry.isfile() or entry.isdir()) and not entry.sparse
                            and entry.size>=0, "Mount contains unsupported links or special files.")
                    budget[0] += entry.size
                    budget[1] += 1
                    require(budget[0] <= LIMIT and budget[1] <= 20000,
                            "The rehearsal copy exceeds 256 MiB or 20,000 entries.")
                    clean = tarfile.TarInfo(name)
                    clean.mode = 0o700 if entry.isdir() else 0o600
                    clean.type = entry.type
                    clean.size = entry.size
                    out.addfile(clean, inp.extractfile(entry) if entry.isfile() else None)
            writer.stdin.close()
            reader.stdout.read()
            require(reader.wait(10)==0 and writer.wait(10)==0, BROKEN)
        finally:
            for proc in (writer,reader):
                if proc.poll() is None:
                    proc.kill()


def check(cid, report, timeout=45):
    start=time.monotonic()
    message="Waiting for startup"
    while time.monotonic()-start<timeout:
        time.sleep(1)
        c = rec.api("containers/"+cid+"/json")
        state = c["State"]
        if not state["Running"] or c["RestartCount"] or c["Image"]!=report["image"]:
            return False, "Container stopped, restarted or changed image."
        health=(state.get("Health") or {}).get("Status")
        if health and health!="healthy":
            message="Docker health check: "+health
            continue
        if report["trigger"]=="process":
            if time.monotonic()-start>=4:
                return True, "Docker health check passed." if health else "Process stable for four seconds."
        else:
            probe=operations.probe(report,c)
            message=probe["message"]
            if probe["ok"] and time.monotonic()-start>=2:
                return True,message
    return False, message


def clone_body(c, image, args):
    cfg = c["Config"]
    current = rec.api("images/"+c["Image"]+"/json")["Config"]
    default = image["Config"]
    def merged(field):
        return default.get(field) if current.get(field)==cfg.get(field) else cfg.get(field)
    argv=(merged("Entrypoint") or [])+(merged("Cmd") or [])
    require(argv and all(isinstance(s,str) for s in argv), BROKEN)
    env=[v for v in cfg.get("Env") or [] if v not in (current.get("Env") or [])]
    mounts=safe_mounts(c,default)
    require(args.get("copy") is True,"Approve the temporary data copy first.")
    tmpfs={m:"rw,nosuid,nodev,noexec,size=256m,mode=1777" for m in mounts}
    tmpfs["/tmp"]="rw,nosuid,nodev,noexec,size=64m,mode=1777"
    host=dict(NetworkMode="none",ReadonlyRootfs=True,CapDrop=["ALL"],
              SecurityOpt=["no-new-privileges:true"],Memory=768*1024**2,NanoCpus=1000000000,
              PidsLimit=128,Tmpfs=tmpfs,LogConfig={"Type":"none","Config":{}})
    # Wait until all source copies have been checked. The watchdog also
    # terminates an orphaned test if the controller exits unexpectedly.
    script="""i=0
while [ ! -e /tmp/.start ]; do
  sleep 1
  i=$((i+1))
  [ "$i" -lt 240 ] || exit 1
done
"$@" &
pid=$!
(sleep 120; kill -KILL "$pid" 2>/dev/null || true) &
wait "$pid"
"""
    user=merged("User") or "65534:65534"
    if user.split(":")[0] in ("0","root"):
        user="65534:65534"
    body=dict(Image=image["Id"],Env=env,User=user,
              WorkingDir=merged("WorkingDir") or "/",Entrypoint=["/bin/sh","-ec",script,"rehearsal"],Cmd=argv,
              HostConfig=host,Labels={"io.zentauri.protected":"true","io.zentauri.rehearsal":c["Id"]})
    health=merged("Healthcheck")
    if health:
        body["Healthcheck"]=health
    return body, mounts


def rehearse(args):
    c, image, report = candidate(args)
    require(args.get("confirmName")==report["name"],"Confirm the source container name.")
    body, mounts = clone_body(c, image, args)
    rec.emit(progress="Creating a disposable offline clone…")
    cid = rec.api("containers/create",body)["Id"]
    require(ID.fullmatch(cid),BROKEN)
    budget=[0,0]
    try:
        clone=rec.api("containers/"+cid+"/json")
        require(clone["HostConfig"]["NetworkMode"]=="none" and not clone["HostConfig"]["Privileged"]
                and not clone["HostConfig"].get("PortBindings")
                and all(m["Type"]=="tmpfs" for m in clone["Mounts"]),BROKEN)
        command("start",cid)
        for path in mounts:
            rec.emit(progress="Copying data to disposable memory…")
            stream(c["Id"],cid,path,budget)
        command("exec",cid,"touch","/tmp/.start")
        rec.emit(progress="Checking startup and application readiness…")
        passed,message=check(cid,report)
        return dict(report,passed=passed,message=message,copied=budget[0],entries=budget[1],mounts=len(mounts))
    finally:
        command("rm","-fv",cid)


def main(op,args):
    if op=="trial":
        return rehearse(args)
    if op=="verify":
        _,_,current=candidate(args)
        require(current=={key:args[key] for key in current}, STALE)
        return dict(ok=True)
    if op=="ready":
        require(ID.fullmatch(args["replacement"]))
        passed,message=check(args["replacement"],args)
        return dict(ok=passed,message=message)
    raise Problem(STALE)


if __name__=="__main__":
    try:
        rec.emit(**main(sys.argv[1],json.load(sys.stdin)))
    except Problem as e:
        rec.emit(error=str(e))
    except Exception:
        rec.emit(error=BROKEN)
