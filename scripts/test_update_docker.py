"""Opt-in local Docker integration test. Requires cached 5.0.0 and 6.0.0 images."""
import http.cookiejar
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
OLD = "5.0.0"
NEW = "6.0.0"


def docker(*args, **kw):
    return subprocess.check_output(["docker", "--context", "default", *args], text=True, **kw).strip()


def test(work):
    project = "zt-update-" + secrets.token_hex(6)
    stable = project + ":stable"
    target = project + ":candidate"
    data = work / "data"
    docker("run","--rm","--pull=never","--network=none","--mount", f"type=bind,src={work},dst=/fixture",
           "--entrypoint","mkdir","zentauri:" + NEW,"-m","0700","/fixture/data")
    compose = ("compose", "-p", project, "-f", str(work / "compose.yaml"))
    content = (ROOT / "compose.ghcr.yaml").read_text()
    content = content.replace("ghcr.io/satsuyasystems/zentauri:stable", stable)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    content = content.replace("/srv/zentauri", str(data)).replace("${ZENTAURI_HOST_PORT:-7878}", str(port))
    (work / "compose.yaml").write_text(content)
    # Backport the worker to the old test image. Substitute only the remote
    # resolver and pull transport. All replacement and recovery operations are real.
    fixture = f'''
REPO = "{project}"
def remote(ref, field):
    if field == "Image":
        return inspect("image", REPO + ":candidate")
    return dict(digest="sha256:" + "f" * 64)

raw_docker = docker
def docker(*args, **kw):
    if args[0] == "pull":
        return ""
    if args[:2] == ("image", "inspect") and args[2].startswith(REPO + "@"):
        return raw_docker("image", "inspect", REPO + ":candidate")
    return raw_docker(*args, **kw)
'''
    script = (ROOT / "scripts/controller_update.py").read_text()
    entry = 'if __name__ == "__main__":'
    (work / "controller_update.py").write_text(script.replace(entry, fixture + "\n" + entry))
    (work / "backup.py").write_bytes((ROOT / "scripts/backup.py").read_bytes())
    (work / ".dockerignore").write_text("data\n")
    built = []
    def build(tag, recipe):
        docker("build", "--network=none", "--quiet", "-t", tag, "-f", "-", str(work), input=recipe)
        built.append(docker("image", "inspect", "-f", "{{.Id}}", tag))

    def running():
        return docker(*compose, "ps", "-q", "zentauri")

    def execute(op, args):
        return json.loads(docker("exec", "-i", "-e", "ZENTAURI_VERSION=" + OLD,
                                 running(), "python3", "-IB", "/usr/local/lib/zentauri/controller_update.py",
                                 "controller." + op, input=json.dumps(args)))

    def exercise(expected):
        release = execute("check", {})["release"]
        assert release["target"] == NEW and release["available"]
        args = dict(target=NEW, digest=release["digest"])
        result = execute("install", args)
        assert result.get("job", {}).get("phase") == "starting", result
        for _ in range(160):
            if not docker("ps", "-aq", "--filter", "name=^/zentauri-updater-" + project + "$"):
                break
            time.sleep(1)
        job = execute("status", {})["job"]
        assert job["phase"] == expected, job
        assert docker("exec", running(), "test", "-s", "/data/controller-updates/" + job["backup"]) == ""
        assert json.load(client.open(origin + "/healthz", timeout=5))["version"] == (OLD if expected == "reverted" else NEW)
        print(expected, "verified with backup and live version check")

    try:
        for v in [OLD, NEW]:
            docker("image", "inspect", "zentauri:" + v)
        build(stable, f"""FROM zentauri:{OLD}
LABEL org.opencontainers.image.source="https://github.com/SatsuyaSystems/Zentauri" org.opencontainers.image.version="{OLD}"
COPY controller_update.py backup.py /usr/local/lib/zentauri/
""")
        build(target, f'FROM zentauri:{NEW}\nLABEL io.zentauri.fixture={project}\nENTRYPOINT ["/bin/false"]\n')
        docker(*compose, "up", "-d", "--wait", "--pull", "never")
        first = running()
        origin = "http://" + docker(*compose, "port", "zentauri", "7878")
        code = docker("exec", first, "cat", "/data/setup-token")
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        def post(path, body):
            return client.open(urllib.request.Request(origin + "/api/" + path,
                               data=json.dumps(body).encode(), headers={"Origin": origin,
                               "X-Zentauri": "1", "Content-Type": "application/json"}), timeout=10)
        password = secrets.token_hex(24)
        assert post("auth", dict(method="setup", username="owner", password=password, code=code)).status == 200
        exercise("reverted")
        assert running() == first
        docker("image", "tag", "zentauri:" + NEW, target)
        exercise("complete")
        assert running() and running() != first
        assert post("auth", dict(method="login", username="owner", password=password)).status == 200
        result = json.load(post("action", dict(op="controller.status", context="default", args={})))
        assert result["current"] == NEW and result["enabled"] and result["job"]["phase"] == "complete"
        print("Login and authenticated Update Center status verified")
    finally:
        helper = docker("ps", "-aq", "--filter", "name=^/zentauri-updater-" + project + "$")
        if helper:
            docker("rm", "-f", helper)
        docker(*compose, "down", "--remove-orphans")
        # Previous test images can become untagged during the replacement.
        for image in built:
            subprocess.run(["docker", "--context", "default", "image", "rm", image], capture_output=True)
        for ref in [target, stable]:
            subprocess.run(["docker", "--context", "default", "image", "rm", ref], capture_output=True)
        docker("run", "--rm", "--pull=never", "--network=none", "--mount", f"type=bind,src={data},dst=/fixture",
               "--entrypoint", "python3", "zentauri:" + NEW, "-IB", "-c",
               'import shutil,pathlib\nfor p in pathlib.Path("/fixture").iterdir():\n'
               ' if p.is_dir() and not p.is_symlink(): shutil.rmtree(p)\n else: p.unlink()')
        data.rmdir()


if __name__ == "__main__":
    for key in list(os.environ):
        if key.startswith("ZENTAURI_"):
            del os.environ[key]
    with tempfile.TemporaryDirectory(prefix="zt-upgrade-", dir="/tmp") as directory:
        test(Path(directory))
