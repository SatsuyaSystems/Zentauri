"""Create authenticated Docker contexts from an out-of-band public certificate exchange."""
import base64
import binascii
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile

CONFIG = Path("/data/docker")
ROOT = CONFIG / "zentauri-agents"
ENV = {"PATH": os.environ["PATH"], "DOCKER_CONFIG": str(CONFIG)}
INVALID = "Review the agent address, name and port."
STALE = "The pairing changed. Refresh Environments."
CODE = "Copy the complete public agent code from the target host."
IMAGE = os.environ["ZENTAURI_AGENT_IMAGE"]


class Problem(Exception):
    pass


def require(ok, message=STALE):
    if not ok:
        raise Problem(message)


def command(*args, config=CONFIG):
    result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True,
                            timeout=12, check=True, env={**ENV, "DOCKER_CONFIG": str(config)})
    return result.stdout.decode().strip()


def private(path):
    path.mkdir(mode=0o700, exist_ok=True)
    require(path.resolve() == path and path.is_dir() and path.stat().st_uid == os.getuid()
            and not path.stat().st_mode & 0o077, "Use a private agent directory.")


def valid_name(value):
    return isinstance(value, str) and value != "default" and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,62}", value)


def load(folder):
    require(folder.resolve() == folder and folder.is_dir())
    record = json.loads((folder / "link.json").read_bytes())
    require(valid_name(record["name"]) and record["name"] == folder.name)
    return record


def save(folder, record):
    with tempfile.NamedTemporaryFile(dir=folder, delete=False) as file:
        file.write(json.dumps(record).encode())
        file.flush()
        os.fsync(file.fileno())
    os.replace(file.name, folder / "link.json")


def address(info):
    return f"tcp://{info['host']}:{info['port']}"


def fingerprint(cert):
    return hashlib.sha256(cert).hexdigest()


def certificate(file):
    return ssl.PEM_cert_to_DER_cert(file.read_text())


def context_names():
    return command("docker", "context", "ls", "--quiet").splitlines()


def prepare(args, folder):
    name, port = args["name"], args["port"]
    try:
        host = ipaddress.IPv4Address(str(args["host"]))
    except ValueError:
        raise Problem(INVALID)
    require(not (host.is_unspecified or host.is_multicast or host.is_loopback or host.is_link_local
                 or host.is_reserved or str(host).startswith("0."))
            and type(port) is int and 1024 <= port <= 65535, INVALID)
    require(not folder.exists() and name not in context_names(), "Use a new, unused environment name.")
    links = [load(p) for p in ROOT.iterdir() if valid_name(p.name)]
    require(not any(link["host"] == str(host) and link["port"] == port and link["state"] != "removed"
                    for link in links), "This endpoint already has a binding or pending setup.")
    require(sum(link["state"] == "pending" for link in links) < 16, "Finish or cancel a pending setup first.")
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        path = Path(temp)
        command("openssl", "req", "-new", "-x509", "-noenc", "-newkey", "ec",
                "-pkeyopt", "ec_paramgen_curve:prime256v1", "-days", "1825", "-sha256",
                "-subj", "/CN=Zentauri-" + secrets.token_hex(16),
                "-addext", "basicConstraints=critical,CA:FALSE",
                "-addext", "keyUsage=critical,digitalSignature", "-addext", "extendedKeyUsage=clientAuth",
                "-keyout", str(path / "key.pem"), "-out", str(path / "cert.pem"))
        der = certificate(path / "cert.pem")
        save(path, dict(name=name, host=str(host), port=port, id=secrets.token_hex(16),
                        client=fingerprint(der), state="pending", image=IMAGE))
        path.rename(folder)


def describe(folder):
    link = load(folder)
    if link["state"] == "pending":
        link["image"] = IMAGE
        link["peer"] = base64.b64encode(certificate(folder / "cert.pem")).decode()
    return link


def confirm_peer(link, path, text):
    require(isinstance(text, str) and text.startswith("zt1.") and len(text) <= 3000, CODE)
    try:
        der = base64.b64decode(text[4:], validate=True)
        pem = ssl.DER_cert_to_PEM_cert(der)
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_3
        ctx.load_verify_locations(cadata=pem)
        ctx.load_cert_chain(path / "cert.pem", path / "key.pem")
    except (ValueError, binascii.Error, ssl.SSLError):
        raise Problem(CODE)
    try:
        with socket.create_connection((link["host"], link["port"]), timeout=6) as sock:
            with ctx.wrap_socket(sock, server_hostname=link["host"]) as connection:
                require(connection.getpeercert(binary_form=True) == der, CODE)
    except ssl.SSLError:
        raise Problem("Agent verification failed. Check the code, clock and original controller binding.")
    except OSError:
        raise Problem("Cannot reach the agent from the controller. Check the address, firewall and published port.")
    return pem, fingerprint(der)


def owned(link):
    meta = json.loads(command("docker", "context", "inspect", link["name"]))[0]
    endpoint = meta["Endpoints"]["docker"]
    tls = CONFIG / "contexts/tls" / hashlib.sha256(link["name"].encode()).hexdigest() / "docker"
    return (meta["Name"] == link["name"] and endpoint["Host"] == address(link)
            and not endpoint.get("SkipTLSVerify") and tls.resolve() == tls
            and fingerprint(certificate(tls / "cert.pem")) == link["client"]
            and fingerprint(certificate(tls / "ca.pem")) == link["server"])


def finish(folder, link, code):
    require(link["state"] == "pending")
    pem, server = confirm_peer(link, folder, code)
    name = link["name"]
    link["server"] = server
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        # Probe the exact CLI configuration in isolation before publishing it.
        test = Path(temp)
        ca = test / "ca.pem"
        ca.write_text(pem)
        args = ["docker", "context", "create", name, "--description", "Zentauri Agent",
                "--docker", f"host={address(link)},ca={ca},cert={folder}/cert.pem,key={folder}/key.pem"]
        command(*args, config=test)
        try:
            version = command("docker", "--context", name, "version", "--format", "{{.Server.Version}}", config=test)
        except (subprocess.SubprocessError, OSError):
            raise Problem("Docker did not accept the connection. Check the agent binding and socket permissions.")
        require(version, "The agent could not reach Docker.")
        if name not in context_names():
            command(*args)
        require(owned(link), "This name now belongs to a different Docker context.")
    link["state"] = "linked"
    save(folder, link)
    (folder / "key.pem").unlink(missing_ok=True)
    (folder / "cert.pem").unlink(missing_ok=True)


def change(op, args):
    if op == "agent.list":
        return {"links": [describe(p) for p in sorted(ROOT.iterdir())
                          if valid_name(p.name) and load(p)["state"] != "removed"]}
    name = args.get("name")
    require(valid_name(name), INVALID)
    folder = ROOT / name
    if op == "agent.prepare":
        prepare(args, folder)
        return describe(folder)
    link = load(folder)
    require(link["id"] == args.get("id"))
    if op == "agent.finish":
        finish(folder, link, args.get("code"))
        return describe(folder)
    require(op == "agent.remove" and args.get("confirm") == name)
    if link["state"] == "pending":
        require(name not in context_names(), "Check this Docker context on the controller before removing the setup.")
        shutil.rmtree(folder)
    else:
        require(link["state"] == "linked" and owned(link),
                "The Docker context changed outside Zentauri. Review it on the controller.")
        command("docker", "context", "rm", name)
        link["state"] = "removed"
        save(folder, link)
        for file in ("key.pem", "cert.pem"):
            (folder / file).unlink(missing_ok=True)
    return {"removed": True}


def main():
    os.umask(0o077)
    CONFIG.mkdir(exist_ok=True, mode=0o700)
    require(CONFIG.resolve() == CONFIG)
    private(ROOT)
    with (ROOT / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return change(sys.argv[1], json.load(sys.stdin))


if __name__ == "__main__":
    try:
        result = main()
    except Problem as error:
        result = {"error": str(error)}
    except BlockingIOError:
        result = {"error": "Another agent setup is in progress. Try again shortly."}
    except Exception:
        result = {"error": "Could not update the agent. Check Docker contexts and private state on the controller."}
    print(json.dumps(result))
