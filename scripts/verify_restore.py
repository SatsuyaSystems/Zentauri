#!/usr/bin/env python3
"""Check a trusted Zentauri archive by restoring it in a fresh private directory.

Run from the project with Python 3.11+. The archive must be outside the live
installation. Allow space beside the archive for the uncompressed data. This
tool never starts the service and never overwrites a directory.
"""
import argparse
import gzip
import hashlib
import hmac
import os
from pathlib import Path
import re
import sys
import tarfile
import tempfile
import zlib

import backup


def verify(archive: Path, expected: str) -> None:
    if not re.fullmatch(r"[a-fA-F0-9]{64}", expected):
        raise ValueError("An independent SHA-256 checksum is required")
    archive = archive.absolute()
    parent = backup.directory(archive.parent)
    live = {Path("/srv/zentauri"), Path("/data")}
    if os.environ.get("ZENTAURI_DATA"):
        live.add(Path(os.environ["ZENTAURI_DATA"]).resolve())
    if any(parent.is_relative_to(path) for path in live) or any(
        (p / "access.lock").exists() for p in (parent, *parent.parents)
    ):
        raise ValueError("Move the archive outside the live data directory")
    if parent.stat().st_mode & 0o022 and not parent.stat().st_mode & 0o1000:
        raise ValueError("Use a private backup directory")

    # The same descriptor is checked and read. Refuse changes during either pass.
    with backup.regular_file(archive) as source:
        original = os.fstat(source.fileno())
        actual = hashlib.file_digest(source, "sha256").hexdigest()
        if not hmac.compare_digest(actual, expected.lower()):
            raise ValueError("SHA-256 mismatch")
        if os.fstat(source.fileno()).st_ctime_ns != original.st_ctime_ns:
            raise ValueError("Archive changed during verification")
        source.seek(0)
        with tempfile.TemporaryDirectory(prefix=".zentauri-check-", dir=parent) as work:
            fresh = Path(work) / "state"
            with gzip.GzipFile(fileobj=source, mode="rb") as stream:
                backup.unpack(stream, fresh)
            if os.fstat(source.fileno()).st_ctime_ns != original.st_ctime_ns:
                raise ValueError("Archive changed during verification")
            if not (fresh / "access.lock").is_file() or (fresh / "setup-token").exists():
                raise ValueError("Restored state failed the lock or setup check")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, metavar="ARCHIVE.tar.gz")
    parser.add_argument("checksum", metavar="TRUSTED_SHA256")
    args = parser.parse_args()
    if not sys.platform.startswith("linux") or sys.version_info < (3, 11):
        parser.error("Linux and Python 3.11 or newer are required")
    os.umask(0o077)
    try:
        verify(args.archive, args.checksum)
    except (OSError, EOFError, ValueError, RecursionError, tarfile.TarError, zlib.error) as error:
        parser.exit(1, f"Restore check failed: {error}\n")
    print("Verified checksum, archive structure and administrator record. Test directory removed.")


if __name__ == "__main__":
    main()
