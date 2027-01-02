"""Live self-update via a disposable loopback registry. No external registry writes."""
import argparse
import http.cookiejar
import json
from pathlib import Path
import re
import secrets
import socket
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


def docker(*args, **kwargs):
    return subprocess.check_output(["docker", "--context", "default", *args], text=True,
                                   timeout=200, **kwargs).strip()


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def test(work, previous, target):
    project = "zt-release-" + secrets.token_hex(6)
    registry = project + "-registry"
    port, host = free_port(), free_port()
    assert port != host
    repo = f"127.0.0.1:{port}/{project}"
    stable, release = repo + ":stable", repo + ":" + target
    compose = ("compose", "-p", project, "-f", str(work / "compose.yaml"))
    content = (ROOT / "compose.ghcr.yaml").read_text().replace("/srv/zentauri", str(work / "data"))
    content = content.replace("ghcr.io/satsuyasystems/zentauri:stable", stable)
    content = re.sub(r'    ports:.*?    environment:', f'''    ports:
      - "127.0.0.1:{host}:7878"
      - "127.0.0.1:{port}:{port}"
    environment:''', content, flags=re.S)
    (work / "compose.yaml").write_text(content)
    # Override only the hardcoded repository in the disposable previous controller.
    old, new = "zentauri:" + previous, "zentauri:" + target
    for image in [old, new, "registry:2"]:
        docker("image", "inspect", image)
    recipe = f"""FROM {old}
RUN sed -i 's|^REPO = .*|REPO = "{repo}"|' /usr/local/lib/zentauri/controller_update.py
"""
    docker("build", "--network=none", "-q", "--provenance=false", "-t", stable, "-", input=recipe)
    previous_id = docker("image", "inspect", "-f", "{{.Id}}", stable)
    origin = f"http://127.0.0.1:{host}"
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}),
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def post(path, **body):
        req = urllib.request.Request(origin + "/api/" + path, data=json.dumps(body).encode(),
                                    headers={"Origin": origin, "X-Zentauri": "1", "Content-Type": "application/json"})
        return json.load(client.open(req, timeout=60))

    def action(op, **args):
        return post("action", op="controller." + op, context="default", args=args)

    try:
        docker("run", "--rm", "--pull=never", "--network=none", "--mount", f"type=bind,src={work},dst=/fixture",
               "--entrypoint", "mkdir", new, "-m", "0700", "/fixture/data")
        docker(*compose, "up", "-d", "--wait", "--pull", "never")
        first = docker(*compose, "ps", "-q", "zentauri")
        code = docker("exec", first, "cat", "/data/setup-token")
        password = secrets.token_hex(24)
        post("auth", method="setup", username="owner", password=password, code=code)
        assert action("status")["current"] == previous
        docker("run", "--name", registry, "--pull=never", "--network=container:" + first, "-d",
               "--tmpfs", "/var/lib/registry:size=768m", "-e", f"REGISTRY_HTTP_ADDR=:{port}", "registry:2")
        # No credentials are sent. The registry exists only for this project.
        docker("image", "tag", new, release)
        docker("push", release)
        docker("image", "tag", new, stable)
        docker("push", stable)
        docker("image", "tag", previous_id, stable)
        result = action("check")["release"]
        assert result["target"] == target and result["available"]
        print("PASS stable, numbered tag and release metadata")
        job = action("install", target=target, digest=result["digest"])["job"]
        assert job["phase"] == "starting"
        for _ in range(160):
            if not docker("ps", "-aq", "--filter", "name=^/zentauri-updater-" + project + "$"):
                break
            time.sleep(1)
        post("auth", method="login", username="owner", password=password)
        result = action("status")
        assert result["current"] == target and result["job"]["phase"] == "complete", result
        current = docker(*compose, "ps", "-q", "zentauri")
        assert current and current != first
        docker("exec", current, "test", "-s", "/data/controller-updates/" + result["job"]["backup"])
        print("PASS real local registry download, backup, replacement, health and login", previous, "to", target)
    finally:
        def clean(*args):
            subprocess.run(["docker", "--context", "default", *args], capture_output=True)
        clean("rm", "-f", "zentauri-updater-" + project)
        clean("rm", "-f", "-v", registry)
        docker(*compose, "down", "--remove-orphans")
        clean("image", "rm", stable, release)
        clean("image", "rm", previous_id)
        docker("run", "--rm", "--pull=never", "--network=none", "--mount", f"type=bind,src={work},dst=/fixture",
               "--entrypoint", "python3", new, "-IB", "-c", 'import shutil;shutil.rmtree("/fixture/data",ignore_errors=True)')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous")
    parser.add_argument("target")
    args = parser.parse_args()
    for v in [args.previous, args.target]:
        if not re.fullmatch(r"\d+\.\d+\.\d+", v):
            parser.error("Use numeric Docker image versions.")
    with tempfile.TemporaryDirectory(prefix="zt-release-", dir="/tmp") as work:
        test(Path(work), args.previous, args.target)
