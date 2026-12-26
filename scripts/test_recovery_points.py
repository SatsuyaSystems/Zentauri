"""Opt-in local Docker test. Run in an isolated controller with an empty tmpfs at /data."""
import json
import os
from pathlib import Path
import secrets
import sys

sys.path.insert(0, "/usr/local/lib/zentauri")
import recovery as r

D = r.docker
name = "zt-recovery-" + secrets.token_hex(8)
label = "io.zentauri.recovery-test=" + name
vol, net = name + "-data", name + "-bridge"
container, network, volume, stack = "container:" + name, "network:" + net, "volume:" + vol, "stack:" + name
keys = [stack, container, network, volume, r.MANAGER]


def job(action, selected, uid=""):
    args = {"action": action, "keys": selected, "label": "Test group", "id": uid}
    plan = r.request("recovery.plan", args)
    return r.request("recovery.apply", dict(args, confirm=True, review=plan["review"]))


def check(script):
    D("exec", name, "sh", "-ec", script)


def run():
    assert not list(Path("/data").iterdir()) and os.getenv("ZENTAURI_RECOVERY_TEST") == "1"
    os.umask(0o077)
    r.write(r.ROOT / "installation.key", secrets.token_bytes(32))
    r.write(r.ROOT / "access.json", b'{"users":[{"profile":{"admin":true}}]}')
    r.PROJECTS.mkdir()
    D("network", "create", "--label", label, net)
    D("volume", "create", "--label", label, vol)
    D("run", "-d", "--init", "--stop-signal=SIGTERM", "--pull=never", "--label", label, "--label", r.PROJECT + "=" + name,
      "--network", net, "--name", name, "-v", vol + ":/store",
      "--entrypoint=sh", "nginx:stable-alpine", "-c", "exec sleep 3600")
    check("echo before >/layer; echo before >/store/state; chown 123:456 /store/state")
    point = job("capture", keys)["id"]
    job("verify", keys, point)
    args = dict(action="restore", keys=[volume], id=point)
    review = r.request("recovery.plan", args)
    D("stop", "-t", "1", name)
    try:
        r.request("recovery.apply", dict(args, review=review["review"], confirm=True))
        raise AssertionError("Stale plan accepted")
    except r.Problem as error:
        assert "changed" in str(error)
    D("start", name)
    check("echo after >/layer; echo after >/store/state; touch /store/new")
    job("restore", [volume], point)
    check('test "$(cat /layer)" = after; test "$(cat /store/state)" = before; test ! -f /store/new; '
          'test "$(stat -c %u:%g /store/state)" = 123:456')
    print("PASS selective volume, permissions, stale review and restart")
    check("echo later >/store/state")
    job("restore", [container], point)
    check('test "$(cat /layer)" = before; test "$(cat /store/state)" = later')
    print("PASS selective container preserved volume")
    D("rm", "-f", name)
    D("network", "rm", net)
    D("volume", "rm", vol)
    result = job("restore", keys, point)
    check('test "$(cat /layer)" = before; test "$(cat /store/state)" = before')
    assert (r.STORE / result["staged"] / "access.json").read_bytes() == (r.ROOT / "access.json").read_bytes()
    assert not (r.STORE / result["staged"] / "installation.key").exists()
    assert D("network", "inspect", net, "--format={{len .Containers}}") == "1"
    print("PASS full recreation and offline controller staging")
    archive = r.STORE / point / r.digest(volume)
    with archive.open("ab") as stream:
        stream.write(b"bad")
    try:
        job("restore", [volume], point)
        raise AssertionError("Corruption accepted")
    except r.Problem as error:
        assert str(error) == r.BAD
    check("true")
    job("delete", keys, point)
    assert not (r.STORE / point).exists()
    print("PASS corruption blocked before downtime and delete")


if __name__ == "__main__":
    try:
        run()
    finally:
        for kind in ("container", "network", "volume"):
            ids = D(kind, "ls", "-q", *(["-a"] if kind == "container" else []), "--filter", "label=" + label)
            for identifier in ids.splitlines():
                D(kind, "rm", *(["-f"] if kind == "container" else []), identifier)
        for img in D("image", "ls", "-q", "--filter", "label=" + label).splitlines():
            D("image", "rm", "--no-prune", img)
