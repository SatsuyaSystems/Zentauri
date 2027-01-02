"""Run the offline world helper in temporary test directories, without Docker or a game."""
import json
import base64
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

STORAGE = Path(__file__).resolve().parents[1] / "src/storage"
SCRIPT = (STORAGE / "game/world.py").read_text() + "\n" + (STORAGE / "helper.py").read_text()
SCRIPT = SCRIPT.replace('fd = os.open("/volume", DIR)', 'fd = os.open(".", DIR)')


def run(root, op, success=True, **args):
    completed = subprocess.run([sys.executable, "-I", "-S", "-B", "-c", SCRIPT, op, "game"],
                               cwd=root, input=json.dumps(args), capture_output=True, text=True,
                               timeout=15, check=True)
    data = json.loads(completed.stdout)
    assert ("error" not in data) == success, data
    return data


def revision(path):
    item = path.stat()
    return f"{item.st_dev}.{item.st_ino}.{item.st_ctime_ns}.{item.st_size}"


def exercise(root, edition):
    properties = root / "server.properties"
    properties.write_bytes(b"spawn-animals=true\n")
    edit = dict(path=properties.name, revision=revision(properties), confirm=properties.name,
                data=base64.b64encode(b"spawn-animals=false\n").decode())
    updated = run(root, "save", **edit)
    assert updated["revision"] == revision(properties)
    run(root, "save", False, **edit)
    edit["revision"] = updated["revision"]
    assert run(root, "save", **edit)["revision"] == revision(properties)
    parent = root if edition == "java" else root / "worlds"
    world = parent / "main"
    blocks = "region" if edition == "java" else "db"
    (world / blocks).mkdir(parents=True)
    (world / blocks / "sample").write_bytes(b"sample")
    (world / "level.dat").write_bytes(b"metadata")
    req = dict(path="backup.zip", world="main", edition=edition, revision=revision(world))
    archive = run(root, "WorldExport", **req)
    run(root, "WorldExport", False, **req)
    req.update(world="copy", revision=archive["revision"])
    run(root, "WorldImport", **req)
    assert (parent / "copy" / blocks / "sample").read_bytes() == b"sample"
    if edition == "java":
        (parent / "other").mkdir()
        (parent / "other" / "level.dat").symlink_to(world / "level.dat")
        (parent / "alias").symlink_to(world)
        folders = run(root, "WorldList", path="worlds")["worlds"]
        assert [f["name"] for f in folders] == ["copy", "main"]
        assert folders[1]["revision"] == revision(world)
        run(root, "GameOwner", False, path="root", dev=root.stat().st_dev, ino=root.stat().st_ino)
    run(root, "WorldImport", False, **req)
    run(root, "WorldImport", False, **{**req, "world": "../outside"})
    (world / "link").symlink_to(parent)
    run(root, "WorldExport", False, path="link.zip", world="main", edition=edition,
        revision=revision(world))
    assert not (root / "link.zip").exists()
    for path in ["../escape", "/absolute", "folder/../../escape", "folder\\escape"]:
        with zipfile.ZipFile(root / "bad.zip", "w") as archive:
            archive.writestr("level.dat", b"data")
            archive.writestr(blocks + "/sample", b"sample")
            archive.writestr(path, b"escape")
        run(root, "WorldImport", False, path="bad.zip", world="bad", edition=edition,
            revision=revision(root / "bad.zip"))
        assert not (parent / "bad").exists()
        assert not list(parent.glob(".zt-transfer-*"))
    with zipfile.ZipFile(root / "nested.zip", "w") as archive:
        archive.writestr("world/level.dat", b"nested")
        archive.writestr("world/" + blocks + "/sample", b"sample")
    run(root, "WorldImport", path="nested.zip", world="second", edition=edition,
        revision=revision(root / "nested.zip"))
    assert (parent / "second/level.dat").read_bytes() == b"nested"
    print("PASS", edition, "world ZIP export/import, conflicts, traversal and link rejection")


if __name__ == "__main__":
    for game in ["java", "bedrock"]:
        with tempfile.TemporaryDirectory() as temp:
            exercise(Path(temp), game)
