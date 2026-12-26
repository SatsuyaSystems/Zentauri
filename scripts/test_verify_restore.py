"""Isolated test for scripts/verify_restore.py. No server, Docker or live state."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import backup


class CheckRestore(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        self.live = self.root / "sample"
        self.live.mkdir(mode=0o700)
        (self.live / "access.lock").touch()
        (self.live / "access.json").write_text('{"users":[{"profile":{"admin":true}}]}')
        self.file = self.root / "archive.tar.gz"
        backup.create(self.live, self.file)
        self.digest = hashlib.sha256(self.file.read_bytes()).hexdigest()

    def check_cli(self, archive, checksum, expected):
        result = subprocess.run(
            [sys.executable, "-B", Path(__file__).with_name("verify_restore.py"), archive, checksum],
            env=dict(os.environ, ZENTAURI_DATA=str(self.live)), capture_output=True, timeout=15)
        self.assertEqual(result.returncode, expected, result.stderr)
        self.assertFalse(list(self.root.rglob(".zentauri-check-*")))

    def test_isolated_restore(self):
        before = (self.live / "access.json").stat().st_ctime_ns
        self.check_cli(self.file, self.digest, 0)
        self.check_cli(self.file, "0" * 64, 1)
        self.check_cli(self.file, "missing", 1)
        self.assertEqual((self.live / "access.json").stat().st_ctime_ns, before)

    def test_bad_archive_and_unsafe_parent(self):
        inside = self.live / self.file.name
        inside.write_bytes(self.file.read_bytes())
        self.check_cli(inside, self.digest, 1)
        link = self.root / "link"
        link.symlink_to(self.file)
        self.check_cli(link, self.digest, 1)
        invalid = self.file.read_bytes()[:-10]
        self.file.write_bytes(invalid)
        self.check_cli(self.file, hashlib.sha256(invalid).hexdigest(), 1)


if __name__ == "__main__":
    unittest.main()
