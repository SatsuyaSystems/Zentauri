"""Opt-in live Docker stack tests with a private native server and local Git fixture.

Requires Docker Compose, OpenSSL, Git and cached node:24-bookworm-slim.
Run python3 -B scripts/test_stacks.py target/debug/zentauri on a test host.
"""
import base64
from contextlib import ExitStack
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import threading

from test_gitops import git_server
from test_recovery import check, serve


def run(binary, root, cleanup):
    env = dict(PATH=os.defpath, HOME=str(root), GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_NOSYSTEM="1")
    plugin = Path.home() / ".docker/cli-plugins/docker-compose"
    if plugin.is_file():
        dest = root / ".docker/cli-plugins"
        dest.mkdir(parents=True)
        (dest / plugin.name).symlink_to(plugin)

    def cli(*args):
        return subprocess.run(args, cwd=root, env=env, text=True, capture_output=True,
                              timeout=45, check=True).stdout.strip()

    def docker(*args):
        return cli("docker", "--context", "default", *args)

    image = "node:24-bookworm-slim"
    docker("image", "inspect", "--format", "{{.Id}}", image)
    project = "zentauri-files-" + secrets.token_hex(10)
    clone, git, external = project + "-copy", project + "-git", project + "-existing"
    tag = "label=io.zentauri.test=" + project

    def empty():
        check(not docker("ps", "-aq", "--filter", "name=" + project), "Unexpected test container")
        for kind in ("volume", "network"):
            check(not docker(kind, "ls", "-q", "--filter", "name=" + project), "Unexpected " + kind)

    def teardown():
        ids = docker("ps", "-aq", "--no-trunc", "--filter", tag).splitlines()
        if ids:
            docker("rm", "--force", *ids)
        for vol in docker("volume", "ls", "-q", "--filter", tag).splitlines():
            check(vol in [name + "_data" for name in (project, clone, git, external)], "Unexpected volume")
            docker("volume", "rm", vol)
        empty()
        print("PASS  isolated test resources removed")

    def live(name):
        ids = docker("ps", "-q", "--no-trunc", "--filter", tag, "--filter",
                     "label=com.docker.compose.project=" + name).splitlines()
        check(len(ids) == 1, "Expected exactly one running test container")
        return ids[0]

    def value(name):
        return docker("exec", live(name), "node", "-p", "process.env.RESULT")

    empty()
    cleanup.callback(teardown)
    labels = {"io.zentauri.test": project}
    app = dict(image=image, labels=labels, network_mode="none", pull_policy="never", read_only=True,
               cap_drop=["ALL"], security_opt=["no-new-privileges:true"], stop_grace_period="2s",
               command=["node", "-e", "process.on('SIGTERM',()=>process.exit(0));setInterval(()=>{},10000)"],
               volumes=["data:/data"])
    base = json.dumps(dict(services=dict(app=app), volumes=dict(data=dict(labels=labels))))

    def override(text):
        return json.dumps(dict(services=dict(app=dict(environment=dict(RESULT=text)))))

    overrides = [override("first"), override("${STACK_VALUE:?required}")]
    template = dict(name="example", description="Synthetic service", yaml=base, overrides=overrides)
    private = secrets.token_hex(12)
    settings = dict(name=project, source="editor", yaml=base, overrides=overrides, env="STACK_VALUE=" + private)
    state = root / "state"
    password = secrets.token_hex(16)

    # Serve exactly this generated repository over TLS on loopback.
    (root / "compose.yaml").write_text(base)
    (root / "config").mkdir()
    (root / "config/override.yaml").write_text(override("git"))
    stable = root / "stable" / git / "static"
    stable.mkdir(parents=True)
    (stable / "marker").write_text("mounted")
    (root / "stable.yml").write_text(json.dumps({"services": {
        "app": {"volumes": ["./static:/static:ro"]}
    }}))
    git_args = ["git", "--git-dir=fixture.git", "--work-tree=."]
    cli(*git_args, "init", "--initial-branch=main")
    cli(*git_args, "add", "compose.yaml", "config/override.yaml", "stable.yml")
    cli(*git_args, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
        "commit", "-m", "Test")
    username, token = "fixture", secrets.token_hex(24)
    auth = "Basic " + base64.b64encode(f"{username}:{token}".encode()).decode()
    git_host = cleanup.enter_context(git_server(root, env, auth))
    threading.Thread(target=git_host.serve_forever, daemon=True).start()
    cleanup.callback(git_host.shutdown)
    key = root / "key"
    key.touch(mode=0o600)
    key.write_bytes(secrets.token_bytes(32))
    env.update(GIT_SSL_CAINFO=str(root / "cert.pem"), ZENTAURI_KEY_FILE=str(key),
               ZENTAURI_GIT_BIND_ROOT=str(root / "stable"))
    repository = f"https://127.0.0.1:{git_host.server_port}/fixture.git"
    profile = dict(label="Test", repository=repository, username=username, token=token)
    # This project predates the disposable server and has no external network.
    docker("compose", "--project-name", external, "--file", str(root / "compose.yaml"),
           "up", "--detach", "--pull", "never")
    external_id = live(external)

    def act(verb, expected=200, **args):
        payload = dict(context="default", op="deploy." + verb, args=args)
        try:
            return api.request("/api/action", payload, sid, expected)[0]
        except RuntimeError as err:
            raise RuntimeError(f"deploy.{verb}: {err}") from None

    def reviewed(action, **args):
        args["expectedRevision"] = act("details", name=args["name"])["currentRevision"]
        preview = act("preview", action=action, **args)
        check(private not in json.dumps(preview), "Review contained an environment value")
        return act(action, review=preview["review"], **args)

    with serve(binary, state, env) as api:
        sid = api.login("tester", password, (state / "setup-token").read_text().strip())
        check(act("credentials")["enabled"], "Missing application key")
        personal = act("credentialSave", **profile, shared=False)["id"]
        shared_id = act("credentialSave", **profile, shared=True)["id"]
        check(token not in json.dumps(act("credentials")), "Credential listed in plain text")
        check(act("refs", credential=personal, repository=repository)["authenticated"], "Personal access")
        act("refs", 400, credential=personal, repository=repository + "/different")
        act("save", 400, name=git, source="git", repository=repository, credential=personal, interval=5)
        act("credentialRemove", id=personal)
        act("refs", 400, credential=personal, repository=repository)
        bundle = act("catalog", action="save", catalog={"templates": [
            {"title": "Fixture", "image": image, "type": 1}]})
        check(act("catalog", action="get") == bundle, "Catalog did not persist")
        act("catalog", action="remove", revision=bundle["revision"])
        item = act("templateSave", name="git", source="git", repository=repository, credential=shared_id,
                   files=["config/override.yaml"])
        pointer = act("template", name="git")
        check(pointer["repository"] == repository and "credential" not in pointer, "Git template credentials")
        act("templateRemove", name="git", revision=item["revision"])
        compare = dict(name=external, ids=[external_id], yaml=base)
        check(act("compare", **compare)["matches"], "Matching external stack comparison")
        mismatched = act("compare", **dict(compare, overrides=[override("other")]))
        check(not mismatched["matches"] and mismatched["services"][0]["differences"],
              "Mismatch not attributed to service")
        check(live(external) == external_id, "Comparison recreated external service")
        docker("rm", "--force", external_id)
        print("PASS  encrypted HTTPS credentials, catalog, Git templates and external comparison")
        act("templateSave", 400, **template, env=settings["env"])
        rev = act("templateSave", **template)["revision"]
        act("templateSave", 400, **template)
        act("save", 400, **{**settings, "env": "COMPOSE_FILE=unknown"})
        act("save", **settings)
        initial = act("details", name=project)
        check(value(project) == private and initial["overrides"] == overrides, "Failed Compose merge")
        check(initial["env"] == settings["env"], "Incorrect saved environment")
        hook = act("token", name=project, webhookPull="never", expectedRevision=initial["currentRevision"])["token"]
        check(api.request("/api/webhook/" + hook, {"env": "STACK_VALUE=tampered"})[0]["success"],
              "Editor webhook failed")
        check(value(project) == private, "Webhook request body altered deployment")
        original = live(project)
        docker("exec", original, "node", "-e", "require('fs').writeFileSync('/data/sentinel','original')")
        act("rename", name=project, displayName="Test stack")
        check(live(project) == original, "Renaming changed the running service")
        print("PASS  template, ordered overrides, .env, environment validation and safe display rename")

    with serve(binary, state, env) as api:
        sid = api.login("tester", password)
        check(act("details", name=project)["displayName"] == "Test stack", "Lost display name")
        check(act("template", name="example")["overrides"] == overrides, "Lost custom template")
        check("yaml" not in act("templates")[0], "Template index exposed YAML")
        revised = act("templateSave", **template, revision=rev)["revision"]
        act("templateRemove", 400, name="example", revision=rev)
        act("templateRemove", name="example", revision=revised)
        check(not act("templates"), "Template deletion failed")

        copy = dict(settings, name=clone, copyOf=project, copyRevision=initial["currentRevision"],
                    createOnly=True, env="STACK_VALUE=copy")
        act("save", 400, **dict(copy, copyRevision="stale"))
        shared = json.loads(base)
        shared["volumes"]["data"]["name"] = project + "_data"
        act("save", 400, **dict(copy, yaml=json.dumps(shared)))
        act("save", **copy)
        check(value(clone) == "copy" and live(project) == original, "Copy affected the source")
        check(docker("exec", live(clone), "node", "-p", "require('fs').existsSync('/data/sentinel')") == "false",
              "Copy shared volume data")
        reviewed("remove", name=clone)
        act("save", 400, **copy)  # retained volume belongs to the removed copy
        print("PASS  persisted template, stale-save checks, independent copy and retained volume safeguards")

        # A long interval exercises validation and persistence without any live
        # registry checks. Scheduling itself uses simulated Docker in Rust tests.
        update = dict(settings, env="STACK_VALUE=changed", expectedRevision=initial["currentRevision"],
                      imageUpdates=True, interval=10080)
        act("save", 400, **update)
        preview = act("preview", action="save", **update)
        check(private not in json.dumps(preview), "Preview included original environment value")
        check(preview["services"][0]["before"] == ["/data"], "Review omitted data path")
        act("save", 400, **dict(update, env="STACK_VALUE=tampered", review=preview["review"]))
        # Simulate another tool adding a service after review. It must not be deleted.
        def late_service(key, protected=False):
            return docker("create", "--pull=never", "--network=none", "--read-only",
                          "--name", project + "-" + key,
                          "--label", "io.zentauri.test=" + project,
                          "--label", "com.docker.compose.project=" + project,
                          "--label", "com.docker.compose.service=" + key,
                          "--label", "com.docker.compose.oneoff=False",
                          "--label", "com.docker.compose.config-hash=" + secrets.token_hex(32),
                          "--label", "io.zentauri.protected=" + str(protected).lower(),
                          image, "node", "-v")
        protected = late_service("protected", True)
        act("preview", 400, action="save", **update)
        docker("rm", protected)
        orphan = late_service("late")
        act("save", 400, **update, review=preview["review"])
        check(value(project) == private, "Changed membership did not block deployment")
        shape = act("preview", action="save", **update)
        check(shape["orphans"] == 1, "Late service missing from review")
        reviewed("save", **update)
        check(docker("inspect", "--format", "{{.Id}}", orphan) == orphan, "Implicit orphan deletion")
        docker("rm", orphan)
        api.request("/api/webhook/" + hook, {}, expected=400)
        check(act("revision", name=project, revision=initial["revision"])["yaml"] == base,
              "Historical revision files missing")
        stale = act("preview", action="save", **update)
        check(stale["conflict"] and not stale["review"], "Stale editor got a valid review")
        act("save", 400, **update, review=preview["review"])
        readiness = act("readiness", name=project)["members"]
        check(len(readiness) == 1 and readiness[0]["id"] == live(project), "Readiness missing live member")
        check(readiness[0]["readiness"] == "No healthcheck", "Missing health checks mislabeled ready")
        check(value(project) == "changed", "Environment update failed")
        scheduled = act("details", name=project)
        check(scheduled["imageUpdates"] and scheduled["interval"] == 10080, "Lost opt-in editor schedule")
        reviewed("rollback", name=project, revision=initial["revision"])
        rolled_back = act("details", name=project)
        check(not rolled_back["imageUpdates"] and rolled_back["interval"] == 0,
              "Rollback retained automatic image checks")
        print("PASS  opt-in editor image schedule and automatic cancellation on rollback")
        check(value(project) == private and docker("exec", live(project), "cat", "/data/sentinel") == "original",
              "Rollback lost environment or data")
        git_settings = dict(name=git, source="git", repository=repository,
                            credential=shared_id, pull="never")
        act("save", 400, **git_settings, files=["../bad.yaml"])
        act("save", **git_settings, files=["config/override.yaml"])
        check(value(git) == "git", "Git override missing")
        local = dict(**git_settings, files=["config/override.yaml", "stable.yml"], stablePaths=True,
                     overrides=overrides, env=settings["env"])
        reviewed("save", **local)
        check(value(git) == private, "Git local override missing")
        check(docker("exec", live(git), "cat", "/static/marker") == "mounted", "Stable bind missing")
        reviewed("sync", name=git)
        check(value(git) == private, "Git re-sync lost overrides")
        check(docker("exec", live(git), "cat", "/static/marker") == "mounted", "Git re-sync lost bind")
        check(all(private.encode() not in file.read_bytes() and token.encode() not in file.read_bytes()
                  for file in state.rglob("*") if file.is_file()), "Stored plaintext secret")
        print("PASS  editor webhook, encrypted YAML and Git inputs, stable bind mounts and resync")
        for op in ("snapshot", "audit.list"):
            result = api.request("/api/action", dict(op=op, context="default", args={}), sid)[0]
            check(private not in json.dumps(result), "Environment value leaked into inventory or audit")
        for name in (git, project):
            reviewed("remove", name=name)
        print("PASS  rollback with original data, loopback HTTPS Git overrides and no .env in audit or inventory")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 -B scripts/test_stacks.py LOCAL_ZENTAURI_BINARY")
    with tempfile.TemporaryDirectory(prefix="zentauri-files-") as work, ExitStack() as cleanup:
        run(Path(sys.argv[1]).resolve(strict=True), Path(work).resolve(), cleanup)
