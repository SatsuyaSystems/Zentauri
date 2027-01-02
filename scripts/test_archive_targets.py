"""Temporary S3 and SFTP fixtures inside an isolated --network=none controller."""
import os
from pathlib import Path
import secrets
import socket
import subprocess
import time
import unittest
from unittest.mock import patch

from test_archives import TestArchive
import archives as a


class Targets(TestArchive):
    @unittest.skipUnless(os.getenv("TEST_ARCHIVE_NAS") == "1" and Path("/.dockerenv").is_file(),
                         "Requires a disposable Docker controller with a fresh tmpfs NAS mount")
    def test_nas(self):
        self.repo.update(target="nas")
        self.assertIn("nas", a.targets())
        self.execute("init")
        uid=self.execute("capture", includeKey=True)["id"]
        self.execute("stage",id=uid)

    @unittest.skipUnless(os.getenv("TEST_ARCHIVE_SMB") == "1" and Path("/.dockerenv").is_file(),
                         "Requires a disposable Docker controller with Samba installed")
    def test_smb(self):
        # Disposable Alpine container with samba-server installed. Loopback only.
        path=self.work/"share"
        path.mkdir()
        secret=secrets.token_hex(16)
        smb=self.work/"smb.conf"
        smb.write_text(f"""[global]
workgroup = WORKGROUP
interfaces = lo
bind interfaces only = yes
private dir = {self.work}
passdb backend = tdbsam:{self.work}/fixture.tdb
smb ports = 1445
server min protocol = SMB2
security = user
disable netbios = yes
[private]
path = {path}
read only = no
valid users = root
""")
        subprocess.run(["smbpasswd","-c",str(smb),"-a","-s","root"],
                       input=(secret+"\n"+secret+"\n").encode(),check=True)
        proc=subprocess.Popen(["smbd","-F","--no-process-group","-s",str(smb)],
                               start_new_session=True)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.terminate)
        time.sleep(1)
        obscured=subprocess.check_output(["rclone","obscure",secret],text=True).strip()
        cfg=self.work/"rclone.conf"
        cfg.write_text(f"""[share]
type = smb
host = 127.0.0.1
port = 1445
user = root
pass = {obscured}
""")
        self.enterContext(patch.object(a,"PROFILES",cfg))
        self.repo.update(target="remote-share",prefix="private")
        self.execute("init")
        uid=self.execute("capture", includeKey=True)["id"]
        self.execute("stage",id=uid)

    def serve(self, kind, port, *flags):
        folder = self.work / kind
        folder.mkdir()
        (folder/"bucket").mkdir()
        proc = subprocess.Popen(["rclone","serve",kind,"--addr",f"127.0.0.1:{port}",*flags,str(folder)],
                                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL,env=dict(os.environ, HOME=str(self.work)))
        self.addCleanup(proc.wait)
        self.addCleanup(proc.terminate)
        for _ in range(60):
            try:
                with socket.create_connection(("127.0.0.1",port),timeout=.3):
                    return
            except OSError:
                time.sleep(.1)
        self.fail("Loopback fixture failed to start.")

    def profiles(self):
        secret=secrets.token_hex(16)
        key=self.work/"host"
        subprocess.run(["ssh-keygen","-q","-t","ed25519","-f",str(key),"-N",""],check=True)
        hosts=self.work/"hosts"
        hosts.write_text("[127.0.0.1]:2022 "+(self.work/"host.pub").read_text())
        obscured=subprocess.check_output(["rclone","obscure",secret],text=True).strip()
        cfg=self.work/"rclone.conf"
        cfg.write_text(f"""[object]
type = s3
provider = Other
endpoint = http://127.0.0.1:18080
access_key_id = test
secret_access_key = {secret}
[ssh]
type = sftp
host = 127.0.0.1
port = 2022
user = fixture
pass = {obscured}
known_hosts_file = {hosts}
shell_type = none
""")
        self.enterContext(patch.object(a,"PROFILES",cfg))
        self.serve("s3",18080,"--auth-key","test,"+secret)
        self.serve("sftp",2022,"--key",str(key),"--user","fixture","--pass",secret)

    def test_remotes(self):
        self.profiles()
        for name in ("object","ssh"):
            self.repo.update(target="remote-"+name,prefix="bucket")
            self.execute("init")
            saved=self.execute("capture", includeKey=True)
            data=a.run("archives.list",self.repo)
            self.assertEqual(data["snapshots"][0]["id"],saved["id"])
            self.execute("stage",id=saved["id"])
            print("PASS",name,"loopback capture and staged restore",flush=True)


if __name__ == "__main__":
    unittest.main(defaultTest="Targets.test_remotes",verbosity=2)
