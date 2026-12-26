"""Offline recovery drill with a disposable native server and synthetic accounts."""

from contextlib import contextmanager
import http.client
import json
import os
from pathlib import Path
import secrets
import select
import socket
import stat
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
BACKUP = ROOT / "scripts/backup.py"


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


class API:
    def __init__(self, address):
        self.address = address

    def request(self, route, data=None, cookie="", expected=200):
        headers = {"Content-Type": "application/json", "X-Zentauri": "1",
                   "Origin": "http://" + self.address, "Cookie": cookie}
        conn = http.client.HTTPConnection(self.address, timeout=10)
        try:
            conn.request("GET" if data is None else "POST", route,
                         None if data is None else json.dumps(data), headers)
            response = conn.getresponse()
            check(response.status == expected, f"{route} expected {expected}, got {response.status}")
            sid = response.getheader("Set-Cookie", "").split(";")[0]
            return json.loads(response.read()), sid
        finally:
            conn.close()

    def login(self, name, password, code=None):
        data = dict(method="login", username=name, password=password)
        if code:
            data.update(method="setup", code=code)
        _, sid = self.request("/api/auth", data)
        check(sid.startswith("zentauri=") and len(sid) > 20, "Missing session cookie")
        return sid

    def session(self, cookie=""):
        return self.request("/api/session", cookie=cookie)[0]

    def action(self, cookie, op, args=None, expected=200):
        return self.request("/api/action", dict(op=op, args=args or {}), cookie, expected)[0]


@contextmanager
def serve(binary, state, env, maintenance=False):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = f"127.0.0.1:{sock.getsockname()[1]}"
    settings = dict(env, ZENTAURI_BIND=address, ZENTAURI_DATA=str(state),
                    ZENTAURI_MAINTENANCE="1" if maintenance else "0")
    with subprocess.Popen([binary], cwd=state.parent, env=settings, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            # Wait for our own listener before sending any credentials.
            deadline = time.monotonic() + 10
            output = b""
            while f"Zentauri listening on http://{address}".encode() not in output:
                remaining = deadline - time.monotonic()
                check(remaining > 0 and select.select([proc.stdout], [], [], remaining)[0],
                      "Server startup timed out")
                chunk = os.read(proc.stdout.fileno(), 4096)
                check(chunk, "Server exited during startup")
                output += chunk
            api = API(address)
            check(api.request("/healthz")[0]["status"] == "ok", "Health check failed")
            check(api.session()["maintenance"] is maintenance, "Wrong maintenance state")
            yield api
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
                raise RuntimeError("Server did not stop gracefully") from None
        check(proc.returncode == 0, "Server exited abnormally")


def main(binary):
    with tempfile.TemporaryDirectory(prefix="zentauri-recovery-") as work:
        root = Path(work).resolve()
        source, archive, restored = root / "source", root / "state.tar.gz", root / "restored"
        # Only context enumeration exists here. No host configuration or CLI is inherited.
        tools = root / "bin"
        tools.mkdir()
        shim = tools / "docker"
        shim.write_text("""#!/bin/sh
if [ "$*" = "context ls --quiet" ]; then
    printf '%s\\n' east west lab hidden
else
    : > "$HOME/unexpected-command"
    exit 1
fi
""")
        shim.chmod(0o700)
        env = dict(PATH=str(tools), HOME=str(root), DOCKER_CONFIG=str(root / "config"),
                   DOCKER_HOST=f"unix://{root}/missing.sock")

        def backup(op, first, second, locked=False):
            result = subprocess.run([sys.executable, "-I", "-B", BACKUP, op, first, second],
                                    cwd=root, env=env, capture_output=True, timeout=15)
            if locked:
                check(result.returncode == 1 and b"Data directory in use" in result.stderr
                      and not second.exists(), "Online backup was not refused by the service lock")
            else:
                check(result.returncode == 0, f"Backup utility failed during {op}")

        admin, password = secrets.token_hex(24), secrets.token_hex(24)
        operator = dict(name="Casey", admin=False, grants={"east": "viewer"})
        team = dict(name="Operations", members=["Casey"], grants={"west": "operator"})
        group = dict(name="Lab", description="Recovery drill", tags=["test"], contexts=["lab"],
                     teams={"Operations": "admin"}, users={})
        grants = {"east": "viewer", "west": "operator", "lab": "admin"}

        with serve(binary, source, env) as api:
            check(api.session()["setup"], "Expected a new installation")
            code = (source / "setup-token").read_text().strip()
            owner = api.login("Owner", admin, code)
            api.action(owner, "user.save", dict(operator, password=password))
            api.action(owner, "team.save", team)
            api.action(owner, "group.save", group)
            member = api.login("Casey", password)
            check(api.session(member)["user"] == dict(operator, grants=grants), "Incorrect initial grants")
            api.action(member, "audit.list", expected=403)
            directory = api.action(owner, "user.list")
            audit = api.action(owner, "audit.list")["events"]
            check({"auth.setup", "user.save", "team.save", "group.save"} <=
                  {event["op"] for event in audit if event["success"]}, "Missing setup audit history")
            check(any(e["user"] == "Casey" and not e["success"] for e in audit), "Missing denial in audit")
            backup("create", source, archive, locked=True)
        print("PASS  setup, effective roles, audit history, live backup refusal and graceful stop")

        backup("create", source, archive)
        check(stat.S_IMODE(archive.stat().st_mode) == 0o600, "Archive is not private")
        backup("restore", archive, restored)
        check(not (restored / "setup-token").exists(), "Unexpected setup token after restore")
        for name in ("access.json", "audit.json"):
            check((source / name).read_bytes() == (restored / name).read_bytes(), f"Changed {name}")
        print("PASS  offline backup and fresh restore with identical access and audit files")

        with serve(binary, restored, env, maintenance=True) as api:
            check(not api.session()["setup"], "Restore requires unexpected setup")
            api.action(owner, "user.list", expected=401)
            check(api.session(member)["user"] is None, "A session survived recovery")
            recovery = api.login("Owner", admin)
            casey = api.login("Casey", password)
            profile = api.session(casey)
            check(profile["user"] == dict(operator, grants=grants)
                  and profile["contexts"] == ["east", "west", "lab"]
                  and [g["name"] for g in profile["groups"]] == ["Lab"], "Wrong restored permissions")
            history = api.action(recovery, "audit.list")["events"]
            check(history[-len(audit):] == audit, "Audit history missing from API")
            api.action(casey, "user.list", expected=403)
            for op, args in [("user.remove", operator), ("team.remove", team), ("group.remove", group)]:
                api.action(recovery, op, args, expected=423)
            check(api.action(recovery, "user.list") == directory, "Maintenance changed the directory")
        print("PASS  invalidated sessions, restored access, audit API and maintenance write protection")

        with serve(binary, restored, env) as api:
            api.action(recovery, "user.list", expected=401)
            owner = api.login("Owner", admin)
            casey = api.login("Casey", password)
            check(api.action(owner, "user.list") == directory, "Directory changed across restart")
            api.action(owner, "group.remove", group)
            check(api.session(casey)["user"]["grants"] == {"east": "viewer", "west": "operator"},
                  "Group removal did not refresh active permissions")
            api.action(owner, "team.remove", team)
            check(api.session(casey)["user"] == operator, "Team removal did not refresh permissions")
            api.action(owner, "user.remove", operator)
            check(api.session(casey)["user"] is None, "User removal did not revoke access")
        check(not (root / "unexpected-command").exists(), "Unexpected engine command")
        print("PASS  normal restart, restored administrator writes and live privilege revocation")


if __name__ == "__main__":
    if len(sys.argv) > 2:
        sys.exit("Usage: python3 -B scripts/test_recovery.py [NATIVE_ZENTAURI_BINARY]")
    executable = Path(sys.argv[1]) if len(sys.argv) == 2 else ROOT / "target/release/zentauri"
    main(executable.resolve(strict=True))
