"""Loopback HTTP test using a fake Docker CLI, no daemon, credentials or registry."""
import secrets
import sys
import tempfile
from pathlib import Path

from test_recovery import serve


def test(binary):
    with tempfile.TemporaryDirectory(prefix="zt-registry-test-") as folder:
        root = Path(folder).resolve()
        state = root / "state"
        log = root / "calls"
        shim = root / "docker"
        shim.write_text("""#!/bin/sh
if [ "$*" = "context ls --quiet" ]; then
    printf '%s\\n' east west
    exit 0
fi
printf '%s\\n' "$*" >> "$HOME/calls"
case "$3 $4" in
    "image inspect") echo "$LOCAL_ID";;
    "image pull"|"container run") exit 0;;
    *) exit 1;;
esac
""")
        shim.chmod(0o700)
        local_id = "sha256:" + "a" * 64
        env = dict(PATH=str(root), HOME=str(root), DOCKER_CONFIG=str(root/"absent"),
                   DOCKER_HOST=f"unix://{root}/missing.sock", LOCAL_ID=local_id)
        pw = secrets.token_hex(18)
        save, read = "registry.savePermissions", "registry.permissions"

        def act(cookie, op, args=None, status=200, context="east"):
            return api.request("/api/action", dict(op=op, args=args or {}, context=context), cookie, status)[0]

        with serve(binary, state, env) as api:
            admin = api.login("Owner", pw, (state/"setup-token").read_text().strip())
            act(admin, "user.save", dict(name="Alex", admin=False, password=pw,
                                        grants={"east":"admin","west":"admin"}))
            user = api.login("Alex", pw)
            act(admin, "team.save", dict(name="Team", members=["Alex"], grants={}))
            args = dict(name="docker.io", version="", context="east", restricted=True, users=[], teams=[])
            for op in (read,save):
                act(user, op, args, 403)
            saved = act(admin, save, args)
            act(admin, save, args, 400)
            assert saved["restricted"] and saved["availableUsers"] == ["Alex"]
            assert act(admin, read, dict(name="index.docker.io")) == saved
            for image in ("alpine", "org/name", "registry-1.docker.io/org/app", local_id, "abcde"):
                act(user,"image.pull",dict(name=image),403)
                act(user,"container.create",dict(name="app",image=image),403)
                act(user,"container.create",dict(name="app",image=image,imageId=local_id),403)
            assert not log.exists(), "A denied command reached Docker"
            act(user,"image.pull",dict(name="alpine"),context="west")
            act(user,"image.pull",dict(name="example.invalid/app"))
            act(admin,"image.pull",dict(name="alpine"))
            assert len(log.read_text().splitlines()) == 3
            args.update(version=saved["version"],teams=["Team"])
            act(admin,save,args)
            act(user,"container.create",dict(name="app",image="org/alpine",imageId=local_id))
            assert "--pull=never "+local_id in log.read_text().splitlines()[-1]
            act(user,"image.pull",dict(name="index.docker.io/alpine"))
            act(admin,"team.remove",dict(name="Team"))
            act(user,"image.pull",dict(name="alpine"),403)
            audit = act(admin,"audit.list")["events"]
            assert any(row["op"]==save and row["success"] and row["context"]=="east" for row in audit)
            assert any(row["op"]=="image.pull" and not row["success"] for row in audit)
        with serve(binary, state, dict(env,ZENTAURI_REGISTRIES="docker.io")) as api:
            admin, user = api.login("Owner", pw), api.login("Alex", pw)
            act(user,"image.pull",dict(name="alpine"),403)
            rule=act(admin,read,dict(name="docker.io"))
            args.update(version=rule["version"], users=["Alex"], teams=[])
            act(admin,save,args)
            act(user,"image.pull",dict(name="alpine"))
            act(user,"image.pull",dict(name="example.invalid/app"),400)
            act(admin,"scope.save",dict(name="Alex",ids=[]))
            act(user,"image.pull",dict(name="alpine"),403)
            act(user,"container.create",dict(name="app",image="alpine"),403)
            act(user,"registry.login",dict(name="docker.io"),403)
        print("PASS  isolated registry restrictions, aliases, pins, teams, policy, scope, audit and restart")


if __name__ == "__main__":
    test(Path(sys.argv[1]).resolve())
