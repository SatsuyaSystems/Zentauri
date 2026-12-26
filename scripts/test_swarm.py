"""Loopback API test. Only a temporary fake Docker executable is on PATH."""
import json
from pathlib import Path
import secrets
import sys
import tempfile

ID = "abc123456789xyz"


def fixture(root):
    args = sys.argv[1:]
    case = (root / "scenario").read_text()
    if args == ["context", "ls", "--quiet"]:
        print("fixture")
        return
    if args[:2] != ["--context", "fixture"]:
        raise SystemExit(1)
    args = args[2:]
    if args[:2] == ["info", "--format"]:
        print(json.dumps(dict(state="active", manager=case != "worker")))
    elif args[:2] == ["node", "ls"]:
        print('{"name":"manager"}')
        if case == "cluster":
            print('{"name":"other"}')
    elif args[:2] == ["service", "ls"]:
        print(json.dumps(dict(id=ID[:12], mode="replicated", name="web")))
    elif args[:3] == ["service", "inspect", "--format"] and args[-1] == "web":
        print(json.dumps(dict(name="web", id="replaced" if case == "stale" else ID,
                              stack="project" if case == "stack" else "", protected="",
                              taskProtected="true" if case == "protected" else "")))
    elif args == ["service", "logs", "--timestamps", "--tail", "100", ID]:
        print("Test log")
        print("Test error", file=sys.stderr)
    elif args[:2] in [["service", "rm"], ["service", "create"], ["service", "update"]]:
        with (root / "changes").open("a") as out:
            print(json.dumps(args), file=out)
    else:
        raise SystemExit(1)


def run(binary, root):
    from test_recovery import check, serve
    tools = root / "bin"
    tools.mkdir()
    cli = tools / "docker"
    cli.write_text("#!" + sys.executable + "\n" + Path(__file__).read_text())
    cli.chmod(0o700)
    scenario = root / "scenario"
    scenario.write_text("active")
    state = root / "data"
    env = dict(PATH=str(tools), HOME=str(root), DOCKER_HOST="unix:///absent")
    with serve(binary, state, env) as api:
        sid = api.login("tester", secrets.token_hex(18), (state / "setup-token").read_text().strip())

        def action(op, args, expected=200):
            body = dict(context="fixture", op="swarm." + op, args=args)
            return api.request("/api/action", body, sid, expected)[0]

        new = dict(name="api", confirm="api", image="example:1", replicas=1)
        old = dict(name="web", id=ID[:12], confirm="web")
        change = dict(old, image="example:2")
        log = action("logs", dict(old, tail=100))["text"]
        check("Test log" in log and "Test error" in log, "Missing service output")
        action("logs", dict(old, tail=-1), 400)
        for case in ["worker", "cluster", "stale", "stack", "protected"]:
            scenario.write_text(case)
            action("remove", old, 400)
            action("image", change, 400)
            if case in ["worker", "cluster"]:
                action("create", new, 400)
        scenario.write_text("active")
        action("remove", dict(old, confirm="wrong"), 400)
        action("create", dict(new, name="web", confirm="web"), 400)
        action("create", new)
        action("image", change)
        action("remove", old)
        commands = [json.loads(line) for line in (root / "changes").read_text().splitlines()]
        check(commands == [
            ["service", "create", "--detach", "--name", "api", "--replicas", "1", "example:1"],
            ["service", "update", "--detach", "--image", "example:2", ID],
            ["service", "rm", ID],
        ], "Unintended fixture command")
        print("PASS  single-node checks, create, logs, image update and guarded removal with a CLI fixture")


if __name__ == "__main__":
    if Path(__file__).name == "docker":
        fixture(Path(__file__).parent.parent)
    elif len(sys.argv) == 2:
        with tempfile.TemporaryDirectory(prefix="zentauri-swarm-") as work:
            run(Path(sys.argv[1]).resolve(strict=True), Path(work).resolve())
    else:
        sys.exit("Usage: python3 -B scripts/test_swarm.py LOCAL_ZENTAURI_BINARY")
