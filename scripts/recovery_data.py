"""Run in a disposable, offline helper with one mount and no Docker socket."""
import os
from pathlib import Path
import stat
import sys
import tarfile
import tempfile


def safe(entry, destination):
    if not (entry.isfile() or entry.isdir() or entry.issym() or entry.islnk()):
        raise ValueError("Special files cannot be restored")
    # Keep numeric IDs and directory permissions, reject escaping links and devices.
    tarfile.data_filter(entry, destination)
    return entry.replace(mode=entry.mode & 0o777, uname="", gname="")


def capture(root, stream):
    def checked(item):
        if not item.isdir() and not item.isfile() and not item.islnk() and not item.issym():
            raise ValueError("Unsupported file")
        if item.issym():
            target = Path(item.linkname)
            if target.is_absolute() or not ((root / item.name).parent / target).resolve().is_relative_to(root):
                raise ValueError("External link")
        return item
    with tarfile.open(fileobj=stream, mode="w|gz") as archive:
        archive.add(root, arcname=".", filter=checked)


def restore(root, stream):
    # Extract completely before swapping entries. Nothing can write to this mount
    # until all of its consumers have stopped.
    original = root.stat()
    with tempfile.TemporaryDirectory(dir=root) as work:
        new, old = Path(work) / "new", Path(work) / "old"
        new.mkdir()
        old.mkdir()
        with tarfile.open(fileobj=stream, mode="r|gz") as archive:
            archive.extractall(new, numeric_owner=True, filter=safe)
        if not new.is_dir() or new.is_symlink() or os.path.lexists(new / Path(work).name):
            raise ValueError("Unexpected root")
        meta = new.stat()
        moved = []
        try:
            for src, dst in ((root, old), (new, root)):
                for entry in list(src.iterdir()):
                    if entry == Path(work):
                        continue
                    target = dst / entry.name
                    entry.rename(target)
                    moved.append((target, entry))
            os.chown(root, meta.st_uid, meta.st_gid)
            os.chmod(root, stat.S_IMODE(meta.st_mode))
        except BaseException:
            for src, dst in reversed(moved):
                src.rename(dst)
            os.chown(root, original.st_uid, original.st_gid)
            os.chmod(root, stat.S_IMODE(original.st_mode))
            raise


if __name__ == "__main__":
    if sys.argv[1] == "capture":
        capture(Path("/files"), sys.stdout.buffer)
    elif sys.argv[1] == "restore":
        restore(Path("/files"), sys.stdin.buffer)
    else:
        sys.exit(2)
