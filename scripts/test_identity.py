"""Isolated LDAPS server and reverse-proxy assertion test. No production credentials."""
from contextlib import ExitStack
from pathlib import Path
import http.client
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import tempfile
import time


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_ready(process, number):
    for _ in range(120):
        check(process.poll() is None, "A test service exited during startup")
        try:
            with socket.create_connection(("127.0.0.1", number), timeout=1):
                return
        except OSError:
            time.sleep(.05)
    raise RuntimeError("Service startup timeout")


def main(binary, tools, scheduled):
    with tempfile.TemporaryDirectory() as work, ExitStack() as cleanup:
        root = Path(work)
        def run(*cmd, **params):
            return subprocess.run(cmd, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                  text=True, timeout=15, cwd=root, **params)
        def start(number, *cmd, **params):
            proc = subprocess.Popen(cmd, cwd=root, stdout=subprocess.DEVNULL, **params)
            def stop():
                if proc.poll() is None:
                    proc.send_signal(signal.SIGTERM)
                    try:
                        proc.wait(5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
            cleanup.callback(stop)
            wait_ready(proc, number)
        def secret(name, content):
            path = root / name
            path.touch(mode=0o600)
            path.write_text(content)
            return str(path)

        run("openssl","req","-newkey","rsa:2048","-nodes","-x509","-days","1",
            "-subj","/CN=127.0.0.1","-addext","subjectAltName=IP:127.0.0.1,DNS:localhost",
            "-keyout","key.pem","-out","ca.pem")
        ldap_port = port()
        url = f"ldaps://127.0.0.1:{ldap_port}"
        db = root / "db"
        db.mkdir()
        binddn = "cn=reader,dc=example,dc=test"
        username = "jane"
        dn = f"uid={username},dc=example,dc=test"
        member = "cn=operations,dc=example,dc=test"
        password, admin, proxy, bindpw = [secrets.token_hex(24) for _ in range(4)]
        ldap_env = dict(os.environ, LDAPTLS_CACERT=str(root/"ca.pem"), LDAPTLS_REQCERT="demand",
                        LDAPTLS_REQSAN="demand", HOME=str(root))
        paths = list((tools / "usr/lib").glob("*/libslapi.so.*"))
        if paths:
            ldap_env["LD_LIBRARY_PATH"] = str(paths[0].parent)
        schema = tools / "etc/ldap/schema"
        conf=secret("slapd.conf", f"""include {schema}/core.schema
include {schema}/cosine.schema
include {schema}/inetorgperson.schema
pidfile {root}/ldap.pid
argsfile {root}/ldap.args
modulepath {tools}/usr/lib/ldap
moduleload back_mdb
moduleload memberof
TLSCertificateFile {root}/ca.pem
TLSCertificateKeyFile {root}/key.pem
TLSCACertificateFile {root}/ca.pem
database mdb
maxsize 10485760
suffix "dc=example,dc=test"
rootdn "{binddn}"
rootpw {bindpw}
directory {db}
overlay memberof
""")
        start(ldap_port, tools / "usr/sbin/slapd", "-d", "0", "-f", conf, "-h", url, env=ldap_env)
        reader_password = secret("reader", bindpw)
        bind = ["-x", "-D", binddn, "-y", reader_password, "-H", url]
        extra = ["lee", "kim", "may"] if scheduled else []
        def person(name, rdn="uid"):
            return (f"dn: {rdn}={name},dc=example,dc=test\nobjectClass: inetOrgPerson\n"
                    f"cn: {name}\nsn: Example\nuid: {name}\nuserPassword: {password}\n\n")
        people = "".join(person(name) for name in extra)
        additional = "".join(f"member: uid={name},dc=example,dc=test\n" for name in extra)
        run("ldapadd",*bind,env=ldap_env,input=f"""dn: dc=example,dc=test
objectClass: domain
dc: example

dn: {dn}
objectClass: inetOrgPerson
cn: Jane
sn: Example
uid: jane
userPassword: {password}

{people}dn: {member}
objectClass: groupOfNames
cn: operations
member: {dn}
{additional}""")
        cfg = {"endpoint":url,"reader":binddn,"base":"dc=example,dc=test","passwordFile":reader_password,
               "caFile":str(root/"ca.pem"),"attribute":"uid",
               "mapping":{"issuer":"internal","groups":{member:"Readers"}}}
        if scheduled:
            cfg["syncMinutes"] = 1
        state=root/"state"
        http_port=port()
        address=f"127.0.0.1:{http_port}"
        # Isolate Docker context discovery from the host.
        path=root/"bin"
        path.mkdir()
        (path/"ldapsearch").symlink_to("/usr/bin/ldapsearch")
        start(http_port,binary,env=dict(PATH=str(path),HOME=str(root),ZENTAURI_BIND=address,
             ZENTAURI_DATA=str(state),ZENTAURI_SECURE_COOKIE="1",ZENTAURI_LDAP_FILE=secret("config",json.dumps(cfg)),
             ZENTAURI_SSO_SECRET_FILE=secret("secret",proxy),
             ZENTAURI_SSO_MAPPING_FILE=secret("mapping",json.dumps({"issuer":"idp","groups":{"ops":"Readers"}}))))
        def request(route, payload=None, cookie="", assertion=None, expected=200):
            headers={"X-Zentauri":"1","Content-Type":"application/json","Cookie":cookie,
                     "Origin":"https://"+address, **(assertion or {})}
            conn=http.client.HTTPConnection("127.0.0.1",http_port,timeout=18)
            try:
                conn.request("GET" if payload is None else "POST","/api/"+route,
                             None if payload is None else json.dumps(payload),headers)
                response=conn.getresponse()
                result=json.loads(response.read())
                check(response.status==expected, f"{route} expected {expected}, got {response.status}")
                sid=response.getheader("Set-Cookie","")
                if sid:
                    check("; Secure" in sid and "; HttpOnly" in sid, "Cookie missing protection")
                return sid.split(";")[0],result
            finally:
                conn.close()

        owner,_ = request("auth",dict(method="setup",username="owner",password=admin,code=(state/"setup-token").read_text().strip()))
        request("action",dict(op="team.save",args=dict(name="Readers",members=[],grants={"west":"viewer"})),owner)
        def ldap(pw, expected):
            return request("auth",dict(method="ldap",username=username,password=pw),expected=expected)[0]

        ldap("",400)
        ldap("incorrect",400)
        user=ldap(password,200)
        check(request("session",cookie=user)[1]["user"]["grants"]=={"west":"viewer"},"LDAP access incorrect")
        request("auth",dict(method="login",username=username,password=password),expected=400)
        sessions = {name: request("auth",dict(method="ldap",username=name,password=password))[0]
                    for name in extra}
        if scheduled:
            run("ldapdelete",*bind,"uid=lee,dc=example,dc=test",env=ldap_env)
            # A second matching uid must yield an error, never an authoritative removal.
            run("ldapadd",*bind,env=ldap_env,input=person("kim","cn"))
        run("ldapdelete",*bind,member,env=ldap_env)
        ldap(password,400)
        check(not request("session",cookie=user)[1]["user"],"Removed directory mapping remained active")
        print("PASS  LDAPS, password rejection, provisioning, membership removal and session revocation")
        headers={"X-Zentauri-User":"casey","X-Zentauri-Secret":proxy,"X-Zentauri-Groups":"other, ops"}
        request("sso",{},assertion={**headers,"X-Zentauri-User":"owner"},expected=403)
        request("sso",{},assertion={**headers,"X-Zentauri-Secret":"fake"},expected=403)
        external,_=request("sso",{},assertion=headers)
        profile=request("session",cookie=external,assertion=headers)[1]["user"]
        check(profile["provider"]=="proxy.idp" and profile["grants"]=={"west":"viewer"},"Proxy grants incorrect")
        changed={**headers,"X-Zentauri-Groups":"other"}
        check(not request("session",cookie=external,assertion=changed)[1]["user"],"Stale proxy grants")
        check(not request("session",cookie=external,assertion=headers)[1]["user"],"Stale proxy session")
        request("sso",{},assertion=changed,expected=403)
        if scheduled:
            deadline=time.monotonic()+145
            while time.monotonic()<deadline:
                audit=request("action",dict(op="audit.list",args={}),owner)[1]
                sync={e["target"]:e["success"] for e in audit["events"]
                      if e["op"]=="directory.reconcile"}
                if len(sync)>=len(extra):
                    break
                time.sleep(2)
            check(sync=={"lee":True,"may":True,"kim":False},"Unexpected directory sync audit results")
            for name,cookie in sessions.items():
                profile=request("session",cookie=cookie)[1]["user"]
                if name=="kim":
                    check(profile and profile["grants"]=={"west":"viewer"},"Ambiguous lookup revoked access")
                else:
                    check(not profile,"An invalidated session survived the scheduled check")
            teams=request("action",dict(op="user.list",args={}),owner)[1]["teams"]
            check(teams[0]["members"]==["kim"],"Incorrect persisted team assignments")
            print("PASS  scheduled LDAP membership removal, missing user, ambiguous result and audit")
        for file in state.rglob("*"):
            if file.is_file():
                data=file.read_bytes()
                check(all(s.encode() not in data for s in [password,admin,bindpw,proxy]),"Credential in state")
        print("PASS  proxy synchronization, local account isolation, assertion revalidation and secret handling")


if __name__=="__main__":
    scheduled = "--scheduled" in sys.argv
    if scheduled:
        sys.argv.remove("--scheduled")
    if len(sys.argv) not in [2,3]:
        sys.exit("Usage: python3 scripts/test_identity.py BINARY [EXTRACTED_SLAPD_PACKAGE] [--scheduled]")
    main(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2] if len(sys.argv)==3 else '/').resolve(), scheduled)
