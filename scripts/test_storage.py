"""Opt-in local Docker test. Pass the path to a built native Zentauri server.

Only newly created volumes with unique names are touched. Registration of
remote shares uses reserved documentation addresses with no mount attempts.
"""
import base64
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time

IMAGE = "python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e"


def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def check_storage(binary, root):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        endpoint = "127.0.0.1:" + str(sock.getsockname()[1])
    env = dict(PATH=os.defpath, HOME=str(root), ZENTAURI_BIND=endpoint, ZENTAURI_DATA=str(root / "state"))
    prefix = "zentauri-storage-test-" + secrets.token_hex(12)
    volume, protected, copy, nfs, smb = names = [prefix + "-" + s for s in ("data", "private", "copy", "nfs", "smb")]
    cookie = ""
    server = None

    def docker(*args):
        return subprocess.run(["docker", "--context", "default", *args], env=env, cwd=root,
                              capture_output=True, check=True, text=True, timeout=60).stdout.strip()

    def fixture(code, readonly=False):
        docker("run", "--pull=never", "--rm", "--network", "none", "--read-only",
               "--cap-drop=ALL", "--mount", "type=volume,source=" + volume + ",target=/data"
               + (",readonly" if readonly else ""), IMAGE, "python", "-I", "-B", "-c", code)

    def owned():
        return docker("volume", "ls", "--filter", "name=" + prefix, "--format", "{{.Name}}").splitlines()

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
            check(server.poll() is None, "Storage test process terminated")
            try:
                return request("/api/session")
            except OSError:
                time.sleep(0.1)
        raise RuntimeError("Storage test server did not start")

    def act(op, expected=200, name=volume, **opts):
        return request("/api/action", dict(op="storage." + op, context="default", args=dict(name=name, **opts)), expected)

    docker("image", "inspect", "--format", "{{.Id}}", IMAGE)
    check(not owned(), "Unexpected existing test volume")
    try:
        docker("volume", "create", "--label", "io.zentauri.test=" + prefix, volume)
        docker("volume", "create", "--label", "io.zentauri.test=" + prefix, "--label", "io.zentauri.protected=true", protected)
        fixture("import os; os.symlink('/etc', '/data/escape')")
        check(start()["setup"], "Expected isolated empty installation")
        login = dict(username="storagetest", password=secrets.token_hex(20))
        code = (root / "state" / "setup-token").read_text().strip()
        request("/api/auth", dict(method="setup", code=code, **login))
        act("list", 400, name=protected, path="")
        act("backup", 400, name=protected)
        act("list", 400, path="escape")
        act("list", 400, path="../etc")
        act("backup", 400)
        check(not act("status")["archives"], "Failed backup retained an archive")
        fixture("import os; os.unlink('/data/escape'); os.symlink('files', '/data/pointer')")
        print("PASS  protected volumes, traversal, escaping links and failed archives", flush=True)

        data = base64.b64encode(secrets.token_bytes(1024 * 1024)).decode()
        act("mkdir", path="files")
        act("upload", path="files/test.bin", data=data)
        act("upload", 400, path="files/test.bin", data=data)
        act("upload", 400, path="pointer/escaped", data="AA==")
        entry, = act("list", path="files")["entries"]
        check(act("read", path="files/test.bin", revision=entry["revision"])["data"] == data, "Binary mismatch")
        act("rename", path="files/test.bin", revision=entry["revision"], target="renamed.bin")
        act("remove", 400, path="files/renamed.bin", revision="obsolete", confirm="renamed.bin")
        print("PASS  create folder, binary transfer, no overwrite, rename and stale delete protection", flush=True)

        import io
        import zipfile
        act("mkdir", path="transfer")
        def file(path):
            folder, filename = path.rsplit("/", 1)
            item = next(e for e in act("list", path=folder)["entries"] if e["name"] == filename)
            return dict(path=path, revision=item["revision"])
        partial = act("writePart", path="transfer/data.bin", data=data, size=1048579, offset=0)
        check(not any(f["name"] == "data.bin" for f in act("list", path="transfer")["entries"]), "Published partial file")
        act("writePart", 400, path="transfer/data.bin", data="YWJj", size=1048579, offset=0xFFFFF, **partial)
        act("writePart", path="transfer/data.bin", data="YWJj", size=1048579, offset=1048576, **partial)
        big = file("transfer/data.bin")
        check(act("chunk", **big, offset=0)["data"] == data, "First chunk")
        check(act("chunk", **big, offset=1048576)["data"] == "YWJj", "Last chunk")
        act("upload", path="transfer/note", data="YWJj")
        small = file("transfer/note")
        act("save", **small, data="eHl6", confirm="note")
        act("save", 400, **small, data="YWJj", confirm="note")
        act("metadata", **file("transfer/note"), mode="640", owner="120:130", confirm="note")
        act("copy", **file("transfer/note"), target="transfer/original")
        act("copy", 400, **file("transfer/note"), target="transfer/original")
        act("move", **file("transfer/original"), target="transfer/moved")
        check(act("read", **file("transfer/moved"))["data"] == "eHl6", "Edited copy")
        for filename, member in [("safe.zip", "sub/file"), ("unsafe.zip", "../unsafe")]:
            payload = io.BytesIO()
            with zipfile.ZipFile(payload, "w") as archive:
                archive.writestr(member, b"abc")
            act("upload", path="transfer/" + filename, data=base64.b64encode(payload.getvalue()).decode())
            act("extract", 400 if filename == "unsafe.zip" else 200, **file("transfer/" + filename), target="transfer/" + filename + "-extracted")
        check(act("read", **file("transfer/safe.zip-extracted/sub/file"))["data"] == "YWJj", "ZIP contents")
        print("PASS  multi-part files, stale edits, permissions, copy, move, ZIP extraction and unsafe archive refusal", flush=True)

        act("create", name=nfs, protocol="nfs", address="192.0.2.1", share="/test", readonly=True)
        args = dict(protocol="cifs", address="192.0.2.2", share="Shared", username="test", password=secrets.token_hex(24))
        act("create", 400, name=smb, **args)
        act("create", name=smb, **args, acknowledge=True)
        check(docker("volume", "inspect", "--format", "{{.Options.type}}", nfs, smb).splitlines() == ["nfs", "cifs"],
              "Unexpected share options")
        check(args["password"] not in (root / "state" / "audit.json").read_text(), "SMB credentials leaked")
        print("PASS  NFS and SMB option registration without mounting or contacting a share", flush=True)

        act("backup")
        archive, = act("status")["archives"]
        act("restore", 400, id=archive["id"], target=volume, confirm=volume)
        act("restore", name=volume, id=archive["id"], target=copy, confirm=copy)
        check(act("read", name=copy, path="files/renamed.bin",
                  revision=act("list", name=copy, path="files")["entries"][0]["revision"])["data"] == data,
              "Archive did not round-trip")
        item, = act("list", path="files")["entries"]
        act("remove", path="files/renamed.bin", confirm="renamed.bin", revision=item["revision"])
        check(not act("list", path="files")["entries"], "File still present")
        check(len(act("list", name=copy, path="files")["entries"]) == 1, "Restore modified the source volume")
        act("forget", id=archive["id"], confirm=volume)
        check(not act("status")["archives"], "Archive still present")
        print("PASS  verified streaming backup, restore into a fresh volume, file and archive removal", flush=True)

        act("schedule", hours=1, keep=2)
        server.terminate()
        server.wait(timeout=10)
        check(not start()["setup"], "Installation did not persist")
        request("/api/auth", dict(method="login", **login))
        check(act("status")["schedules"][0]["keep"] == 2, "Schedule did not persist")
        deadline = time.monotonic() + 85
        while time.monotonic() < deadline:
            status = act("status")
            if status["schedules"][0]["last"]:
                break
            time.sleep(2)
        check(len(status["archives"]) == 1 and status["archives"][0]["scheduled"], "Scheduled run missing")
        act("schedule", hours=0)
        check(not act("status")["schedules"], "Schedule still present")
        print("PASS  schedule persisted across restart, unattended archive created, schedule disabled", flush=True)
    finally:
        if server and server.poll() is None:
            server.terminate()
            server.wait(timeout=15)
        for item in owned():
            check(item in names, "Unexpected test volume")
            labels = json.loads(docker("volume", "inspect", "--format", "{{json .Labels}}", item))
            check(labels.get("io.zentauri.test") == prefix or labels.get("io.zentauri.creation"),
                  "Missing expected ownership label")
            docker("volume", "rm", item)
        check(not owned(), "Storage test resources remain")
        print("PASS  isolated test volume cleanup", flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        check_storage(str(Path(sys.argv[1]).resolve(strict=True)), Path(tmp))
