"""Opt-in loopback GitOps test. Pass a native Zentauri binary. No Docker daemon or remote repository."""

import base64
import email
import http.client
import http.server
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import ExitStack, closing


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def git_server(root, env, authorization):
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # Keep test credentials out of logs.

        def handle_git(self):
            if (self.command, self.path) not in {
                ("GET", "/fixture.git/info/refs?service=git-upload-pack"),
                ("POST", "/fixture.git/git-upload-pack"),
            }:
                return self.send_error(404)
            if not secrets.compare_digest(self.headers.get("Authorization", ""), authorization):
                self.send_response(401)
                self.send_header("WWW-Authenticate", 'Basic realm="fixture"')
                self.end_headers()
                return
            path, _, query = self.path.partition("?")
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 <= size <= 65536:
                return self.send_error(413)
            cgi = dict(env, GIT_PROJECT_ROOT=str(root), GIT_HTTP_EXPORT_ALL="1",
                       REQUEST_METHOD=self.command, PATH_INFO=path, QUERY_STRING=query,
                       REMOTE_USER="fixture", REMOTE_ADDR="127.0.0.1",
                       CONTENT_TYPE=self.headers.get("Content-Type", ""), CONTENT_LENGTH=str(size),
                       HTTP_GIT_PROTOCOL=self.headers.get("Git-Protocol", ""))
            result = subprocess.run(["git", "http-backend"], input=self.rfile.read(size),
                                    capture_output=True, env=cgi, timeout=10)
            head, sep, body = result.stdout.partition(b"\r\n\r\n")
            if result.returncode or not sep:
                return self.send_error(502)
            headers = email.message_from_bytes(head)
            self.send_response(int(headers.get("Status", "200").split()[0]))
            self.send_header("Content-Type", headers.get_content_type())
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_GET = do_POST = handle_git

    cert, key = root / "cert.pem", root / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                    "-keyout", key, "-out", cert], env=env, check=True, capture_output=True, timeout=15)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, key)
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.socket = tls.wrap_socket(server.socket, server_side=True)
    return server


def stop(process):
    if process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(5)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()


def run(binary, gated=False):
    with tempfile.TemporaryDirectory() as work, ExitStack() as cleanup:
        root = Path(work).resolve()
        state, credentials = root / "state", root / "credentials.json"
        env = dict(PATH=os.defpath, HOME=str(root), TMPDIR=str(root),
                   GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null")

        def git(*args):
            return subprocess.run(["git", "--git-dir=fixture.git", "--work-tree=.", *args],
                                  cwd=root, env=env, check=True, text=True, capture_output=True,
                                  timeout=10).stdout.strip()

        def commit(version):
            (root / "compose.yaml").write_text(f"# {version}\nservices:\n  app:\n    image: fixture:{version}\n")
            git("add", "compose.yaml")
            git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", version)
            return git("rev-parse", "HEAD")[:8]

        git("init", "--initial-branch=main")
        initial = commit("one")
        git("tag", "stable")
        user, token = secrets.token_hex(8), secrets.token_hex(24)
        auth = "Basic " + base64.b64encode(f"{user}:{token}".encode()).decode()
        server = cleanup.enter_context(git_server(root, env, auth))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        cleanup.callback(server.shutdown)
        repo = f"https://127.0.0.1:{server.server_port}/fixture.git"
        credentials.touch(mode=0o600)
        credentials.write_text(json.dumps([dict(repository=repo, username=user, token=token)]))
        changes = root / "changes.json"
        def approve(ticket):
            change = dict(context="fixture", stack="gitops", ticket=ticket,
                          repository=repo, branch="main", file="compose.yaml",
                          commit=git("rev-parse", "HEAD"),
                          start="2025-01-01T00:00:00Z", end="2099-01-01T00:00:00Z")
            changes.write_text(json.dumps([change]))
        if gated:
            changes.touch(mode=0o600)
            changes.write_text("[]")
            env.update(ZENTAURI_GIT_ONLY="1", ZENTAURI_CHANGE_FILE=str(changes))

        # Give Zentauri a private PATH with only Git and this no-op Docker substitute.
        tools = root / "bin"
        tools.mkdir()
        (tools / "git").symlink_to(shutil.which("git", path=env["PATH"]))
        shim = tools / "docker"
        shim.write_text("""#!/bin/sh
set -eu
[ "$1 $2" = "--context fixture" ] || exit 1
[ "$3" = ps ] && exit 0
[ "$3 $4 $5 $6" = "compose --project-name gitops --file" ] || exit 1
case "$8" in
  config) test -f "$7"; echo '{"services":{"app":{"image":"fixture:test"}}}'; if [ -f "$HOME/revoke" ]; then echo '[]' > "$HOME/changes.json"; fi ;;
  up) IFS= read -r version < "$7"; echo "$version" >> "$HOME/applied" ;;
  *) exit 1 ;;
esac
""")
        shim.chmod(0o700)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        address = f"127.0.0.1:{port}"
        app = subprocess.Popen([binary], cwd=root, start_new_session=True, stdout=subprocess.DEVNULL,
            env=dict(env, PATH=str(tools), GIT_SSL_CAINFO=str(root / "cert.pem"),
                     ZENTAURI_BIND=address, ZENTAURI_DATA=str(state),
                     ZENTAURI_GIT_CREDENTIALS_FILE=str(credentials)))
        cleanup.callback(stop, app)
        cookie = ""

        def api(path, body=None, expected=200):
            nonlocal cookie
            headers = {"Content-Type": "application/json", "X-Zentauri": "1",
                       "Origin": "http://" + address, "Cookie": cookie} if body is not None else {}
            with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=30)) as client:
                client.request("POST", "/api/" + path, json.dumps(body) if body is not None else b"", headers)
                response = client.getresponse()
                result = json.loads(response.read())
                if response.getheader("Set-Cookie"):
                    cookie = response.getheader("Set-Cookie").split(";")[0]
                label = body.get("op", "auth") if body else "webhook"
                check(response.status == expected, f"{label} returned {response.status}, expected {expected}")
                return result

        for _ in range(100):
            check(app.poll() is None, "Zentauri exited during startup")
            if (state / "setup-token").is_file():
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=1):
                        break
                except OSError:
                    pass
            time.sleep(0.05)
        else:
            raise RuntimeError("Server startup timed out")
        login = dict(username="fixture", password=secrets.token_hex(24))
        api("auth", dict(method="setup", code=(state / "setup-token").read_text().strip(), **login))
        api("auth", dict(method="logout"))
        api("auth", dict(method="login", **login))

        def deploy(op, expected=200, **args):
            return api("action", dict(op="deploy." + op, context="fixture", args=dict(name="gitops", **args)), expected)

        refs = deploy("refs", repository=repo)
        check(refs["authenticated"] and [r["name"] for r in refs["refs"]] == ["main", "stable"], "Git refs")
        check(refs["refs"][1]["tag"] and refs["refs"][1]["commit"].startswith(initial), "Tag mismatch")
        if gated:
            deploy("save", 400, repository=repo, source="git")
            check(not (root / "applied").exists(), "Unapproved initial deployment")
            approve("CHG-1")
        deploy("save", repository=repo, source="git", branch="main", file="compose.yaml", interval=60)
        first = deploy("details")["revision"]
        check(first.startswith(initial), "Initial commit mismatch")
        old, current = deploy("token")["token"], deploy("token")["token"]
        check(old != current, "Webhook rotation failed")
        api("webhook/" + secrets.token_hex(32), expected=400)
        api("webhook/" + old, expected=400)
        latest = commit("two")
        if gated:
            api("webhook/" + current, expected=400)
            deploy("preview", 400, action="sync", expectedRevision=first)
            deploy("sync", 400, expectedRevision=first)
            approve("CHG-2")
            (root / "revoke").touch()
            api("webhook/" + current, expected=400)
            (root / "revoke").unlink()
            check(changes.read_text().strip() == "[]", "Validation hook did not run")
            check((root / "applied").read_text().splitlines() == ["# one"], "Unapproved update applied")
            check(deploy("details")["revision"] == first, "Denied revision persisted")
            approve("CHG-3")
        check(api("webhook/" + current)["success"], "Webhook was not accepted")
        updated = deploy("details")
        check(updated["revision"].startswith(latest) and len(updated["history"]) == 2, "Update mismatch")
        if gated:
            check([r["change"] for r in updated["history"]] == ["CHG-3", "CHG-1"], "Ticket history mismatch")
            check(updated["history"][0]["commit"] == git("rev-parse", "HEAD"), "Commit mismatch")
            deploy("rollback", 403, revision=first)
            changes.unlink()
            deploy("sync", 400, expectedRevision=updated["currentRevision"])
            check((root / "applied").read_text().splitlines() == ["# one", "# two"], "Missing file did not block")
            print("PASS  change approvals, exact commit, mid-validation revocation and revision records")
            return
        preview = deploy("preview", action="rollback", revision=first, expectedRevision=updated["currentRevision"])
        deploy("rollback", revision=first, expectedRevision=updated["currentRevision"], review=preview["review"])
        restored = deploy("details")
        check(restored["revision"] == first and restored["interval"] == 0, "Rollback mismatch")
        api("webhook/" + current, expected=400)
        check((root / "applied").read_text().splitlines() == ["# one", "# two", "# one"], "Compose order")
        params = dict(repository=repo, source="git", branch="stable", tag=True, expectedRevision=first)
        shape = deploy("preview", action="save", **params)
        deploy("save", review=shape["review"], **params)
        check(deploy("details")["deployedCommit"].startswith(initial), "Did not deploy selected tag")
        revoke = deploy("token")["token"]
        deploy("disableToken")
        check(not deploy("details")["webhookEnabled"], "Webhook still enabled")
        api("webhook/" + revoke, expected=400)
        check(not list(root.glob("zentauri-fetch-*")), "Temporary Git credentials left behind")
        for file in state.rglob("*"):
            if file.is_file():
                data = file.read_bytes()
                check(all(s.encode() not in data for s in (token, auth, old, current)), "Secret in saved state")
        print("PASS  local private HTTPS Git, webhook rotation, update, rollback and revocation")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 scripts/test_gitops.py PATH_TO_ZENTAURI")
    run(Path(sys.argv[1]).resolve(strict=True))
    run(Path(sys.argv[1]).resolve(strict=True), gated=True)
