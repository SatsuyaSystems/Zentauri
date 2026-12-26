"""Opt-in resource-grant checks on private, uniquely labelled Docker fixtures."""
from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile

from test_recovery import check, serve
from test_storage import IMAGE


def run(binary, root, cleanup):
    env = dict(PATH=os.defpath, HOME=str(root), ZENTAURI_LOCAL_VAULT="1", ZENTAURI_MONITOR_CONTEXTS="")
    plugin = Path.home() / ".docker/cli-plugins/docker-compose"
    if plugin.is_file():
        dest = root / ".docker/cli-plugins"
        dest.mkdir(parents=True)
        (dest / plugin.name).symlink_to(plugin)

    def docker(*args):
        return subprocess.run(["docker", "--context", "default", *args], env=env, cwd=root,
                              capture_output=True, check=True, text=True, timeout=60).stdout.strip()

    image = "node:24-bookworm-slim"
    for ref in (image, IMAGE):
        docker("image", "inspect", "--format", "{{.Id}}", ref)
    prefix = "zt-grant-" + secrets.token_hex(10)
    label = "io.zentauri.test=" + prefix
    name, other, volume, base, network, project = [prefix+"-"+s for s in ("app", "other", "data", "base", "net", "project")]

    def empty():
        check(not docker("ps", "-aq", "--filter", "name=" + prefix), "Unexpected test container")
        for kind in ("volume", "network"):
            check(not docker(kind, "ls", "-q", "--filter", "name=" + prefix), "Unexpected test resource")

    def destroy():
        ids = docker("ps", "-aq", "--no-trunc", "--filter", "label="+label).splitlines()
        if ids:
            docker("rm", "--force", *ids)
        for kind, allowed in [("network", [base, network]), ("volume", [volume])]:
            for target in docker(kind, "ls", "--format", "{{.Name}}", "--filter", "label="+label).splitlines():
                check(target in allowed, "Unexpected test label")
                docker(kind, "rm", target)
        empty()
        print("PASS  isolated grant test resources removed", flush=True)

    empty()
    cleanup.callback(destroy)
    docker("volume", "create", "--label", label, volume)
    for net in [base, network]:
        docker("network", "create", "--internal", "--label", label, net)
    safety = ["--label", label, "--network", base, "--read-only", "--cap-drop=ALL",
              "--security-opt=no-new-privileges:true"]
    command = ["node", "-e", "process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},10000)"]
    app = docker("run", "--pull=never", "-d", "--name", name, *safety,
                 "--mount", "type=volume,source="+volume+",target=/data", image, *command)
    private = docker("create", "--pull=never", "--name", other, *safety, image, *command)
    docker("exec", app, "node", "-e", "require('fs').writeFileSync('/data/test','private')")
    state = root/"state"
    with serve(binary, state, env) as api:
        admin = api.login("Owner", secrets.token_hex(18), (state/"setup-token").read_text().strip())

        def act(sid, op, expected=200, **args):
            payload = dict(context="default", op=op, args=args)
            return api.request("/api/action", payload, sid, expected)[0]

        def member(username):
            password = secrets.token_hex(18)
            act(admin, "user.save", name=username, password=password, admin=False, grants={})
            return api.login(username, password)
        user = member("Alex")
        viewer = member("Lee")
        initial = act(admin, "snapshot")
        created = next(v for v in initial["volumes"] if v["name"] == volume)["created"]
        net_id = next(n for n in initial["networks"] if n["name"] == network)["id"]

        def grant(kind, resource, **attrs):
            args = dict(name=resource, target=dict(kind=kind, name=resource, **attrs), version="",
                        users={"Alex":"owner", "Lee":"view"}, teams={})
            result = act(admin, "resource.save", **args)
            version = next(s["version"] for s in result["shares"] if s["target"]["name"] == resource)
            return dict(version=version, name=resource, confirm=resource)
        container = grant("container", name, ids=[app])
        archive = grant("volume", volume, created=created)
        link = grant("network", network, ids=[net_id])
        for sid in (user, viewer):
            data = act(sid, "snapshot")
            check([c["id"] for c in data["containers"]] == [app], "Unassigned Docker container visible")
            check([n["id"] for n in data["networks"]] == [net_id], "Unassigned network visible")
            check([v["name"] for v in data["volumes"]] == [volume], "Unassigned volume visible")
            check(not data["events"] and not data["images"], "Host-wide data in limited snapshot")
            act(sid, "container.logs", 403, id=private)
            act(sid, "workload.inspect", 403, id=app)
            act(sid, "storage.list", 403, name=volume, path="")
            act(sid, "resource.list", 403)
        act(viewer, "shared.backup", 403, **archive)
        act(viewer, "shared.connect", 403, **link, id=app)
        act(viewer, "shared.update", 403, **container, overrides={"cpus":"0.5"})
        act(user, "shared.update", 400, **container, overrides={"image":image})
        act(user, "shared.connect", 400, **link, id=private)
        act(user, "shared.update", 400, **dict(container, confirm=other, name=other), overrides={"cpus":"0.5"})
        print("PASS  limited inventory, denied unrelated resources, viewer writes and unsupported fields", flush=True)

        def inspect(id, field):
            return docker("inspect", "--format", "{{"+field+"}}", id)
        pid = inspect(app, ".State.Pid")
        act(user, "shared.update", **container, overrides={"cpus":"0.5", "restart":"no"})
        check(inspect(app, ".State.Pid") == pid and inspect(app, ".HostConfig.NanoCpus") == "500000000",
              "Expected an in-place CPU change")
        act(user, "shared.connect", **link, id=app)
        check(network in json.loads(inspect(app, "json .NetworkSettings.Networks")), "Missing network")
        act(user, "shared.disconnect", **link, id=app)
        check(network not in json.loads(inspect(app, "json .NetworkSettings.Networks")), "Still connected")
        act(user, "shared.backup", **archive)
        check(len(act(admin, "storage.status")["archives"]) == 1, "Missing delegated backup")
        act(user, "storage.status", 403)
        print("PASS  live CPU change, network attachment and detachment, delegated volume backup", flush=True)

        service = dict(image=image, labels={"io.zentauri.test":prefix}, network_mode="none",
                       pull_policy="never", read_only=True, cap_drop=["ALL"], command=command,
                       security_opt=["no-new-privileges:true"], stop_grace_period="2s")
        act(admin,"deploy.save",name=project,source="editor",yaml=json.dumps(dict(services={"app":service})))
        def stack_id():
            return docker("ps","-q","--no-trunc","--filter","label="+label,
                          "--filter","label=com.docker.compose.project="+project)
        old_id = stack_id()
        check(len(old_id)==64,"Expected one project member")
        stack = grant("stack", project, ids=[old_id])
        act(user,"shared.sync",400,**stack,overrides={"service":"app","command":"exit"})
        act(viewer,"shared.sync",403,**stack)
        act(user,"shared.sync",**stack,overrides={"service":"app","cpus":"0.75"})
        changed = stack_id()
        check(inspect(changed, ".HostConfig.NanoCpus")=="750000000","Service limit did not apply")
        check(changed in [c["id"] for c in act(viewer,"snapshot")["containers"]],"Missing renewed grant")
        act(user,"shared.sync",400,**stack)
        act(admin, "resource.remove", target={"kind":"volume","name":volume,"created":created}, **archive)
        act(user, "shared.backup",400,**archive)
        check(not act(user,"snapshot")["volumes"], "Revoked volume still visible")
        print("PASS  controlled stack limit change, grant refresh and revocation without signing out")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="zt-shared-") as work, ExitStack() as tasks:
        run(Path(sys.argv[1]).resolve(strict=True), Path(work), tasks)
