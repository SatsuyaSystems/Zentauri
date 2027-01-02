"""Opt-in local Docker lab. No host routing changes, Docker socket or existing accounts inside the lab."""
from contextlib import ExitStack
from pathlib import Path
import ipaddress
import json
import os
import secrets
import subprocess
import sys
import time

CONTROLLER = "zentauri:6.0.0"
HOME = CONTROLLER
NETWORK = "zt-home-" + secrets.token_hex(7)
# Use an unused private bridge. Refuse overlaps with existing host routes.
BASE = ["run", "-d", "--pull=never", "--read-only", "--cap-drop=ALL",
        "--security-opt=no-new-privileges:true", "--cpus=1", "--memory=320m",
        "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=24m", "--label", "zentauri.test=" + NETWORK]
# A virtual Docker NIC is deliberately ignored in production. Substitute only
# its physical classification and the home router's neighbor entry. Routing,
# interface addresses, proxy, mDNS, certificates and IPC are real.
LAB = """
import home,discovery
from pathlib import Path
def fixture():
    routes=discovery.table("route","show","default")
    mac="02:00:00:00:00:02" if Path("/tmp/away").exists() else "02:00:00:00:00:01"
    neighbors=[dict(dev=r['dev'],dst=r['gateway'],lladdr=mac,state=['REACHABLE'])
               for r in routes if r.get("gateway")]
    return discovery.candidates(routes,discovery.table("address","show","up"),neighbors,lambda dev:False)
home.discover=fixture
home.serve()
"""
QUERY = """
import json,sys,home
print(json.dumps(home.call(sys.argv[1],json.loads(sys.argv[2]))))
"""
VERIFY = """
from home import call
import socket, ssl, http.client, hashlib, json
from urllib.parse import urlparse
state=call()
ip=urlparse(state['ipUrl']).hostname
context=ssl.create_default_context(cadata=state['certificate']['pem'])
for host in [state['hostname'],ip]:
    conn=http.client.HTTPSConnection(ip, state['port'], context=context, timeout=4)
    conn.sock=context.wrap_socket(socket.create_connection((ip,state['port']),timeout=3),server_hostname=host)
    leaf=conn.sock.getpeercert(binary_form=True)
    conn.request('GET','/healthz',headers={'Host':host+':'+str(state['port'])})
    response=conn.getresponse()
    assert response.status==200 and json.loads(response.read())['status']=='ok'
    conn.close()
print(hashlib.sha256(leaf).hexdigest())
"""


def docker(*args):
    return subprocess.check_output(["docker", "--context", "default", *args], text=True, timeout=40).strip()


def allocate():
    subnets = [ipaddress.ip_network(row["dst"], strict=False)
               for row in json.loads(subprocess.check_output(["ip", "-4", "-j", "route"]))
               if row.get("dst") and row["dst"] != "default"]
    for _ in range(10):
        net = ipaddress.ip_network(f"172.30.{secrets.randbelow(252)+1}.0/24")
        if not any(net.overlaps(existing) for existing in subnets):
            return net
    raise RuntimeError("No matching free test subnet.")


def lab():
    network = allocate()
    first, second = (str(network[i]) for i in [31, 32])
    with ExitStack() as stack:
        def clean(*args):
            stack.callback(docker, *args)

        net = docker("network", "create", "--subnet", str(network), NETWORK)
        clean("network", "rm", net)
        volume = docker("volume", "create", "--label", "zentauri.test=" + NETWORK)
        clean("volume", "rm", volume)
        ctl = docker(*BASE, "--network", NETWORK, "--ip", first, "--publish", "127.0.0.1::7878",
                     "--tmpfs", "/data:rw,noexec,nosuid,nodev,size=32m",
                     "-v", volume + ":/run/zentauri-home:ro", "-e", "ZENTAURI_LOCAL_VAULT=1",
                     "-e", "ZENTAURI_MONITOR_CONTEXTS=", CONTROLLER)
        clean("rm", "-f", ctl)
        service = docker(*BASE, "--network", "container:" + ctl, "--init",
                         "-v", volume + ":/run/zentauri-home",
                         "--tmpfs", "/var/lib/zentauri-home:rw,noexec,nosuid,nodev,size=4m",
                         "--entrypoint", "python3", "-w", "/app", HOME, "-B", "-u", "-c", LAB)
        clean("rm", "-f", service)

        def run(*args):
            return docker("exec", "-w", "/app", service, *args)

        def action(op="home.status", args=None):
            return json.loads(run("python3", "-B", "-c", QUERY, op, json.dumps(args or {})))

        def until(state, url=None):
            for _ in range(25):
                result = action()
                if result["state"] == state and (url is None or result["ipUrl"] == url):
                    return result
                time.sleep(1)
            raise AssertionError((result["state"], result["message"], result["ipUrl"]))

        try:
            run("sh", "-ec", "for i in 1 2 3 4 5; do test -S /run/zentauri-home/control.sock && exit 0; sleep 1; done; exit 1")
            origin = "http://" + docker("port", ctl, "7878/tcp")
            assert origin.startswith("http://127.0.0.1:")
            token = docker("exec", ctl, "cat", "/data/setup-token")
            status = until("disabled")
            assert len(status["interfaces"]) == 1
            env = dict(os.environ, ZENTAURI_TEST_ORIGIN=origin, ZENTAURI_TEST_TOKEN=token)
            subprocess.run(["node", str(Path(__file__).with_name("test_network_access.cjs"))],
                           env=env, check=True, timeout=135)
            status = until("disabled")
            fields = ["enabled", "interface", "networkId", "revision", "port", "hostname"]
            request = {key: status[key] for key in fields}
            request.update(enabled=True, port=8443, hostname="office-lab.local")
            active = action("home.save", request)
            assert active.get("state") == "active", active.get("error")
            assert active["ipUrl"] == f"https://{first}:8443/"
            assert "error" in action("home.save", request), "Stale edit accepted"
            leaf = run("python3", "-B", "-c", VERIFY)
            ca = active["certificate"]["fingerprint"]
            assert "PRIVATE KEY" not in json.dumps(active)
            print("PASS HTTPS by hostname and IP, stale revision refusal and public certificate")
            run("touch", "/tmp/away")
            away = until("waiting")
            assert not away["url"] and not away["ipUrl"] and not away["mdns"]
            run("python3", "-c", f"import socket;assert socket.socket().connect_ex(('{first}',8443)) != 0")
            assert away["networkId"] != away["interfaces"][0]["networkId"]
            print("PASS matching subnet with different router stopped the listener")
            run("rm", "/tmp/away")
            until("active")
            original = run("python3", "-B", "-c", VERIFY)
            docker("network", "disconnect", NETWORK, ctl)
            until("waiting")
            docker("network", "connect", "--ip", second, NETWORK, ctl)
            latest = until("active", f"https://{second}:8443/")
            assert latest["certificate"]["fingerprint"] == ca
            assert latest["url"] == active["url"] and latest["ipQr"] != active["ipQr"]
            assert latest["revision"] == active["revision"]
            assert run("python3", "-B", "-c", VERIFY) not in [leaf, original]
            print("PASS automatic rebind to second Docker IP, hostname, renewed leaf, updated QR and stable CA")
        except Exception:
            print(docker("logs", "--tail", "10", service), file=sys.stderr)
            raise


if __name__ == "__main__":
    lab()
