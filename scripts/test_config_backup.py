"""Loopback S3-compatible PUT, scheduling and offline restore with synthetic state."""

from contextlib import ExitStack
import hashlib
import http.server
import json
import os
from pathlib import Path
import secrets
import ssl
import shutil
import subprocess
import sys
import tempfile
import threading
import time

from test_recovery import check, serve
from test_gateway import certificates

SCRIPTS = Path(__file__).resolve().parent


def run(binary, root, cleanup):
    certificates(root)
    cert = root / "ca.pem"
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(root / "tls/fullchain.pem", root / "tls/privkey.pem")
    objects = {}
    received = threading.Event()
    status = 200
    access, secret, token = (secrets.token_hex(18) for _ in range(3))

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass

        def do_PUT(self):
            auth = self.headers.get("Authorization", "")
            length = int(self.headers.get("Content-Length", "0"))
            check(0 < length < 1000000, "Invalid archive size")
            data = self.rfile.read(length)
            check(auth.startswith("AWS4-HMAC-SHA256 Credential=" + access + "/")
                  and "/eu-west-1/s3/aws4_request" in auth and "Signature=" in auth,
                  "Missing curl SigV4 authorization")
            check(self.headers.get("x-amz-security-token") == token, "Missing temporary token")
            check(self.headers.get("x-amz-content-sha256") == hashlib.sha256(data).hexdigest(),
                  "Wrong upload payload digest")
            check(self.headers.get("If-None-Match") == "*", "Existing keys are not protected")
            check(self.path.startswith("/zentauri-test/daily/config/zentauri-") and self.path.endswith(".tar.gz"),
                  "Unexpected object path")
            if status == 200:
                check(self.path not in objects, "Reused an existing key")
                objects[self.path] = data
            self.send_response(status)
            if status == 307:
                self.send_header("Location", "/unexpected")
            self.send_header("Content-Length", "0")
            self.send_header("Connection", "close")
            self.end_headers()
            received.set()

    server = cleanup.enter_context(http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler))
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    cleanup.callback(server.shutdown)
    path, state = root / "s3.json", root / "data"
    path.touch(mode=0o600)
    path.write_text(json.dumps(dict(endpoint=f"https://127.0.0.1:{server.server_port}", bucket="zentauri-test",
                                    region="eu-west-1", prefix="daily/config", caFile=str(cert),
                                    accessKey=access, secretKey=secret, sessionToken=token)))
    # Never inherit real Docker access, curl config, credentials or provider settings.
    tools = root / "bin"
    tools.mkdir()
    shim = tools / "docker"
    shim.write_text("""#!/bin/sh
case "$*" in
  'context ls --quiet') echo default ;;
  '--context default ps '*|'--context default compose --project-name demo '*) exit 0 ;;
  *) exit 1 ;;
esac
""")
    shim.chmod(0o700)
    curl_check = tools / "curl"
    curl_check.write_text("#!" + sys.executable + "\n" + """import os, sys, json, subprocess
from pathlib import Path
root=Path(__file__).parent.parent
secret=json.loads((root / 's3.json').read_text())
for field in ('accessKey','secretKey','sessionToken'):
    if secret[field] in repr(sys.argv) + repr(dict(os.environ)):
        raise SystemExit(99)
with (root/'diagnostics').open('w') as err:
    raise SystemExit(subprocess.run([CURL_BIN,*sys.argv[1:],'--show-error'], stderr=err).returncode)
""".replace("CURL_BIN", repr(shutil.which("curl",path=os.defpath))))
    curl_check.chmod(0o700)
    env = dict(PATH=f"{tools}:{os.defpath}", HOME=str(root), TMPDIR=str(root),
               ZENTAURI_BACKUP_FILE=str(path), ZENTAURI_BACKUP_SCRIPT=str(SCRIPTS / "config_backup.py"))
    login = ("fixture", secrets.token_hex(24))
    marker = secrets.token_hex(18)
    with serve(binary, state, env) as api:
        sid = api.login(*login, (state / "setup-token").read_text().strip())

        def backup(op, expected=200, **args):
            result = api.action(sid, "backup." + op, args, expected)
            check(all(item not in json.dumps(result) for item in (access, secret, token)),
                  "API exposed storage credentials")
            return result

        settings = backup("status")
        check(settings["hours"] == 0 and not objects, "Schedule enabled by default")
        api.request("/api/action", dict(op="deploy.save", context="default", args=dict(
            name="demo", source="editor", yaml="services: {}", overrides=["services: {}"], env="KEY=test")), sid)
        api.request("/api/action", dict(op="deploy.templateSave", context="default",
                                       args=dict(name="fixture", yaml="services: {}")), sid)
        for ignored in ["volume-archives/data.tar", "docker/config.json", "metrics/example.json",
                        "deployments/.draft-test/compose.yaml", "deployments/old/compose.yaml", "state.tmp"]:
            file = state / ignored
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(marker)
        folder, = (state / "deployments").glob("[a-f0-9]" * 32)
        (folder / "bound-data").write_text(marker)

        path.chmod(0o644)
        backup("save", 400, hours=4)
        backup("run", 400)
        path.chmod(0o600)
        check(not received.is_set() and not objects, "Insecure credentials were accepted")
        # A redirect must fail even when curl reports successful transfer.
        status = 307
        failure = backup("run", 400)
        if not received.wait(timeout=2):
            reason = (root / "diagnostics").read_text()
            check(all(item not in reason for item in (access,secret,token)), "Credential in diagnostics")
            raise RuntimeError(failure["error"]+" "+reason)
        check(backup("status")["error"], "Missing error after refused redirect")
        status = 200
        result = backup("run")
        check(result["lastSuccess"] and not result["error"] and len(objects) == 1, "Manual backup failed")
        archive = root / "manual.tar.gz"
        archive.write_bytes(next(iter(objects.values())))
        check(archive.stat().st_size == result["size"], "Incorrect upload size")
        print("PASS  private credentials, loopback HTTPS PUT, SigV4 fields and redirect refusal", flush=True)

        restored = root / "restored"
        subprocess.run([sys.executable, "-B", SCRIPTS / "backup.py", "restore", archive, restored],
                       env=env, check=True, timeout=20, capture_output=True)
        for file in restored.rglob("*"):
            if file.is_file():
                check(all(s.encode() not in file.read_bytes() for s in (access, secret, token, marker)),
                      "Excluded data or credentials in archive")
        for excluded in ("volume-archives", "docker", "metrics", "audit.json", "config-backup.json"):
            check(not (restored / excluded).exists(), "Unexpected restored file")
        print("PASS  allowlisted configuration and restore through backup.py", flush=True)
        received.clear()
        backup("save", hours=2)
        check(received.wait(timeout=80), "Scheduled upload did not run")
        for _ in range(100):
            result = backup("status")
            if not result["running"]:
                break
            time.sleep(0.1)
        check(len(objects) == 2 and result["next"] - result["lastSuccess"] == 7200,
              "Scheduled upload did not advance")
        check(not backup("save", hours=0)["next"], "Unable to pause backups")
        check(not list(root.glob("zentauri-config-*")), "Temporary workspace left behind")
        print("PASS  automatic scheduled upload, next run, pause and cleanup", flush=True)

    with serve(binary, restored, env, maintenance=True) as recovered:
        session = recovered.login(*login)
        for op, name in [("deploy.details", "demo"), ("deploy.template", "fixture")]:
            payload = dict(context="default", op=op, args={"name": name})
            result = recovered.request("/api/action", payload, session)[0]
            check(result["yaml"] == "services: {}", "Restored editor or template not accessible")
            if name == "demo":
                check(result["overrides"] == ["services: {}"] and result["env"] == "KEY=test",
                      "Restored editor inputs missing")
        recovered.action(session, "backup.run", {}, 423)
        check(not recovered.action(session, "backup.status")["hours"], "Restored schedule was active")
    print("PASS  isolated maintenance startup, administrator recovery and inactive backup schedule")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 -B scripts/test_config_backup.py LOCAL_ZENTAURI_BINARY")
    with tempfile.TemporaryDirectory(prefix="zentauri-s3-") as work, ExitStack() as tasks:
        run(Path(sys.argv[1]).resolve(strict=True), Path(work).resolve(), tasks)
