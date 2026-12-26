"""Register an existing local compatibility socket for Zentauri. No daemon setup."""
import argparse
import os
from pathlib import Path
import re
import subprocess


def register(socket_path, config, name):
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}", name) or name == "default":
        raise ValueError("Choose a non-default Docker context name.")
    if not socket_path.is_absolute() or not socket_path.is_socket():
        raise ValueError("Provide the absolute path of an existing local Podman Unix socket.")
    if not re.fullmatch(r"/[a-zA-Z0-9_.@/-]+", str(socket_path)):
        raise ValueError("Unsupported socket path. Use simple absolute Unix paths.")
    if not config.is_absolute() or config.is_symlink() or config.resolve() in (
            Path("/"), Path.home().resolve(), (Path.home() / ".docker").resolve()):
        raise ValueError("Choose an absolute, dedicated Zentauri Docker configuration directory.")
    config.mkdir(mode=0o700, parents=True, exist_ok=True)
    metadata = config.stat()
    if not config.is_dir() or metadata.st_uid != os.geteuid() or metadata.st_mode & 0o022:
        raise ValueError("Use a service-owned configuration directory without group or public write access.")
    env = {k: v for k, v in os.environ.items() if not k.startswith("DOCKER_")}
    env["DOCKER_CONFIG"] = str(config)

    def cli(*args):
        return subprocess.run(["docker", "--config", str(config), *args], env=env, check=True,
                              capture_output=True, timeout=30, text=True).stdout.strip()

    endpoint = "unix://" + str(socket_path)
    known = cli("context", "ls", "--format", "{{.Name}}").splitlines()
    if name in known:
        existing = cli("context", "inspect", name, "--format", "{{.Endpoints.docker.Host}}")
        if existing != endpoint:
            raise ValueError("Context name already in use for another endpoint. Choose a new name.")
    # Verify both negotiation and the basic container-list API before saving.
    cli("--host", endpoint, "version", "--format", "{{.Server.Version}}")
    cli("--host", endpoint, "container", "ls", "--all", "--format", "{{.ID}}")
    if name not in known:
        cli("context", "create", name, "--description", "Local Podman socket for Zentauri",
            "--docker", "host=" + endpoint)
    cli("--context", name, "container", "ls", "--all", "--format", "{{.ID}}")
    print(f"Verified the local compatibility endpoint for {name}. The active context is unchanged.")
    print("Use this DOCKER_CONFIG for the Zentauri service and select Environments → Discover contexts.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--socket", type=Path, required=True, help="Absolute path of a running local Podman API socket")
    parser.add_argument("--config", type=Path, required=True, help="Absolute path of the dedicated Docker CLI configuration")
    parser.add_argument("--name", default="podman-local", help="New context name (default podman-local)")
    args = parser.parse_args()
    try:
        register(args.socket, args.config, args.name)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    except subprocess.SubprocessError:
        parser.error("Docker CLI verification failed. Check the socket, permissions and Docker API compatibility.")
