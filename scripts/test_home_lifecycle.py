"""Opt-in local Docker test. Only the disposable test controller sees the Docker socket."""
import secrets
import subprocess
import tempfile

IMAGE = "zentauri:6.0.0"

# Exercise the real local Docker CLI, shared socket, TLS files and lifecycle manager.
# Isolate the child from the host network, and simulate a trusted loopback link.
CHECK = """
import hashlib, shutil, time
from pathlib import Path
import lifecycle as manager
from gateway import Problem

engine = manager.Engine()
assert engine.name.startswith("zt-lab-")
root = Path("/lab/network")
assert engine.current() is None and not (root / "identity").exists()
assert "--network=host" in manager.ISOLATE
manager.ISOLATE = tuple("--network=none" if x == "--network=host" else x for x in manager.ISOLATE)
cli = manager.docker
def isolated(*args):
    if args[0] == "create":
        assert args[-1] == "/app/home.py" and "--network=none" in args
        args = (*args[:-1], "-c", '''
import home
home.ready = lambda: True
home.Advertisement = lambda *_: None
home.discover = lambda: [dict(name="lab",networkId="a"*32,address="127.0.0.2",
                             subnet="127.0.0.0/8",gateway="127.0.0.1",wireless=False)]
home.serve()
''')
    return cli(*args)
manager.docker = isolated

def action(op="home.status", **args):
    return manager.manage(op, args)

def settings(status, enabled):
    return dict({key: status[key] for key in ("revision","hostname","port","interface","networkId")},
                enabled=enabled)

def certificates():
    return [hashlib.sha256((root / "identity" / name).read_bytes()).digest()
            for name in ("issuer.pem", "server.pem")]

try:
    action("startup")
    default = action()
    assert default["state"] == "disabled"
    interfaces = action("home.scan")["interfaces"]
    assert interfaces and all(link["name"] == "lo" and not link["networkId"] for link in interfaces)
    assert engine.current() is None and not manager.SETTINGS.exists()
    assert not (root / "identity").exists()
    print("PASS no home container, settings or keys after startup, status or discovery")
    draft = dict(settings(default, True), hostname="example.local", interface="lab", port=9876,
                 networkId="b"*32)
    assert action("home.save", **draft).get("error")
    assert engine.current() is None and not manager.SETTINGS.exists()
    assert not (root / "identity" / "issuer.pem").exists()
    draft["networkId"] = "a"*32
    active = action("home.save", **draft)
    assert active["state"] == "active", active.get("error")
    first = engine.current()
    assert first["Image"] == engine.image
    assert first["HostConfig"]["ReadonlyRootfs"]
    assert all(m["Destination"] != "/var/run/docker.sock" for m in first["Mounts"])
    original = certificates()
    try:
        action("home.save", **dict(draft, enabled=False))
        raise AssertionError("Stale settings accepted")
    except Problem:
        pass
    assert engine.current()["Id"] == first["Id"]
    disabled = action("home.save", **settings(active, False))
    assert disabled["state"] == "disabled" and engine.current() is None
    action("startup")
    assert engine.current() is None and certificates() == original
    assert settings(action(), True) == dict(draft, revision=disabled["revision"])
    print("PASS failed activation cleanup, stale edit refusal, removal and offline preferences")
    restored = action("home.save", **settings(disabled, True))
    assert restored["state"] == "active" and engine.current()["Id"] != first["Id"]
    assert certificates() == original
    action("shutdown")
    assert engine.current() is None
    action("startup")
    for _ in range(25):
        if action()["state"] == "active":
            break
        time.sleep(0.25)
    assert action()["state"] == "active" and certificates() == original
    action("home.save", **settings(restored, False))
    assert engine.current() is None and certificates() == original
    print("PASS new container after enable, controller restart, unchanged CA and TLS server bundle")
finally:
    manager.remove(engine.current())
    for directory in root.iterdir():
        shutil.rmtree(directory)
"""

if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="zt-home-lab-") as work:
        project = "zt-lab-" + secrets.token_hex(7)
        subprocess.run([
            "docker", "--context", "default", "run", "--rm", "-i", "--network=none",
            "--pull=never", "--read-only", "--security-opt=no-new-privileges:true",
            "--cap-drop=ALL", "--cpus=1", "--memory=256m", "--tmpfs=/tmp:size=32m",
            "--label", "com.docker.compose.project=" + project,
            "-v", "/var/run/docker.sock:/var/run/docker.sock",
            "-v", work + "/network/control:/run/zentauri-home",
            "-v", work + "/network:/lab/network",
            "--entrypoint=python3", IMAGE, "-B", "-u", "-"
        ], input=CHECK, text=True, check=True)
