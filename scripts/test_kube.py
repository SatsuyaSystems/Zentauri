"""Loopback HTTP test using an isolated PATH with fake kubectl and Helm, no cluster."""
import http.client
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from contextlib import closing, contextmanager

CLUSTER = "fixture@k8s"
NS = "dev"
PRIVATE = "sensitive-cluster-data-keep-private"


def check(ok, text):
    if not ok:
        raise RuntimeError(text)


def shim(tool):
    """Deterministic CLI responses. Confirm all calls carry the correct scope."""
    root = Path(__file__).parent.parent
    args = sys.argv[1:]
    verb = args[0]
    check(not any(k.startswith("ZENTAURI_") for k in os.environ), "Inherited server environment")
    check(args[args.index("--kubeconfig") + 1] == str(root / "config"), "Wrong config")
    if verb == "config":
        check(args[:4] == ["config", "get-contexts", "-o", "name"], "Expected context names only")
        print(CLUSTER)
        return
    context = "--context" if tool == "kubectl" else "--kube-context"
    check(args[args.index(context) + 1] == CLUSTER, "Wrong context")
    if args[:2] != ["get", "namespaces"]:
        check(args[args.index("--namespace") + 1] == NS, "Wrong namespace")
    with (root / "calls").open("a") as out:
        print(tool, *args, file=out)
    if tool == "helm":
        manifest = "trusted " + PRIVATE
        release = dict(name="store", chart="store-1.0.0", revision="1",
                       status="deployed", description=PRIVATE)
        if verb in ("list", "history"):
            if verb == "list":
                release["namespace"] = NS
            print(json.dumps([release, dict(release, namespace="other", chart=PRIVATE)]))
        elif verb in ("install", "upgrade"):
            check(args[1:3] == ["store", str(root / "charts" / "store-1.0.0.tgz")], "Catalog mismatch")
            check("--no-hooks" in args, "Hooks enabled")
            check(("--skip-crds" if verb == "install" else "--reset-values") in args, "Helm flags")
            check(args[args.index("--values") + 1] == "-" and PRIVATE in sys.stdin.read(), "Values stdin")
            print(json.dumps(dict(manifest=manifest, version=1 if verb == "install" else 2)))
        elif verb == "get":
            check(args[1:5] == ["manifest", "store", "--revision", "1"], "Untrusted history")
            print("changed" if (root / "tampered").exists() else manifest)
        elif verb == "rollback":
            check(args[1:3] == ["store", "1"] and "--no-hooks" in args, "Bad rollback")
        else:
            raise RuntimeError("Unknown Helm request")
        return
    if verb == "get":
        kind = {"namespaces": "Namespace", "deployments.apps": "Deployment", "pods": "Pod",
                "services": "Service", "persistentvolumeclaims": "PersistentVolumeClaim",
                "resourcequotas": "ResourceQuota", "events": "Event"}[args[1].split(",")[0]]
        container = dict(name="http", image="web:1", env=[dict(name="TOKEN", value=PRIVATE)])
        spec = dict(containers=[container], replicas=2, template=dict(spec=dict(containers=[container])),
                    hard=dict(pods="20"))
        resource = dict(kind=kind, metadata=dict(name=NS if kind == "Namespace" else "web",
                        annotations={"internal": PRIVATE}), message=PRIVATE,
                        status=dict(phase="Active", readyReplicas=2), spec=spec)
        resources = [resource]
        if kind != "Namespace":
            resource["metadata"]["namespace"] = NS
            resources.append(dict(resource, metadata=dict(name=PRIVATE, namespace="other")))
        print(json.dumps(dict(items=resources)))
    elif verb == "logs":
        check("--tail=300" in args and "--limit-bytes=262144" in args, "Unbounded logs")
        print("fixture log")
    elif verb == "create":
        check("--dry-run=client" in args and "-f" in args, "Unvalidated input")
        for document in sys.stdin.read().split("\n---\n"):
            print(json.dumps(json.loads(document)))
    elif verb == "apply":
        document = json.load(sys.stdin)
        check(document["kind"] == "List" and len(document["items"]) == 2, "Wrong bundle")
        check(all(item["metadata"]["namespace"] == NS for item in document["items"]), "Wrong target")
        check("--server-side" in args and "--force-conflicts" not in args, "Unsafe apply")
        if (root / "deny").exists():
            print(PRIVATE, file=sys.stderr)
            sys.exit(1)
        if "--dry-run=server" not in args:
            (root / "applied").touch()
        print("deployment.apps/web\nservice/web")
    elif verb == "scale":
        check(args[1:4] == ["deployment/web", "--replicas=3", "--current-replicas=2"], "Scale options")
    elif verb == "rollout":
        check(args[1:3] == ["restart", "deployment/web"], "Restart options")
    elif verb == "label":
        check(args[2] == NS and "pod-security.kubernetes.io/enforce=restricted" in args, "Bad label")
    else:
        raise RuntimeError("Unexpected kubectl request")


@contextmanager
def serve(binary, root, **settings):
    state = root / "state"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    address = f"127.0.0.1:{port}"
    env = dict(PATH=str(root / "bin"), HOME=str(root), TMPDIR=str(root),
               ZENTAURI_BIND=address, ZENTAURI_DATA=str(state), **settings)
    app = subprocess.Popen([binary], env=env, cwd=root, stdout=subprocess.DEVNULL)
    cookie = ""

    def api(route, payload, expected=200):
        nonlocal cookie
        headers = {"Content-Type": "application/json", "X-Zentauri": "1",
                   "Origin": "http://" + address, "Cookie": cookie}
        with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=30)) as client:
            client.request("POST", "/api/" + route, json.dumps(payload), headers)
            reply = client.getresponse()
            body = json.loads(reply.read())
            if reply.getheader("Set-Cookie"):
                cookie = reply.getheader("Set-Cookie").split(";")[0]
            check(PRIVATE not in json.dumps(body), "Exposed internal data")
            check(reply.status == expected,
                  f"{payload.get('op', route)} expected {expected}, got {reply.status}: {body.get('error')}")
            return body

    try:
        for _ in range(120):
            check(app.poll() is None, "Server exited at startup")
            if (state / "setup-token").is_file():
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=1):
                        break
                except OSError:
                    pass
            time.sleep(0.05)
        else:
            raise RuntimeError("Server startup timed out")
        api("auth", dict(method="setup", username="owner", password=secrets.token_hex(24),
                         code=(state / "setup-token").read_text().strip()))
        yield api
    finally:
        app.terminate()
        try:
            app.wait(timeout=8)
        except subprocess.TimeoutExpired:
            app.kill()
            app.wait()


def test(binary, root):
    tools = root / "bin"
    tools.mkdir()
    for executable in ("helm", "kubectl"):
        shim_path = tools / executable
        shim_path.write_text("#!" + sys.executable + "\n" + Path(__file__).read_text())
        shim_path.chmod(0o700)
    config, charts = root / "config", root / "charts"
    config.write_text(PRIVATE)
    charts.mkdir()
    package = "store-1.0.0.tgz"
    (charts / package).touch()
    (charts / "link.tgz").symlink_to(config)
    env = dict(ZENTAURI_KUBECONFIG=str(config), ZENTAURI_HELM_CHARTS=str(charts))
    with serve(binary, root, **env) as api:
        def kube(op, expected=200, **args):
            scope = {} if op == "contexts" else {"cluster": CLUSTER}
            if op not in ("contexts", "namespaces"):
                scope["namespace"] = NS
            return api("action", dict(op="kube." + op, args={**scope, **args}), expected)

        check(kube("contexts")["contexts"] == [CLUSTER], "Missing context")
        check(kube("namespaces")["namespaces"][0]["name"] == NS, "Missing namespace")
        kube("list", 400, cluster="bogus", group="pods")
        kube("list", 400, namespace="--all", group="pods")
        for group in ("workloads", "pods", "network", "storage", "quotas", "events"):
            check(kube("list", group=group)["rows"], "Missing " + group)
        check("fixture" in kube("logs", name="web", container="http")["text"], "Missing logs")
        workload = dict(kind="Deployment", name="web", replicas=3, current=2)
        kube("scale", 400, **workload)
        kube("scale", **workload, confirm="web")
        kube("restart", **workload, confirm="web")
        kube("security", name=NS, confirm=NS, level="restricted")
        kube("security", 400, name=NS, confirm=NS, level="privileged")
        deployment = dict(apiVersion="apps/v1", kind="Deployment", metadata=dict(name="web"))
        service = dict(apiVersion="v1", kind="Service", metadata=dict(name="web"))
        yaml = json.dumps(deployment) + "\n---\n" + json.dumps(service)
        kube("review", 400, name=NS, yaml=json.dumps(dict(service, kind="Secret")))
        kube("review", 400, name=NS, yaml=json.dumps(dict(service, metadata=dict(name="web", namespace="other"))))
        review = kube("review", name=NS, yaml=yaml)
        check(review["targets"] == ["Deployment/web", "Service/web"], "Incomplete review")
        request = dict(name=NS, confirm=NS, review=review["review"])
        kube("apply", 400, yaml=yaml + " ", **request)
        check(not (root / "applied").exists(), "Dry run changed data")
        (root / "deny").touch()
        kube("review", 400, name=NS, yaml=yaml)
        (root / "deny").unlink()
        kube("apply", yaml=yaml, **request)
        check((root / "applied").is_file(), "Missing manifest application")
        kube("apply", 400, yaml=yaml, **request)
        print("PASS  mock context, namespace, inventory, logs, workload, labels and review")
        listing = kube("list", group="helm")
        check(listing["charts"] == [package], "Untrusted chart listed")
        release = dict(name="store", confirm="store", values="sample: " + PRIVATE)
        for bad in ["link.tgz", "/tmp/bad.tgz", "../bad.tgz", "https://example.invalid/a.tgz"]:
            kube("install", 400, chart=bad, **release)
        kube("install", chart=package, **release)
        kube("upgrade", chart=package, **release)
        check(kube("history", name="store")["rows"][0]["rollback"], "Missing revision receipt")
        (root / "tampered").touch()
        kube("rollback", 400, revision=1, **release)
        (root / "tampered").unlink()
        kube("rollback", revision=1, **release)
        check(PRIVATE not in (root / "calls").read_text(), "Values exposed on command line")
        audit = api("action", dict(op="audit.list"))["events"]
        check(any(e["op"] == "kube.install" and e["success"] and e["target"] == "store"
                  and e["context"] == "kube:" + CLUSTER + "/" + NS for e in audit), "Missing audit record")
        viewer = dict(username="reader", password=secrets.token_hex(24))
        api("action", dict(op="user.save", args=dict(name="reader", admin=False, grants={},
                                                   password=viewer["password"])))
        api("auth", dict(method="logout"))
        api("auth", dict(method="login", **viewer))
        kube("contexts", 403)
        print("PASS  trusted Helm catalog, release history, tamper detection, rollback, access and audit")
    check(not list(root.glob("zentauri-kube-*")), "Private CLI directory left behind")
    for item in (root / "state").rglob("*"):
        if item.is_file():
            check(PRIVATE.encode() not in item.read_bytes(), "Sensitive state persisted")
    policy = root / "policy"
    policy.mkdir()
    (policy / "bin").symlink_to(tools)
    with serve(binary, policy, ZENTAURI_REQUIRE_LIMITS="1", **env) as api:
        check("policy" in kube("scale", 400, **workload, confirm="web")["error"], "Policy missing")
    print("PASS  deployment policy blocks Kubernetes writes")
    disabled = root / "disabled"
    disabled.mkdir()
    with serve(binary, disabled, KUBECONFIG=str(config)) as api:
        check(kube("contexts") == dict(configured=False, contexts=[]), "Default kubeconfig leaked")
        kube("list", 400, group="pods")
    print("PASS  Kubernetes remains disabled without explicit configuration")


if __name__ == "__main__":
    tool = Path(sys.argv[0]).name
    if tool in ("kubectl", "helm"):
        shim(tool)
    else:
        if len(sys.argv) != 2:
            sys.exit("Usage: python3 scripts/test_kube.py PATH_TO_ZENTAURI")
        with tempfile.TemporaryDirectory() as work:
            test(Path(sys.argv[1]).resolve(strict=True), Path(work).resolve())
