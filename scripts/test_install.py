"""Opt-in disposable local Docker installer check. Pass --ghcr after publishing stable."""
import argparse
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import urllib.request
import json

import pexpect

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = (ROOT / "install.sh").read_text()
COMPOSE = (ROOT / "compose.ghcr.yaml").read_text()
IMAGE = "ghcr.io/satsuyasystems/zentauri:stable"


def docker(*args):
    return subprocess.check_output(["docker", "--context", "default", *args], text=True).strip()


def exercise(work, custom, published):
    project = "zt-install-" + secrets.token_hex(5)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    script = SCRIPT.replace("/srv/zentauri", str(work / "data")).replace("project=zentauri", "project=" + project)
    script = script.replace("name: zentauri\n", "name: " + project + "\n")
    # Use a private test directory, a free loopback port and a root-owned
    # fixture created through Docker instead of invoking sudo in a test.
    script = script.replace("port=7878 secure=", "port=" + port + " secure=")
    script = script.replace("root=(sudo)", 'root=(docker run --rm --pull=never --network=none --mount "type=bind,src='
                            + str(work) + ',dst=' + str(work) + '" --entrypoint /bin/busybox zentauri:6.0.0)')
    if not published:
        script = script.replace(IMAGE, "zentauri:6.0.0").replace('"${preview[@]}" pull', 'docker image inspect "$image" >/dev/null')
    (work / "installer").write_text(script)
    env = dict(os.environ, HOME=str(work), NO_COLOR="1",
               DOCKER_CONFIG=os.environ.get("DOCKER_CONFIG", str(Path.home() / ".docker")))
    config = work / ".config/zentauri"
    compose = ("compose", "-p", project, "-f", str(config / "compose.yaml"))

    def launch():
        return pexpect.spawn("bash", ["-c", "cat installer | bash"], cwd=str(work), env=env,
                             encoding="utf-8", timeout=140)

    def answer(child, prompt, response=""):
        child.expect_exact(prompt)
        child.sendline(response)

    def finish(child, code=0):
        child.expect(pexpect.EOF)
        child.close()
        assert child.exitstatus == code, child.before[-300:]

    try:
        child = launch()
        answer(child, "Installation [1]", "2" if custom else "")
        if custom:
            answer(child, "HTTP bind address", "999.1.1.1")
            answer(child, "HTTP bind address", "127.0.0.1")
            answer(child, "Host port", "70000")
            answer(child, "Host port", port)
            answer(child, "Use HTTPS-only cookies", "n")
            answer(child, "Home directory [")
            answer(child, "Docker contexts,", "-")
            answer(child, "Require Git deployments", "y")
            answer(child, "Require CPU and memory limits", "y")
            answer(child, "Restrict privileged Compose options", "y")
            answer(child, "Allowed hosts,", "https://example.org")
            answer(child, "Allowed hosts,", "docker.io,ghcr.io")
        answer(child, "Install and start Zentauri")
        answer(child, "Show the setup code", "n")
        finish(child)
        settings = config / ".env"
        env_before = settings.read_bytes()
        assert settings.stat().st_mode & 0o077 == 0
        assert (config / "compose.yaml").stat().st_mode & 0o077 == 0
        cid = docker(*compose, "ps", "-q", "zentauri")
        info = json.loads(docker("inspect", cid))[0]
        assert info["State"]["Health"]["Status"] == "healthy"
        opts = dict(line.split("=", 1) for line in info["Config"]["Env"])
        for flag in ["GIT_ONLY", "REQUIRE_LIMITS", "RESTRICT_COMPOSE"]:
            assert opts["ZENTAURI_" + flag] == str(int(custom))
        assert opts["ZENTAURI_MONITOR_CONTEXTS"] == ("" if custom else "default")
        assert opts["ZENTAURI_REGISTRIES"] == ("docker.io,ghcr.io" if custom else "")
        assert not any(m["Type"] == "volume" for m in info["Mounts"])
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        assert json.load(client.open("http://127.0.0.1:" + port + "/healthz"))["status"] == "ok"
        child = launch()
        child.expect_exact("This Compose project already exists")
        finish(child, 1)
        assert settings.read_bytes() == env_before and docker(*compose, "ps", "-q", "zentauri") == cid
        print("PASS", "custom" if custom else "normal", "health, configuration and repeat guard")
    finally:
        if (config / "compose.yaml").exists():
            docker(*compose, "down")
        if (work / "data").exists():
            docker("run", "--rm", "--network=none", "--pull=never",
                   "--mount", f"type=bind,src={work},dst=/fixture", "--entrypoint", "python3",
                   "zentauri:6.0.0", "-IB", "-c", 'import shutil; shutil.rmtree("/fixture/data")')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ghcr", action="store_true")
    args = parser.parse_args()
    assert SCRIPT.split("<<'ZENTAURI_COMPOSE'\n")[1].split("ZENTAURI_COMPOSE\n")[0] == COMPOSE
    for custom in [False, True]:
        with tempfile.TemporaryDirectory(prefix="zt-install-", dir="/tmp") as work:
            exercise(Path(work), custom, args.ghcr)
