"""Opt-in installer round trip using a fresh temporary controller and empty target."""
import json
import os
from pathlib import Path
import pexpect
import re
import secrets
import socket
import subprocess
import tempfile
import tarfile
import urllib.request

from test_install import SCRIPT, docker

IMAGE="zentauri:6.0.0"
CLIENT=urllib.request.build_opener(urllib.request.ProxyHandler({}))


def create_source(work,password):
    cid=docker("run","--rm","--pull=never","-d","--cpus=1","--memory=768m","--cap-drop=ALL",
               "--security-opt=no-new-privileges:true","--read-only","--tmpfs","/data:rw,size=64m",
               "--tmpfs","/tmp:rw,size=64m","--mount","type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock",
               "--publish","127.0.0.1::7878","-e","ZENTAURI_LOCAL_VAULT=1","-e","ZENTAURI_MONITOR_CONTEXTS=",IMAGE)
    assert re.fullmatch("[0-9a-f]{64}",cid)
    try:
        origin="http://"+docker("port",cid,"7878/tcp")
        token=docker("exec",cid,"sh","-ec","for i in 1 2 3 4 5; do test -s /data/setup-token && break; sleep 1; done; cat /data/setup-token")
        req=urllib.request.Request(origin+"/api/auth",data=json.dumps(dict(method="setup",username="owner",
             password=secrets.token_urlsafe(27),code=token)).encode(),
             headers={"Origin":origin,"X-Zentauri":"1","Content-Type":"application/json"})
        assert CLIENT.open(req,timeout=20).status==200
        code="""
import sys, json, os
sys.path.insert(0,"/usr/local/lib/zentauri")
import archives as a
os.umask(0o077)
args=dict(target="local",repository="fixture",confirm=True,includeKey=True,password=sys.stdin.read())
a.run("archives.run",dict(args,action="init"))
a.run("archives.run",dict(args,action="capture"))
print(a.timeline(a.connection(args))["snapshots"][0]["id"])
"""
        out=subprocess.check_output(["docker","--context","default","exec","-i",cid,"python3","-IB","-c",code],
                                 input=password,text=True,timeout=120)
        with subprocess.Popen(["docker","--context","default","exec",cid,"tar","-C",
                "/data/recovery-points/archives-v1/repositories/fixture","-cf","-","."],stdout=subprocess.PIPE) as stream:
            with tarfile.open(fileobj=stream.stdout,mode="r|") as archive:
                archive.extractall(work/"encrypted",filter="data")
            assert stream.wait()==0
        return out.strip().splitlines()[-1]
    finally:
        docker("rm","-f",cid)


def test(work):
    project="zt-data6-"+secrets.token_hex(7)
    password=secrets.token_hex(27)
    snapshot=create_source(work,password)
    assert re.fullmatch("[a-f0-9]{64}",snapshot)
    # Extraction gives the developer ownership. The private offline helper runs as root
    # without DAC_OVERRIDE, so use the same root-owned layout as a real restore.
    docker("run","--rm","--pull=never","--network=none","--mount",f"type=bind,src={work}/encrypted,dst=/fixture",
           "--entrypoint","chown",IMAGE,"-R","0:0","/fixture")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        port=str(sock.getsockname()[1])
    script=SCRIPT.replace("/srv/zentauri",str(work/"data")).replace("project=zentauri","project="+project)
    script=script.replace("name: zentauri\n","name: "+project+"\n").replace("port=7878 secure=","port="+port+" secure=")
    script=script.replace("root=(sudo)",'root=(docker run --rm --pull=never --network=none --mount "type=bind,src='
                         +str(work)+',dst='+str(work)+'" --entrypoint /bin/busybox '+IMAGE+')')
    assert "/srv/zentauri" not in script and "project="+project in script
    (work/"installer").write_text(script)
    env=dict(os.environ,HOME=str(work),NO_COLOR="1",DOCKER_CONFIG=os.environ.get("DOCKER_CONFIG",str(Path.home()/".docker")))
    config=work/".config/zentauri/compose.yaml"
    try:
        child=pexpect.spawn("bash",["-c","cat installer | bash"],cwd=str(work),env=env,encoding="utf-8",timeout=120)
        for label,reply in [("Installation [1]","3"),("Verified local controller image",IMAGE),
            ("Absolute repository path",str(work/"encrypted")),("encrypted Archive Center repository","y"),
            ("Full snapshot ID",snapshot),("Type RESTORE","RESTORE"),("Install and start Zentauri","y"),
            ("Archive passphrase",password)]:
            child.expect_exact(label)
            child.sendline(reply)
        child.expect(pexpect.EOF)
        child.close()
        assert password not in child.before and child.exitstatus==0,child.before.replace(password,"[redacted]")[-380:]
        assert "Sign in with an archived account" in child.before
        assert json.load(CLIENT.open("http://127.0.0.1:"+port+"/healthz",timeout=15))["status"]=="ok"
        print("PASS installer with restored encrypted controller, fresh Compose project and health verification")
    finally:
        if config.is_file():docker("compose","-p",project,"-f",str(config),"down")
        docker("run","--rm","--pull=never","--network=none","--mount",f"type=bind,src={work},dst=/fixture",
               "--entrypoint","python3",IMAGE,"-IB","-c",'import shutil;shutil.rmtree("/fixture/data",ignore_errors=True);shutil.rmtree("/fixture/encrypted")')


if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="zt-data6-install-",dir="/tmp") as work:test(Path(work))

