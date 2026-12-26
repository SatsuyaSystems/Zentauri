"""Exercise in-place encryption against a disposable, offline pre-vault installation.

Use a native binary. The test only exposes a mock Docker context command and
runs the server on a private loopback port. It never uses the Docker socket.
"""

import hashlib
import json
from pathlib import Path
import secrets
import stat
import subprocess
import sys
import tempfile

from test_recovery import check, serve


def run(binary, root):
    tools = root / "tools"
    tools.mkdir(mode=0o700)
    cli = tools / "docker"
    cli.write_text('#!/bin/sh\n[ "$*" = "context ls --quiet" ] && echo default\n')
    cli.chmod(0o700)
    data = root / "state"
    env = dict(PATH=str(tools), HOME=str(root), DOCKER_CONFIG=str(root / "config"),
               DOCKER_HOST=f"unix://{root}/missing.sock", ZENTAURI_MONITOR_CONTEXTS="")
    password = secrets.token_hex(24)
    with serve(binary, data, env) as api:
        api.login("Owner", password, (data / "setup-token").read_text().strip())
    base = data / "deployments"
    saved, untouched = {}, {}
    secret = secrets.token_hex(20)
    text = "services: {}\n# " + secret + "\n"

    def write(path, source, encrypt=True):
        path.parent.mkdir(mode=0o700, exist_ok=True)
        path.touch(mode=0o600)
        path.write_text(source)
        (saved if encrypt else untouched)[path] = path.read_bytes()

    def revision(source="editor"):
        folder = secrets.token_hex(16)
        cfg = dict(source=source, file="compose.yaml")
        commit = ""
        if source == "editor":
            write(base / folder / "compose.yaml", text)
            write(base / folder / "override-1.yaml", "# Override\n" + text)
            write(base / folder / ".env", "PRIVATE=" + secret)
            cfg.update(files=["override-1.yaml"], hasEnv=True)
        else:
            commit = "b" * 40
            cfg.update(repository="https://example.invalid/test.git", branch="main")
            write(base / folder / "compose.yaml", "services: {}\n# upstream\n", False)
        write(base / folder / "unrelated", "unreferenced", False)
        return dict(folder=folder, revision=folder[:12], settings=cfg, time=1738375377, commit=commit)

    def project(name, history, pending=None):
        record = dict(name=name, context="default", checked=0, message="", token_hash="",
                      history=history, pending=pending)
        key = hashlib.sha256(("default\0" + name).encode()).hexdigest()
        write(base / (key + ".json"), json.dumps(record), False)

    previous, current, pending = revision(), revision(), revision()
    project("example", [current, previous], pending)
    project("upstream", [revision("git")])
    write(base / "templates" / "old.json", json.dumps(dict(
        name="old", revision="a" * 32, updated=1738375377, yaml=text, overrides=[])))
    write(base / "catalog" / "snapshot", json.dumps(dict(templates=[{"image": "test:1"}])))
    write(base / secrets.token_hex(16) / "compose.yaml", "orphan", False)
    write(root / "external", "PRIVATE CONTENT OUTSIDE STATE", False)

    def owner(path):
        s = path.stat()
        return s.st_uid, s.st_gid, stat.S_IMODE(s.st_mode)

    owners = {p: owner(p) for p in saved}

    def verify():
        with serve(binary, data, env) as api:
            sid = api.login("Owner", password)

            def read(op, **args):
                return api.request("/api/action", dict(context="default", op="deploy." + op, args=args), sid)[0]

            details = read("details", name="example")
            check(details["yaml"] == text and details["overrides"] == ["# Override\n" + text]
                  and details["env"] == "PRIVATE=" + secret, "Deployment input changed")
            for item in (current, previous):
                old = read("revision", name="example", revision=item["revision"])
                check(old["yaml"] == text, "Historical input changed")
            check(read("template", name="old")["yaml"] == text, "Template changed")
            check(read("catalog", action="get")["templates"][0]["image"] == "test:1", "Catalog changed")
        check(all(p.read_bytes() == v for p, v in untouched.items()), "Unexpected write")

    def refuse(message):
        settings = dict(env, ZENTAURI_BIND="127.0.0.1:0", ZENTAURI_DATA=str(data))
        result = subprocess.run([binary], cwd=root, env=settings, capture_output=True, timeout=5)
        check(result.returncode != 0 and b"listening" not in result.stdout, message)
        check(secret.encode() not in result.stderr + result.stdout, "Startup output exposed a value")

    verify()
    check(all(p.read_bytes() == v for p, v in saved.items()), "Migration ran without a key")
    env["ZENTAURI_LOCAL_VAULT"] = "1"
    verify()
    sealed = {p: p.read_bytes() for p in saved}
    for path, body in sealed.items():
        check(body.startswith(b"ZENTAURI-VAULT-1\0") and secret.encode() not in body,
              "Input was not protected")
        check(owner(path) == owners[path], "Input ownership or permissions changed")
    print("PASS  editor, historical and pending inputs, templates and catalog migrated without touching Git")
    path = base / previous["folder"] / ".env"
    path.write_bytes(saved[path])  # interrupted conversion, one plaintext input remains
    verify()
    check(all(p.read_bytes() == v for p, v in sealed.items() if p != path), "Re-sealed previous input")
    check(path.read_bytes().startswith(b"ZENTAURI-VAULT-1\0"), "Unconverted input")
    good = path.read_bytes()
    path.write_bytes(good[:-1] + bytes([good[-1] ^ 1]))
    refuse("Damaged envelope accepted")
    path.write_bytes(good)
    key = data / "installation.key"
    original = key.read_bytes()
    key.write_bytes(secrets.token_bytes(32))
    refuse("Wrong key accepted")
    key.write_bytes(original)
    print("PASS  resumable conversion, tamper detection and incorrect key rejection")
    path.unlink()
    path.symlink_to(root / "external")
    refuse("Symbolic link accepted")
    path.unlink()
    path.hardlink_to(root / "external")
    refuse("Hard link accepted")
    path.unlink()
    path.touch(mode=0o600)
    path.write_bytes(good)
    verify()
    check(not list(base.rglob(".seal-*")), "Unexpected staging files")
    print("PASS  symlink and hard-link rejection, no staging residue and preserved ownership")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 -B scripts/test_stack_upgrade.py LOCAL_ZENTAURI_BINARY")
    with tempfile.TemporaryDirectory(prefix="zentauri-upgrade-") as work:
        run(Path(sys.argv[1]).resolve(strict=True), Path(work).resolve())
