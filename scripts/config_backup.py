"""Private online snapshot helper. Zentauri invokes this script using Python isolated mode.

Only allowlisted configuration records and referenced local inputs may enter the
archive. Exclude repository contents, Docker volumes and external credentials.
"""
import gzip
import json
import os
from pathlib import Path
import re
import stat
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backup

SETTINGS = {"access.json", "governance.json", "workloads.json", "enrollment.json",
            "storage.json", "game-schedules.json", "game-maintenance.json", "game-commands.json", "game-alerts.json", "state-format.json", "secrets.json", "passkeys.json", "workflows.json", "player-links.json", "automation-studio.json", "player-policies.json", "drive-guards.json", "resilience.json", "portal.json", "home-prefs.json", "push.json", "signins.json", "control.sqlite3", "runtime6.json", "infra6.json", "release-policy.json", "data6-policy.json", "retention6.json", "extensions6.json", "maintenance-profile.json", "automation.json",
            "updates.json", "image-cleanup.json",
            "vault.check", "registry-profiles.json", "deployments/catalog/snapshot"}
MAX_INPUT = 32 * 1024**2
MAX_ENTRIES = 10_000


def local_inputs(data):
    project = json.loads(data)
    for entry in [*project["history"], project.get("pending")]:
        if not entry:
            continue
        folder = entry["folder"]
        settings = entry["settings"]
        if not re.fullmatch("[a-f0-9]{32}", folder):
            raise ValueError("Invalid deployment folder")
        # A Git checkout is disposable. Only this reserved folder contains
        # administrator-authored input that cannot be fetched from the origin.
        if settings["source"] == "git":
            names = settings.get("localFiles", [])
            if (len(names) > 7 or
                names != [f".zentauri-inputs/local-{n + 1}.yaml" for n in range(len(names))]):
                raise ValueError("Invalid local Git overrides")
            for name in [*names, *([".zentauri-inputs/variables.env"] if settings.get("hasEnv") else [])]:
                yield Path("deployments", folder, name)
            continue
        overrides = settings.get("files", [])
        if (settings["source"] != "editor" or settings["file"] != "compose.yaml"
                or len(overrides) > 7
                or overrides != [f"override-{n + 1}.yaml" for n in range(len(overrides))]):
            raise ValueError("Invalid editor record")
        for name in ["compose.yaml", *overrides, *([".env"] if settings.get("hasEnv") else [])]:
            yield Path("deployments", folder, name)


def visit(root, staging=None):
    """Compare inode and ctime across passes to detect concurrent substitutions."""
    required = {Path("access.json")}
    folders = {Path("deployments"), Path("deployments/templates"), Path("deployments/git-credentials"),
               Path("deployments/catalog")}
    result = {}
    total = 0
    for here, dirs, names, fd in backup.state_entries(root):
        if here == Path(".") and any(n in names for n in ("control.sqlite3-journal","control.sqlite3-wal")):
            raise ValueError("Host settings are changing. Retry the snapshot.")
        for name in names:
            relative = here / name
            record = here == Path("deployments") and re.fullmatch(r"[a-f0-9]{64}\.json", name)
            template = here == Path("deployments/templates") and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,62}\.json", name)
            credential = here == Path("deployments/git-credentials") and re.fullmatch(r"[a-f0-9]{32}\.sealed", name)
            if not (record or template or credential or relative in required or relative.as_posix() in SETTINGS):
                continue
            with backup.regular_file(name, dir_fd=fd) as source:
                info = os.fstat(source.fileno())
                total += info.st_size
                if total > MAX_INPUT or len(result) >= MAX_ENTRIES:
                    raise ValueError("Online backup size limit exceeded")
                result[relative] = (info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns)
                if record or credential or staging:
                    data = source.read(info.st_size + 1)
                    if len(data) != info.st_size or os.fstat(source.fileno()).st_ctime_ns != info.st_ctime_ns:
                        raise ValueError("Concurrent edit")
                    if credential and not data.startswith(b"ZENTAURI-VAULT-1\0"):
                        raise ValueError("Expected a sealed Git credential")
                    if record:
                        for file in local_inputs(data):
                            required.add(file)
                            folders.update(p for p in file.parents if p != Path("."))
                    if staging:
                        target = staging / relative
                        target.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
                        with backup.private_file(target) as output:
                            output.write(data)
        dirs[:] = [name for name in dirs if here / name in folders]
        for name in dirs:
            if not stat.S_ISDIR(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode):
                raise ValueError("Invalid configuration directory")
    if not required <= result.keys():
        raise ValueError("Missing referenced local inputs or access directory")
    return result


def create(source, target):
    root, output = backup.directory(source), backup.destination(target)
    if output.is_relative_to(root):
        raise ValueError("Archive must be outside Zentauri data")
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        staging = Path(temp)
        before = visit(root, staging)
        backup.check_state(staging)
        if before != visit(root):
            raise ValueError("Configuration changed during snapshot")
        with backup.private_file(output) as raw:
            with gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as compressed:
                backup.pack(staging, compressed)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        create(*sys.argv[1:])
    except Exception:
        sys.exit("Unable to capture a stable Zentauri configuration snapshot.")
