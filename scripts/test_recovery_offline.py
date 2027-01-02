"""Synthetic tests with no Docker access or live installation."""
import fcntl
import io
import json
import os
from pathlib import Path
import sqlite3
from contextlib import closing
import tarfile
import tempfile
import unittest
from unittest import mock

import activate_recovery
import recovery as r
import recovery_data


class Recovery(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve() / "data"
        root.mkdir(mode=0o700)
        patch = mock.patch.multiple(r, ROOT=root, STORE=root / "recovery-points", PROJECTS=root / "deployments")
        patch.start()
        self.addCleanup(patch.stop)
        env = mock.patch.dict(os.environ, {"ZENTAURI_KEY_FILE": ""})
        env.start()
        self.addCleanup(env.stop)
        r.private_dir(r.STORE)
        r.private_dir(r.PROJECTS)
        r.write(root / "installation.key", os.urandom(32))
        r.write(root / "access.lock", b"")
        r.write(root / "access.json", b'{"users":[{"profile":{"admin":true}}]}')
        r.write(root / "audit.json", b'["before"]')
        with closing(sqlite3.connect(root / "timeline.sqlite3")) as db, db:
            db.execute("CREATE TABLE testing(name)")
            db.execute("INSERT INTO testing VALUES ('before')")
        with closing(sqlite3.connect(root / "capacity.sqlite3")) as db, db:
            db.execute("CREATE TABLE disk(at integer primary key,free integer,total integer)")
            db.execute("INSERT INTO disk VALUES (3600,100,200)")
        row = r.item("installation", "zentauri", "Controller")
        host = mock.Mock(items={r.MANAGER: row}, raw={r.MANAGER: {}})
        self.uid = r.capture(host, [r.MANAGER], "Controller")
        (root / "audit.json").write_text('["after"]')

    def test_controller_switch_requires_lock_preserves_libraries_and_history(self):
        for name in ("network", "apps", "games", "migrations", "docker"):
            (r.ROOT / name).mkdir()
            (r.ROOT / name / "keep").touch()
        with (r.ROOT / "access.lock").open() as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            with self.assertRaises(BlockingIOError):
                activate_recovery.activate(r.ROOT, self.uid)
        previous = activate_recovery.activate(r.ROOT, self.uid)
        self.assertEqual((previous / "audit.json").read_text(), '["after"]')
        self.assertEqual((r.ROOT / "audit.json").read_text(), '["before"]')
        for name in ("network", "apps", "games", "migrations", "docker"):
            self.assertTrue((r.ROOT / name / "keep").is_file())
        self.assertEqual(r.manifest(self.uid)["id"], self.uid)
        with closing(sqlite3.connect(r.ROOT / "capacity.sqlite3")) as db, db:
            self.assertEqual(db.execute("SELECT free FROM disk").fetchone()[0],100)
        with closing(sqlite3.connect(r.ROOT / "timeline.sqlite3")) as db, db:
            self.assertEqual(db.execute("SELECT * FROM testing").fetchall(), [("before",)])

    def test_tamper_fails_before_switch(self):
        manifest = r.STORE / self.uid / "manifest.json"
        doc = json.loads(manifest.read_text())
        doc["label"] = "modified"
        manifest.write_text(json.dumps(doc))
        with self.assertRaises(r.Problem):
            activate_recovery.activate(r.ROOT, self.uid)
        self.assertEqual((r.ROOT / "audit.json").read_text(), '["after"]')

    def test_stack_restores_inputs_and_preserves_current_token(self):
        folder = "f" * 32
        project = dict(context="default", name="app", token_hash="old", history=[dict(
            folder=folder, settings=dict(source="editor", file="compose.yaml", hasEnv=True))])
        root = r.PROJECTS / folder
        root.mkdir()
        (root / ".env").write_text("V=test")
        (root / "compose.yaml").write_text("services: {}")
        saved = r.project_data(project)
        (root / ".env").unlink()
        r.project_file("app").write_text(json.dumps(dict(project, token_hash="current")))
        r.install_project("app", saved, {})
        self.assertEqual(r.record("app")["token_hash"], "current")
        self.assertEqual((root / ".env").read_text(), "V=test")

    def test_unsafe_archive_leaves_target_intact(self):
        data = io.BytesIO()
        with tarfile.open(fileobj=data, mode="w:gz") as archive:
            archive.addfile(tarfile.TarInfo("../escape"))
        data.seek(0)
        files = r.ROOT / "files"
        files.mkdir()
        (files / "original").touch()
        with self.assertRaises(tarfile.FilterError):
            recovery_data.restore(files, data)
        self.assertTrue((files / "original").exists())
        self.assertFalse((r.ROOT / "escape").exists())


if __name__ == "__main__":
    os.umask(0o077)
    unittest.main()
