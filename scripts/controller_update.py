"""Official single-host updates. Only the detached worker may replace the controller."""
import fcntl
import gzip
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlencode

sys.path.insert(0, str(Path(__file__).resolve().parent))
import backup

REPO = "ghcr.io/satsuyasystems/zentauri"
SOURCE = "https://github.com/SatsuyaSystems/Zentauri"
OCI = "org.opencontainers.image."
COMPOSE = "com.docker.compose."
SOCKET = "/var/run/docker.sock"
DATA = Path("/data")
STATE = DATA / "controller-updates"
STATUS = STATE / "status.json"
ACTIVE = {"starting", "pulling", "stopping", "backup", "replacing", "checking", "reverting"}


class Refused(Exception):
    pass


def docker(*args, timeout=12):
    return subprocess.check_output(
        ["docker", "--host", "unix://" + SOCKET, *args], text=True,
        timeout=timeout, stderr=subprocess.DEVNULL).strip()


def inspect(kind, name):
    return json.loads(docker(kind, "inspect", name))[0]


def version(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}", value):
        raise Refused("Expected a stable release version.")
    return tuple(map(int, value.split(".")))


def image_version(image):
    labels = image["Config" if "Config" in image else "config"]["Labels"]
    if labels.get(OCI + "source") != SOURCE or labels.get("io.zentauri.protected") != "true":
        raise Refused("Unexpected controller image metadata.")
    value = labels.get(OCI + "version")
    version(value)
    return value


def remote(ref, field):
    return json.loads(docker("buildx", "imagetools", "inspect", REPO + ref,
                             "--format", "{{json ." + field + "}}", timeout=14))


def resolve(current):
    try:
        digest = remote(":stable", "Manifest")["digest"]
        if not re.fullmatch("sha256:[0-9a-f]{64}", digest):
            raise Refused("Invalid release digest.")
        config = remote("@" + digest, "Image")
        target = image_version(config.get("linux/amd64", config))
        if remote(":" + target, "Manifest")["digest"] != digest:
            raise Refused("Release tags disagree. Check again later.")
        return dict(target=target, digest=digest, available=version(target) > version(current))
    except Refused:
        raise
    except Exception as error:
        raise Refused("Stable release unavailable. Check GHCR package access, publication and connectivity.") from error


def validate(old):
    config, host = old["Config"], old["HostConfig"]
    labels = config["Labels"]
    project = labels.get(COMPOSE + "project", "")
    mounts = {m["Destination"]: m for m in old["Mounts"] if m["Type"] == "bind"}
    networks = old["NetworkSettings"]["Networks"]
    network = project + "_default"
    if not (old["State"]["Running"] and not old["State"].get("Restarting") and config["Image"] == REPO + ":stable"
            and "ZENTAURI_DISTRIBUTION=ghcr-v1" in config["Env"]
            and labels.get(COMPOSE + "service") == "zentauri"
            and re.fullmatch("[a-z0-9][a-z0-9_-]*", project)
            and labels.get("io.zentauri.protected") == "true"
            and host["NetworkMode"] == network and list(networks) == [network]
            and not networks[network].get("IPAMConfig")
            and host.get("PortBindings", {}).get("7878/tcp")
            and all(b.get("HostPort") not in (None, "", "0") for b in host["PortBindings"]["7878/tcp"])
            and not host["Privileged"] and host["ReadonlyRootfs"]
            and mounts.get(SOCKET, {}).get("Source") == SOCKET
            and mounts.get("/data", {}).get("RW") and "/run/zentauri-home" in mounts
            and not any(m["Type"] == "volume" for m in old["Mounts"])):
        raise Refused("Use the standard GHCR Compose installation or update manually with Compose.")
    return project, mounts["/data"]["Source"]


def save(job, phase):
    job.update(phase=phase, time=int(time.time()))
    with tempfile.NamedTemporaryFile("w", dir=STATE, delete=False) as out:
        json.dump(job, out)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, STATUS)
    backup.sync_dir(STATE)


def status():
    if not STATUS.exists():
        return None
    with backup.regular_file(STATUS) as stream:
        job = json.load(stream)
    if job["phase"] in ACTIVE and time.time() - job["time"] > 30:
        if not docker("ps", "-q", "--filter", "label=io.zentauri.update=" + job["id"]):
            job["phase"] = "interrupted"
    return job


def launch(current, args, release):
    if not release["available"] or args != {"target": release["target"], "digest": release["digest"]}:
        raise Refused("This release is no longer available. Check again and review the new version.")
    hostname = socket.gethostname()
    if not re.fullmatch("[0-9a-f]{12}", hostname):
        raise Refused("The Compose controller needs its default Docker hostname.")
    old = inspect("container", hostname)
    project, source = validate(old)
    if not old["Id"].startswith(hostname) or image_version(inspect("image", old["Image"])) != current:
        raise Refused("Cannot verify the running controller.")
    if not source.startswith("/") or any(c in source for c in ',\n"') or source == "/":
        raise Refused("Unsupported Compose data directory.")
    STATE.mkdir(mode=0o700, exist_ok=True)
    backup.directory(STATE)
    with os.fdopen(os.open(STATE / "update.lock", os.O_CREAT | os.O_NOFOLLOW | os.O_WRONLY, 0o600), "wb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if (status() or {}).get("phase") in ACTIVE:
            raise Refused("An update is already in progress.")
        job = dict(id=secrets.token_hex(8), previous=current, target=release["target"], digest=release["digest"])
        save(job, "starting")
        try:
            docker("run", "-d", "--rm", "--pull=never", "--name", "zentauri-updater-" + project,
                   "--label", "io.zentauri.update=" + job["id"], "--network=none",
                   "--no-healthcheck", "--pids-limit=128",
                   "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges:true",
                   "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m",
                   "--mount", "type=bind,src=" + SOCKET + ",dst=" + SOCKET,
                   "--mount", "type=bind,src=" + source + ",dst=/data",
                   "--tmpfs", "/data/network:ro,noexec,nosuid,nodev,size=64k,mode=000",
                   "--mount", "type=bind,src=" + source + "/controller-updates,dst=/safety",
                   "--entrypoint", "python3", old["Image"], "-IB", __file__, "worker", old["Id"], json.dumps(job))
        except Exception:
            save(job, "failed")
            raise
        return job


class Engine(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(30)
        self.sock.connect(SOCKET)


def create(old, image, name):
    # Reuse the resolved Compose settings, including the host's port bindings.
    # Let the new image supply its own entrypoint, health check and base environment.
    config = old["Config"]
    host = old["HostConfig"]
    network = host["NetworkMode"]
    aliases = old["NetworkSettings"]["Networks"][network].get("Aliases") or []
    labels = {k: v for k, v in config["Labels"].items() if k.startswith(COMPOSE)}
    labels[COMPOSE + "image"] = image
    body = dict(Image=REPO + ":stable", HostConfig=host, Labels=labels,
                Env=[v for v in config["Env"] if v.startswith("ZENTAURI_")],
                StopTimeout=config.get("StopTimeout", 720), ExposedPorts=config.get("ExposedPorts"),
                NetworkingConfig={"EndpointsConfig": {network: {"Aliases": aliases}}})
    client = Engine("localhost")
    try:
        client.request("POST", "/v1.45/containers/create?" + urlencode({"name": name}),
                       json.dumps(body), {"Content-Type": "application/json"})
        response = client.getresponse()
        if response.status != 201:
            raise Refused("Docker could not create the replacement.")
        return json.load(response)["Id"]
    finally:
        client.close()


def healthy(container, expected):
    for _ in range(60):
        state = inspect("container", container)["State"]
        if not state["Running"] or state.get("Restarting"):
            break
        if state.get("Health", {}).get("Status") == "healthy":
            check = docker("exec", container, "wget", "-qO-", "http://127.0.0.1:7878/healthz")
            if json.loads(check).get("version") == expected:
                return
            break
        time.sleep(2)
    raise Refused("Controller failed health checks.")


def pull(job):
    ref = REPO + "@" + job["digest"]
    docker("pull", ref, timeout=1200)
    image = inspect("image", ref)
    if image_version(image) != job["target"]:
        raise Refused("Unexpected release.")
    return image["Id"]


def snapshot(job):
    path = Path("/safety") / ("pre-" + job["previous"] + "-" + job["id"] + ".tar.gz")
    backup.create(DATA, path)
    with gzip.open(path) as src, open(os.devnull, "wb") as dst:
        shutil.copyfileobj(src, dst)
    job["backup"] = path.name


def worker(old_id, job):
    stopped = renamed = False
    candidate = None
    stable = REPO + ":stable"
    try:
        save(job, "pulling")
        image = pull(job)
        time.sleep(2)  # let the controller finish its action receipt
        old = inspect("container", old_id)
        validate(old)
        name = old["Name"].lstrip("/")
        save(job, "stopping")
        stopped = True
        docker("stop", old_id, timeout=780)
        save(job, "backup")
        snapshot(job)
        save(job, "replacing")
        docker("image", "tag", image, stable)
        docker("rename", old_id, name + "-previous-" + job["id"])
        renamed = True
        candidate = create(old, image, name)
        if inspect("container", candidate)["Image"] != image:
            raise Refused("Image changed before start.")
        save(job, "checking")
        docker("start", candidate, timeout=60)
        healthy(candidate, job["target"])
    except Exception:
        if not stopped:
            save(job, "failed")
            return
        try:
            # Even a full disk must not prevent restarting the original container.
            try:
                save(job, "reverting")
            except OSError:
                pass
            if candidate:
                docker("stop", candidate, timeout=780)
                docker("rm", candidate)
            if renamed:
                docker("rename", old_id, name)
            docker("start", old_id, timeout=60)
            docker("image", "tag", old["Image"], stable)
            healthy(old_id, job["previous"])
            save(job, "reverted")
        except Exception:
            save(job, "recovery-needed")
        return
    try:
        docker("rm", old_id)
        save(job, "complete")
    except Exception:
        save(job, "cleanup-needed")


def action(op, args):
    current = os.environ["ZENTAURI_VERSION"]
    enabled = os.getenv("ZENTAURI_DISTRIBUTION") == "ghcr-v1"
    result = dict(current=current, enabled=enabled)
    if not enabled:
        if op != "controller.status":
            raise Refused("Only the official GHCR installation can self-update.")
        return result
    result["job"] = status()
    if op != "controller.status":
        release = resolve(current)
        if op == "controller.install":
            result["job"] = launch(current, args, release)
        elif op == "controller.check":
            result["release"] = release
        else:
            raise Refused("Unknown operation.")
    return result


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "worker":
        worker(sys.argv[2], json.loads(sys.argv[3]))
    else:
        try:
            print(json.dumps(action(sys.argv[1], json.load(sys.stdin))))
        except Refused as error:
            print(json.dumps({"error": str(error)}))
        except Exception:
            print(json.dumps({"error": "Controller update unavailable. Check the Docker host and data directory."}))
