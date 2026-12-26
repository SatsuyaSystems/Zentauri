"""Opt-in compatibility probe through the local Docker socket. No Podman server required."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def verify(home):
    script = Path(__file__).with_name("podman_context.py").resolve()
    env = dict(PATH=os.defpath, HOME=str(home), DOCKER_HOST="tcp://invalid.invalid:1", DOCKER_CONTEXT="not-used")
    config = home / "service"
    docker = ["docker", "--config", str(config)]

    def probe(endpoint, *, name="podman-fixture", path=config, expect=True):
        result = subprocess.run([sys.executable, "-B", str(script), "--config", str(path),
                                 "--socket", str(endpoint), "--name", name],
                                env=env, cwd=home, capture_output=True, timeout=45)
        if (result.returncode == 0) != expect:
            raise RuntimeError("Unexpected local endpoint probe result. " + result.stderr.decode()[-150:])

    sock = Path("/var/run/docker.sock")
    probe("tcp://127.0.0.1:2375", expect=False)
    probe(sock, name="default", expect=False)
    probe(sock, path=home / ".docker", expect=False)
    probe(sock)
    probe(sock)
    other = home / "other.sock"
    other.symlink_to(sock)
    probe(other, expect=False)
    clean = dict(PATH=os.defpath, HOME=str(home))
    active = subprocess.check_output(docker + ["context", "show"], cwd=home, env=clean, text=True).strip()
    if active != "default" or (home / ".docker/contexts").exists():
        raise RuntimeError("Active or user context changed unexpectedly")
    print("PASS  isolated context creation, repeat verification, local-only checks and collision refusal")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        verify(Path(temp))
