#!/usr/bin/env python3
"""Offline, private backups for initialized Zentauri data directories on Linux."""

import argparse
import ctypes
import fcntl
import gzip
import json
import os
from pathlib import Path
import stat
import sys
import tarfile
import tempfile
import zlib

ROOT = "zentauri-v1"
# Reserved at the archive root on both create and restore. Game servers can
# write arbitrary files inside their mounts, which have a separate lifecycle.
SEPARATE_DATA = {"controller-updates", "agent", "recovery-points", "games", "game-archives", "apps", "migrations", "file-history", "network"}
SKIP = {"infra6-trial.json", "host-command.json", "host-result.json", "release-seen.json", "host-metrics.json", "resilience.sqlite3", "resilience.sqlite3-shm", "resilience.sqlite3-wal", "resilience.sqlite3-journal", "access.lock", "setup-token", "installation.key", *SEPARATE_DATA}
MAX_FILES = 100_000
MAX_BYTES = 16 * 1024**3
MAX_PATH = 4096
BLOCK = tarfile.BLOCKSIZE


def private_file(path):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    return os.fdopen(fd, "wb")


def regular_file(path, *, dir_fd=None):
    # Do not open a device, pipe or link even briefly. Check the descriptor too
    # in case a writer replaced the path while the backup was running.
    before = os.stat(path, dir_fd=dir_fd, follow_symlinks=False)
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
        raise ValueError(f"Expected a single, regular file at {path!r}")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=dir_fd)
    info = os.fstat(fd)
    if not os.path.samestat(before, info) or info.st_nlink != 1:
        os.close(fd)
        raise ValueError("File changed during backup. Stop every writer.")
    return os.fdopen(fd, "rb")


def check_state(root):
    with regular_file(root / "access.json") as source:
        if os.fstat(source.fileno()).st_size > 16 * 1024**2:
            raise ValueError("Access directory exceeds 16 MiB")
        data = json.load(source)
    if not (isinstance(data, dict) and isinstance(data.get("users"), list) and any(
        isinstance(user, dict) and isinstance(user.get("profile"), dict)
        and user["profile"].get("admin") is True for user in data["users"]
    )):
        raise ValueError("Expected initialized Zentauri state with an administrator")


def directory(path):
    path = Path(path).absolute()
    if not path.is_dir() or path.resolve(strict=True) != path:
        raise ValueError(f"Use an existing, canonical directory without symlinks: {path}")
    return path


def destination(path):
    path = Path(path).absolute()
    # Never publish manager credentials into a game server's writable mount.
    for folder in reversed((path, *path.parents)):
        if folder.name in SEPARATE_DATA and os.path.lexists(folder.parent / "access.json"):
            raise ValueError("Choose a destination outside the game server data, app storage and network identity directories")
    parent = directory(path.parent).stat()
    if parent.st_mode & 0o022 and not parent.st_mode & stat.S_ISVTX:
        raise ValueError("Use a destination directory protected from other writers")
    if os.path.lexists(path):
        raise FileExistsError(f"Destination already exists: {path}")
    return path


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish(staged, output):
    # os.rename can replace an existing file or an empty directory on Linux.
    # Refuse that race even if another process creates the destination mid-run.
    libc = ctypes.CDLL(None, use_errno=True)
    if not hasattr(libc, "renameat2"):
        raise OSError("Linux renameat2 with RENAME_NOREPLACE is required")
    cwd, no_replace = -100, 1
    if libc.renameat2(cwd, os.fsencode(staged), cwd, os.fsencode(output), no_replace):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), str(output))
    sync_dir(output.parent)


def checked_name(name):
    parts = name.split("/")
    if (parts[0] != ROOT or len(parts) > 65 or len(name.encode("utf-8")) >= MAX_PATH
            or any(p in {"", ".", ".."} for p in parts)
            or "\\" in name or not name.isprintable()
            or (len(parts) > 1 and parts[1] in SKIP)):
        raise ValueError("Unsafe or unsupported archive path")
    return Path(*parts[1:])


def raise_error(error):
    raise error


def state_entries(root):
    """Prune workload data before either backup mode descends into it."""
    for folder, dirs, names, fd in os.fwalk(root, follow_symlinks=False, onerror=raise_error):
        relative = Path(folder).relative_to(root)
        if relative == Path("."):
            dirs[:] = [name for name in dirs if name != "trivy" and name not in SEPARATE_DATA]
            names = [name for name in names if name not in SKIP]
        yield relative, dirs, names, fd


def pack(root, output):
    count = total = 0
    with tarfile.open(fileobj=output, mode="w|", format=tarfile.GNU_FORMAT,
                      encoding="utf-8", errors="strict") as archive:
        for relative, directories, files, parent_fd in state_entries(root):
            if any(not stat.S_ISDIR(os.stat(name, dir_fd=parent_fd, follow_symlinks=False).st_mode)
                   for name in directories):
                raise ValueError("Directory links are unsupported")
            prefix = (Path(ROOT) / relative).as_posix()
            checked_name(prefix)
            entry = tarfile.TarInfo(prefix)
            entry.type, entry.mode = tarfile.DIRTYPE, 0o700
            count += 1
            if count > MAX_FILES:
                raise ValueError("Too many archive entries")
            archive.addfile(entry)
            for name in sorted(files):
                entry = tarfile.TarInfo(f"{prefix}/{name}")
                checked_name(entry.name)
                with regular_file(name, dir_fd=parent_fd) as source:
                    before = os.fstat(source.fileno())
                    count += 1
                    total += before.st_size
                    if count > MAX_FILES or total > MAX_BYTES:
                        raise ValueError("Archive exceeds the entry or size limit")
                    entry.mode = 0o700 if before.st_mode & stat.S_IXUSR else 0o600
                    entry.size = before.st_size
                    archive.addfile(entry, source)
                    if os.fstat(source.fileno()).st_ctime_ns != before.st_ctime_ns:
                        raise ValueError("State changed during backup. Stop every writer.")


def create(source, target):
    root, output = directory(source), destination(target)
    if output.is_relative_to(root) or not output.name.endswith(".tar.gz"):
        raise ValueError("Choose a .tar.gz path outside the data directory")
    with regular_file(root / "access.lock") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise ValueError("Data directory in use. Stop Zentauri first.") from error
        check_state(root)
        with tempfile.TemporaryDirectory(dir=output.parent, prefix=".backup-") as work:
            staged = Path(work) / "archive"
            with private_file(staged) as raw:
                with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as compressed:
                    pack(root, compressed)
                raw.flush()
                os.fsync(raw.fileno())
            publish(staged, output)


def read_bytes(stream, size):
    data = stream.read(size)
    if len(data) != size:
        raise ValueError("Truncated archive")
    return data


def padding(stream, size):
    if any(read_bytes(stream, -size % BLOCK)):
        raise ValueError("Invalid archive padding")


def unpack(stream, root):
    # Decode only the GNU subset emitted by pack. Check sizes before reading
    # extension data and never pass archive paths, owners or modes to extractall.
    count = total = 0
    while True:
        block = read_bytes(stream, BLOCK)
        if not any(block):
            # Read through gzip EOF to validate the trailer and CRC.
            tail = stream.read(tarfile.RECORDSIZE + 1)
            if not BLOCK <= len(tail) <= tarfile.RECORDSIZE or len(tail) % BLOCK or any(tail):
                raise ValueError("Invalid archive end marker")
            break
        entry = tarfile.TarInfo.frombuf(block, "utf-8", "surrogateescape")
        if entry.type == tarfile.GNUTYPE_LONGNAME:
            if not 1 < entry.size <= MAX_PATH + 1:
                raise ValueError("Invalid extended path length")
            raw = read_bytes(stream, entry.size)
            if raw[-1] != 0:
                raise ValueError("Unterminated extended path")
            padding(stream, entry.size)
            entry = tarfile.TarInfo.frombuf(read_bytes(stream, BLOCK), "utf-8", "surrogateescape")
            entry.name = raw[:-1].decode("utf-8")
            if entry.isdir():
                entry.name = entry.name.removesuffix("/")
        count += 1
        total += entry.size
        if entry.size < 0 or count > MAX_FILES or total > MAX_BYTES:
            raise ValueError("Archive exceeds the entry or size limit")
        relative = checked_name(entry.name)
        if count == 1 and (relative != Path(".") or not entry.isdir()):
            raise ValueError("Missing Zentauri archive root")
        path = root / relative
        if entry.type == tarfile.DIRTYPE and not entry.size:
            path.mkdir(mode=0o700)
            path.chmod(0o700)  # Clear any setgid bit inherited from a parent.
        elif entry.type == tarfile.REGTYPE:
            with private_file(path) as output:
                remaining = entry.size
                while remaining:
                    data = read_bytes(stream, min(remaining, 1024**2))
                    output.write(data)
                    remaining -= len(data)
                padding(stream, entry.size)
                if entry.mode == 0o700:
                    os.fchmod(output.fileno(), 0o700)
                output.flush()
                os.fsync(output.fileno())
        else:
            raise ValueError("Links, special files and other tar extensions are unsupported")
    check_state(root)
    with private_file(root / "access.lock") as lock:
        os.fsync(lock.fileno())
    for folder, _, _ in os.walk(root, topdown=False, onerror=raise_error):
        sync_dir(folder)


def restore(archive, target):
    output = destination(target)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".restore-") as work:
        staged = Path(work) / "state"
        with regular_file(archive) as raw, gzip.GzipFile(fileobj=raw, mode="rb") as stream:
            unpack(stream, staged)
        publish(staged, output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for operation, first, second in [(create, "DATA_DIR", "ARCHIVE.tar.gz"),
                                      (restore, "ARCHIVE.tar.gz", "FRESH_DIR")]:
        command = commands.add_parser(operation.__name__)
        command.add_argument("source", metavar=first, type=Path)
        command.add_argument("output", metavar=second, type=Path)
        command.set_defaults(operation=operation)
    args = parser.parse_args()
    if not sys.platform.startswith("linux"):
        parser.error("Linux is required")
    os.umask(0o077)
    try:
        args.operation(args.source, args.output)
    except (OSError, EOFError, ValueError, RecursionError, tarfile.TarError, zlib.error) as error:
        parser.exit(1, f"{args.command.capitalize()} failed: {error}\n")
    print(f"Published {args.output}")


if __name__ == "__main__":
    main()
