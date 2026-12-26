"""Opt-in test for image monitoring against Docker Hub.

Only the public python:3.13-alpine tag is compared. It must already be
present in the default engine. No Docker resources are created or changed.
Pass a native Zentauri executable and optionally a trusted Buildx binary.
"""
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time

TAG = "python:3.13-alpine"


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def verify(binary, root, plugin):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        endpoint = "127.0.0.1:" + str(sock.getsockname()[1])
    env = dict(PATH=os.defpath, HOME=str(root), ZENTAURI_BIND=endpoint,
               ZENTAURI_DATA=str(root / "state"), ZENTAURI_REGISTRIES="docker.io")
    if plugin:
        plugins = root / ".docker/cli-plugins"
        plugins.mkdir(parents=True)
        (plugins / "docker-buildx").symlink_to(plugin)
    cookie = ""
    server = None

    def docker(*args):
        return subprocess.run(["docker", "--context", "default", *args], env=env, cwd=root,
                              capture_output=True, check=True, text=True, timeout=30).stdout.strip()

    def request(path, body=None, expected=200):
        nonlocal cookie
        conn = http.client.HTTPConnection(endpoint, timeout=60)
        try:
            headers = {"Content-Type": "application/json", "Origin": "http://" + endpoint,
                       "X-Zentauri": "1", "Cookie": cookie}
            conn.request("GET" if body is None else "POST", path,
                         None if body is None else json.dumps(body), headers)
            reply = conn.getresponse()
            result = json.loads(reply.read())
            if reply.status != expected:
                op = (body or {}).get("op", path)
                raise RuntimeError(f"{op} returned {reply.status} instead of {expected}. " + result.get("error", "")[:240])
            if reply.getheader("Set-Cookie"):
                cookie = reply.getheader("Set-Cookie").split(";")[0]
            return result
        finally:
            conn.close()

    def start():
        nonlocal server
        server = subprocess.Popen([binary], env=env, cwd=root, stdout=subprocess.DEVNULL)
        for _ in range(60):
            check(server.poll() is None, "Update test process terminated")
            try:
                return request("/api/session")
            except OSError:
                time.sleep(0.1)
        raise RuntimeError("Update test server did not start")

    def act(op, expected=200, **args):
        return request("/api/action", dict(op="updates." + op, context="default", args=args), expected)

    docker("buildx", "version")
    before = docker("image", "ls", "--no-trunc", "--digests", "--format", "{{.Digest}}", TAG)
    check(re.fullmatch(r"sha256:[0-9a-f]{64}", before), "Cache the public Python helper image first")
    try:
        check(start()["setup"], "Expected isolated empty installation")
        login = dict(username="updatetest", password=secrets.token_hex(20))
        code = (root / "state" / "setup-token").read_text().strip()
        request("/api/auth", dict(method="setup", code=code, **login))
        initial = act("status")
        check(not initial["tags"] and not initial["checks"] and not initial["hours"], "Unexpected default opt-in")
        for tags in ([], [TAG, TAG], ["python@" + before], ["test.invalid/library/python:3.13-alpine"]):
            act("scan", 400, tags=tags)
        state = act("scan", tags=[TAG])
        info = state["checks"][TAG]
        check(not info["error"] and info["local"] == before, "Buildx registry check failed")
        check(info["update"] == (info["local"] != info["remote"]), "Incorrect digest comparison")
        check(not state["hours"], "Manual check implicitly opted in")
        print("PASS  disabled by default, registry restrictions, manual public tag digest check", flush=True)

        settings = dict(tags=[TAG], hours=24, notify=False, revision=state["revision"])
        active = act("save", **settings)
        act("save", 400, **settings)
        check(active["hours"] == 24 and not active["notify"], "Monitor settings lost")
        server.terminate()
        server.wait(timeout=10)
        check(not start()["setup"], "Installation did not persist")
        request("/api/auth", dict(method="login", **login))
        deadline = time.monotonic() + 95
        while time.monotonic() < deadline:
            status = act("status")
            if status["last"]:
                break
            time.sleep(2)
        check(status["last"] and status["next"] - status["last"] == 86400, "Scheduled check did not run")
        check(status["checks"][TAG]["time"] > info["time"] and not status["checks"][TAG]["error"],
              "Scheduled digest comparison did not finish")
        disabled = act("save", revision=status["revision"], tags=[], hours=0, notify=False)
        check(not disabled["tags"] and disabled["next"] is None, "Monitor still active")
        check(before == docker("image", "ls", "--no-trunc", "--digests", "--format", "{{.Digest}}", TAG),
              "Local image changed")
        print("PASS  stale settings denied, scheduled check after restart, opt out, local image unchanged", flush=True)
    finally:
        if server and server.poll() is None:
            server.terminate()
            server.wait(timeout=15)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        plugin = Path(sys.argv[2]).resolve(strict=True) if len(sys.argv) > 2 else None
        verify(str(Path(sys.argv[1]).resolve(strict=True)), Path(tmp), plugin)
