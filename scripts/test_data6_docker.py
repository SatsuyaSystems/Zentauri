"""Opt-in integration test. Isolated throwaway database clients and no published ports."""
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import time

IMAGES = {"postgres":"postgres:16-alpine","mariadb":"mariadb:11","mysql":"mysql:8.4","mongo":"mongo:8.0","redis":"redis:7-alpine"}
LABEL="io.zentauri.data6.fixture"


def docker(*args):
    return subprocess.check_output(["docker","--context","default",*args],text=True,timeout=160).strip()


def fixture(app,kind):
    name="zt-data-"+secrets.token_hex(7)
    pw=secrets.token_hex(24)
    variables={"postgres":["POSTGRES_PASSWORD="+pw],"mariadb":["MARIADB_ROOT_PASSWORD="+pw],
               "mysql":["MYSQL_ROOT_PASSWORD="+pw],"mongo":["MONGO_INITDB_ROOT_USERNAME=fixture","MONGO_INITDB_ROOT_PASSWORD="+pw],
               "redis":[]}
    env=[v for arg in variables[kind] for v in ("-e",arg)]
    cid=docker("run","--network=none","--cpus=1","--memory=1g","--pids-limit=384","--pull=never","-d",
               "--label",LABEL+"="+name,"--name",name,*env,IMAGES[kind])
    try:
        assert re.fullmatch(r'[0-9a-f]{64}',cid)
        cmd=["docker","--context","default","run","--rm","--network=none","--read-only","--cap-drop=ALL",
           "--cpus=1","--memory=384m","--security-opt=no-new-privileges","--tmpfs=/data:rw,size=32m","--tmpfs=/tmp:size=32m",
           "--mount","type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock",
           "--mount","type=bind,src="+str(Path(__file__).resolve().parent)+",dst=/tests,readonly",
           "--entrypoint=python3","--pull=never",app,"-IB","/tests/test_data6_docker.py","inside",cid,kind,name]
        subprocess.run(cmd,check=True,timeout=160)
    finally:
        if docker("inspect","--format",'{{index .Config.Labels "'+LABEL+'"}}',cid)==name:
            docker("rm","-fv",cid)


def check(cid,kind,name):
    sys.path.insert(0,"/tests")
    import data6 as service
    assert name.startswith("zt-data-") and re.fullmatch(r"[a-f0-9]{64}",cid)
    service.rec.write(service.rec.ROOT/"installation.key",secrets.token_bytes(32))
    details=service.rec.api("containers/"+cid+"/json")
    assert details["Config"]["Labels"][LABEL]==name and details["HostConfig"]["NetworkMode"]=="none"
    a=dict(id=cid,db="0" if kind=="redis" else "fixture",table="notes",account="zt_fixture",confirm=name,readOnly=False)
    read=lambda action,**opts:service.run("data6.query",dict(a,action=action,**opts))['rows']
    change=lambda action,**opts:service.run("data6.manage",dict(a,action=action,**opts))
    for _ in range(65):
        try:
            if service.rec.docker("exec",cid,"cat","/proc/1/comm") in ('postgres','mariadbd','mysqld','mongod','redis-server'):
                read("databases")
                break
        except Exception:pass
        time.sleep(1)
    else:raise AssertionError(kind+" did not become ready")
    row=service.target(a)
    for act in ('connections','slow'):assert isinstance(read(act),list)
    if kind=="redis":assert len(read("databases",db=""))==16
    if kind!="redis":
        change("create")
        assert any(r["name"]=="fixture" for r in read("databases"))
        if kind!="mongo":
            service.sql(row,"fixture","CREATE TABLE notes (id INTEGER PRIMARY KEY, title VARCHAR(50));",False)
    change("import",rows=[dict(key="notes",value="written")] if kind=="redis" else [dict(id=1,title="O'Brian")])
    assert read("tables")
    assert read("browse")
    if kind not in ("redis","mongo"):
        assert read("columns")
        assert read("select",sql="SELECT title FROM notes WHERE id=1")[0]["title"]=="O'Brian"
        change("insert",sql="INSERT INTO notes (id, title) VALUES (2, 'two')")
    if kind!="redis":
        assert service.run("data6.tableBackup",a)["size"]>0
        dump=read("dumps")[0]
        change("restore",uid=dump["uid"],db="copy",newDatabase="copy")
        assert read("browse",db="copy")
        change("drop",db="copy",drop="copy")
    assert len(change("writer")["password"])>24
    assert any(v["name"]=="zt_fixture" for v in read("users"))
    change("revoke")
    if kind!="redis":
        change("drop",drop="fixture")
        assert not any(v["name"]=="fixture" for v in read("databases"))
    print("PASS",kind,"inspection, write, query, backup support and access management",flush=True)


if __name__=="__main__":
    if sys.argv[1]=="inside":check(*sys.argv[2:])
    else:
        assert re.fullmatch(r"zentauri:[\w.-]+",sys.argv[1])
        for kind in (sys.argv[2:] or IMAGES.keys()):fixture(sys.argv[1],kind)
