"""Opt-in loopback integration test for game files and archives on local Docker.

Only the cached Python helper is used, with a unique temporary game-image tag.
No game distribution is pulled, started or registered. Pass --scheduled for
an extra scheduler cycle (up to 85 seconds).
"""
import base64
import hashlib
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
import time

from test_kube import PRIVATE, check, serve
from test_storage import IMAGE


def encoded(data):
    return base64.b64encode(data).decode()


def test(binary, root, scheduled=False):
    tools = root / "bin"
    tools.mkdir()
    (tools / "docker").symlink_to(shutil.which("docker"))
    env = dict(PATH=os.defpath, HOME=str(root))
    name = "zt-game-test-" + secrets.token_hex(12)
    volume = name + "-world"
    tag = "itzg/minecraft-server:" + name
    label = "io.zentauri.game-test=" + name
    folder = root / "My game"
    folder.mkdir()
    # A fixture client checks the Docker exec argv boundary without starting
    # Minecraft, enabling a network listener or requiring any RCON credentials.
    rcon = root / "rcon-cli"
    rcon.write_text("""#!/bin/sh
[ "$#" -eq 1 ] || exit 1
case "$1" in
    list) echo 'There are 2 of a max of 10 players online: Alice, Bob_1' ;;
    'save-all flush') echo 'Saved the game' ;;
    *) printf '%s\\n' "$1" ;;
esac
""")
    rcon.chmod(0o755)
    outside = root / "outside"
    outside.write_bytes(secrets.token_bytes(32))
    original = outside.read_bytes()
    bind = f"type=bind,source={folder},target=/data"
    named = f"type=volume,source={volume},target=/data"
    created_tag = created_volume = False

    def docker(*args):
        return subprocess.run(["docker", "--context", "default", *args], env=env, cwd=root,
                              capture_output=True, check=True, text=True, timeout=60).stdout.strip()

    def owned():
        return docker("ps", "-aq", "--no-trunc", "--filter", "label=" + label).splitlines()

    def fixture(suffix="", mount=bind, image=tag, extra=(), short=False):
        # Compose's short bind syntax can leave HostConfig.Mounts absent.
        storage = ["-v", f"{folder}:/data"] if short else ["--mount", mount]
        return docker("create", "--pull=never", "--label", label, "--name", name + suffix,
                      "--network=none", "--read-only", "--cap-drop=ALL", "--pids-limit=16",
                      "--memory=64m", *storage, *extra, image,
                      "python", "-I", "-B", "-c", "import time; time.sleep(360)")

    image = docker("image", "inspect", "--format", "{{.Id}}", IMAGE)
    check(not docker("image", "ls", "-q", tag) and not owned(), "Unexpected test resource collision")
    check(not docker("volume", "ls", "-q", "--filter", "name=" + name), "Unexpected volume collision")
    try:
        docker("image", "tag", image, tag)
        created_tag = True
        docker("volume", "create", "--label", label, volume)
        created_volume = True
        game = fixture(extra=("--env", "PRIVATE=" + PRIVATE, "--mount",
                              f"type=bind,source={rcon},target=/usr/local/bin/rcon-cli,readonly"), short=True)
        volume_game = fixture("-named", named)
        other = fixture("-other", image=IMAGE)
        protected = fixture("-private", extra=("--label", "io.zentauri.protected=true"))
        readonly = fixture("-readonly", bind + ",readonly")
        with serve(binary, root) as api:
            key = None

            def act(op, expected=200, **args):
                args.setdefault("container", game)
                if op != "Status":
                    args.setdefault("key", key)
                return api("action", dict(op="storage.game" + op, context="default", args=args), expected)

            for candidate in [name, game[:12], protected, other]:
                act("Status", 400, container=candidate)
            state = act("Status")
            check(state["kind"] == "bind" and state["source"] == str(folder) and
                  state["target"] == "/data" and state["writable"] and not state["running"],
                  "Wrong game storage or state")
            key = state["key"]
            act("List", 400, key="stale", path="")
            act("Mkdir", 400, container=readonly, key=act("Status", container=readonly)["key"], path="blocked")
            act("Mkdir", 400, path="../escape")
            (folder / "escape").symlink_to(root)
            act("List", 400, path="escape")
            act("Upload", 400, path="escape/data", data="AA==")
            act("Backup", 400)
            (folder / "escape").unlink()
            chain = folder / "chain"
            chain.mkdir()
            (chain / "up").symlink_to("..")
            (chain / "escape").symlink_to("up/../outside")
            act("Backup", 400)
            (chain / "escape").unlink()
            (chain / "up").unlink()
            chain.rmdir()
            incomplete = folder / ".zt-restore-incomplete"
            incomplete.mkdir()
            act("Backup", 400)
            incomplete.rmdir()
            os.link(outside, folder / "other")
            hard = act("List", path="")["entries"][0]
            act("Read", 400, path="other", revision=hard["revision"])
            act("Backup", 400)
            (folder / "other").unlink()
            check(not act("Status")["archives"], "Failed snapshot published")
            print("PASS  exact game identity, protection, read-only, path, symlink and hard-link boundaries", flush=True)

            act("Console", 400, kind="list")
            act("Maintenance", 400, hours=169, notice=5, backup=True, beforeDeploy=True)
            act("Maintenance", hours=24, notice=5, backup=True, beforeDeploy=True)
            schedule = act("Status")["maintenance"]
            check(schedule["hours"] == 24 and schedule["notice"] == 5 and schedule["beforeDeploy"],
                  "Game maintenance settings missing")
            act("Maintenance", hours=0, notice=0, backup=False, beforeDeploy=False)
            check(not act("Status")["maintenance"], "Game maintenance still active")
            (folder / "main").mkdir()
            (folder / "main/level.dat").write_bytes(b"synthetic world")
            entry, = act("List", path="", filter="main")["entries"]
            exported = act("WorldExport", world="main", path="test.zip", revision=entry["revision"])
            transfer = dict(path="test.zip", world="copy", revision=exported["revision"])
            act("WorldImport", **transfer)
            act("WorldImport", 400, **transfer)
            check((folder / "copy/level.dat").read_bytes() == b"synthetic world", "World ZIP failed")
            for world in ["copy", "main"]:
                (folder / world / "level.dat").unlink()
                (folder / world).rmdir()
            (folder / "test.zip").unlink()
            print("PASS  Minecraft ZIP round trip, conflict protection and maintenance preferences", flush=True)

            docker("start", game)
            check(act("Status")["running"], "Running game not detected")
            check(act("Console", kind="list")["players"] == ["Alice", "Bob_1"], "Incorrect player list")
            check(act("Console", kind="allow", player="Bob_1")["output"] == "whitelist add Bob_1",
                  "Unexpected moderation argument")
            act("Console", 400, kind="kick", player="@a")
            act("Console", 400, kind="command", command="--version")
            act("WorldImport", 400, **transfer)
            checkpoint = act("Checkpoint")
            check(act("Verify", id=checkpoint["id"])["sha256"] == checkpoint["sha256"], "Checkpoint failed")
            act("Forget", id=checkpoint["id"], confirm=name)
            print("PASS  scoped RCON fixture, moderation validation and verified live checkpoint", flush=True)
            act("List", path="")
            act("Upload", 400, path="running", data="AA==")
            hot = act("Backup")
            act("Restore", 400, id=hot["id"], confirm=name)
            docker("stop", "-t", "1", game)
            act("Forget", id=hot["id"], confirm=name)
            docker("start", other)
            act("Mkdir", 400, path="shared")
            docker("stop", "-t", "1", other)
            print("PASS  live browsing and backup, rejected concurrent writers and live restore", flush=True)

            act("Mkdir", path="config")
            path = "config/Server.properties"
            data = encoded(b"private-setting=" + secrets.token_bytes(12).hex().encode())
            act("Upload", path=path, data=data, source=str(root))

            def revision():
                entry, = act("List", path="config", filter="SERVER.")["entries"]
                return entry["revision"]

            rev = revision()
            check(act("Read", path=path, revision=rev)["data"] == data, "Read changed data")
            check((folder / path).stat().st_uid == folder.stat().st_uid, "Upload did not inherit ownership")
            payload = secrets.token_bytes(1048576)
            partial = act("WritePart", path="save.dat", data=encoded(payload), size=1048579, offset=0)
            act("WritePart", path="save.dat", data="YWJj", size=1048579, offset=1048576, **partial)
            check((folder / "save.dat").read_bytes() == payload + b"abc", "File chunks missing")
            first = act("Backup")
            check(not first["scheduled"] and first["size"] > 1048576, "Invalid archive metadata")
            check(act("Verify", id=first["id"])["sha256"] == first["sha256"], "Verification failed")
            raw = b"".join(base64.b64decode(act("Download", id=first["id"], offset=i)["data"])
                           for i in range(0, first["size"], 1048576))
            check(len(raw) == first["size"] and hashlib.sha256(raw).hexdigest() == first["sha256"],
                  "Incorrect archive chunks")
            with tarfile.open(fileobj=io.BytesIO(raw)) as archive:
                check(archive.extractfile(path).read() == base64.b64decode(data), "Missing configuration")
            act("Download", 400, id=first["id"], offset=first["size"])
            act("Forget", 400, id=first["id"], confirm="wrong")
            act("Save", path=path, confirm="Server.properties", revision=rev, data="eHl6")
            act("Save", 400, path=path, confirm="Server.properties", revision=rev, data="eHl6")
            act("Restore", 400, id=first["id"], confirm="wrong")
            print("PASS  edits, revision checks, file ownership, chunk transfer and verified tar download", flush=True)

            archive_path = root / "state" / "game-archives" / (first["id"] + ".tar.gz")
            archive_path.write_bytes(bytes([raw[0] ^ 1]) + raw[1:])
            act("Verify", 400, id=first["id"])
            act("Restore", 400, id=first["id"], confirm=name)
            check((folder / path).read_bytes() == b"xyz", "Failed verification changed world data")
            archive_path.write_bytes(raw)

            # Exercise extraction failure after staging, even with matching
            # integrity metadata. A malformed entry cannot touch the live tree.
            invalid = io.BytesIO()
            with tarfile.open(fileobj=invalid, mode="w:gz") as archive:
                top = tarfile.TarInfo(".")
                top.type = tarfile.DIRTYPE
                archive.addfile(top)
                archive.addfile(tarfile.TarInfo("test"))
                archive.addfile(tarfile.TarInfo("../outside"))
            index = archive_path.parent / "index.json"
            def inject(contents):
                records = json.loads(index.read_text())
                item = next(row for row in records if row["id"] == first["id"])
                item.update(size=len(contents), sha256=hashlib.sha256(contents).hexdigest())
                archive_path.write_bytes(contents)
                index.write_text(json.dumps(records))
            inject(invalid.getvalue())
            act("Restore", 400, id=first["id"], confirm=name)
            check((folder / path).read_bytes() == b"xyz" and not (folder / "test").exists()
                  and not list(folder.glob(".zt-restore-*")), "Staging touched original files")
            inject(raw)
            # Only this isolated process sees the shim. Simulate a lost Docker
            # inspection precisely while the helper waits for permission to commit.
            wrapper = tools / "denied-check"
            receipt = root / "inspection-denied"
            wrapper.write_text(f"""#!{sys.executable}
import os, sys
from pathlib import Path
if (sys.argv[3:5] == ['container', 'inspect'] and sys.argv[-1] == {game!r}
        and any(Path({str(folder)!r}).glob('.zt-restore-*'))):
    Path({str(receipt)!r}).touch()
    sys.exit(1)
os.execv({shutil.which("docker")!r}, sys.argv)
""")
            wrapper.chmod(0o700)
            wrapper.replace(tools / "docker")
            try:
                act("Restore", 400, id=first["id"], confirm=name)
                check(receipt.exists() and (folder / path).read_bytes() == b"xyz"
                      and not list(folder.glob(".zt-restore-*")), "Post-unpack denial did not preserve the game")
            finally:
                wrapper.symlink_to(shutil.which("docker"))
                wrapper.replace(tools / "docker")
            check(game in owned(), "Container ownership changed")
            docker("rm", game)
            game = fixture()
            check(act("Status")["key"] == key, "Snapshots lost after container replacement")
            act("Mkdir", path="obsolete")
            saved = act("Restore", id=first["id"], confirm=name)["previous"]
            check(not (folder / "obsolete").exists() and (folder / path).read_bytes() == base64.b64decode(data),
                  "Restore merged or lost files")
            check(not saved["scheduled"] and act("Verify", id=saved["id"])["size"], "No safety copy")
            check(outside.read_bytes() == original and data not in (root / "state" / "audit.json").read_text(),
                  "Unrelated files changed or payload logged")
            print("PASS  failed verification, staged extraction failure, recreation and retained rollback", flush=True)

            state = act("Status", container=volume_game)
            check(state["kind"] == "volume" and state["source"] == volume and not state["archives"],
                  "Named local world selection")
            target = dict(container=volume_game, key=state["key"])
            act("Verify", 400, **target, id=first["id"])
            act("Upload", **target, path="world", data=data)
            named_copy = act("Backup", **target)
            act("Restore", **target, id=named_copy["id"], confirm=state["name"])
            entry, = act("List", **target, path="")["entries"]
            check(act("Read", **target, path="world", revision=entry["revision"])["data"] == data,
                  "Named volume restore failed")
            check(not api("action", dict(op="storage.status", context="default", args={}))["archives"],
                  "Game archives exposed as ordinary volume backups")
            act("Schedule", 400, hours=169, keep=1)
            act("Schedule", 400, hours=1, keep=0)
            if scheduled:
                # Seed old scheduled copies without waiting two hours for the
                # isolated server. The next actual run should prune just one.
                prior = [act("Backup")["id"] for _ in range(2)]
                records = json.loads(index.read_text())
                for row in records:
                    if row["id"] in prior:
                        row["scheduled"] = True
                index.write_text(json.dumps(records))
            act("Schedule", hours=1, keep=2)
            check(act("Status")["schedule"]["keep"] == 2, "Schedule missing")
            if scheduled:
                deadline = time.monotonic() + 85
                while time.monotonic() < deadline:
                    state = act("Status")
                    if state["schedule"]["last"]:
                        break
                    time.sleep(2)
                check(state["archives"][0]["scheduled"] and not state["schedule"]["error"],
                      "Scheduled backup failed")
                remaining = {row["id"] for row in state["archives"]}
                check(prior[0] not in remaining and {prior[1], first["id"], saved["id"]} <= remaining and
                      not (index.parent / (prior[0] + ".tar.gz")).exists(), "Incorrect automatic retention")
            act("Schedule", hours=0)
            check(not act("Status")["schedule"], "Schedule still active")
            act("Forget", id=first["id"], confirm=name)
            act("Verify", 400, id=first["id"])
            print("PASS  local volume restore, isolated archives, scheduling and confirmed deletion", flush=True)
    finally:
        for item in owned():
            docker("rm", "-f", item)
        if created_volume:
            labels = json.loads(docker("volume", "inspect", "--format", "{{json .Labels}}", volume))
            check(labels.get("io.zentauri.game-test") == name, "Volume ownership mismatch")
            docker("volume", "rm", volume)
        if created_tag:
            check(docker("image", "inspect", "--format", "{{.Id}}", tag) == image, "Tag ownership mismatch")
            docker("image", "rm", tag)
        check(not owned(), "Test container cleanup failed")
        print("PASS  isolated game fixture cleanup", flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        test(str(Path(sys.argv[1]).resolve(strict=True)), Path(tmp), "--scheduled" in sys.argv[2:])
