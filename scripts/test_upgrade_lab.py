"""Opt-in local test. Exercise an offline rehearsal against generated fixture data only."""
import json
from pathlib import Path
import secrets
import subprocess
import sys

IMAGE=sys.argv[1]
APP="python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e"
ROOT=Path(__file__).resolve().parent
NAME="zt-lab-"+secrets.token_hex(7)
FLAG="io.zentauri.ui-test="+NAME

def docker(*args):
    return subprocess.check_output(["docker","--context","default",*args],text=True,timeout=140).strip()

CODE="""
import sys
sys.path.insert(0,"/tests")
import upgrade_lab as lab
cid=sys.argv[1]
args=dict(id=cid,confirmName=sys.argv[2],path="/request",port=8080,trigger="http",copy=True)
try:
    lab.rehearse(dict(args,copy=False))
    raise AssertionError("Missing approval accepted")
except lab.Problem: pass
report=lab.rehearse(args)
assert report["copied"]==7 and report["passed"] and report["message"]=="HTTP 200", report["message"]
assert lab.main("verify",report)["ok"]
assert lab.check(cid,dict(report,trigger="tcp"))[0]
assert lab.check(cid,dict(report,trigger="process"))[0]
assert not lab.check(cid,dict(report,image="x"),timeout=2)[0]
try:
    lab.main("verify",dict(report,image="x"))
    raise AssertionError("Stale approval accepted")
except lab.Problem: pass
print("PASS offline clone, verified memory copy, HTTP / TCP / process readiness, trial pinning")
"""

if __name__=="__main__":
    volume=docker("volume","create","--label",FLAG,NAME)
    cid=None
    try:
        # The source supplies a read-only test file. The clone must use the temporary copy.
        cmd='import os,socketserver,http.server; os.chdir("/files"); socketserver.TCPServer(("127.0.0.1",8080),http.server.SimpleHTTPRequestHandler).serve_forever()'
        docker("run","--rm","--network=none","--pull=never","-v",volume+":/files",APP,
               "python3","-c","open('/files/request','w').write('fixture')")
        cid=docker("run","-d","--network=none","--cpus=0.25","--memory=128m","--pull=never",
                   "--name",NAME,"--label",FLAG,"-v",volume+":/files:ro",APP,"python3","-c",cmd)
        print(docker("run","--rm","--network=none","--cpus=1","--memory=512m","--pull=never","--read-only",
                     "--cap-drop=ALL","--mount","type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock",
                     "--mount",f"type=bind,src={ROOT},dst=/tests,readonly","--entrypoint=python3",IMAGE,"-IB","-c",CODE,cid,NAME))
        assert not docker("ps","-aq","--filter","label=io.zentauri.rehearsal="+cid)
        assert docker("exec",cid,"cat","/files/request")=="fixture"
    finally:
        if cid: docker("rm","-f",cid)
        docker("volume","rm",volume)
