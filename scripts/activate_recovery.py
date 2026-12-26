#!/usr/bin/env python3
"""Offline activation of an authenticated controller recovery point on Linux."""
import argparse
import fcntl
import gzip
import os
from pathlib import Path
import tempfile

import backup
import recovery

# Persistent resources with their own lifecycle. Keep these across a control-plane rollback.
PRESERVE = {*backup.SEPARATE_DATA, "docker", "installation.key", "volume-archives", "local-backups"}


def activate(root, point):
    root = backup.directory(root)
    if root == Path("/") or root.parent.stat().st_mode & 0o022:
        raise ValueError("Use a private installation with a trusted parent directory")
    recovery.ROOT = root
    recovery.STORE = backup.directory(root / "recovery-points")
    with backup.regular_file(root / "access.lock") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        current = recovery.manifest(point)
        if recovery.MANAGER not in current["records"]:
            raise ValueError("This point does not contain a Zentauri installation")
        recovery.verify(current, [recovery.MANAGER])
        archive = recovery.STORE / point / recovery.digest(recovery.MANAGER)
        work = Path(tempfile.mkdtemp(prefix=".zentauri-recovery-", dir=root.parent))
        new, old = work / "new", work / "previous"
        with backup.regular_file(archive) as raw, gzip.GzipFile(fileobj=raw, mode="rb") as stream:
            backup.unpack(stream, new)
        for name in PRESERVE:
            if (root / name).is_symlink() or os.path.lexists(new / name):
                raise ValueError("Refusing to replace linked or conflicting separate data")
        moved = []
        backup.publish(root, old)
        try:
            for name in sorted(PRESERVE):
                if (old / name).exists():
                    (old / name).rename(new / name)
                    moved.append(name)
            backup.sync_dir(new)
            backup.publish(new, root)
        except BaseException:
            if not root.exists():
                for name in reversed(moved):
                    (new / name).rename(old / name)
                backup.publish(old, root)
            raise
        return old


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("point", help="Full 32-character recovery point ID")
    parser.add_argument("--root", type=Path, default=Path("/srv/zentauri"))
    parser.add_argument("--activate", action="store_true", required=True, help="Replace the stopped controller state")
    args = parser.parse_args()
    try:
        previous = activate(args.root, args.point)
    except BlockingIOError:
        parser.error("Stop the controller and all writers before activating a recovery point.")
    except (OSError, ValueError, recovery.Problem) as e:
        parser.error(str(e))
    print("Controller restored. Previous state retained in", previous)
    print("Check access, webhooks and schedules in maintenance mode before resuming automation.")
