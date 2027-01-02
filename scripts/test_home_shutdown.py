"""Opt-in controller shutdown ordering check, no socket or host network."""
import subprocess
import tempfile
import time
from pathlib import Path


def docker(*args):
    return subprocess.check_output(
        ["docker", "--context", "default", *args], text=True, timeout=30,
        stderr=subprocess.STDOUT,
    ).strip()


with tempfile.TemporaryDirectory(prefix="zt-shutdown-") as work:
    stub = Path(work) / "lifecycle.py"
    stub.write_text("""
import json, sys, time
action = json.load(sys.stdin)["op"]
if action == "startup":
    print("test-startup-begin", file=sys.stderr, flush=True)
    time.sleep(2)
print("test-" + action + "-end", file=sys.stderr, flush=True)
print("{}")
""", encoding="utf-8")
    controller = docker(
        "run", "--pull=never", "--init", "--network=none", "--read-only",
        "--cap-drop=ALL", "--security-opt=no-new-privileges:true",
        "--tmpfs=/data:size=32m", "--tmpfs=/tmp:size=32m",
        "--cpus=1", "--memory=256m", "-e", "ZENTAURI_MANAGE_HOME=1",
        "-e", "ZENTAURI_MONITOR_CONTEXTS=", "-v", str(stub) + ":/app/lifecycle.py:ro",
        "-d", "zentauri:6.0.0",
    )
    try:
        for _ in range(50):
            if "test-startup-begin" in docker("logs", controller):
                break
            time.sleep(0.1)
        else:
            raise AssertionError("Startup did not run")
        docker("stop", "--timeout=15", controller)
        log = docker("logs", controller)
        assert log.index("Shutting down") < log.index("test-startup-end") < log.index("test-shutdown-end")
        assert log.count("test-shutdown-end") == 1
        assert docker("inspect", "-f", "{{.State.ExitCode}}", controller) == "0"
        print("PASS controller drained startup and completed shutdown exactly once")
    finally:
        docker("rm", "-f", controller)
