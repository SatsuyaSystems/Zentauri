"""Opt-in mTLS integration test with isolated controllers and an internal Docker bridge."""
from contextlib import ExitStack
from ipaddress import ip_network
import json
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import time

CONTROLLER, AGENT = sys.argv[1:]
script = Path(__file__).with_name("agent_link.py").resolve()


def docker(*args, data=None):
    result = subprocess.run(["docker", "--context", "default", *args], input=data, capture_output=True,
                            timeout=45, text=True)
    if result.returncode:
        raise RuntimeError(f"Docker {args[0]} failed: {result.stderr[:250]}")
    return (result.stderr if args[0]=="logs" else result.stdout).strip()


def test():
    with ExitStack() as tasks:
        network = "zt-link-" + secrets.token_hex(8)
        docker("network", "create", "--internal", network)
        tasks.callback(docker, "network", "rm", network)
        subnet = docker("network", "inspect", network, "--format={{(index .IPAM.Config 0).Subnet}}")
        host = str(ip_network(subnet)[10])
        common = ("--read-only", "--pull=never", "--cap-drop=ALL", "--security-opt=no-new-privileges:true",
                  "--cpus=1", "--memory=256m", "--network", network)
        controllers = []
        for _ in range(2):
            c = docker("run", "-d", *common, "--tmpfs=/data", "--tmpfs=/tmp",
                       "-e", "ZENTAURI_AGENT_IMAGE=" + AGENT, "-v", f"{script}:/link.py:ro", "--entrypoint=sleep", CONTROLLER, "600")
            tasks.callback(docker, "rm", "-f", c)
            controllers.append(c)

        def call(number, op, **args):
            result = docker("exec", "-i", controllers[number], "python3", "-IB", "/link.py", "agent." + op,
                            data=json.dumps(args))
            return json.loads(result)

        params = dict(name="lab", host=host, port=9001)
        first, second = [call(i, "prepare", **params) for i in range(2)]
        assert first["image"] == AGENT
        assert "peer" in first and first["peer"] != second["peer"]
        state = tasks.enter_context(tempfile.TemporaryDirectory())
        tasks.callback(docker, "run", "--rm", "--network=none", "--read-only", "--pull=never",
                       "-v", f"{state}:/cleanup", "--entrypoint=python3", CONTROLLER, "-IB", "-c",
                       "import shutil;shutil.rmtree('/cleanup/data',ignore_errors=True)")

        def start(peer):
            return docker("run", "-d", *common, "--ip", host, "-v", f"{state}/data:/state",
                          "-v", "/var/run/docker.sock:/var/run/docker.sock",
                          "-e", "ZENTAURI_PEER=" + peer, "-e", "ZENTAURI_HOST=" + host, AGENT)

        def finish(i, code):
            return call(i, "finish", id=[first, second][i]["id"], name="lab", code=code)

        agent = start(first["peer"])
        try:
            time.sleep(.5)
            if docker("inspect", "-f", "{{.State.Running}}", agent) != "true":
                print(docker("logs", agent))
                raise RuntimeError("Agent startup failed")
            code = docker("exec", agent, "zentauri-agent", "code")
            assert code.startswith("zt1.")
            # Even a client knowing the correct server identity cannot access Docker without the paired key.
            docker("exec", "-i", controllers[1], "python3", "-IB", "-", host, code, data="""
import sys,ssl,base64,socket
host=sys.argv[1]
ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
ctx.load_verify_locations(cadata=ssl.DER_cert_to_PEM_cert(base64.b64decode(sys.argv[2][4:])))
for secure in (True,False):
 try:
  with socket.create_connection((host,9001),timeout=4) as client:
   conn=ctx.wrap_socket(client,server_hostname=host) if secure else client
   conn.sendall(b'GET /_ping HTTP/1.1\\r\\nHost: docker\\r\\n\\r\\n')
   data=conn.recv(1024)
   assert b'HTTP/' not in data and b'OK' not in data
 except (ssl.SSLError,ConnectionResetError,BrokenPipeError):
  pass
""")
            assert "error" in finish(1, code)
            assert "lab" not in docker("exec", controllers[1], "docker", "context", "ls", "-q").split()
            assert "error" in finish(0, code[:40])
            result = finish(0, code)
            assert result.get("state") == "linked", result.get("error")
            assert "error" in finish(0, code)
            assert "error" in call(0, "prepare", **params)
            assert docker("exec", controllers[0], "docker", "--context", "lab", "ps", "-q")
            assert docker("exec", controllers[0], "docker", "--context", "lab", "exec", agent,
                          "zentauri-agent", "code") == code
            print("PASS Docker context and single-use registration, plaintext, missing and unrelated certificate rejection")
        finally:
            docker("rm", "-f", agent)
        rejected = start(second["peer"])
        try:
            time.sleep(1)
            assert docker("inspect", "-f", "{{.State.ExitCode}}", rejected) != "0"
        finally:
            docker("rm", "-f", rejected)
        agent = start(first["peer"])
        try:
            time.sleep(.5)
            assert docker("exec", agent, "zentauri-agent", "code") == code
            assert docker("exec", controllers[0], "docker", "--context", "lab", "ps", "-q")
            assert "error" in call(0, "remove", name="lab", id=first["id"], confirm="")
            assert call(0, "remove", name="lab", id=first["id"], confirm="lab")["removed"]
            assert "lab" not in docker("exec", controllers[0], "docker", "context", "ls", "-q").split()
            assert "error" in finish(1, code)
            print("PASS persistent binding, rejected rebind, local removal and no automatic ownership transfer")
        finally:
            docker("rm", "-f", agent)


if __name__ == "__main__":
    test()
