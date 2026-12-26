"""Isolated API regression tests using generated identities and a Docker CLI fixture."""
import base64
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile


def fixture(root):
    args = sys.argv[1:]
    if args == ["context", "ls", "--quiet"]:
        print("default")
        return
    if args[:2] != ["--context", "default"]:
        raise SystemExit(1)
    args = args[2:]
    if args[:2] == ["container", "ls"]:
        for name, letter, project in [("web", "a", "site"), ("cache", "b", "site"),
                                      ("private", "c", "extra"), ("protected", "d", "")]:
            print(json.dumps(dict(ID=letter * 64, Names=name, Stack=project, Service=name,
                                  Protected=str(letter == "d").lower(), Image="example:local",
                                  State="exited", Status="Exited")))
    elif args[:2] == ["network", "ls"]:
        print("bridge-test")
    elif args[:2] == ["network", "inspect"]:
        print(json.dumps(dict(id="e"*64, name="bridge-test", driver="bridge", scope="local")))
    elif args[:2] == ["volume", "ls"]:
        print("files")
    elif args[:2] == ["volume", "inspect"]:
        print(json.dumps(dict(name="files", driver="local", mountpoint="/hidden",
                              created="2024-01-24T06:50:23Z")))
    elif args[:2] == ["info", "--format"]:
        print("{}")
    elif args[:2] == ["image", "pull"]:
        directory = Path(os.environ["DOCKER_CONFIG"])
        assert directory.parent == root and directory.stat().st_mode & 0o077 == 0
        config = json.loads((directory / "config.json").read_text())
        login = base64.b64decode(config["auths"]["ghcr.io"]["auth"]).decode()
        assert login == "bot:" + (root / "expected").read_text()
        (root / "used").write_text(str(directory))
    elif args[0] not in ("container", "stats", "events", "image"):
        raise SystemExit(1)


def run(binary, root):
    from test_recovery import check, serve
    cli = root / "docker"
    cli.write_text("#!" + sys.executable + "\n" + Path(__file__).read_text())
    cli.chmod(0o700)
    key = root / "key"
    key.write_bytes(secrets.token_bytes(32))
    key.chmod(0o600)
    env = dict(PATH=str(root), HOME=str(root), TMPDIR=str(root), DOCKER_CONFIG=str(root/"config"),
               DOCKER_HOST="unix:///absent", ZENTAURI_KEY_FILE=str(key), ZENTAURI_SECURE_COOKIE="1")
    state = root/"data"
    passwords = [secrets.token_hex(18) for _ in range(5)]
    (root/"expected").write_text(passwords[3])
    with serve(binary, state, env) as api:
        admin = api.login("Owner", passwords[0], (state/"setup-token").read_text().strip())

        def action(sid, op, args=None, status=200):
            body = dict(context="default", op=op, args=args or {})
            return api.request("/api/action", body, sid, status)[0]

        alice = dict(name="Alice", password=passwords[1], admin=False, grants={})
        action(admin, "user.save", alice)
        action(admin, "team.save", dict(name="Ops", members=["Alice"], grants={}))
        sid = api.login("Alice", passwords[1])
        action(sid, "snapshot", status=403)
        target = dict(kind="stack", name="site", ids=["a"*64, "b"*64])
        share = dict(name="site", version="", target=target, teams={"Ops": "operate"}, users={})
        action(sid, "resource.save", share, 403)
        action(admin, "resource.save", dict(share, target=dict(target, ids=["a"*64])), 400)
        initial = action(admin, "resource.save", share)
        action(admin, "resource.save", share, 400)
        for obj in [dict(name="files", kind="volume", created=1706079023),
                    dict(name="bridge-test", kind="network", ids=["e"*64])]:
            action(admin, "resource.save", dict(share, name=obj["name"], target=obj,
                                               users={"Alice": "owner"}, teams={}))
        snapshot = action(sid, "snapshot")
        check([c["name"] for c in snapshot["containers"]] == ["web", "cache"], "Inventory leak")
        check(snapshot["volumes"][0]["mountpoint"] is None and
              snapshot["networks"][0]["name"] == "bridge-test", "Resource scope")
        check(not snapshot["events"] and not snapshot["deployments"], "History leak")
        action(sid, "container.logs", {"id":"c"*64}, 403)
        action(sid, "container.remove", {"id":"a"*64}, 403)
        action(sid, "stack.start", {"name":"site", "ids":["a"*64, "c"*64]}, 403)
        action(admin, "resource.remove", dict(share, version=initial["shares"][0]["version"]))
        check(not action(sid, "snapshot")["containers"], "Revocation missed live session")
        action(admin, "user.save", dict(alice, password="", grants={"default":"admin"}))
        action(admin, "resource.limit", dict(name="Alice", limited=True))
        action(sid, "registry.profiles", status=403)
        action(admin, "resource.limit", dict(name="Alice", limited=False))
        print("PASS  exact resource IDs, team membership, stale edits, scoped snapshots, live revocation")
        create = dict(name="bot", provider="ghcr", username="bot", host="ghcr.io", password=passwords[3])
        profiles = action(sid, "registry.profileSave", create)["profiles"]
        check(passwords[3] not in str(profiles), "Credential returned in response")
        check(not action(admin, "registry.profiles")["profiles"], "Private profile became shared")
        pull = dict(name="ghcr.io/example/image:1", registryAccount=profiles[0]["id"])
        action(admin, "image.pull", pull, 400)
        action(sid, "image.pull", dict(pull, name="docker.io/example/image:1"), 400)
        action(sid, "image.pull", pull)
        check(not Path((root/"used").read_text()).exists(), "Docker credentials not cleaned up")
        action(sid, "registry.profileSave", dict(create, shared=True), 400)
        action(admin, "registry.profileSave", dict(create, shared=True))
        check(len(action(sid, "registry.profiles")["profiles"]) == 2, "Two accounts on one host")
        print("PASS  encrypted private and shared profiles, host matching, isolated Docker config cleanup")
        settings = dict(minutes=10, exec=False, attach=True, editing=False)
        action(sid, "account.settings", settings, 403)
        action(admin, "account.settings", dict(settings, minutes=1), 400)
        action(admin, "account.settings", settings)
        check(not api.session(admin)["exec"] and api.session(admin)["attach"], "Independent console policy")
        action(sid, "token.issue", dict(name="short", days=1))
        action(sid, "account.password", dict(current="wrong", password=passwords[2]), 400)
        action(sid, "account.password", dict(current=passwords[1], password=passwords[2]))
        check(api.session(sid)["user"] is None, "Current session survived password reset")
        sid = api.login("Alice", passwords[2])
        check(action(sid, "token.list") == [], "API key survived password reset")
        config = dict(origin="https://"+api.address, issuer="https://issuer.invalid", client="web",
                      version="", secret=passwords[4], members=[dict(username="Alex", team="Ops", subject="x")])
        action(admin, "account.oauth", dict(config, issuer="http://issuer.invalid"), 400)
        action(admin, "account.oauth", dict(config, members=[dict(config["members"][0], username="Owner")]), 400)
        oauth = action(admin, "account.oauth", config)["oauth"]
        check(passwords[4] not in str(oauth) and "oauth" not in action(sid,"account.status"),
              "OAuth secret or identity map leaked")
        check(api.request("/api/oauth/status")[0]["enabled"], "OAuth disabled")
        api.request("/api/oauth/callback?state=bad&code=bad", expected=403)
        action(admin, "account.oauth", dict(disable=True, version=oauth["version"]))
        check(not api.request("/api/oauth/status")[0]["enabled"], "OAuth configuration not removed")
        for path in state.glob("*.json"):
            check(not any(p in path.read_text() for p in passwords), "Cleartext secret in "+path.name)
        print("PASS  self-service password, token revocation, session bounds, OIDC configuration and state")
    with serve(binary, state, dict(env,ZENTAURI_REQUIRE_LIMITS="1", ZENTAURI_GIT_ONLY="1"), True) as api:
        admin=api.login("Owner",passwords[0])
        check(action(admin, "account.status")["minutes"] == 10, "Session duration not persisted")
        action(admin, "account.settings", settings, 423)
        action(admin, "local.cleanupStatus")
        action(admin, "local.build", status=403)
        check(not api.session(admin)["attach"], "Maintenance allowed interactive use")
        print("PASS  persistence and read-only diagnostics under restrictive admission policy")


if __name__ == "__main__":
    if Path(__file__).name == "docker":
        fixture(Path(__file__).parent)
    else:
        with tempfile.TemporaryDirectory(prefix="zt-access-") as work:
            run(Path(sys.argv[1]).resolve(strict=True), Path(work).resolve())
