"""Opt-in local test. Pass a cached Zentauri image, e.g. zentauri:5.0.0."""
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile


def fixture():
    image = sys.argv[1]
    assert re.fullmatch("zentauri:[a-z0-9.-]+",image)
    with tempfile.TemporaryDirectory(prefix="zentauri-resilience-") as root:
        mount=Path(root)/"drive"
        mount.mkdir()
        (mount/"a").write_bytes(b"a"*4096)
        (mount/"b").write_bytes(b"a"*4096)
        (Path(root)/"apps"/"demo"/"data").mkdir(parents=True)
        os.chmod(Path(root)/"apps",0o770)
        (Path(root)/"apps"/"demo"/"data"/"keep").write_text("copy")
        (Path(root)/"storage"/"moved").mkdir(parents=True)
        os.chmod(root,0o770)
        command = ["docker","--context","default","run","--group-add="+str(os.getgid()),"--rm","--pull=never","--read-only",
                   "--tmpfs=/data:rw,noexec,nosuid,nodev,size=512m","--tmpfs=/tmp:size=8m",
                   "--memory=1g","--cpus=1","--cap-drop=ALL","--network=none",
                   "--label=io.zentauri.protected=true","--security-opt=no-new-privileges:true",
                   "--mount","type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock",
                   "--mount","type=bind,src="+root+",dst=/fixture",
                   "--mount","type=bind,src="+str(Path(__file__).resolve().parent)+",dst=/tests,readonly",
                   "--entrypoint=python3",image,"-IB","/tests/test_resilience_docker.py","inside",root]
        subprocess.run(command,check=True)


def check():
    sys.path.insert(0,"/tests")
    import resilience as r
    from recovery import docker as d
    assert not list(Path("/data").iterdir()) and Path("/fixture").is_mount()
    root = sys.argv[2]
    assert re.fullmatch(r"/tmp/zentauri-resilience-[\w-]+",root)
    name = "zt-resilience-"+secrets.token_hex(6)
    os.umask(0o077)
    r.rec.write(r.ROOT/"installation.key",secrets.token_bytes(32))
    image=r.ops.read("/containers/"+r.ops.socket.gethostname()+"/json")["Image"]
    mount=Path("/fixture/drive")
    path=root+"/drive"
    row=r.guard(dict(verb="probe",path=path))
    request=dict(path=path,confirm=path,identity=row["identity"],kind="local")
    r.guard(dict(verb="save",**request))
    r.verify(dict(paths=[path+"/app/data"]))
    mount.rename(mount.with_name("detached"))
    r.verify(dict(paths=[root+"/unrelated"]))
    for point in ["gone","other"]:
        if point=="other": mount.mkdir()
        try:
            r.verify(dict(paths=[path+"/app"]))
            raise AssertionError("Expected verification failure")
        except r.Problem:
            pass
    mount.rmdir()
    mount.with_name("detached").rename(mount)
    r.verify(dict(paths=[path]))
    print("PASS drive identity, detached/changed storage, unrelated storage",flush=True)
    created=[]
    try:
        # Only the test module resolves the source below our temporary fixture.
        r.APP_ROOT=root+"/apps"
        moved=name+"-move"
        destination=root+"/storage/moved"
        folder=root+"/storage"
        proof=r.guard(dict(verb="probe",path=folder))
        r.guard(dict(verb="save",path=folder,confirm=folder,identity=proof["identity"],kind="local"))
        # A unique Compose label must agree with the source directory name.
        (Path("/fixture/apps/demo")).rename(Path("/fixture/apps")/moved)
        source=r.APP_ROOT+"/"+moved+"/data"
        fixture=d("create","--pull=never","--network=none","--label=io.zentauri.protected=false",
                  "--label",r.rec.PROJECT+"="+moved,"--name",moved,"--mount","type=bind,src="+source+",dst=/sample",
                  "--entrypoint=sh",image,"-c","exit 0")
        created.append(("container","rm","-f",moved))
        receipt=r.move(dict(name=moved,ids=[fixture],confirm=moved,destination=destination))
        assert receipt["files"]==1 and receipt["bytes"]==4
        assert (Path("/fixture/storage/moved/data/keep")).read_text()=="copy"
        assert (Path("/fixture/apps")/moved/"data"/"keep").read_text()=="copy"
        assert not r.health(dict(name=moved,destination=destination))["healthy"]
        print("PASS stopped application copy, content verification, retirement blocked",flush=True)
        d("network","create",name)
        created.append(("network","rm",name))
        d("volume","create",name)
        created.append(("volume","rm",name))
        cid=d("run","-d","--init","--pull=never","--name",name,"--network",name,"--cpus=0.25",
              "--label=io.zentauri.protected=false","--label",r.rec.PROJECT+"="+name,"--mount","type=bind,src="+path+",dst=/sample,readonly",
              "--mount","type=volume,src="+name+",dst=/store","--entrypoint=sh",image,
              "-c","printf baseline >/store/state; exec sleep 3600")
        created.append(("container","rm","-f",name))
        r.verify(dict(ids=[cid]))
        m=r.measure(dict(id=cid,path=path,duplicates=True))
        assert not m["partial"] and m["duplicates"][0]["count"]==2
        r.policy(dict(id=cid,confirm=name,when="loop",limit=1))
        assert r.tick()["repairs"]==[]
        r.policy(dict(id=cid,confirm=name,when="off"))
        print("PASS application measurement, identical file detection and opt-in rule",flush=True)
        app=next(a for a in r.status()["apps"] if a["key"]=="stack:"+name)
        assert sorted(app["keys"])==sorted([prefix+":"+name for prefix in ("stack","container","network","volume")])
        assert app["warnings"] and app["point"] is None
        def job(action,id=""):
            args=dict(keys=app["keys"],label="Disposable test",action=action,id=id)
            plan=r.rec.request("recovery.plan",args)
            return r.rec.request("recovery.apply",dict(args,review=plan["review"],confirm=True))
        uid=job("capture")["id"]
        d("exec",name,"sh","-c","printf changed >/store/state")
        rehearsal=r.drill(dict(key=app["key"],id=uid))
        if not rehearsal["passed"]: r.rehearse(r.rec.Host(),r.rec.manifest(uid),app["keys"])
        assert rehearsal["passed"] and rehearsal["filesystems"]==1,rehearsal["message"]
        assert d("exec",name,"cat","/store/state")=="changed"
        print("PASS isolated restore drill, live files unchanged",flush=True)
        result=next(a for a in r.status()["apps"] if a["key"]==app["key"])
        assert result["point"]["id"]==uid and not result["missing"]
        job("restore",uid)
        assert d("exec",name,"cat","/store/state")=="baseline"
        r.guard(dict(verb="remove",**request))
        print("PASS application coverage and multi-resource restore",flush=True)
    finally:
        saved=set()
        for item in r.points()[0]:
            entry=r.rec.manifest(item["id"])["records"].get("container:"+name)
            if entry:saved.add(entry["data"]["image"])
        for args in reversed(created):
            d(*args)
        for ref in saved:
            try: d("image","rm","--no-prune",ref)
            except subprocess.CalledProcessError: pass


if __name__=="__main__":
    if sys.argv[1]=="inside": check()
    else: fixture()

