"""Exercise unattended updates and rollback on a real local Docker daemon.

Usage: python3 -B scripts/test_autoupdate.py target/debug/zentauri [PATH_TO_DOCKER_BUILDX]
Needs the pinned Python volume-helper image in the default engine. Only the
randomly named application image is pulled, from this test's loopback HTTP
registry. Nothing is pushed. No live Zentauri login, data or credentials used.
"""
import contextlib
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tarfile
import tempfile
from threading import Thread

from test_kube import serve
from test_workloads import HELPER

MEDIA = "application/vnd.oci.image."
MARK = "io.zentauri.update-fixture"


def docker(*args, binary=False):
    data = subprocess.run(["docker", "--context", "default", *args], stdout=subprocess.PIPE,
                          timeout=90, check=True).stdout
    return data if binary else data.decode().strip()


@contextlib.contextmanager
def local_images(repo):
    """Serve the cached helper layers with three unique fixture configurations."""
    entries, versions = {}, {}

    def add(kind, data):
        if not isinstance(data, bytes):
            data = json.dumps(data, separators=(",", ":")).encode()
        digest = "sha256:" + hashlib.sha256(data).hexdigest()
        entries[digest] = (MEDIA + kind, data)
        return dict(mediaType=MEDIA + kind, digest=digest, size=len(data))

    # Read regular members into memory. The archive is never extracted to disk.
    with tarfile.open(fileobj=io.BytesIO(docker("image", "save", HELPER, binary=True))) as tar:
        manifest = json.load(tar.extractfile("manifest.json"))[0]
        config = json.load(tar.extractfile(manifest["Config"]))
        layers = []
        for path in manifest["Layers"]:
            data = tar.extractfile(path).read()
            encoding = "+gzip" if data.startswith(b"\x1f\x8b") else ""
            layers.append(add("layer.v1.tar" + encoding, data))
    for release in ("one", "two", "bad"):
        app = config["config"]
        app["Labels"] = {MARK: repo, "update.release": release}
        app["Env"] = [s for s in app.get("Env", []) if not s.startswith("FIXTURE_RELEASE=")]
        app["Env"].append("FIXTURE_RELEASE=" + release)
        body = dict(schemaVersion=2, mediaType=MEDIA + "manifest.v1+json",
                    config=add("config.v1+json", config), layers=layers)
        versions[release] = add("manifest.v1+json", body)["digest"]
    state = {"tag": "one"}
    prefix = "/v2/" + repo + "/"

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/v2/":
                content, kind, digest = b"{}", "application/json", None
            elif path.startswith((prefix + "manifests/", prefix + "blobs/")):
                digest = path.rsplit("/", 1)[-1]
                if digest == "latest":
                    digest = versions[state["tag"]]
                if digest not in entries:
                    return self.send_error(404)
                kind, content = entries[digest]
            else:
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Docker-Distribution-Api-Version", "registry/2.0")
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(len(content)))
            if digest:
                self.send_header("Docker-Content-Digest", digest)
            self.end_headers()
            if self.command == "GET":
                self.wfile.write(content)

        do_HEAD = do_GET

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            yield f"127.0.0.1:{server.server_port}/{repo}:latest", state
        finally:
            server.shutdown()


def test(binary, root, plugin):
    tools = root / "bin"
    tools.mkdir()
    (tools / "docker").symlink_to(shutil.which("docker"))
    plugins = root / ".docker/cli-plugins"
    plugins.mkdir(parents=True)
    os.environ["DOCKER_CONFIG"] = str(plugins.parent)
    if plugin:
        (plugins / "docker-buildx").symlink_to(plugin)
    key = "zt-auto-" + secrets.token_hex(12)
    label = MARK + "=" + key
    volume = key + "-data"

    def owned(kind):
        fmt = "{{.Name}}" if kind == "volume" else "{{.ID}}"
        options = [] if kind == "volume" else ["--all", "--no-trunc"]
        return set(docker(kind, "ls", *options, "--filter", "label=" + label, "--format", fmt).splitlines())

    def running():
        info = json.loads(docker("container", "inspect", key))[0]
        assert info["Config"]["Labels"][MARK] == key and info["State"]["Running"]
        return info["Id"], info["Image"], info["Config"]["Env"]

    docker("image", "inspect", "--format", "{{.Id}}", HELPER)
    assert not any(owned(kind) for kind in ("image", "container", "volume"))
    assert not docker("volume", "ls", "-q", "--filter", "name=" + volume)
    with local_images(key) as (image, state), serve(binary, root, ZENTAURI_MONITOR_CONTEXTS="") as api:
        def act(op, expected=200, **args):
            return api("action", dict(op=op, context="default", args=args), expected)

        def rules():
            return act("studio.status")["rules"]

        def archives():
            return act("storage.status")["archives"]

        try:
            assert not docker("image", "ls", "-q", image)
            docker("image", "pull", image)
            docker("volume", "create", "--label", label, volume)
            assert owned("volume") == {volume}
            command = ("import os,signal,sys,time; signal.signal(signal.SIGTERM,lambda *a:sys.exit(0));"
                       "sys.exit(2) if os.environ['FIXTURE_RELEASE']=='bad' else time.sleep(300)")
            first = docker("create", "--pull=never", "--network=none", "--cap-drop=ALL",
                           "--label", label, "--name", key, "--mount", "type=volume,source=" + volume +
                           ",target=/data", image, "python", "-c", command)
            assert not rules() and not archives()
            enable = dict(id=first, image=image, hours=12, backup=True)
            act("studio.automate", 400, confirm="mistake", **enable)
            assert not rules()
            act("studio.automate", confirm=key, **enable)
            assert rules()[0]["id"] == first and rules()[0]["hours"] == 12
            act("studio.checkNow", id=first)
            assert rules()[0]["status"].startswith("Skipped") and not archives()
            docker("start", first)
            _, old, env = running()
            assert "FIXTURE_RELEASE=one" in env
            act("studio.checkNow", id=first)
            assert rules()[0]["status"] == "Current" and running()[0] == first and not archives()
            print("PASS  explicit opt-in, stopped-container skip and unchanged registry digest", flush=True)

            state["tag"] = "two"
            blocked = root / "state" / "volume-archives"
            blocked.write_text("test-only unavailable directory")
            try:
                act("studio.checkNow", 400, id=first)
                assert running()[:2] == (first, old) and rules()[0]["id"] == first
                assert docker("image", "inspect", "--format", "{{.Id}}", image) == old
            finally:
                blocked.unlink()
            print("PASS  unavailable backup storage blocked the new pull and replacement", flush=True)
            act("studio.checkNow", id=first)
            second, new, env = running()
            assert second != first and new != old and "FIXTURE_RELEASE=two" in env
            rule, = rules()
            assert rule["id"] == second and rule["last"] and rule["next"] > rule["last"]
            assert rule["status"].startswith("Updated")
            assert [a["name"] for a in archives()] == [volume]
            act("studio.checkNow", 400, id=first)
            act("studio.checkNow", id=second)
            assert rules()[0]["status"] == "Current" and running()[0] == second
            assert len(archives()) == 1
            print("PASS  real local pull, preflight backup, replacement, exact ID follow and stale ID refusal",
                  flush=True)

            state["tag"] = "bad"
            before = owned("container")
            act("studio.checkNow", 400, id=second)
            assert running()[:2] == (second, new) and owned("container") == before
            assert rules()[0]["id"] == second and "failed" in rules()[0]["status"].lower()
            assert len(archives()) == 2
            print("PASS  failed startup restored the original running ID and preserved backup", flush=True)

            act("workload.rollback", ids=[second], confirm="ROLLBACK")
            assert running()[:2] == (first, old)
            act("studio.checkNow", 400, id=second)
            assert running()[0] == first and rules()[0]["id"] == second
            act("studio.automate", id=second, hours=0)
            assert not rules()
            print("PASS  manual rollback does not transfer auto-update consent by name, disable rule", flush=True)
        finally:
            for cid in owned("container"):
                docker("container", "rm", "-f", cid)
            for name in owned("volume"):
                assert name == volume
                docker("volume", "rm", name)
            for iid in owned("image"):
                docker("image", "rm", "--no-prune", iid)
            assert not any(owned(kind) for kind in ("container", "image", "volume"))
            assert not docker("image", "ls", "-q", image)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as work:
        test(Path(sys.argv[1]).resolve(strict=True), Path(work),
             Path(sys.argv[2]).resolve(strict=True) if len(sys.argv) > 2 else None)
