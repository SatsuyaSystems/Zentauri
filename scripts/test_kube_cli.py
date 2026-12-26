"""Loopback-only acceptance test with real kubectl and Helm binaries and a tiny fake API."""
import base64
import io
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from urllib.parse import parse_qs, urlsplit

from test_kube import CLUSTER, NS, PRIVATE, check, serve

API = f"/api/v1/namespaces/{NS}/"
APPS = f"/apis/apps/v1/namespaces/{NS}/"
NETWORK = f"/apis/networking.k8s.io/v1/namespaces/{NS}/"
KINDS = {"services": "Service", "configmaps": "ConfigMap", "secrets": "Secret",
         "namespaces": "Namespace", "pods": "Pod", "resourcequotas": "ResourceQuota",
         "events": "Event", "persistentvolumeclaims": "PersistentVolumeClaim"}
WORKLOADS = {"deployments": "Deployment", "statefulsets": "StatefulSet", "daemonsets": "DaemonSet"}
NETWORKING = {"ingresses": "Ingress", "networkpolicies": "NetworkPolicy"}
TEMPLATE = """apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ .Release.Name }}
  namespace: {{ .Release.Namespace }}
data:
  test: {{ .Values.message | quote }}
"""
YAML = """apiVersion: v1
kind: ConfigMap
metadata:
  name: one
data:
  mode: fixture
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: two
"""


def status(code):
    return dict(apiVersion="v1", kind="Status", status="Failure", code=code,
                message="Fixture error " + PRIVATE, reason="NotFound" if code == 404 else "Invalid")


def secret(payload):
    """Decode just the metadata and data from Helm's client-go Secret protobuf."""
    def fields(blob):
        stream = io.BytesIO(blob)

        def varint():
            result = 0
            for shift in range(0, 64, 7):
                byte = stream.read(1)[0]
                result |= (byte & 127) << shift
                if byte < 128:
                    return result
            raise ValueError("Invalid fixture number")

        result = {}
        while stream.tell() < len(blob):
            number, wire = divmod(varint(), 8)
            if wire == 0:
                varint()
            elif wire == 2:
                result.setdefault(number, []).append(stream.read(varint()))
            else:
                raise ValueError("Unsupported fixture field type")
        return result

    check(payload.startswith(b"k8s\x00"), "Unsupported Secret encoding")
    obj = fields(fields(payload[4:])[2][0])
    meta = fields(obj[1][0])
    labels = {item[1][0].decode(): item[2][0].decode() for item in map(fields, meta[11])}
    data = {item[1][0].decode(): base64.b64encode(item[2][0]).decode() for item in map(fields, obj[2])}
    return dict(metadata=dict(name=meta[1][0].decode(), namespace=NS, labels=labels),
                type=obj[3][0].decode(), data=data)


def discovery(path):
    if path == "/version":
        return dict(major="1", minor="34", gitVersion="v1.34.0")
    if path == "/api":
        return dict(kind="APIVersions", apiVersion="v1", versions=["v1"])
    if path == "/apis":
        groups = []
        for name in ("apps", "networking.k8s.io"):
            version = dict(groupVersion=name + "/v1", version="v1")
            groups.append(dict(name=name, versions=[version], preferredVersion=version))
        return dict(kind="APIGroupList", apiVersion="v1", groups=groups)
    if path == "/apis/networking.k8s.io/v1":
        return dict(kind="APIResourceList", apiVersion="v1", groupVersion="networking.k8s.io/v1",
                    resources=[dict(name=key, singularName=kind.lower(), kind=kind, namespaced=True,
                                    verbs=["list", "get"]) for key, kind in NETWORKING.items()])
    if path == "/apis/apps/v1":
        resources = [dict(name=key, singularName=kind.lower(), kind=kind, namespaced=True,
                          verbs=["list", "get", "create", "patch", "update"])
                     for key, kind in WORKLOADS.items()]
        resources.append(dict(name="deployments/scale", namespaced=True, kind="Scale",
                              group="autoscaling", version="v1", verbs=["get", "update"]))
        return dict(kind="APIResourceList", apiVersion="v1", groupVersion="apps/v1", resources=resources)
    if path == "/api/v1":
        return dict(kind="APIResourceList", groupVersion="v1", apiVersion="v1", resources=[
            dict(name=key, singularName=kind.lower(), kind=kind, namespaced=key != "namespaces",
                 verbs=["list", "get", "create", "patch", "update"]) for key, kind in KINDS.items()])
    if path == "/openapi/v2":
        return b""  # Empty discovery protobuf. The fixture emulates API calls, not schema validation.
    if path == "/openapi/v3":
        return dict(paths={"api/v1": {"serverRelativeURL": "/openapi/v3/api/v1"}})
    if path == "/openapi/v3/api/v1":
        paths = {}
        for resource, kind in KINDS.items():
            operation = {"x-kubernetes-group-version-kind": dict(group="", version="v1", kind=kind),
                         "parameters": [{"name": "fieldValidation", "in": "query"}]}
            paths["/api/v1/namespaces/{namespace}/" + resource] = dict(post=operation)
            paths["/api/v1/namespaces/{namespace}/" + resource + "/{name}"] = dict(patch=operation)
        return dict(openapi="3.0.0", paths=paths)
    return None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        if os.getenv("VERBOSE"):
            print(fmt % args, file=sys.stderr)

    def send(self, code, document):
        data = document if isinstance(document, bytes) else json.dumps(document).encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/plain" if isinstance(document, bytes) and data else "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def workloads(self, path):
        resource, _, name = path.removeprefix(APPS).partition("/")
        obj = self.server.workload
        if not name and resource in WORKLOADS and self.command == "GET":
            items = [obj] if resource == "deployments" else []
            return self.send(200, dict(kind=WORKLOADS[resource] + "List", apiVersion="apps/v1", items=items))
        if path == APPS + "deployments/web":
            if self.command == "PATCH":
                patch = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                obj["spec"]["template"]["metadata"] = patch["spec"]["template"]["metadata"]
            return self.send(200, obj)
        if path == APPS + "deployments/web/scale":
            if self.command != "GET":
                patch = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                obj["spec"]["replicas"] = patch["spec"]["replicas"]
            return self.send(200, dict(kind="Scale", apiVersion="autoscaling/v1", metadata=obj["metadata"],
                                       spec=dict(replicas=obj["spec"]["replicas"])))
        self.server.forbidden.append(path)
        return self.send(404, status(404))

    def handle_api(self):
        url = urlsplit(self.path)
        path, query = url.path, parse_qs(url.query)
        verb = self.command
        if verb == "GET":
            document = discovery(path)
            if document is not None:
                return self.send(200, document)
            if path == "/api/v1/namespaces":
                return self.send(200, dict(kind="NamespaceList", apiVersion="v1", items=[self.server.ns]))
            if path == API + "pods/app/log":
                check(query["container"] == ["app"] and query["tailLines"] == ["300"]
                      and query["limitBytes"] == ["262144"], "Unexpected logs query")
                return self.send(200, b"fixture line\n")
            if path.startswith(NETWORK) and path.removeprefix(NETWORK) in NETWORKING:
                kind = NETWORKING[path.removeprefix(NETWORK)]
                item = dict(kind=kind, apiVersion="networking.k8s.io/v1",
                            metadata=dict(name="web", namespace=NS, annotations={"test": PRIVATE}))
                return self.send(200, dict(kind=kind + "List", apiVersion=item["apiVersion"], items=[item]))
        if path == API.rstrip("/"):
            if verb == "PATCH":
                patch = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                self.server.ns["metadata"]["labels"] = patch["metadata"]["labels"]
            return self.send(200, self.server.ns)
        if path.startswith(APPS):
            return self.workloads(path)
        if not path.startswith(API):
            self.server.forbidden.append(path)
            return self.send(404, status(404))
        resource, _, name = path.removeprefix(API).partition("/")
        if resource not in KINDS:
            self.server.forbidden.append(path)
            return self.send(404, status(404))
        store = self.server.objects.setdefault(resource, {})
        if verb == "GET":
            if not name:
                match = [pair.split("=", 1) for pair in query.get("labelSelector", [""])[0].split(",") if pair]
                rows = [item for item in store.values() if all(
                    item["metadata"].get("labels", {}).get(k) == v for k, v in match)]
                return self.send(200, dict(kind=KINDS[resource] + "List", apiVersion="v1", items=rows))
            if name in store:
                return self.send(200, store[name])
            return self.send(404, status(404))
        payload = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        obj = secret(payload) if resource == "secrets" and payload.startswith(b"k8s") else json.loads(payload)
        if verb == "PATCH" and "application/apply-patch" in self.headers["Content-Type"]:
            check(obj["metadata"]["namespace"] == NS, "Unscoped apply")
            check(query.get("fieldManager") == ["zentauri"], "Unexpected field manager")
            check(query.get("fieldValidation") == ["Strict"] and query.get("force") != ["true"],
                  "Unsafe apply flags")
            if query.get("dryRun") == ["All"]:
                self.server.reviews.append(name)
                return self.send(200, obj)
        if verb == "PATCH" and name in store:
            obj = {**store[name], **obj}
            obj.setdefault("metadata", {})["name"] = name
        name = obj["metadata"]["name"]
        obj.update(kind=KINDS[resource], apiVersion="v1")
        obj["metadata"]["namespace"] = NS
        obj["metadata"]["resourceVersion"] = "1"
        store[name] = obj
        return self.send(201 if verb == "POST" else 200, obj)

    do_GET = do_POST = do_PATCH = do_PUT = handle_api


def run(binary, root, server, kubectl, helm):
    tools = root / "bin"
    tools.mkdir()
    (tools / "kubectl").symlink_to(kubectl)
    (tools / "helm").symlink_to(helm)
    config, charts = root / "config", root / "charts"
    config.write_text(json.dumps({
        "kind": "Config", "apiVersion": "v1",
        "clusters": [{"name": CLUSTER, "cluster": {"server": f"http://127.0.0.1:{server.server_port}"}}],
        "contexts": [{"name": CLUSTER, "context": {"cluster": CLUSTER, "user": "fixture"}}],
        "users": [{"name": "fixture", "user": {}}],
    }))
    env = dict(PATH=str(tools), HOME=str(root), KUBECONFIG=str(config), HELM_NO_PLUGINS="1")
    charts.mkdir()
    chart = root / "fixture"
    (chart / "templates").mkdir(parents=True)
    (chart / "Chart.yaml").write_text("apiVersion: v2\nname: fixture\nversion: 1.0.0\n")
    (chart / "templates" / "config.yaml").write_text(TEMPLATE)
    def cli(*args):
        return subprocess.check_output(args, cwd=root, env=env, timeout=15, text=True)
    print(cli("kubectl", "version", "--client").splitlines()[0])
    print(cli("helm", "version", "--short").strip())
    cli("helm", "package", str(chart), "-d", str(charts))
    package = "fixture-1.0.0.tgz"
    rendered = cli("helm", "template", "example", str(charts / package), "--namespace", NS,
                   "--set", "message=expected")
    check('test: "expected"' in rendered and "namespace: dev" in rendered, "Template mismatch")
    print("PASS  local chart package and template")
    server.ns = dict(kind="Namespace", apiVersion="v1", metadata=dict(name=NS), status=dict(phase="Active"))
    server.objects["pods"] = {"app": dict(kind="Pod", apiVersion="v1", metadata=dict(
        name="app", namespace=NS, annotations={"test": PRIVATE}), spec=dict(
        containers=[dict(name="app", image="fixture", env=[dict(name="key", value=PRIVATE)])]))}
    server.workload = dict(kind="Deployment", apiVersion="apps/v1", metadata=dict(
        name="web", namespace=NS, resourceVersion="1"), spec=dict(replicas=2, template=dict(
        metadata={}, spec=server.objects["pods"]["app"]["spec"])))
    for key in ("services", "persistentvolumeclaims", "resourcequotas", "events"):
        server.objects[key] = {"web": dict(kind=KINDS[key], apiVersion="v1", message=PRIVATE,
                                           metadata=dict(name="web", namespace=NS, annotations={"note": PRIVATE}))}
    with serve(binary, root, ZENTAURI_KUBECONFIG=str(config), ZENTAURI_HELM_CHARTS=str(charts)) as api:
        def kube(op, expected=200, **args):
            scope = {} if op == "contexts" else {"cluster": CLUSTER}
            if op not in ("contexts", "namespaces"):
                scope["namespace"] = NS
            return api("action", dict(op="kube." + op, args={**scope, **args}), expected)

        check(kube("contexts")["contexts"] == [CLUSTER], "Context mismatch")
        check(kube("namespaces")["namespaces"][0]["name"] == NS, "Namespace mismatch")
        check(kube("list", group="pods")["rows"][0]["name"] == "app", "Pod inventory")
        check("fixture" in kube("logs", name="app", container="app")["text"], "Container log mismatch")
        check(kube("list", group="workloads")["rows"][0]["name"] == "web", "Workload inventory")
        for group, count in (("network", 3), ("quotas", 1), ("storage", 1), ("events", 1)):
            check(len(kube("list", group=group)["rows"]) == count, "Missing " + group + " inventory")
        print("PASS  real discovery, namespace, filtered Kubernetes inventory and bounded logs")
        kube("security", name=NS, confirm=NS, level="restricted")
        check(kube("namespaces")["namespaces"][0]["security"] == "restricted", "Security label mismatch")
        target = dict(kind="Deployment", name="web", confirm="web")
        kube("restart", **target)
        check("kubectl.kubernetes.io/restartedAt" in server.workload["spec"]["template"]["metadata"]["annotations"],
              "Restart did not patch workload")
        kube("scale", **target, current=2, replicas=3)
        check(server.workload["spec"]["replicas"] == 3, "Scale mismatch")
        print("PASS  real namespace policy labels, rollout restart and scale")
        kube("review", 400, name=NS, yaml=YAML.replace("name: two", "name: two\n  namespace: other"))
        kube("review", 400, name=NS, yaml=YAML.replace("kind: ConfigMap", "kind: Secret"))
        for kind, ns in (("Namespace", NS), ("ConfigMap", "other"), ("Secret", NS)):
            item = dict(kind=kind, apiVersion="v1", metadata=dict(name="denied", namespace=ns))
            mixed = dict(kind="List", apiVersion="v1", items=[
                dict(kind="ConfigMap", apiVersion="v1", metadata=dict(name="good", namespace=NS)), item])
            kube("review", 400, name=NS, yaml=json.dumps(mixed))
        check(not server.reviews, "Unexpected dry run for rejected YAML")
        review = kube("review", name=NS, yaml=YAML)
        check(review["targets"] == ["ConfigMap/one", "ConfigMap/two"], "Missing targets")
        check(server.reviews == ["one", "two"] and not server.objects.get("configmaps"), "Dry run failed")
        kube("apply", name=NS, confirm=NS, yaml=YAML, review=review["review"])
        check(server.reviews == ["one", "two"] * 2 and len(server.objects["configmaps"]) == 2, "Apply failed")
        print("PASS  real client and server dry-run options, namespace restrictions and reviewed apply")
        check(kube("list", group="helm")["rows"] == [], "Expected empty Helm list")
        params = dict(name="example", confirm="example", chart=package)
        kube("install", **params, values="message: " + PRIVATE)
        check(kube("list", group="helm")["rows"][0]["name"] == "example", "Helm list mismatch")
        check(server.objects["configmaps"]["example"]["data"]["test"] == PRIVATE, "Helm install mismatch")
        kube("upgrade", **params, values="message: changed")
        check(server.objects["configmaps"]["example"]["data"]["test"] == "changed", "Helm upgrade mismatch")
        history = kube("history", name="example")["rows"]
        check(len(history) == 2 and history[0]["rollback"], "Missing Helm receipt")
        kube("rollback", revision=1, **params)
        check(server.objects["configmaps"]["example"]["data"]["test"] == PRIVATE, "Helm rollback mismatch")
        print("PASS  real Helm install, upgrade, history and rollback with simulated release storage")
    check(not server.forbidden, "Out-of-scope requests")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("Usage: python3 scripts/test_kube_cli.py PATH_TO_ZENTAURI PATH_TO_KUBECTL PATH_TO_HELM")
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server, tempfile.TemporaryDirectory() as work:
        server.objects, server.reviews, server.forbidden = {}, [], []
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            run(Path(sys.argv[1]).resolve(strict=True), Path(work).resolve(), server,
                Path(sys.argv[2]).resolve(strict=True), Path(sys.argv[3]).resolve(strict=True))
        finally:
            server.shutdown()
            thread.join()
