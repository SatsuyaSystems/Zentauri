"""Opt-in real application round trip. Only this test's labeled container and volume are used."""
from pathlib import Path
import os
import re
import secrets
import subprocess
import sys
import time
from types import SimpleNamespace

LABEL="io.zentauri.transfer-test"


def docker(*args):
    return subprocess.check_output(["docker","--context","default",*args],text=True,timeout=240).strip()


def fixture(app):
    assert re.fullmatch("zentauri:[a-z0-9.-]+",app)
    name="zt-transfer-"+secrets.token_hex(10)
    tag=LABEL+"="+name
    assert not docker("ps","-aq","--filter","name="+name)
    assert not docker("volume","ls","-q","--filter","name="+name)
    assert docker("volume","create","--label",tag,name)==name
    try:
        cid=docker("run","--pull=never","--network=none","--cpus=.5","--memory=128m","-d",
                   "--name",name,"--label",tag,"--mount","type=volume,src="+name+",dst=/data","redis:7-alpine")
        assert re.fullmatch("[a-f0-9]{64}",cid)
        time.sleep(1)
        assert docker("exec",cid,"redis-cli","set","example","verified")=="OK"
        assert docker("exec",cid,"redis-cli","save")=="OK"
        docker("stop",cid)
        subprocess.run(["docker","--context","default","run","--rm","--network=none","--read-only","--cap-drop=ALL",
           "--cpus=1","--memory=768m","--security-opt=no-new-privileges","--tmpfs=/data:rw,size=384m","--tmpfs=/tmp:size=64m",
           "--mount","type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock",
           "--mount","type=bind,src="+str(Path(__file__).resolve().parent)+",dst=/tests,readonly",
           "--entrypoint=python3","--pull=never",app,"-IB","/tests/test_data6_transfer.py","inside",cid,name],
           check=True,timeout=235)
        restored=docker("ps","-aq","--no-trunc","--filter","label="+tag)
        assert re.fullmatch("[a-f0-9]{64}",restored) and restored!=cid
        docker("start",restored)
        time.sleep(1)
        assert docker("exec",restored,"redis-cli","get","example")=="verified"
        print("PASS encrypted app transfer, live Redis data, image layer, new installation key and staged restore")
    finally:
        for cid in docker("ps","-aq","--filter","label="+tag).splitlines():
            docker("rm","-fv",cid)
        if docker("volume","ls","-q","--filter","label="+tag)==name:
            docker("volume","rm",name)
        for image in docker("image","ls","-q","--filter","label="+tag).splitlines():
            docker("image","rm","--no-prune",image)


def transfer(cid,name):
    sys.path.insert(0,"/usr/local/lib/zentauri")
    import data6_migration as m
    import recovery as r
    assert re.fullmatch("zt-transfer-[a-f0-9]{20}",name) and re.fullmatch("[a-f0-9]{64}",cid)
    os.umask(0o077)
    assert not any(r.ROOT.iterdir())
    r.write(r.ROOT/"installation.key",secrets.token_bytes(32))
    r.private_dir(r.STORE)
    image=r.api("containers/"+os.uname().nodename+"/json")["Image"]
    c=r.api("containers/"+cid+"/json")
    v=r.api("volumes/"+name)
    assert c["Config"]["Labels"][LABEL]==name==v["Labels"][LABEL]
    assert c["Name"]=="/"+name and c["HostConfig"]["NetworkMode"]=="none"
    assert len(c["Mounts"])==1 and c["Mounts"][0]["Name"]==name
    vol=r.item("volume",name,"fixture")
    service=r.item("container",name,"fixture",[vol["key"]])
    host=SimpleNamespace(image=image,items={vol["key"]:vol,service["key"]:service},
                         raw={vol["key"]:v,service["key"]:c})
    keys=list(host.items)
    uid=r.capture(host,keys,"Test")
    a=dict(id=uid,repository=name,password=secrets.token_urlsafe(27),confirm=name,action="export")
    fingerprint=m.package(a,False)["fingerprint"]
    (r.ROOT/"installation.key").rename(r.ROOT/"old-key")
    r.write(r.ROOT/"installation.key",secrets.token_bytes(32))
    staged=m.package(dict(a,action="import",trusted=True,fingerprint=fingerprint),False)
    doc=r.manifest(staged["id"])
    r.verify(doc,keys)
    assert c["State"]["Running"] is False
    r.docker("rm",cid)
    assert r.api("volumes/"+name)["Labels"][LABEL]==name
    r.docker("volume","rm",name)
    assert not r.docker("volume","ls","-q","--filter","name="+name)
    r.apply_restore(SimpleNamespace(image=image,items={}),keys,doc,{})


if __name__=="__main__":
    if sys.argv[1]=="inside":transfer(*sys.argv[2:])
    else:fixture(sys.argv[1])
