"""Build the local release and reuse a verified unchanged agent. Never pushes."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[1]
AGENT = ROOT / "agent"
CACHE = ROOT / "target" / "agent-image.json"


def docker(*args):
    return subprocess.check_output(["docker", *args], cwd=ROOT, text=True).strip()


def fingerprint(platform):
    digest = hashlib.sha256(platform.encode())
    files = [AGENT / n for n in ("Dockerfile", ".dockerignore", "Cargo.toml", "Cargo.lock")]
    files.extend(sorted(p for p in (AGENT / "src").rglob("*") if p.is_file()))
    for path in files:
        digest.update(path.relative_to(AGENT).as_posix().encode() + b"\0")
        digest.update(hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def build(path, tag):
    command = ["docker", "buildx", "build", "--load", "--provenance=false", "-t", tag]
    if path == ROOT:
        command.extend(["--label", "org.opencontainers.image.version=" + tag.split(":")[-1]])
    if os.getenv("ZENTAURI_BUILD_CPU_PERCENT"):
        percent = int(os.environ["ZENTAURI_BUILD_CPU_PERCENT"])
        if not 1 <= percent <= 100:
            raise ValueError("Choose a CPU percentage from 1 to 100.")
        quota = 1000 * (os.cpu_count() or 1) * percent
        command.extend(["--resource", f"cpu-quota={quota}"])
    if memory := os.getenv("ZENTAURI_BUILD_MEMORY"):
        command.extend(["--resource", "memory=" + memory])
    subprocess.run([*command, path], cwd=ROOT, check=True, env={**os.environ, "BUILDX_GIT_INFO": "false"})


def sync_agent(version):
    tag = "zentauri-agent:" + version
    platform = os.getenv("DOCKER_DEFAULT_PLATFORM") or docker("version", "--format", "{{.Server.Os}}/{{.Server.Arch}}")
    key = fingerprint(platform)
    try:
        cached = json.loads(CACHE.read_text())
        previous = cached["id"]
        if (cached["key"] == key and re.fullmatch("sha256:[0-9a-f]{64}", previous)
                and docker("image", "inspect", "-f", "{{.Id}}", previous) == previous):
            docker("image", "tag", previous, tag)
            print("Reused unchanged agent as", tag)
            return
    except (OSError, ValueError, TypeError, KeyError, subprocess.CalledProcessError):
        pass
    build(AGENT, tag)
    if key != fingerprint(platform):
        raise RuntimeError("Agent sources changed during the build. Run again.")
    image = docker("image", "inspect", "-f", "{{.Id}}", tag)
    CACHE.parent.mkdir(exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=CACHE.parent, delete=False) as stamp:
        json.dump({"key": key, "id": image}, stamp)
    os.replace(stamp.name, CACHE)
    print("Agent ready:", tag)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--agent-only", action="store_true")
    args = parser.parse_args()
    version = tomllib.loads((ROOT / "Cargo.toml").read_text())["package"]["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        parser.error("Use a numeric controller release.")
    if not args.agent_only:
        controller = "zentauri:" + version
        if controller not in docker("compose", "config", "--images").splitlines():
            parser.error("The Compose controller image must match Cargo.toml.")
        build(ROOT, controller)
    sync_agent(version)
