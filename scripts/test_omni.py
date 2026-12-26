"""Loopback acceptance test with a private catalog and fake omnictl. No Omni account."""
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile

ENDPOINT = "https://omni.example.invalid"
TOKEN = "sensitive-cluster-data-keep-private"


def check(ok, text):
    if not ok:
        raise RuntimeError(text)


def shim():
    root = Path(__file__).parent.parent
    args = sys.argv[1:]
    check(os.environ["OMNI_ENDPOINT"] == ENDPOINT and os.environ["OMNI_SERVICE_ACCOUNT_KEY"] == TOKEN,
          "Incorrect service environment")
    check(not any(k.startswith("ZENTAURI_") for k in os.environ), "Inherited server environment")
    check(Path.home() == Path.cwd() and Path.home().name.startswith("zentauri-omni-"), "Private HOME missing")
    if args == ["get", "clusters", "-o", "json"]:
        names = ["production"]
        if (root / "existing").exists():
            names.append("edge")
        for name in names:
            print(json.dumps(dict(metadata=dict(type="Clusters.omni.sidero.dev", namespace="default",
                                               id=name), spec=dict(password=TOKEN))))
        return
    check(args[:2] == ["cluster", "template"], "Unexpected commands")
    docs = [json.loads(s) for s in Path("cluster.yaml").read_text().split("\n---\n")]
    check([d["kind"] for d in docs] == ["Cluster", "ControlPlane", "Workers"], "Unexpected resources")
    check(docs[1]["machineClass"] == dict(name="control", size=3), "Control plane mismatch")
    check(docs[2]["machineClass"] == dict(name="compute", size=4), "Worker mismatch")
    target = docs[0]["name"]
    if args[2:] == ["validate", "--file", "cluster.yaml"]:
        if (root / "invalid").exists():
            print(TOKEN, file=sys.stderr)
            sys.exit(1)
        Path("validated").touch()
        return
    check(Path("validated").exists(), "Validation skipped")
    check(target == "edge", "Attempted another cluster")
    if args[2:] == ["sync", "--file", "cluster.yaml", "--dry-run"]:
        Path("checked").touch()
        print("* creating Clusters.omni.sidero.dev(default/edge)")
        print("* creating MachineSets.omni.sidero.dev(default/edge-control-planes)")
        print("* creating MachineSets.omni.sidero.dev(default/edge-workers)")
        if (root / "unsafe").exists():
            print("* deleting Clusters.omni.sidero.dev(production)")
        return
    check(args[2:] == ["sync", "--file", "cluster.yaml"], "Unexpected flags")
    check(Path("checked").exists(), "Dry run skipped")
    with (root / "submitted").open("a") as out:
        print(target, file=out)
    (root / "existing").touch()


def test(binary, root):
    from test_kube import serve

    tools = root / "bin"
    tools.mkdir()
    cli = tools / "omnictl"
    cli.write_text("#!" + sys.executable + "\n" + Path(__file__).read_text())
    cli.chmod(0o700)
    key = root / "key"
    key.write_text(TOKEN + "\n")
    catalog = root / "catalog"
    catalog.mkdir()
    values = dict(name="edge", talos="v1.14.8", kubernetes="v1.37.4",
                  controlPlane=dict(name="control", size=3), workers=dict(name="compute", size=4))
    template = catalog / "edge.json"
    template.write_text(json.dumps(values))
    (catalog / "production.json").write_text(json.dumps(dict(values, name="production")))
    (catalog / "link.json").symlink_to(template)
    env = dict(ZENTAURI_OMNI_TEMPLATES=str(catalog), ZENTAURI_OMNI_ENDPOINT=ENDPOINT,
               ZENTAURI_OMNI_CLI=str(cli), ZENTAURI_OMNI_KEY_FILE=str(key))
    with serve(binary, root, **env, ZENTAURI_OMNI_CREATE_ONLY="1") as api:
        def omni(verb, expected=200, **args):
            return api("action", dict(op="omni." + verb, args=args), expected)

        inventory = omni("list")
        check(inventory["writable"] and inventory["templates"] == ["edge", "production"]
              and inventory["clusters"] == ["production"], "Wrong template inventory")
        for name in ("--file", "link", "edge.json", "../edge", "production"):
            omni("review", 400, name=name)
        omni("review", 400, name="edge", yaml="arbitrary")
        omni("review", 400, name="edge", flags=["--force"])
        for patch in (dict(name="production"), dict(patches=[]), dict(workers=dict(name="worker", size=0))):
            template.write_text(json.dumps({**values, **patch}))
            omni("review", 400, name="edge")
        template.write_text(json.dumps(values))
        for marker in ("unsafe", "invalid"):
            (root / marker).touch()
            omni("review", 400, name="edge")
            (root / marker).unlink()
        print("PASS  trusted template catalog, restricted arguments, redaction and creation-only plans")
        request = dict(name="edge", confirm="edge")
        review = omni("review", name="edge")
        check(review["digest"] == hashlib.sha256(template.read_bytes()).hexdigest(), "Stale digest")
        omni("create", 400, review=review["review"], name="edge", confirm="mismatch")
        template.write_text(json.dumps(values) + " ")
        omni("create", 400, review=review["review"], **request)
        template.write_text(json.dumps(values))
        for marker in ("existing", "unsafe"):
            fresh = omni("review", name="edge")
            (root / marker).touch()
            omni("create", 400, review=fresh["review"], **request)
            (root / marker).unlink()
            omni("create", 400, review=fresh["review"], **request)
        check(not (root / "submitted").exists(), "Unexpected creation")
        fresh = omni("review", name="edge")
        omni("create", review=fresh["review"], **request)
        check("edge" in omni("list")["clusters"], "Cluster missing")
        (root / "existing").unlink()
        omni("create", 400, review=fresh["review"], **request)
        check((root / "submitted").read_text() == "edge\n", "Repeated submission")
        audit = api("action", dict(op="audit.list"))["events"]
        check(any(e["op"] == "omni.create" and e["success"] and e["target"] == "edge" for e in audit),
              "Missing provisioning audit")
        viewer = dict(username="reader", password=secrets.token_hex(24))
        api("action", dict(op="user.save", args=dict(name="reader", admin=False, grants={},
                                                   password=viewer["password"])))
        api("auth", dict(method="logout"))
        api("auth", dict(method="login", **viewer))
        omni("list", 403)
        omni("review", 403, name="edge")
        omni("create", 403, review=fresh["review"], **request)
        print("PASS  confirmation, changed templates, conflicting cluster, replay, admin access and audit")
    check(not list(root.glob("zentauri-omni-*")), "Private directory left behind")
    for mode, flags in (("readonly", {}), ("policy", dict(ZENTAURI_REQUIRE_LIMITS="1", ZENTAURI_OMNI_CREATE_ONLY="1"))):
        path = root / mode
        path.mkdir()
        with serve(binary, path, **env, **flags) as api:
            check(not omni("list")["writable"], "Unexpected writes enabled")
            check(omni("review", name="edge")["review"] is None, "Unexpected write token")
            omni("create", 400, review="fake", **request)
    print("PASS  provisioning disabled by default and by deployment policy")


if __name__ == "__main__":
    if Path(sys.argv[0]).name == "omnictl":
        shim()
    else:
        if len(sys.argv) != 2:
            sys.exit("Usage: python3 -B scripts/test_omni.py PATH_TO_ZENTAURI")
        with tempfile.TemporaryDirectory() as work:
            test(Path(sys.argv[1]).resolve(strict=True), Path(work).resolve())
