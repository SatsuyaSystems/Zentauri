"""Opt-in live Docker test for externally created workloads on the default engine.

Use a trusted local Zentauri image on a test host with node:24-bookworm-slim
cached. Only the temporary server mounts the Docker socket. No image pulls,
builds, external endpoints or non-loopback published ports are used.
"""

import http.client
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time


NODE = "node:24-bookworm-slim"
BOOT = ("console.log('external-ready');process.on('SIGTERM',()=>process.exit(0));"
        "setInterval(()=>{},10000)")


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def verify(image, root):
    # No inherited DOCKER_HOST, registry credentials, Compose project or .env file.
    env = dict(PATH=os.defpath, HOME=str(root))
    plugin = Path.home() / ".docker/cli-plugins/docker-compose"
    if plugin.is_file():
        plugins = root / ".docker/cli-plugins"
        plugins.mkdir(parents=True)
        (plugins / plugin.name).symlink_to(plugin)

    def docker(*args):
        return subprocess.run(["docker", "--context", "default", *args], cwd=root, env=env,
                              capture_output=True, text=True, timeout=100, check=True).stdout.strip()

    for ref in (NODE, image):
        docker("image", "inspect", "--format", "{{.Id}}", ref)
    project = "zentauri-ext-" + secrets.token_hex(10)
    label = "io.zentauri.test=" + project
    compose_label = "com.docker.compose.project=" + project
    private, store = project + "-private", project + "-store"
    secret, marker = secrets.token_hex(18), secrets.token_hex(28)
    common = ["--pull=never", "--label", label, "--read-only", "--cap-drop=ALL",
              "--security-opt=no-new-privileges:true"]

    def find(*filters):
        args = [arg for value in filters for arg in ("--filter", "label=" + value)]
        return set(docker("ps", "-aq", "--no-trunc", *args).splitlines())

    def empty():
        check(not find(label) and not find(compose_label), "Test container or Compose project exists")
        for kind in ("container", "volume", "network"):
            query = ["-aq"] if kind == "container" else ["-q"]
            check(not docker(kind, "ls", *query, "--filter", "name=" + project), f"Test {kind} exists")

    def cleanup():
        # Remove only IDs carrying our random test label. Never prune the host.
        ids = find(label)
        if ids:
            docker("rm", "--force", *sorted(ids))
        owned = docker("volume", "ls", "-q", "--filter", "label=" + label).splitlines()
        for volume in owned:
            check(volume in (private, store), "Unexpected volume carrying test label")
            docker("volume", "rm", volume)
        empty()
        print("PASS  exact test container, project and volume cleanup", flush=True)

    def standalone(suffix):
        return docker("run", "-d", *common, "--network=none", "--name", project + suffix,
                      "--env", "EXTERNAL_TEST=" + secret, "--stop-timeout=2",
                      NODE, "node", "-e", BOOT)

    def compose(*args):
        return docker("compose", "--project-name", project, "--env-file", "/dev/null",
                      "--file", "outside.json", *args)

    def replicas(service):
        return find(label, compose_label, "com.docker.compose.service=" + service)

    empty()
    try:
        docker("volume", "create", "--label", label, "--label", "io.zentauri.protected=true", private)
        docker("volume", "create", "--label", label, store)
        docker("run", "--rm", *common, "--name", project + "-seed", "--network=none",
               "--mount", "type=volume,source=" + store + ",target=/data", NODE,
               "node", "-e", "require('fs').writeFileSync('/data/marker',process.argv[1],{flag:'wx'})", marker)
        solo, stopped = standalone("-solo"), standalone("-stopped")
        service = dict(image=NODE, pull_policy="never", network_mode="none", read_only=True,
                       cap_drop=["ALL"], security_opt=["no-new-privileges:true"], stop_grace_period="2s",
                       command=["node", "-e", BOOT], environment={"EXTERNAL_TEST": secret},
                       volumes=["fixture:/data:ro"], labels={"io.zentauri.test": project,
                           "test.description": "fixture,com.docker.compose.service=wrong," + secret})
        # The web container name deliberately does not follow Compose naming conventions.
        spec = json.dumps(dict(services={"web": dict(service, container_name=project + "-custom"),
                                        "worker": service},
                               volumes={"fixture": dict(external=True, name=store)}))
        source = root / "outside.json"
        source.write_text(spec)
        up = ["up", "--detach", "--no-build", "--pull", "never", "--no-recreate"]
        compose(*up)
        web, = replicas("web")
        worker, = replicas("worker")
        compose("run", "--detach", "--no-deps", "--pull", "never", "--name", project + "-task", "worker")
        one_off, = replicas("worker") - {worker}
        check("external-ready" in docker("logs", stopped), "Stopped fixture did not boot")
        docker("stop", stopped)
        print("PASS  standalone and Compose workloads created before the server", flush=True)

        server = docker("run", "-d", *common, "--name", project + "-server",
                        "--env", "ZENTAURI_LOCAL_VAULT=1",
                        "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=128m",
                        "--mount", "type=volume,source=" + private + ",target=/data",
                        "--mount", "type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock",
                        "--publish", "127.0.0.1::7878", image)
        def endpoint():
            address = docker("port", server, "7878/tcp")
            check(re.fullmatch(r"127\.0\.0\.1:[0-9]+", address), "Expected only a loopback listener")
            return address

        address = endpoint()
        cookie = ""

        def api(path, body=None, expected=200):
            nonlocal cookie
            connection = http.client.HTTPConnection(address, timeout=90)
            try:
                headers = {"Content-Type": "application/json", "Origin": "http://" + address,
                           "X-Zentauri": "1", "Cookie": cookie}
                connection.request("POST" if body is not None else "GET", path,
                                   None if body is None else json.dumps(body), headers)
                result = connection.getresponse()
                operation = (body or {}).get("op", path)
                if result.status != expected:
                    detail = ""
                    if operation == "deploy.import":
                        detail = " " + json.loads(result.read()).get("error", "")[:300].replace(secret, "[redacted]")
                    raise RuntimeError(f"{operation} returned HTTP {result.status}, expected {expected}.{detail}")
                if result.getheader("Set-Cookie"):
                    cookie = result.getheader("Set-Cookie").split(";")[0]
                return json.loads(result.read())
            finally:
                connection.close()

        def session():
            for attempt in range(60):
                try:
                    return api("/api/session")
                except OSError:
                    if attempt == 59:
                        raise
                    time.sleep(0.15)

        check(session()["setup"], "Expected an empty test directory")
        login = dict(username="external", password=secrets.token_hex(24))
        api("/api/auth", dict(method="setup", **login, code=docker("exec", server, "cat", "/data/setup-token")))
        check(api("/api/session")["user"]["admin"], "Test setup did not issue an admin session")

        def act(op, expected=200, **args):
            return api("/api/action", dict(op=op, args=args, context="default"), expected)

        # Expected identities come from the host, never from untrusted API responses.
        services = {web: "web", worker: "worker", one_off: "worker"}
        standalone_ids = {solo, stopped}

        def states():
            expected = standalone_ids | services.keys()
            check(find(label) == expected | {server} and find(compose_label) == services.keys(),
                  "Unexpected container added, replaced or removed")
            lines = docker("container", "inspect", "--format",
                           "{{.Id}} {{.State.Status}} {{.State.StartedAt}}", *sorted(expected))
            return {cid: (status, start) for cid, status, start in map(str.split, lines.splitlines())}

        def inventory(enrolled=None, stack_enrolled=False):
            live = states()
            data = act("snapshot")
            check(all(d["name"] != project for d in data["deployments"]), "External project became managed")
            check(any(v["name"] == store for v in data["volumes"]), "External volume missing")
            rows = {c["id"]: c for c in data["containers"]
                    if c["stack"] == project or (c["name"].startswith(project) and c["id"] != server)}
            check(rows.keys() == live.keys(), "External inventory differs from Docker")
            for cid, row in rows.items():
                check(row["stack"] == (project if cid in services else "")
                      and row["service"] == services.get(cid, "") and row["oneOff"] == (cid == one_off)
                      and not row["zentauri"] and row["state"] == live[cid][0],
                      "Wrong labels, origin or state in inventory")
                check(row["enrolled"] is (cid == enrolled)
                      and row["stackEnrolled"] is (stack_enrolled and cid in services),
                      "Incorrect container or stack enrollment")
            check(secret not in json.dumps(rows), "Private label or environment leaked into inventory")

        def change(op, targets, expected=200, **args):
            before = states()
            act(op, expected=expected, **args)
            after = states()
            for cid, previous in before.items():
                if cid not in targets:
                    check(after[cid] == previous, f"{op} affected another workload")
                elif op.endswith(".stop"):
                    check(after[cid][0] == "exited" and previous[0] == "running", f"{op} failed")
                else:
                    check(after[cid][0] == "running" and after[cid][1] != previous[1], f"{op} failed")

        inventory()
        check(states()[stopped][0] == "exited", "Discovery started a stopped container")
        for cid in (solo, stopped, web, worker):
            check("external-ready" in act("container.logs", id=cid, tail=100)["text"], "Missing logs")
            report = act("container.inspect", id=cid)["text"]
            check(json.loads(report)["Id"] == cid and "EXTERNAL_TEST=[redacted]" in report
                  and secret not in report, "Wrong inspect target or unredacted data")
        act("deploy.details", name=project, expected=400)
        act("container.create", name=project + "-solo", image=NODE, network="none", expected=400)
        collision = act("deploy.save", name=project, source="editor", createOnly=True, yaml=spec, expected=400)
        check("already" in collision["error"].lower(), "Expected an explicit Compose project collision")
        print("PASS  external discovery, labels, service grouping, logs, inspect and collision guards", flush=True)

        # No Compose definition, filesystem access or deployment is needed for enrollment.
        membership = dict(name=project, ids=[web, one_off, worker])
        change("enrollment.addContainer", set(), id=server, expected=400)
        change("enrollment.addContainer", set(), id=solo[:12], expected=400)
        change("enrollment.addStack", set(), name=project, ids=[web, worker], expected=400)
        change("enrollment.addContainer", set(), id=stopped)
        change("enrollment.addStack", set(), **membership)
        inventory(enrolled=stopped, stack_enrolled=True)
        previous = states()
        docker("restart", server)
        address = endpoint()
        restarted = session()
        check(not restarted["setup"] and not restarted["user"], "Unexpected setup or session after restart")
        api("/api/auth", dict(method="login", **login))
        inventory(enrolled=stopped, stack_enrolled=True)
        check(states() == previous, "Server restart affected external workloads")
        change("enrollment.removeContainer", set(), id=stopped)
        inventory(stack_enrolled=True)
        print("PASS  file-free enrollment, persistence, container undo, protection and stale checks", flush=True)

        for op in ("start", "restart", "stop"):
            change("container." + op, {stopped}, id=stopped)
        later = standalone("-later")
        standalone_ids.add(later)
        compose(*up, "--scale", "worker=2", "worker")
        second, = replicas("worker") - {worker, one_off}
        services[second] = "worker"
        inventory(stack_enrolled=True)
        change("enrollment.removeStack", set(), expected=400, **membership)
        change("enrollment.removeStack", set(), name=project, ids=list(services))
        inventory()
        replicas_only = dict(name=project, service="worker", ids=[worker, second])
        whole = dict(name=project, ids=[web, worker, second])
        change("stack.stop", set(), expected=400, name=project, service="worker", ids=[worker])
        change("stack.stop", set(), expected=400, name=project, service="absent")
        for op in ("stop", "start", "restart"):
            change("stack." + op, {worker, second}, **replicas_only)
        print("PASS  standalone lifecycle, host additions, stack undo and service replicas", flush=True)

        docker("stop", worker)
        change("stack.restart", {web, second}, **whole)
        change("stack.stop", {web, second}, **whole)
        inventory()
        change("stack.start", {web, worker, second}, **whole)
        docker("rm", "--force", later, second)
        standalone_ids.remove(later)
        del services[second]
        change("stack.stop", set(), expected=400, **whole)
        change("enrollment.addContainer", set(), id=later, expected=400)
        inventory()
        check(states()[one_off][0] == "running", "Compose one-off workload was affected")
        print("PASS  partial restart, whole stack start/stop, one-off isolation and removals", flush=True)

        # Import is a registration only. Reject one-off jobs, stale IDs, a
        # different service configuration and an incorrect confirmation.
        registration = dict(name=project, confirm=project, yaml=spec, ids=[web, worker])
        change("deploy.import", set(), expected=400, **registration)
        docker("rm", "--force", one_off)
        del services[one_off]
        mismatch = json.loads(spec)
        mismatch["services"]["worker"]["environment"]["DRIFT"] = "true"
        for invalid in [dict(ids=[web, second]), dict(yaml=json.dumps(mismatch)), dict(confirm="wrong")]:
            change("deploy.import", set(), expected=400, **{**registration, **invalid})
        act("deploy.details", name=project, expected=400)
        change("deploy.import", set(), **registration)
        recorded = act("deploy.details", name=project)
        check(recorded["imported"] is True and recorded["yaml"] == spec, "Missing imported definition")
        change("deploy.detach", set(), name=project, confirm="wrong", expected=400)
        change("deploy.detach", set(), name=project, confirm=project)
        act("deploy.details", name=project, expected=400)
        # Reconstruct the same model from ordered overrides and a separate environment.
        base = json.loads(spec)
        for entry in base["services"].values():
            del entry["environment"]
        override = json.dumps(dict(services={key: dict(environment=dict(EXTERNAL_TEST="${APP_VALUE}"))
                                             for key in ("web", "worker")}))
        multiple = dict(registration, yaml=json.dumps(base), overrides=[override], env="APP_VALUE=" + secret)
        change("deploy.import", set(), expected=400, **dict(multiple, env="APP_VALUE=wrong"))
        change("deploy.import", set(), **multiple)
        recorded = act("deploy.details", name=project)
        check(recorded["imported"] and recorded["env"] == multiple["env"] and
              recorded["overrides"] == [override], "Incomplete multi-file import")
        change("deploy.detach", set(), name=project, confirm=project)
        inventory()
        check(source.read_text() == spec, "Host Compose source changed")
        for cid in services:
            check(docker("exec", cid, "cat", "/data/marker") == marker, "External volume data changed")
        print("PASS  import validation, registration, detach, original IDs, statuses and volume data",
              flush=True)
    finally:
        cleanup()


if __name__ == "__main__":
    if len(sys.argv) != 2 or not sys.argv[1] or sys.argv[1].startswith("-"):
        sys.exit("Usage: python3 -B scripts/test_external.py LOCAL_ZENTAURI_IMAGE")
    with tempfile.TemporaryDirectory(prefix="zentauri-external-") as directory:
        try:
            verify(sys.argv[1], Path(directory))
        except subprocess.CalledProcessError as error:
            sys.exit(f"Docker CLI failed ({error.returncode}). {error.stderr[:500]}")
