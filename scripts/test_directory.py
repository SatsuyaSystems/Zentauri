"""Offline file manager tests. All managed paths live in a temporary directory."""
import base64
import hashlib
import json
import os
from pathlib import Path
import stat
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace
import unittest
from unittest.mock import patch

if __package__:
    from . import directory as d
else:
    import directory as d


class DirectoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "data"
        self.path = "apps/example/file.txt"
        self.file = self.root / self.path
        self.file.parent.mkdir(parents=True)
        self.file.write_bytes(b"before\n")
        self.hist = self.root / "file-history"
        self.library = self.root.parent / "library"
        self.enterContext(patch.multiple(d, ROOT=self.root, LIBRARY=self.library))

    def action(self, action, path=None, **args):
        return d.files(dict(action=action, path=self.path if path is None else path, **args))

    def read(self, path=None):
        return self.action("read", path)["proof"]

    def history(self):
        return self.action("history")["items"]

    def blocked(self, *args, **kwargs):
        with self.assertRaises((ValueError, OSError)):
            self.action(*args, **kwargs)

    def test_bytes_limit_binary_utf8_and_types(self):
        exact = "ü" * (d.LIMIT // 2)
        self.action("save", text=exact, proof=self.read())
        self.assertEqual(self.action("read")["text"], exact)
        proof = self.read()
        for value in (exact + "a", "foo\0bar", "\ud800", None, 42, False, {}):
            self.blocked("save", text=value, proof=proof)
        self.assertEqual(self.file.read_bytes(), exact.encode())
        self.assertEqual(len(self.history()), 1)
        self.action("save", text="small", proof=proof)
        latest = next(x for x in self.history()
                      if (self.hist / x["key"]).stat().st_size > d.LIMIT)
        self.action("restore", key=latest["key"], proof=self.read())
        self.assertEqual(self.file.read_bytes(), exact.encode())
        for data in (b"example\0", b"\xff", b"x" * (d.LIMIT + 1)):
            self.file.write_bytes(data)
            self.blocked("read")
            self.blocked("trash", proof=hashlib.sha256(data).hexdigest())
            self.assertEqual(self.file.read_bytes(), data)

    def test_creation_and_format_validation(self):
        self.action("mkdir", "apps/example/config")
        for ext, bad, good in (("JSON", "{broken}", '{"ok": true}'), ("toml", "bad = ", 'good = "ok"')):
            path = "apps/example/config/settings." + ext
            self.action("new", path)
            self.blocked("new", path)
            proof = self.read(path)
            self.blocked("save", path, proof=proof, text=bad)
            if ext == "JSON":
                self.blocked("save", path, proof=proof, text="NaN")
            self.assertEqual((self.root / path).read_bytes(), b"")
            self.action("save", path, proof=proof, text=good)
            self.assertEqual((self.root / path).read_text(), good)
        self.assertEqual(len(self.history()), 2)
        self.blocked("new", "apps/top-level")
        self.blocked("mkdir", "apps/example/config")

    def test_paths_and_symlinks(self):
        outside = self.root / "private"
        outside.mkdir()
        (outside / "file.txt").write_text("private")
        (self.root / "apps" / "link").symlink_to(outside)
        (self.root / "games").symlink_to(self.root / "apps")
        (self.file.parent / "link").symlink_to(outside / "file.txt")
        for path in ("/apps/example/file.txt", "apps/example/../../private/file.txt",
                     "apps/example//file.txt", "apps/./example/file.txt", "apps/example/\0",
                     "private/file.txt", "apps/example/\n", "apps/example/" + "é" * 128,
                     "apps/link/file.txt", "games/example/file.txt", "apps/example/link",
                     "file-history/files/key", "", 0, False, []):
            self.blocked("read", path)
            self.blocked("trash", path, proof=self.read())
        self.blocked("new", "apps/link/new")
        self.blocked("mkdir", "apps/link/folder")
        self.assertEqual(list(outside.iterdir()), [outside / "file.txt"])
        self.assertEqual((outside / "file.txt").read_text(), "private")
        self.assertEqual(self.history(), [])

    def test_hardlinks_fifos_and_listing(self):
        link = self.file.parent / "copy"
        os.link(self.file, link)
        os.mkfifo(self.file.parent / "fifo")
        self.blocked("read", "apps/example/fifo")
        self.blocked("read")
        self.assertEqual(self.action("list", "apps/example")["items"], [])
        link.unlink()
        item, = self.action("list", "apps/example")["items"]
        self.assertEqual(item, dict(name="file.txt", size=7, folder=False))
        proof = self.read()
        os.link(self.file, link)
        self.blocked("save", text="bad", proof=proof)
        self.assertEqual(link.read_text(), "before\n")

    def test_proof_covers_identity_change_and_permissions(self):
        proof = self.read()
        fresh = self.file.with_suffix(".tmp")
        fresh.write_bytes(self.file.read_bytes())
        fresh.replace(self.file)
        self.blocked("trash", proof=proof)
        current = self.read()
        self.assertNotEqual(proof, current)
        self.file.chmod(0o640)
        self.blocked("save", text="ignored", proof=current)
        self.assertEqual(self.history(), [])
        proof = self.read()
        self.file.chmod(0o4644)
        self.blocked("trash", proof=proof)
        self.blocked("save", text="ignored", proof=self.read())
        self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o4644)

    def test_version_restore_preserves_current_version(self):
        self.file.chmod(0o654)
        prior = self.read()
        self.action("save", text="changed", proof=prior)
        self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o654)
        version, = self.history()
        self.assertEqual(set(version), {"at", "kind", "path", "key"})
        self.assertEqual(version["kind"], "version")
        self.blocked("restore", proof=prior, key=version["key"])
        self.blocked("restore", "apps/example/other.txt", proof=self.read(), key=version["key"])
        self.assertEqual(self.file.read_text(), "changed")
        self.action("restore", proof=self.read(), key=version["key"])
        self.assertEqual(self.file.read_text(), "before\n")
        other, = [v for v in self.history() if v != version]
        self.action("restore", proof=self.read(), key=other["key"])
        self.assertEqual(self.file.read_text(), "changed")
        self.assertEqual(stat.S_IMODE(self.hist.stat().st_mode), 0o700)
        for record in self.hist.iterdir():
            self.assertEqual(stat.S_IMODE(record.stat().st_mode), 0o600)

    def test_trash_no_clobber_restore_permissions_and_single_use(self):
        self.file.chmod(0o640)
        self.action("trash", proof=self.read())
        self.assertFalse(self.file.exists())
        trash, = self.history()
        self.assertEqual(trash["kind"], "trash")
        self.file.write_text("replacement")
        self.blocked("restore", key=trash["key"])
        self.assertEqual(self.file.read_text(), "replacement")
        self.assertEqual(self.history(), [trash])
        self.file.unlink()
        self.action("restore", key=trash["key"])
        self.assertEqual(self.file.read_bytes(), b"before\n")
        self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o640)
        self.assertEqual(self.history(), [])
        self.blocked("restore", key=trash["key"])

    def test_user_attributes_survive_replacement_and_trash(self):
        try:
            os.setxattr(self.file, "user.fixture", b"metadata")
        except OSError:
            self.skipTest("Test filesystem does not support user xattrs")
        self.action("save", proof=self.read(), text="new")
        self.assertEqual(os.getxattr(self.file, "user.fixture"), b"metadata")
        self.action("trash", proof=self.read())
        trash, = [v for v in self.history() if v["kind"] == "trash"]
        self.action("restore", key=trash["key"])
        self.assertEqual(os.getxattr(self.file, "user.fixture"), b"metadata")

    def test_history_root_records_links_corruption_and_expiration(self):
        self.hist.symlink_to(self.file.parent)
        self.blocked("history")
        self.hist.unlink()
        self.action("trash", proof=self.read())
        trash, = self.history()
        record = self.hist / trash["key"]
        external = self.root / "outside"
        record.rename(external)
        record.symlink_to(external)
        self.assertEqual(self.history(), [])
        self.blocked("restore", key=trash["key"])
        record.unlink()
        os.link(external, record)
        self.blocked("restore", key=trash["key"])
        self.assertEqual(self.history(), [])
        record.unlink()
        external.rename(record)
        for key in ("../outside", "a" * 33, 1, None):
            self.blocked("restore", key=key)
        old = int(time.time()) - d.LIFE - 60
        os.utime(record, (old, old))
        self.blocked("restore", key=trash["key"])
        self.assertFalse(record.exists())
        record.write_bytes(b"not-json")
        self.assertEqual(self.history(), [])
        self.blocked("restore", key=trash["key"])
        self.assertFalse(self.file.exists())

    def test_history_limit_and_legacy_private_records(self):
        self.history()
        now = int(time.time())
        for i in range(503):
            path = self.hist / f"{i:032x}"
            path.write_text(json.dumps(dict(path=self.path, at=now-i, kind="trash",
                                            data=base64.b64encode(b"old").decode())))
        rows = self.history()
        self.assertEqual(len(rows), 500)
        self.assertEqual(rows[0]["at"], now)
        self.assertEqual(rows[-1]["at"], now-499)
        self.file.unlink()
        self.action("restore", key=rows[0]["key"])
        self.assertEqual(self.file.read_text(), "old")
        self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o600)

    def test_concurrent_saves_have_one_winner(self):
        proof = self.read()
        start = threading.Barrier(2)
        def save(value):
            start.wait(timeout=5)
            try:
                self.action("save", proof=proof, text=value)
            except ValueError as ex:
                self.assertIn("File changed", str(ex))
                return False
            return True

        with ThreadPoolExecutor(2) as pool:
            wins = list(pool.map(save, ["first", "second"]))
        self.assertEqual(sum(wins), 1)
        self.assertEqual(self.file.read_text(), "first" if wins[0] else "second")
        self.assertEqual(len(self.history()), 1)

    def test_change_during_backup_preserves_external_writer(self):
        write = d.write_file
        for action in ("save", "trash"):
            proof = self.read()
            def writer(fd, *args, **kwargs):
                result = write(fd, *args, **kwargs)
                if os.path.samestat(os.fstat(fd), self.hist.stat()):
                    self.file.write_text("concurrent " + action)
                return result
            with patch.object(d, "write_file", writer):
                self.blocked(action, proof=proof, text="ignored")
            self.assertEqual(self.file.read_text(), "concurrent " + action)
            self.assertEqual(list(self.file.parent.iterdir()), [self.file])
            self.assertEqual(self.history(), [])

    def test_overview_excludes_links_and_detects_bind_usage(self):
        (self.root / "games").symlink_to(self.root / "apps")
        (self.file.parent / "alias").symlink_to(self.file)
        (self.root / "apps" / "free").mkdir()
        (self.root / "apps" / "alias").symlink_to(self.file.parent)
        (self.library / "project").mkdir(parents=True)
        (self.root / "migrations" / "old").mkdir(parents=True)
        mounts = [dict(Type="bind", Source="/srv/zentauri/apps/example/child"),
                  dict(Type="bind", Source="/srv/zentauri/migrations")]
        def read(route):
            self.assertEqual(route, "/containers/json?all=1")
            return [{"Mounts": mounts}]
        with patch.dict(sys.modules, inspector=SimpleNamespace(read=read)):
            result = self.action("overview")
        self.assertEqual(result["roots"], ["apps", "migrations", "library"])
        rows = {r["path"]: r for r in result["items"]}
        self.assertEqual(set(rows), {"apps/example", "apps/free", "library/project", "migrations/old"})
        self.assertEqual(rows["apps/example"]["size"], 7)
        self.assertEqual([k for k, v in rows.items() if v["unused"]], ["apps/free"])


class WeatherTests(unittest.TestCase):
    def test_explicit_coordinates_only_with_mock_provider(self):
        import io
        with patch("urllib.request.build_opener") as client:
            for lat, lon in ((91, 0), (12, -181), ("nan", 0), (0, "inf")):
                with self.assertRaises(ValueError):
                    d.weather(dict(latitude=lat, longitude=lon))
            client.assert_not_called()
            fetch = client.return_value.open
            fetch.return_value = io.BytesIO(b'{"current":{"temperature_2m":12.3,"wind_speed_10m":9}}')
            result = d.weather(dict(latitude=12.3456, longitude=3.1234, url="ignored"))
            self.assertEqual(result, dict(temperature=12.3, wind=9))
            fetch.assert_called_once_with(
                "https://api.open-meteo.com/v1/forecast?latitude=12.35&longitude=3.12&current=temperature_2m,wind_speed_10m",
                timeout=5,
            )
            fetch.side_effect = TimeoutError()
            with self.assertRaisesRegex(ValueError, "Weather unavailable"):
                d.weather(dict(latitude=12, longitude=3))


if __name__ == "__main__":
    unittest.main()
