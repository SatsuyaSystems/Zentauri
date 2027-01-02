"""Run in the archive-enabled controller image with an empty tmpfs /data."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import archives as a


class TestArchive(unittest.TestCase):
    def setUp(self):
        os.umask(0o077)
        work = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.work = work
        self.enterContext(patch.object(a.rec, "ROOT", work))
        self.enterContext(patch.object(a.rec, "STORE", work/"points"))
        self.enterContext(patch.object(a, "BASE", work/"points"/"archives-v1"))
        (work/"access.json").write_text(json.dumps({"users":[{"profile":{"admin":True}}]}))
        (work/"installation.key").write_bytes(os.urandom(32))
        self.repo = dict(target="local", repository="primary", password="fixture-secret-passphrase")

    def execute(self, action, **opts):
        return a.run("archives.run", dict(self.repo, action=action, confirm=True, **opts))

    def test_roundtrip(self):
        self.execute("init")
        with self.assertRaises(a.Problem):
            self.execute("capture", includeKey=False)
        point = "1" * 32
        folder = a.rec.STORE / point
        folder.mkdir()
        payload = folder / a.rec.digest("volume:example")
        payload.write_bytes(os.urandom(16384))
        doc = dict(id=point, format=1, label="fixture", time=1, size=16384,
                   records={"volume:example":{"sha256":a.rec.checksum(payload)}})
        doc["signature"] = a.rec.signature(doc)
        (folder/"manifest.json").write_bytes(a.rec.encode(doc))
        first = self.execute("capture", includeKey=True, points=[point])
        second = self.execute("capture", includeKey=True, points=[point])
        self.assertLess(second["added"], first["added"])
        self.assertEqual(len(a.run("archives.list", self.repo)["snapshots"]), 2)
        uid = second["id"]
        files = a.run("archives.files", dict(self.repo, id=uid, search="access.json"))["files"]
        self.assertEqual(files[0]["path"], "/controller/access.json")
        self.execute("extract", id=uid, path=files[0]["path"])
        with self.assertRaises(a.Problem):
            self.execute("extract", id=uid, path="/controller/../etc/passwd")
        self.execute("stage", id=uid)
        stage = next((a.BASE/"exports").glob("*/controller")).parent
        target = self.work/"fresh"
        target.mkdir()
        a.prepare(stage, target)
        self.assertEqual((target/"installation.key").read_bytes(), (self.work/"installation.key").read_bytes())
        copied=target/"recovery-points"/point/payload.name
        self.assertEqual(copied.read_bytes(),payload.read_bytes())
        (stage/"recovery-points"/point/payload.name).write_bytes(b"damaged")
        with self.assertRaises(a.Problem):
            a.validate(stage)
        with self.assertRaises(a.Problem):
            a.prepare(stage, target)
        if os.getenv("TEST_ARCHIVE_PROBE") == "1":
            self.execute("test", id=uid)
        with self.assertRaises(a.Problem):
            a.run("archives.list", dict(self.repo,password="wrong-passphrase"))

    def test_guardrails_and_profiles(self):
        profiles = self.work / "profiles"
        profiles.write_text("[bucket]\ntype = s3\n[files]\ntype = smb\n[nohostkey]\ntype = sftp\n[ssh]\ntype = sftp\nknown_hosts_file = /fixed\n[bad]\ntype = local\n")
        self.enterContext(patch.object(a, "PROFILES", profiles))
        result = a.targets()
        self.assertNotIn("remote-nohostkey", result)
        self.assertNotIn("remote-bad", result)
        for name in ("bucket","files","ssh"):
            data = a.connection(dict(self.repo,target="remote-"+name, prefix="private/dir"))
            self.assertEqual(data["RESTIC_REPOSITORY"],"rclone:"+name+":private/dir/primary")
        for value in ("../escape","/absolute",":local:/tmp","a/../b","-x"):
            with self.assertRaises(a.Problem):
                a.connection(dict(self.repo,target="remote-ssh",prefix=value))

    def test_replication_and_retention(self):
        destination=dict(self.repo,repository="replica",password="other-passphrase")
        self.execute("init")
        self.execute("init",repository="replica",password=destination["password"])
        original=self.execute("capture",includeKey=True)
        self.execute("capture",includeKey=True)
        self.execute("replicate",destination=destination,id=original["id"])
        copied=a.run("archives.list",destination)["snapshots"]
        self.assertEqual(len(copied),1)
        self.execute("stage",repository="replica",password=destination["password"],id=copied[0]["id"])
        plan=dict(daily=1,weekly=1,monthly=1,yearly=1)
        preview=a.run("archives.retention",dict(self.repo,**plan))
        self.assertEqual(preview["keep"],1)
        self.assertEqual(len(preview["remove"]),1)
        with self.assertRaises(a.Problem):
            self.execute("retain",review="stale",approval="FORGET",**plan)
        self.execute("retain",review=preview["review"],approval="FORGET",**plan)
        self.assertEqual(len(a.run("archives.list",self.repo)["snapshots"]),1)

    def test_database_commands(self):
        self.enterContext(patch.object(a.rec,"api",return_value={
            "Config":{"Env":["POSTGRES_PASSWORD=fixture","MARIADB_DATABASE=app",
                             "MONGO_INITDB_ROOT_USERNAME=root","MONGO_INITDB_ROOT_PASSWORD=fixture"]}}))
        def fake(cmd, **opts):
            self.assertNotIn("fixture",repr(cmd))
            opts["stdout"].write(b"dump")
            opts["stdout"].flush()
            return a.subprocess.CompletedProcess(cmd,0)
        self.enterContext(patch.object(a.subprocess,"run",side_effect=fake))
        for kind in a.KINDS:
            row = a.dump(dict(kind=kind, id="a"*64, name=kind), self.work)
            self.assertTrue((self.work/row["file"]).is_file())


if __name__ == "__main__":
    unittest.main(verbosity=2)
