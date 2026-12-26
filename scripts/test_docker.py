"""Opt-in integration test of a built Zentauri container and the local Docker engine.

Run with an explicit release image argument. All mutations are confined to
random test names and an ephemeral administrator. No host paths other than
the local Docker socket are shared, and the test port is loopback-only.
"""
from test_local import terminal
import http.cookiejar
import json
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.request
from contextlib import ExitStack


def docker(*args, stdin=None, check=True):
    return subprocess.run(
        ["docker", "--context", "default", *args], input=stdin, check=check,
        text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120
    ).stdout.strip()


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def test(image):
    docker("image", "inspect", image, "--format", "{{.Id}}")
    node = "node:24-bookworm-slim"
    docker("image", "inspect", node, "--format", "{{.Id}}")
    prefix = "zentauri-e2e-" + secrets.token_hex(8)
    box, net, vol, workload = [prefix + suffix for suffix in ("-server", "-net", "-data", "-app")]
    local_image = prefix + ":fixture"
    with ExitStack() as cleanup:
        def remove(*args):
            docker(*args, check=False)

        # A local image whose default command runs until Docker stops it.
        docker("build", "--pull=false", "--network=none", "-t", local_image, "-",
               stdin=f'FROM {node}\nCMD ["node","-e","console.log(process.env.TEST_VALUE);process.on(\'SIGTERM\',()=>process.exit(0));setInterval(()=>{{}},10000)"]\n')
        cleanup.callback(remove, "image", "rm", local_image)
        private = vol + "-protected"
        docker("volume", "create", "--label", "io.zentauri.protected=true", private)
        cleanup.callback(remove, "volume", "rm", private)
        server_id = docker("run", "-d", "--name", box, "--cap-drop=ALL",
                           "--security-opt=no-new-privileges:true", "--read-only",
                           "--env", "ZENTAURI_MONITOR_CONTEXTS=default",
                           "--env", "ZENTAURI_LOCAL_VAULT=1",
                           "--mount", "type=volume,source=" + private + ",target=/data",
                           "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=128m",
                           "--mount", "type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock",
                           "--publish", "127.0.0.1::7878", image)
        cleanup.callback(remove, "rm", "--force", server_id)
        address = docker("port", server_id, "7878/tcp")
        check(address.startswith("127.0.0.1:"), "Unexpected published address")
        origin = "http://" + address
        jar = http.cookiejar.CookieJar()
        client = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                            urllib.request.HTTPCookieProcessor(jar))

        def api(path, body=None, expected=200):
            req = urllib.request.Request(origin + path,
                data=json.dumps(body).encode() if body is not None else None,
                headers={"Content-Type": "application/json", "X-Zentauri": "1", "Origin": origin})
            try:
                response = client.open(req, timeout=90)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                raw = response.read()
                if response.status != expected:
                    msg = json.loads(raw).get("error") if raw.startswith(b"{") else ""
                    raise RuntimeError(f"{path} expected {expected}, got {response.status} {msg}")
                return json.loads(raw) if raw else {}

        for attempt in range(50):
            try:
                setup = api("/api/session")
                break
            except (OSError, urllib.error.URLError):
                if attempt == 49:
                    raise
                time.sleep(0.1)
        check(setup["setup"] and not setup["user"], "Setup was not private")
        check(api("/healthz")["status"] == "ok", "Health endpoint")
        code = docker("exec", server_id, "cat", "/data/setup-token")
        login = {"username": "integration", "password": secrets.token_hex(24)}
        api("/api/auth", {"method": "setup", "code": code, **login})
        check(api("/api/session")["user"]["admin"], "Missing admin after setup")
        check(api("/api/session")["monitored"] == ["default"], "Background monitoring not configured")

        def act(op, expected=200, **args):
            try:
                return api("/api/action", {"op": op, "args": args, "context": "default"}, expected)
            except RuntimeError as err:
                raise RuntimeError(f"{op}: {err}") from err

        inventory = act("snapshot")
        check(not inventory["warnings"], "Inventory warnings: " + str(inventory["warnings"]))
        check(any(c["id"] == server_id and c["protected"] for c in inventory["containers"]),
              "Missing or unprotected Docker server container")
        check(len(inventory["history"]) == 1, "Usage history missing")
        act("container.stop", id=server_id, expected=400)
        check("manager" in act("swarm.list"), "Swarm availability missing")
        print("PASS  isolated setup, authenticated session, live inventory", flush=True)
        cleanup.callback(remove, "network", "rm", net)
        cleanup.callback(remove, "volume", "rm", vol)
        cleanup.callback(remove, "rm", "--force", workload)
        act("network.create", name=net, driver="bridge")
        act("volume.create", name=vol)
        check("protected" in act("volume.remove", name=private, expected=400)["error"], "Volume deletion guard missing")
        check("protected" in act("container.create", name=workload, image=local_image,
                                 volume=private+":/sandbox", expected=400)["error"], "Volume mount guard missing")
        act("container.create", name=workload, image=local_image, ports="", restart="no",
            cpus="0.5", memory="128", env="TEST_VALUE=zentauri-check", network=net, volume=vol+":/sandbox")
        result = act("snapshot")
        check(not result["warnings"], "Docker inventory incomplete")
        check(any(n["name"] == net for n in result["networks"]), "Network missing")
        check(any(v["name"] == vol for v in result["volumes"]), "Volume missing")
        check(any(v["name"] == private and v["protected"] for v in result["volumes"]), "Volume guard missing")
        app = next(c for c in result["containers"] if c["name"] == workload)
        target = app["id"]
        check(app["zentauri"] and not app["enrolled"], "Missing origin label on new container")
        check(app["state"] == "running" and app["memory"] > 0, "Container or live metrics missing")
        limits = docker("container", "inspect", "--format", "{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}", target)
        check(limits == "500000000 134217728", "Unexpected CPU or memory limit")
        logs = act("container.logs", id=target)["text"]
        check("zentauri-check" in logs, "Container logs or env failed")
        check("zentauri-check" in act("container.logs", id=target, tail=100)["text"], "Bounded log read failed")
        act("container.logs", id=target, tail=1000000, expected=400)
        report = act("container.inspect", id=target)["text"]
        check("TEST_VALUE=[redacted]" in report and "zentauri-check" not in report, "Inspect redaction failed")
        print("PASS  image, network, volume, resource limits, live metrics, logs, inspect", flush=True)
        session = next(c for c in jar if c.name == 'zentauri')
        terminal(address, target, 'zentauri='+session.value)
        check("proof" in act("workload.inspect", id=target), "Missing editor details")
        check("services:" in act("workload.compose", ids=[target])["yaml"], "Compose draft missing")
        check("entries" in act("storage.list", name=vol, path=""), "Missing file browser")
        check(any(n["name"]==net for n in act("local.map")), "Network missing from graph")
        check(act("updates.status")["hours"]==0, "Image checks must be opt-in")
        check(act("backup.status")["hours"]==0, "Storage destination must be opt-in")
        check(not act("notify.status"), "Unexpected delivery channel")
        check(not act("token.list"), "Unexpected personal token")
        docker("exec",server_id,"python3","-B","/usr/local/lib/zentauri/backup.py","--help")
        print("PASS  packaged PTY, Compose draft, volume helper, topology and disabled-by-default integrations", flush=True)
        scope = dict(name="Test fleet", tags=["integration"], contexts=["default"], users={}, teams={})
        act("group.save", **scope)
        plan = dict(name="test-cpu", group=scope["name"], container=workload,
                    cpus="0.4", restart="no", memory="128", interval=5, automatic=True)
        preview = act("governance.preview", **plan)
        check(preview["targets"][0]["status"] == "drift", "CPU drift not detected")
        act("governance.save", expected=400, **plan, proof="stale", confirm=plan["name"])
        policy = act("governance.save", **plan, proof=preview["proof"], confirm=plan["name"])
        protected_plan = dict(plan, name="protect", container=box)
        locked = act("governance.preview", **protected_plan)
        check(locked["targets"][0]["status"] == "blocked", "Protected controller eligible for repair")
        repair = dict(name=plan["name"], context="default", revision=policy["revision"],
                      confirm=workload, proof=policy["targets"][0]["proof"])
        fixed = act("governance.repair", **repair)
        check(fixed["targets"][0]["status"] == "compliant", "Repair did not converge")
        act("governance.repair", expected=400, **repair)
        docker("container","update","--cpus","0.35",target)
        print("PASS  environment group, drift preview, stale changes rejected, confirmed repair", flush=True)
        for action, expected in [("pause", "paused"), ("unpause", "running"), ("restart", "running"),
                                 ("stop", "exited"), ("start", "running"), ("stop", "exited")]:
            act("container." + action, id=target)
            status = docker("container", "inspect", "--format", "{{.State.Status}}", target)
            check(status == expected, f"{action}: {status}")
        # Test the Compose plugin shipped in the release image. Keep the fixture offline.
        project = prefix + "-stack"
        def clean_project():
            ids = docker("ps", "--all", "--quiet", "--no-trunc", "--filter",
                         "label=com.docker.compose.project=" + project, "--filter", "label=io.zentauri.test=" + prefix)
            for service in ids.splitlines():
                remove("rm", "--force", service)
        cleanup.callback(clean_project)

        def reviewed(action, **args):
            args["name"] = project
            if action != "save" or not args.get("createOnly"):
                args["expectedRevision"] = act("deploy.details", name=project)["currentRevision"]
            preview = act("deploy.preview", action=action, **args)
            check(len(preview["services"]) == 1, "Missing service in Compose review")
            return act("deploy." + action, review=preview["review"], **args)

        def publish(host):
            spec = {"services": {"probe": {
                "image": local_image, "pull_policy": "never", "network_mode": "none",
                "hostname": host, "labels": {"io.zentauri.test": prefix},
                "user": "1000:1000", "read_only": True, "cpus": 0.25, "mem_limit": "128m",
                "stop_grace_period": "1s",
            }}}
            reviewed("save", createOnly=host == "before", source="editor", yaml=json.dumps(spec))

        publish("before")
        revision = act("deploy.details", name=project)["revision"]
        publish("after")
        check(act("deploy.details", name=project)["revision"] != revision, "Compose revision missing")
        check(act("studio.status")["encrypted"], "Missing installation key")
        act("studio.schedule", hours=24, keep=1)
        act("studio.backup")
        current = act("studio.status")["archives"]
        check(len(current) == 1, "Local snapshot missing")
        # Bring forward only the disposable server's schedule to test a real sweep.
        docker("exec", server_id, "python3", "-c",
               "import json,pathlib;p=pathlib.Path('/data/local-backup.json');"
               "s=json.loads(p.read_bytes());s['next']=1;p.write_text(json.dumps(s))")
        docker("restart", server_id)
        address = docker("port", server_id, "7878/tcp")
        check(address.startswith("127.0.0.1:"), "Unexpected published address after restart")
        origin = "http://" + address
        for attempt in range(50):
            try:
                status = api("/api/session")
                break
            except (OSError, urllib.error.URLError):
                if attempt == 49:
                    raise
                time.sleep(0.1)
        check(not status["setup"] and not status["user"], "Setup or session incorrectly persisted")
        act("snapshot", expected=401)
        api("/api/auth", {"method": "login", **login})
        check(len(act("deploy.details", name=project)["history"]) == 2, "History lost after restart")
        reviewed("rollback", revision=revision)
        probe = docker("ps", "--quiet", "--filter", "label=io.zentauri.test=" + prefix)
        check(docker("inspect", "--format", "{{.Config.Hostname}}", probe) == "before", "Compose rollback failed")
        reviewed("remove")
        check(not docker("ps", "-aq", "--filter", "label=io.zentauri.test=" + prefix), "Stack removal failed")
        print("PASS  packaged Compose, persistent volume, restart, session revocation and rollback", flush=True)
        # A restarted controller runs the first policy sweep after one minute.
        for _ in range(40):
            if docker("inspect", "--format", "{{.HostConfig.NanoCpus}}", target) == "400000000":
                break
            time.sleep(2)
        else:
            raise RuntimeError("Scheduled correction did not run")
        check(docker("inspect","--format","{{.State.Status}}",target)=="exited","Policy unexpectedly started container")
        for _ in range(10):
            measured=docker("exec",server_id,"sh","-c","cat /data/metrics/*.json")
            if len(json.loads(measured))>=2:
                break
            time.sleep(1)
        else:
            raise RuntimeError("No second sample recorded with the browser closed")
        status = act("studio.status")
        check(not status["schedule"]["failed"] and len(status["archives"]) == 1 and
              status["archives"][0]["id"] != current[0]["id"], "Scheduled backup or retention failed")
        act("studio.schedule", hours=0, keep=1)
        # The 24-hour chart deliberately combines three adjacent minutes.
        history = act("studio.history", id=server_id, days=0)
        check(history["bucket"] == 60 and len(history["points"]) >= 2, "No ID history after restart")
        daily = act("studio.history", id=server_id, days=1)
        check(daily["bucket"] == 180 and daily["points"], "Missing aggregate history")
        print("PASS  installation vault, local schedule, retention, private ID history after restart", flush=True)
        act("governance.pause", name=plan["name"], confirm=plan["name"], revision=policy["revision"])
        paused = act("governance.list")["policies"]
        check(len(paused)==1 and not paused[0]["spec"]["automatic"], "Policy pause failed")
        policy = paused[0]
        act("governance.remove", name=plan["name"], confirm=plan["name"], revision=policy["revision"])
        print("PASS  automatic CPU correction on a stopped container without starting it",flush=True)
        act("container.remove", id=target)
        before = act("snapshot")
        for kind, name, key in [("network",net,"id"),("volume",vol,"created"),("image",local_image,"id")]:
            ident = next(row[key] for row in before[kind+"s"] if row["name"] == name)
            act(kind+".remove", name=name, identity="stale", expected=400)
            act(kind+".remove", name=name, identity=str(ident))
        result = act("snapshot")
        for group, name in (("containers", workload), ("networks", net), ("volumes", vol), ("images", local_image)):
            check(not any(item["name"] == name for item in result[group]), f"{group} removal failed")
        print("PASS  pause, resume, restart, stop, start, resource cleanup", flush=True)
        viewer = {"username":"viewer", "password":secrets.token_hex(24)}
        act("user.save", name=viewer["username"], password=viewer["password"], admin=False, grants={})
        act("team.save", name="Read only", members=["viewer"], grants={})
        scope["teams"] = {"Read only":"viewer"}
        act("group.save", **scope)
        api("/api/auth", {"method":"logout"})
        act("snapshot", expected=401)
        api("/api/auth", {"method":"login", **viewer})
        limited = act("snapshot")
        check(limited["registries"] == [], "Leaked registry metadata")
        for host in (limited["host"], act("fleet.summary")["host"]):
            check(set(host) == {"name", "version", "os", "arch", "cpus", "memory"}, "Unexpected host metadata")
        check("containers" in act("fleet.summary"), "Read-only group could not view fleet")
        check(api("/api/session")["groups"] == [{"name":scope["name"], "contexts":["default"], "tags":["integration"]}],
              "Unexpected membership data")
        for operation in ["governance.list", "governance.repair", "group.remove", "kube.contexts", "kube.apply",
                          "enrollment.addContainer", "enrollment.addStack", "enrollment.removeContainer",
                          "enrollment.removeStack", "deploy.import", "deploy.detach"]:
            act(operation, expected=403)
        act("swarm.list", expected=403)
        act("user.list", expected=403)
        act("volume.create", name=vol, expected=403)
        api("/api/auth", {"method":"logout"})
        api("/api/auth", {"method":"login", **login})
        events = act("audit.list")["events"]
        check(any(e["user"] == "viewer" and not e["success"] for e in events), "Denial missing in audit")
        check(any(e["op"] == "container.pause" and e["success"] for e in events), "Lifecycle missing in audit")
        check(any(e["op"]=="governance.reconcile" and e["success"] for e in events), "Automated repair not audited")
        check(login["password"] not in json.dumps(events), "Audit exposed a password")
        print("PASS  sign-out, login, team authorization, rejection, audit trail", flush=True)
    for group in ("container", "network", "volume", "image"):
        check(prefix not in docker(group, "ls", "--format", "{{json .}}"), f"{group} left after cleanup")
    print("PASS  temporary Docker resources removed")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python3 scripts/test_docker.py LOCAL_ZENTAURI_IMAGE")
    try:
        test(sys.argv[1])
    except subprocess.CalledProcessError as e:
        sys.exit(e.stderr[:500])
