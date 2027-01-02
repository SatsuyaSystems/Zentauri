"""Opt-in local Docker fixtures. No host publications, persistent DB storage or external targets."""
from pathlib import Path
import secrets
import subprocess
import sys
import time

CONTROLLER = sys.argv[1]
TOOLS = Path(__file__).resolve().parent


def docker(*args):
    return subprocess.check_output(["docker", "--context", "default", *args], timeout=140, text=True).strip()


CHECK = """
import sys, tempfile
from pathlib import Path
sys.path.insert(0,"/tests")
import archives
cid=sys.argv[1]
row=archives.databases()[cid]
with tempfile.TemporaryDirectory() as work:
    record=archives.dump(row,Path(work))
    content=(Path(work)/record["file"]).read_bytes()
    assert b"zentauri_sentinel" in content
    archives.replay(record,Path(work)/record["file"])
    print("PASS", record["engine"], "logical dump with fixture row and disposable restore")
"""


def fixture(image, folders, variables, seed):
    password = secrets.token_hex(18)
    args = ["run", "--pull=never", "--network=none", "--memory=1g", "--cpus=1",
            "--security-opt=no-new-privileges:true", "-d"]
    for folder in folders:
        args += ["--tmpfs", folder + ":rw,size=512m"]
    for pair in variables:
        args += ["-e",pair.replace("@secret",password)]
    cid = docker(*args, image)
    try:
        for _ in range(80):
            ready = subprocess.run(["docker", "--context", "default", "exec", cid, "sh", "-ec",
                                    'test "$(cat /proc/1/comm)" != "docker-entrypoin" && '+seed],
                                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=12)
            if ready.returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("Database fixture did not initialize: "+image)
        print(docker("run","--rm","--pull=never","--network=none","--read-only","--cap-drop=ALL",
                     "--cpus=1","--memory=512m","--security-opt=no-new-privileges:true",
                     "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=64m",
                     "--mount","type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock",
                     "--mount",f"type=bind,src={TOOLS},dst=/tests,readonly",
                     "--entrypoint=python3",CONTROLLER,"-IB","-c",CHECK,cid),flush=True)
    finally:
        docker("rm","-fv",cid)


if __name__ == "__main__":
    fixture("postgres:16-alpine",["/var/lib/postgresql/data"],["POSTGRES_PASSWORD=@secret"],
            """test "$(cat /proc/1/comm)" = postgres
               PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U postgres -c 'create table zentauri_sentinel(id int);'""")
    fixture("mongo:8.0",["/data/db","/data/configdb"],
            ["MONGO_INITDB_ROOT_USERNAME=root","MONGO_INITDB_ROOT_PASSWORD=@secret"],
            """test "$(cat /proc/1/comm)" = mongod
               mongosh --quiet --username root --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval 'db.zentauri_sentinel.insertOne({ value: 1 })'""")
    fixture("mariadb:11",["/var/lib/mysql"],["MARIADB_ROOT_PASSWORD=@secret","MARIADB_DATABASE=fixture"],
            """test "$(cat /proc/1/comm)" = mariadbd
               MYSQL_PWD="$MARIADB_ROOT_PASSWORD" mariadb -u root fixture -e 'create table zentauri_sentinel(id int)'""")
