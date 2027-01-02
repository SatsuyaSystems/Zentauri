"""Run in a disposable controller image with empty /data and no Docker socket."""
from pathlib import Path
import json
import secrets
import sys
import os

sys.path.insert(0,str(Path(__file__).resolve().parent))
import data6_migration as m
import recovery as r
import recovery_data
import archives


def reject(fn):
    try:fn()
    except r.Problem:return
    raise AssertionError("Expected refusal")


def test():
    assert not Path("/var/run/docker.sock").exists() and r.ROOT==Path("/data") and not any(r.ROOT.iterdir())
    os.umask(0o077)
    r.write(r.ROOT/"installation.key",secrets.token_bytes(32))
    r.write(r.ROOT/"access.json",r.encode(dict(users=[dict(profile=dict(admin=True))])))
    m.run("checkpoint",dict(event="deploy.save"))
    first=m.points()[0]["id"]
    folder="/srv/zentauri/apps/example/data"
    new="/srv/zentauri/apps/copy/data"
    item=r.item("folder",folder,"Test")
    container=r.item("container","fixture","Test",[item["key"]])
    binding=dict(HostIp="127.0.0.1",HostPort="8080")
    data=dict(config={},mounts=[dict(Type="bind",Source=folder)],
            host=dict(Binds=[folder+":/files"],PortBindings={"80/tcp":[binding]}))
    uid=secrets.token_hex(16)
    root=r.STORE/uid
    r.private_dir(root)
    src=r.ROOT/"fixtures"
    src.mkdir()
    r.write(src/"one.txt",b"fixture")
    blob=root/r.digest(item["key"])
    with m.backup.private_file(blob) as out:recovery_data.capture(src,out)
    image=root/r.digest(container["key"])
    r.write(image,b"fixture container")
    records={item["key"]:dict(data=None,sha256=r.checksum(blob)),container["key"]:dict(data=data,sha256=r.checksum(image))}
    doc=dict(id=uid,format=1,time=123,size=456,items=[item,container],label="Testing",records=records)
    r.write(root/"manifest.json",r.encode(dict(doc,signature=r.signature(doc))))
    assert len(m.differences(dict(id=uid,other=first))["rows"])==3
    assert len(m.files(dict(id=uid,key=item["key"]),False)["files"])==1
    reject(lambda:m.files(dict(id=uid,key=item["key"],path="../one.txt"),True))
    assert m.files(dict(id=uid,key=item["key"],path="one.txt"),True)["size"]==7
    a=dict(id=uid,action="export",repository="package",confirm="package",password=secrets.token_urlsafe(27))
    sent=m.package(a,False)
    (r.ROOT/"installation.key").rename(r.ROOT/"previous")
    r.write(r.ROOT/"installation.key",secrets.token_bytes(32))
    a.update(fingerprint="0"*64,action="import")
    reject(lambda:m.package(a,True))
    a["fingerprint"]=sent["fingerprint"]
    assert m.package(a,True)["folders"]==[folder]
    a.update(runtimeOnly=True,trusted=True,ports={"fixture/80/tcp/0":9090},folders={folder:new})
    restored=r.manifest(m.package(a,False)["id"])
    r.verify(restored,restored["records"])
    host=restored["records"][container["key"]]["data"]["host"]
    assert host["Binds"]==[new+":/files"]
    assert host["PortBindings"]["80/tcp"][0]["HostPort"]=="9090"
    assert m.files(dict(id=restored["id"],key="folder:"+new,path="one.txt"),True)["size"]==7
    print("PASS pre-change, compare, selective recovery, encrypted transfer, wrong fingerprint, target re-signing, path and port mapping")
    a=dict(target="local",repository="sample",password=secrets.token_urlsafe(22),mode="archive")
    env=archives.connection(a)
    archives.restic(env,"init")
    for n in range(2):
        r.write(src/str(n),b"fixture")
        archives.restic(env,"backup","--tag",archives.TAG,".",cwd=src)
    snaps=archives.timeline(env)["snapshots"]
    assert m.differences(dict(a,id=snaps[1]["id"],other=snaps[0]["id"]))["rows"]
    print("PASS incremental archive comparison")
    snap=archives.capture(env,dict(includeKey=True,points=[restored["id"]]))
    target=r.ROOT/"restore"
    target.mkdir(mode=0o700)
    m.offline(Path(env["RESTIC_REPOSITORY"]),target,snap["id"],a["password"])
    assert (target/"installation.key").read_bytes()==(r.ROOT/"installation.key").read_bytes()
    assert (target/"recovery-points"/restored["id"]/"manifest.json").is_file()
    reject(lambda:m.offline(Path(env["RESTIC_REPOSITORY"]),target,snap["id"],a["password"]))
    print("PASS offline encrypted restore, original key, signed recovery point and existing target refusal")


if __name__=="__main__":test()
