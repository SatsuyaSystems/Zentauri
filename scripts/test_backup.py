"""Integration tests with synthetic state only. No Docker or live server involved."""

import fcntl
import io
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest

import backup
import config_backup


class BackupTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.state = self.root / "source"
        self.state.mkdir(mode=0o700)
        (self.state / "access.lock").touch()
        (self.state / "setup-token").write_text("transient")
        self.access = json.dumps({
            "users": [{"profile": {"name": "admin", "admin": True, "grants": {}},
                       "phc": "test placeholder"}],
            "teams": [],
        }).encode()
        (self.state / "access.json").write_bytes(self.access)
        self.archive = self.root / "private.tar.gz"
        self.target = self.root / "restored"

    def cli(self, *args):
        subprocess.run([sys.executable, "-B", backup.__file__, *args], check=True,
                       capture_output=True, text=True)

    def test_online_capture_preserves_only_explicit_local_git_inputs(self):
        project = self.state / "deployments"
        folder = "a" * 32
        overrides = project / folder / ".zentauri-inputs"
        credentials = project / "git-credentials"
        catalog = project / "catalog"
        for directory in (overrides, credentials, catalog):
            directory.mkdir(parents=True)
        settings = {"source": "git", "hasEnv": True,
                    "localFiles": [".zentauri-inputs/local-1.yaml"]}
        revision = {"settings": settings, "folder": folder}
        (project / ("c"*64 + ".json")).write_text(json.dumps({"history": [revision]}))
        keep = [self.state / "vault.check", self.state / "registry-profiles.json",
                overrides / "local-1.yaml", overrides / "variables.env", catalog / "snapshot",
                credentials / ("b"*32 + ".sealed")]
        excluded = [self.state / name for name in ("config-backup.json", "local-backup.json",
                                                  "update-rules.json", "installation.key")]
        excluded.extend([project / folder / "compose.yaml", overrides / "local-2.yaml",
                         catalog / "unrelated", credentials / "unrelated"])
        for path in keep:
            path.write_bytes(b"ZENTAURI-VAULT-1\0" + os.urandom(96))
        for path in excluded:
            path.write_bytes(os.urandom(32))
        config_backup.create(self.state, self.archive)
        self.cli("restore", self.archive, self.target)
        for path in keep:
            copy = self.target / path.relative_to(self.state)
            self.assertEqual(copy.read_bytes(), path.read_bytes())
        for path in excluded:
            self.assertFalse((self.target / path.relative_to(self.state)).exists())
        (overrides / "variables.env").unlink()
        with self.assertRaises(ValueError):
            config_backup.create(self.state, self.root / "incomplete.tar.gz")

    def test_new_controller_state_round_trip_excludes_editor_and_vault_key(self):
        records = {
            "passkeys.json": [{"key": "public-registration-fixture"}],
            "secrets.json": {"sample": "opaque-fixture"},
            "state-format.json": {"format": 1},
            "workflows.json": [],
            "game-alerts.json": [],
        }
        for name, value in records.items():
            (self.state / name).write_text(json.dumps(value))
        (self.state / "installation.key").write_bytes(os.urandom(32))
        history = self.state / "file-history"
        history.mkdir(mode=0o700)
        (history / "sample").write_text("private revision")
        for mode, create in [("offline", backup.create), ("online", config_backup.create)]:
            with self.subTest(mode=mode):
                output, target = self.root / (mode + ".tar.gz"), self.root / mode
                create(self.state, output)
                backup.restore(output, target)
                self.assertFalse((target / "file-history").exists())
                self.assertFalse((target / "installation.key").exists())
                for name, value in records.items():
                    self.assertEqual(json.loads((target / name).read_bytes()), value)

    def test_roundtrip(self):
        (self.state / "installation.key").write_bytes(os.urandom(32))
        path = self.state / "deployments" / ("é" * 60) / ".git"
        path.mkdir(parents=True)
        (path / "empty").mkdir()
        (path / "hook").write_bytes(os.urandom(2000))
        (path / "hook").chmod(0o755)
        (self.state / "docker").mkdir()
        (self.state / "docker/config.json").write_bytes(b"{}")
        (self.state / "audit.json").write_bytes(b"[]")
        self.cli("create", self.state, self.archive)
        self.assertEqual(stat.S_IMODE(self.archive.stat().st_mode), 0o600)
        with tarfile.open(self.archive) as archive:
            self.assertNotIn(f"{backup.ROOT}/installation.key", archive.getnames())
            self.assertNotIn(f"{backup.ROOT}/setup-token", archive.getnames())
            self.assertNotIn(f"{backup.ROOT}/access.lock", archive.getnames())
            self.assertEqual(archive.extractfile(f"{backup.ROOT}/access.json").read(), self.access)
        self.cli("restore", self.archive, self.target)
        self.assertFalse((self.target / "setup-token").exists())
        self.assertFalse((self.target / "installation.key").exists())
        for original in [self.state, *self.state.rglob("*")]:
            if original.name in ("setup-token", "installation.key"):
                continue
            restored = self.target / original.relative_to(self.state)
            self.assertEqual(restored.stat().st_uid, os.geteuid())
            mode = 0o700 if original.is_dir() or original.name == "hook" else 0o600
            self.assertEqual(stat.S_IMODE(restored.stat().st_mode), mode)
            if original.is_file():
                self.assertEqual(original.read_bytes(), restored.read_bytes())
        self.cli("create", self.target, self.root / "again.tar.gz")

    def test_game_worlds_are_never_walked_or_archived(self):
        for name in ("apps", "network"):
            (self.state / name).mkdir()
            (self.state / name / "private").write_bytes(os.urandom(96))
            os.mkfifo(self.state / name / "unreadable")
        game = self.state / "games" / "example-world"
        game.mkdir(parents=True)
        world = game / "level.dat"
        world.write_bytes(os.urandom(128))
        original = world.read_bytes()
        (game / "loop").symlink_to(self.state)
        os.mkfifo(game / "pipe")
        moved = self.state / "migrations"
        moved.mkdir()
        (moved / "data").symlink_to(self.state)
        archives = self.state / "game-archives"
        archives.mkdir()
        (archives / "index.json").write_text("private archive metadata")
        (archives / "backup.tar.gz").write_bytes(os.urandom(128))
        (self.state / "game-schedules.json").write_text("[]")
        (self.state / "game-maintenance.json").write_text("[]")
        nested = self.state / "deployments" / "games"
        nested.mkdir(parents=True)
        (nested / "notes").write_text("ordinary repository content")
        self.assertNotIn(Path("games"), [entry[0] for entry in backup.state_entries(self.state)])
        self.assertNotIn(Path("game-archives"), [entry[0] for entry in backup.state_entries(self.state)])
        for mode, create in [("offline", backup.create), ("online", config_backup.create)]:
            with self.subTest(mode=mode):
                output = self.root / (mode + ".tar.gz")
                restored = self.root / (mode + "-restored")
                create(self.state, output)
                with tarfile.open(output) as archive:
                    self.assertFalse(any(Path(name).is_relative_to(backup.ROOT + "/games")
                                         for name in archive.getnames()))
                backup.restore(output, restored)
                self.assertFalse((restored / "network").exists())
                self.assertFalse((restored / "apps").exists())
                self.assertFalse((restored / "games").exists())
                self.assertFalse((restored / "game-archives").exists())
                self.assertFalse((restored / "migrations").exists())
                self.assertEqual((restored / "game-schedules.json").read_text(), "[]")
                self.assertEqual((restored / "game-maintenance.json").read_text(), "[]")
                self.assertEqual((restored / "access.json").read_bytes(), self.access)
                self.assertEqual((restored / "deployments/games/notes").exists(), mode == "offline")
                with self.assertRaisesRegex(ValueError, "game server data"):
                    backup.restore(output, game / "unsafe-restore")
                with self.assertRaisesRegex(ValueError, "game server data"):
                    backup.restore(output, archives / "unsafe-restore")
                self.assertEqual(world.read_bytes(), original)
                self.assertFalse((game / "unsafe-restore").exists())

    def test_restore_refuses_reserved_game_tree(self):
        for name, kind in [("games", tarfile.DIRTYPE), ("games", tarfile.REGTYPE),
                           ("network/identity/issuer.pem", tarfile.REGTYPE),
                           ("apps/my-db/data", tarfile.REGTYPE),
                           ("games/old-world/data", tarfile.REGTYPE),
                           ("game-archives/index.json", tarfile.REGTYPE)]:
            self.craft(backup.ROOT + "/" + name, kind)
            with self.assertRaisesRegex(ValueError, "archive path"):
                backup.restore(self.archive, self.target)
            self.assertFalse(self.target.exists())

    def test_busy_or_uninitialized_source(self):
        with (self.state / "access.lock").open("a") as server:
            fcntl.flock(server, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaisesRegex(ValueError, "Stop Zentauri"):
                backup.create(self.state, self.archive)
        (self.state / "access.json").write_text('{"users":[]}')
        with self.assertRaises(ValueError):
            backup.create(self.state, self.archive)
        self.assertFalse(self.archive.exists())

    def test_no_overwrites_or_nested_output(self):
        with self.assertRaises(ValueError):
            backup.create(self.state, self.state / "nested.tar.gz")
        backup.create(self.state, self.archive)
        with self.assertRaises(FileExistsError):
            backup.create(self.state, self.archive)
        self.target.mkdir()
        with self.assertRaises(FileExistsError):
            backup.restore(self.archive, self.target)
        staged = self.root / "staging"
        staged.mkdir()
        with self.assertRaises(FileExistsError):
            backup.publish(staged, self.target)
        self.assertTrue(staged.exists())

    def test_refuses_unprotected_output_or_symlink_parent(self):
        unsafe = self.root / "shared"
        unsafe.mkdir()
        unsafe.chmod(0o777)
        with self.assertRaises(ValueError):
            backup.create(self.state, unsafe / "backup.tar.gz")
        link = self.root / "alias"
        link.symlink_to(self.root)
        with self.assertRaises(ValueError):
            backup.create(self.state, link / "backup.tar.gz")

    def test_non_regular_sources(self):
        link = self.state / "invalid"
        for create in [lambda: link.symlink_to(self.root),
                       lambda: link.symlink_to(self.state / "access.json"),
                       lambda: link.hardlink_to(self.state / "access.json"),
                       lambda: os.mkfifo(link)]:
            create()
            with self.assertRaises((ValueError, OSError)):
                backup.create(self.state, self.archive)
            self.assertFalse(self.archive.exists())
            link.unlink()

    def test_corruption_does_not_publish(self):
        backup.create(self.state, self.archive)
        data = self.archive.read_bytes()
        for bad in [data[:-1], data[:-8] + bytes(8), data[:50]]:
            self.archive.write_bytes(bad)
            with self.assertRaises((EOFError, ValueError, OSError)):
                backup.restore(self.archive, self.target)
            self.assertFalse(self.target.exists())
        self.assertFalse(list(self.root.glob(".restore-*")))

    def craft(self, name, kind):
        with tarfile.open(self.archive, "w:gz", format=tarfile.GNU_FORMAT) as archive:
            root = tarfile.TarInfo(backup.ROOT)
            root.type = tarfile.DIRTYPE
            archive.addfile(root)
            record = tarfile.TarInfo(backup.ROOT + "/access.json")
            record.size = len(self.access)
            record.uid, record.gid, record.mode = 1337, 1337, 0o7777
            archive.addfile(record, io.BytesIO(self.access))
            entry = tarfile.TarInfo(name)
            entry.type = kind
            if kind in (tarfile.SYMTYPE, tarfile.LNKTYPE):
                entry.linkname = str(self.root / "outside")
            archive.addfile(entry)

    def test_rejects_traversal_duplicates_and_links(self):
        for name in ["../escape", str(self.root / "outside"), "invalid",
                     backup.ROOT + "/../../outside", backup.ROOT + "/./access.json",
                     backup.ROOT + "/access.json", backup.ROOT + "/access.lock",
                     backup.ROOT + "/setup-token", backup.ROOT + "/" + "x/" * 60 + "../bad"]:
            self.craft(name, tarfile.REGTYPE)
            with self.assertRaises((ValueError, OSError)):
                backup.restore(self.archive, self.target)
            self.assertFalse(self.target.exists())
            self.assertFalse((self.root / "outside").exists())
        for kind in [tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.FIFOTYPE, tarfile.CHRTYPE]:
            self.craft(backup.ROOT + "/link", kind)
            with self.assertRaises(ValueError):
                backup.restore(self.archive, self.target)
            self.assertFalse(self.target.exists())

    def test_ignores_archived_owner_and_dangerous_mode(self):
        self.craft(backup.ROOT + "/valid", tarfile.REGTYPE)
        backup.restore(self.archive, self.target)
        info = (self.target / "access.json").stat()
        self.assertEqual(info.st_uid, os.geteuid())
        self.assertEqual(stat.S_IMODE(info.st_mode), 0o600)


if __name__ == "__main__":
    unittest.main()
