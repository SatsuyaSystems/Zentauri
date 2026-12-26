"""Opt-in loopback test of a built native server with disposable local Docker resources.

Use installed node:24-bookworm-slim and pinned storage helper images. No pull, remote registry,
privileged container, Docker socket mount or user workload is required.
"""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile

from test_kube import PRIVATE, check, serve

NODE = "node:24-bookworm-slim"
HELPER = "python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e"


def test(binary, root):
    tools = root / "bin"
    tools.mkdir()
    (tools / "docker").symlink_to(shutil.which("docker"))
    plugin = Path.home() / ".docker" / "cli-plugins" / "docker-compose"
    if plugin.is_file():
        target = root / ".docker" / "cli-plugins"
        target.mkdir(parents=True)
        (target / "docker-compose").symlink_to(plugin)
    env = dict(PATH=os.defpath, HOME=str(root))
    prefix = "zentauri-workload-" + secrets.token_hex(12)
    name, copy, renamed, network, volume = (prefix + suffix for suffix in ("-one", "-copy", "-two", "-net", "-data"))
    label = "workload.test=" + prefix

    def docker(*args, stdin=None):
        return subprocess.run(["docker", "--context", "default", *args], input=stdin, env=env, cwd=root,
                              text=True, capture_output=True, check=True, timeout=60).stdout.strip()

    def inspect(container):
        return json.loads(docker("container", "inspect", "--format", "{{json .}}", container))

    def owned():
        return docker("container", "ls", "-a", "--no-trunc", "-q", "--filter", "label=" + label).splitlines()

    def current(container):
        record = inspect(container)
        check(record["Config"]["Labels"]["workload.test"] == prefix, "Fixture ownership mismatch")
        return record["Id"]

    docker("image", "inspect", "--format", "{{.Id}}", NODE, HELPER)
    check(not owned(), "Unexpected workload fixture collision")
    for kind in ("container", "volume", "network"):
        check(not docker(kind, "ls", "--filter", "name=" + prefix, "--format", "{{.Name}}" if kind != "container"
                         else "{{.Names}}"), "Unexpected existing fixture name")
    network_id = None
    created_volume = False
    image_ids = []
    try:
        network_id = docker("network", "create", "--internal", "--label", label, network)
        docker("volume", "create", "--label", label, volume)
        created_volume = True
        with serve(binary, root) as api:
            def act(verb, expected=200, **args):
                return api("action", dict(op="workload." + verb, context="default", args=args), expected)

            cmd = ["node", "-e", "process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},10000)"]
            settings = dict(image=NODE, labels=label, env="SECRET=" + PRIVATE, command=json.dumps(cmd),
                            network=network, mounts=volume + ":/sample", readOnly=True, cpus="0.5",
                            memory="128", restart="unless-stopped", capDrop="ALL", user="1000:1000")
            act("create", 400, name=name, confirm="mistake", spec=settings)
            one = act("create", name=name, confirm=name, spec=settings)["id"]
            check(one == current(name) and inspect(one)["State"]["Running"], "Creation failed")
            check("SECRET" in act("inspect", id=one)["envKeys"], "Environment keys missing")

            def selected(target):
                return dict(id=target, proof=act("inspect", id=target)["proof"])

            act("edit", 400, id=one, name=name, proof="stale", confirm=name, spec={})
            copy_id = act("duplicate", **selected(one), name=copy, confirm=copy,
                          spec=dict(env="-SECRET", mounts=""), start=False)["id"]
            check(not inspect(copy_id)["State"]["Running"], "Stopped duplicate unexpectedly started")
            check("SECRET" not in act("inspect", id=copy_id)["envKeys"], "Secret override failed")
            act("rename", **selected(copy_id), name=renamed, confirm=renamed)
            check(current(renamed) == copy_id, "Rename changed identity")
            print("PASS  create, redaction, duplicate without secrets, rename and stale proof", flush=True)
            result = act("compose", ids=[one, copy_id])
            check("services:" in result["yaml"] and "SECRET" in result["yaml"] and volume in result["yaml"],
                  "Missing Compose fields")
            docker("compose", "-f", "-", "config", "--no-interpolate", "--quiet", stdin=result["yaml"])
            act("update", 400, ids=[one, one], confirm="UPDATE", pull=False)
            fresh = act("edit", **selected(one), name=name, confirm=name, spec=dict(cpus="0.25"))["changed"][0]["id"]
            v = inspect(fresh)
            check(current(name) == fresh and v["State"]["Running"] and fresh != one, "Replacement failed")
            check(v["HostConfig"]["NanoCpus"] == 250000000 and v["HostConfig"]["Memory"] == 134217728
                  and v["HostConfig"]["ReadonlyRootfs"] and network in v["NetworkSettings"]["Networks"]
                  and v["HostConfig"]["RestartPolicy"]["Name"] == "unless-stopped"
                  and v["Config"]["Cmd"] == cmd and "SECRET=" + PRIVATE in v["Config"]["Env"]
                  and v["Mounts"][0]["Name"] == volume and v["Config"]["User"] == "1000:1000",
                  "Replacement lost existing settings")
            check(inspect(one)["HostConfig"]["RestartPolicy"]["Name"] == "no", "Active recovery policy")
            check(act("inspect", id=fresh)["hasRollback"], "Rollback record missing")
            for operation in ("start", "stop", "restart", "remove"):
                guarded = api("action", dict(op="container." + operation, context="default", args=dict(id=one)), 400)
                check("protected" in guarded["error"], "Unprotected recovery resource")
            original_name = inspect(one)["Name"].removeprefix("/")
            docker("container", "rename", one, prefix + "-manual")
            api("action", dict(op="container.start", context="default", args=dict(id=one)), 400)
            act("discard", 400, owner=fresh, id=one, confirm=original_name)
            docker("container", "rename", one, original_name)
            act("rollback", ids=[fresh], confirm="ROLLBACK")
            check(current(name) == one and inspect(one)["State"]["Running"], "Rollback failed")
            print("PASS  Compose syntax, settings preservation, recovery point and explicit rollback", flush=True)
            for spec in (dict(command=json.dumps(["node", "-e", "process.exit(2)"])), dict(health="exit 1")):
                before = set(owned())
                failure = act("edit", 400, **selected(one), name=name, confirm=name, spec=spec)
                check("restored" in failure["error"] and current(name) == one and inspect(one)["State"]["Running"]
                      and before == set(owned()), "Original was not restored")
            print("PASS  automatic rollback on failed startup and unhealthy replacement", flush=True)
            check(act("inspect", id=one)["volumes"] == [volume], "Incorrect backup targets")
            # Simulate unavailable archive storage in this test's private directory.
            blocked = root / "state" / "volume-archives"
            blocked.write_text("test-only unavailable directory")
            try:
                failure = act("update", 400, ids=[one, copy_id], confirm="UPDATE", pull=False, backupVolumes=True)
                check("No containers were replaced" in failure["error"] and current(name) == one
                      and current(renamed) == copy_id, "A failed volume backup must cancel the entire update")
            finally:
                blocked.unlink()
            changed = act("update", ids=[one, copy_id], confirm="UPDATE", pull=False, backupVolumes=True)["changed"]
            archives = api("action", dict(op="storage.status", context="default", args={}))["archives"]
            check(len(archives) == 1 and archives[0]["name"] == volume and archives[0]["size"] > 0,
                  "Pre-update volume archive missing")
            print("PASS  update preflight backed up the mounted volume", flush=True)
            replacements = [r["id"] for r in changed]
            check(current(name) == replacements[0] and current(renamed) == replacements[1]
                  and not inspect(replacements[1])["State"]["Running"], "Bulk update started a stopped container")
            act("rollback", ids=replacements, confirm="ROLLBACK")
            check(current(name) == one and current(renamed) == copy_id, "Bulk rollback failed")
            token = act("webhook", id=one, mode="rotate", confirm=name, pull=False)["token"]
            check(token not in (root / "state" / "workloads.json").read_text(), "Token stored in plaintext")
            api("workload/" + token, {})
            updated = current(name)
            check(updated != one and act("inspect", id=updated)["hasWebhook"], "Webhook binding failed")
            act("webhook", id=updated, mode="revoke", confirm=name)
            api("workload/" + token, {}, 400)
            check(current(name) == updated, "Revoked webhook changed a container")
            check(PRIVATE not in (root / "state" / "workloads.json").read_text(), "Secret persisted")
            print("PASS  bulk update and rollback, webhook rotation, rebinding and revocation", flush=True)
            # Use two locally committed test images. Only a disposable fixture
            # image tag changes. No registry access or pull is necessary.
            tag = prefix + ":local"
            source = docker("create", "--pull=never", "--network", "none", "--label", label,
                            "--name", prefix + "-source", NODE, *cmd)
            image_ids.append(docker("commit", "--change", "ENV LOCAL_REV=one", source, tag))
            external_name = prefix + "-external"
            external = docker("run", "-d", "--pull=never", "--network", "none", "--name", external_name,
                              "--label", label, "--env", "CUSTOM=yes", "--cap-drop=ALL", tag)
            image_ids.append(docker("commit", "--change", "ENV LOCAL_REV=two", source, tag))
            revised = act("update", ids=[external], confirm="UPDATE", pull=False)["changed"][0]["id"]
            info = inspect(revised)
            check(current(external_name) == revised and info["Image"] == image_ids[-1] and
                  "CUSTOM=yes" in info["Config"]["Env"] and "LOCAL_REV=two" in info["Config"]["Env"],
                  "The external workload missed an updated image default or lost its own override")
            act("rollback", ids=[revised], confirm="ROLLBACK")
            check(current(external_name) == external and inspect(external)["Image"] == image_ids[0],
                  "The original image was not restored")
            # An unhealthy second update must also restore the first target.
            image_ids.append(docker("commit", "--change", 'CMD ["node","-e","process.exit(1)"]', source, tag))
            before = set(owned())
            failure = act("update", 400, ids=[updated, external], confirm="UPDATE", pull=False)
            check("restored" in failure["error"] and current(name) == updated
                  and current(external_name) == external and set(owned()) == before,
                  "Failed bulk update left a partial deployment")
            print("PASS  changed image defaults, external workload rollback and batch failure recovery", flush=True)
            points = act("history")["points"]
            check(len(points) >= 4 and any(not p["latest"] for p in points), "Older recovery points missing")
            for point in points:
                check(point["id"] in owned(), "Unowned recovery point")
                act("discard", 400, owner=point["owner"], id=point["id"], confirm="wrong")
                act("discard", owner=point["owner"], id=point["id"], confirm=point["name"])
            check(not act("history")["points"], "Retirement left references")
            docker("volume", "inspect", volume)
            check(current(name) == updated and current(external_name) == external, "Retired active container")
            print("PASS  rollback point protection, renamed-ID guard and confirmed retirement without volumes", flush=True)
    finally:
        for target in owned():
            docker("container", "rm", "--force", target)
        for image in reversed(image_ids):
            docker("image", "rm", image)
        if created_volume:
            docker("volume", "rm", volume)
        if network_id:
            docker("network", "rm", network_id)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 -B scripts/test_workloads.py PATH_TO_ZENTAURI")
    with tempfile.TemporaryDirectory() as work:
        test(Path(sys.argv[1]).resolve(strict=True), Path(work).resolve())
