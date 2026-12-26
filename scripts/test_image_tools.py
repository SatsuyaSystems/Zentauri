"""Loopback-only Docker checks for image and workload operations.

Use disposable images, networks and containers. Requires pre-existing
node:24-bookworm-slim. Uses a loopback Registry v2 fixture. Never calls any prune command.
"""
from contextlib import closing,contextmanager
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from threading import Thread
from http.client import HTTPConnection
import json
import io
import tarfile
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
from urllib.parse import urlencode

from test_local import docker, sandbox


@contextmanager
def local_registry(key):
    manifests={"original":b'{"schemaVersion":2,"manifests":[]}'}
    root="/v2/"+key
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args):
            pass

        def do_HEAD(self):
            self.send_response(200 if self.path.split("/")[-1] in manifests else 404)
            self.end_headers()

        def do_GET(self):
            kind="application/json"
            if self.path=="/v2/":
                content=b"{}"
            elif self.path.startswith(root+"/tags/list?"):
                content=json.dumps({"tags":list(manifests)}).encode()
            elif self.path.startswith(root+"/manifests/"):
                kind="application/vnd.oci.image.index.v1+json"
                content=manifests[self.path.split("/")[-1]]
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type",kind)
            self.end_headers()
            self.wfile.write(content)

        def do_PUT(self):
            assert self.path==root+"/manifests/copy" and self.headers["If-None-Match"]=="*"
            manifests["copy"]=self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(201)
            self.end_headers()

    with ThreadingHTTPServer(("127.0.0.1",0),Handler) as server:
        Thread(target=server.serve_forever,daemon=True).start()
        try:
            yield "127.0.0.1:"+str(server.server_port)
        finally:
            server.shutdown()


def test(binary, root):
    key = "zentauri-images-" + secrets.token_hex(12)
    label = "images.test=" + key
    reference = key + ":local"
    main = key + "-app"
    network = key + "-net"
    copy = key + "-copy"
    owned_network = None
    references = [reference, key + ":captured"]
    docker("image", "inspect", "--format", "{{.Id}}", "node:24-bookworm-slim")
    assert not docker("ps", "-aq", "--filter", "name=" + key)
    assert not docker("network", "ls", "-q", "--filter", "name=" + key)
    assert not docker("image", "ls", "-q", key)
    with sandbox(binary, root) as address:
        def http(route, body, expected=200):
            headers = {"Origin": "http://" + address, "X-Zentauri": "1", "Cookie": cookie}
            if isinstance(body, dict):
                body = json.dumps(body)
                headers["Content-Type"] = "application/json"
            with closing(HTTPConnection(address, timeout=180)) as client:
                client.request("POST", "/api/" + route, body, headers)
                result = client.getresponse()
                data = result.read()
                assert result.status == expected, (route, result.status, data[:256])
                if result.getheader("Set-Cookie"):
                    return result.getheader("Set-Cookie").split(";")[0]
                return data if "x-tar" in result.getheader("Content-Type","") else json.loads(data)

        def action(op, expected=200, **args):
            return http("action", {"op":op, "context":"default", "args":args}, expected)

        def archive(mode, name="", body=b"", expected=200):
            return http("archive?" + urlencode(dict(mode=mode, context="default", name=name)), body, expected)

        cookie = ""
        cookie = http("auth", dict(method="setup", username="owner", password=secrets.token_hex(24),
                                   code=(root / "state/setup-token").read_text().strip()))
        try:
            owned_network = docker("network","create","--internal","--label",label,network)
            subnet = docker("network","inspect","--format","{{(index .IPAM.Config 0).Subnet}}",network)
            import ipaddress
            addr = str(ipaddress.ip_network(subnet)[5])
            source = docker("run","-d","--pull=never","--network","none","--name",main,
                            "--label", label, "--label", "com.docker.compose.project="+key,
                            "--cap-drop=ALL", "node:24-bookworm-slim", "sleep","300")
            created = action("workload.commit",id=source,name=references[1],confirm=main)
            action("workload.commit",400,id=source,name=references[1],confirm=main)
            spec = dict(image=created["id"], labels=label, network=network, ipv4=addr, dns="127.0.0.1",
                        cpus="0.5", logDriver="json-file", logOptions="max-size=10m\nmax-file=3",
                        capDrop="ALL", health="exit 0",healthInterval="1",healthTimeout="2",
                        healthStart="1", healthRetries="4", readOnly=True)
            selected = action("workload.create",name=copy,confirm=copy,spec=spec,pull=False)["id"]
            settings = action("workload.inspect",id=selected)
            actual = settings["spec"]
            assert actual["image"] == created["id"]
            for field in ("ipv4","dns","logDriver","healthInterval","healthRetries","healthStart","healthTimeout"):
                assert actual[field] == spec[field], field
            assert set(actual["logOptions"].splitlines()) == {"max-size=10m","max-file=3"}
            params = dict(name=copy, confirm=copy, id=selected, proof=settings["proof"])
            action("workload.live", 400, **params,spec={"image":"other:v1"})
            action("workload.live",**params,spec={"cpus":"0.25","restart":"unless-stopped"})
            assert docker("inspect","--format","{{.Id}} {{.HostConfig.NanoCpus}}",copy)==selected+" 250000000"
            docker("stop","--time","1",selected)
            assert all(i["id"]!=created["id"] for i in action("local.unused"))
            print("PASS  commit, immutable offline run, static IP, DNS, logging, health, in-place update and stopped dependency",flush=True)
            # Exercise the actual browser archive writer with >2 MiB of binary input.
            code = """
              import {buildArchive} from './web/archive.ts'
              const file=new File([new Uint8Array(3*1024*1024).fill(83)], 'input.bin')
              const body=buildArchive('FROM scratch\\nLABEL '+process.argv[1]+'\\nCOPY data/input.bin /input.bin\\nCMD ["/true"]',
                                [{name:'data/input.bin',file}])
              process.stdout.write(new Uint8Array(await body.arrayBuffer()))
            """
            payload = subprocess.check_output(["node","--input-type=module","-e",code,label],
                                              cwd=Path(__file__).resolve().parents[1],timeout=30)
            archive("build",reference,payload.replace(b"data/input.bin\0",b"../x/input.bin\0"),400)
            archive("build",reference,payload)
            fixture=docker("create","--pull=never","--network","none","--label",label,reference)
            artifact=subprocess.check_output(["docker","--context","default","cp",fixture+":/input.bin","-"],timeout=20)
            with tarfile.open(fileobj=io.BytesIO(artifact)) as content:
                assert content.extractfile("input.bin").read()==b"S"*(3*1024*1024)
            docker("rm",fixture)
            print("PASS  explicit binary COPY context and rejection of unsafe paths",flush=True)
            with local_registry(key) as host:
                assert action("local.registryTest",name=host)["ok"]
                args = dict(name=host,repo=key,source="original",target="copy",confirm=host+"/"+key+":copy")
                assert action("local.registryTag",**args)["created"]
                action("local.registryTag",400,**args)
                assert set(action("local.registry",name=host,repo=key)["items"])=={"original","copy"}
            print("PASS  local registry access and copy without overwriting destination",flush=True)
            saved=archive("save",reference)
            docker("image","rm","--no-prune",reference)
            archive("load",body=saved)
            rule=dict(kind="dangling",days=30,keepGib=0,exclude=key)
            action("local.cleanupSchedule",hours=168,rule=rule,confirm="SCHEDULE")
            assert action("local.cleanupStatus")["schedule"]["rule"]==rule
            action("local.cleanupSchedule",hours=0,rule=rule)
            assert action("local.cleanupStatus")["schedule"] is None
            candidate=next(i for i in action("local.unused") if i["names"]==[reference])
            assert candidate["created"]>0 and not candidate["automatic"] and not candidate["dangling"]
            result=action("local.cleanup",images=[candidate], confirm="REMOVE")
            assert result["removed"]==1 and not docker("image","ls","-q",reference)
            print("PASS  export, import, opt-in timer save/disable, candidate preview and scoped cleanup",flush=True)
        finally:
            ids = docker("ps","-aq","--no-trunc","--filter","label="+label).splitlines()
            for cid in ids:
                assert docker("inspect","--format",'{{index .Config.Labels "images.test"}}',cid)==key
                docker("rm","-fv",cid)
            if owned_network:
                docker("network","rm",owned_network)
            for ref in reversed(references):
                if docker("image","ls","-q",ref):
                    assert docker("image","inspect","--format",'{{index .Config.Labels "images.test"}}',ref)==key
                    docker("image","rm","--no-prune",ref)
            assert not docker("ps","-aq","--filter","label="+label)
            print("PASS  fixture cleanup",flush=True)


if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="zentauri-image-tools-") as directory:
        test(Path(sys.argv[1]).resolve(), Path(directory))
