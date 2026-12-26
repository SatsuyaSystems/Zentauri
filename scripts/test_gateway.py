"""Loopback-only HTTPS and OIDC gateway smoke tests using already-cached images.

No host Docker socket, identity service, public DNS or persistent data is needed
inside these isolated test projects. Requires Docker Compose 2.24.4+ and OpenSSL.
"""

import http.client
from contextlib import ExitStack
from http.cookies import SimpleCookie
import json
import os
from pathlib import Path
import secrets
import socket
import ssl
import subprocess
import sys
import tempfile
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[1]
ISSUER = "https://idp-fixture:9443"
NGINX = next(line.split()[1] for line in (ROOT / "compose.https.yaml").read_text().splitlines()
             if line.strip().startswith("image: nginx:"))


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def certificates(root):
    tls = root / "tls"
    tls.mkdir(mode=0o700)

    def openssl(*args):
        subprocess.run(["openssl", *args], cwd=root, check=True, capture_output=True, timeout=20)

    openssl("req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "1",
            "-subj", "/CN=Zentauri test CA", "-keyout", "ca.key", "-out", "ca.pem",
            "-addext", "basicConstraints=critical,CA:TRUE",
            "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-addext", "subjectKeyIdentifier=hash")
    openssl("req", "-new", "-nodes", "-newkey", "rsa:2048", "-subj", "/CN=localhost",
            "-keyout", "tls/privkey.pem", "-out", "server.csr")
    (root / "extensions").write_text(
        "basicConstraints=critical,CA:FALSE\nsubjectAltName=IP:127.0.0.1,DNS:idp-fixture\n"
        "extendedKeyUsage=serverAuth\nkeyUsage=critical,digitalSignature,keyEncipherment\n"
        "subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always\n")
    openssl("x509", "-req", "-in", "server.csr", "-days", "1", "-CA", "ca.pem",
            "-CAkey", "ca.key", "-CAcreateserial", "-extfile", "extensions", "-out", "tls/fullchain.pem")
    return ssl.create_default_context(cafile=str(root / "ca.pem"))


def identity(root, exchange=False):
    private = root / "identity"
    private.mkdir(mode=0o700)
    proxy_secret = secrets.token_hex(32)

    def write(name, value, mode=0o400):
        path = private / name
        path.write_text(value)
        path.chmod(mode)

    # UID 0 in a capability-free container cannot bypass host file modes.
    # Only these two files are individually mounted into the application.
    write("proxy-secret", proxy_secret, 0o444)
    write("groups.json", json.dumps({"issuer": "fixture", "groups": {"ops": "Ops"}}), 0o444)
    write("proxy-header.conf", f'proxy_set_header X-Zentauri-Secret "{proxy_secret}";\n')
    write("client-secret", secrets.token_hex(24))
    write("cookie-secret", secrets.token_hex(16))

    discovery = json.dumps({
        "issuer": ISSUER, "authorization_endpoint": ISSUER + "/authorize",
        "token_endpoint": ISSUER + "/token", "jwks_uri": ISSUER + "/keys",
        "userinfo_endpoint": ISSUER + "/userinfo", "response_types_supported": ["code"],
        "subject_types_supported": ["public"], "id_token_signing_alg_values_supported": ["RS256"],
        "code_challenge_methods_supported": ["S256"],
    })
    # Only the opt-in callback test enables the private token and JWKS endpoints.
    upstream = "proxy_pass http://unix:/run/issuer/http.sock:;" if exchange else "return 404;"
    (root / "fixture.conf").write_text("""
worker_processes 1;
pid /tmp/nginx.pid;
events { worker_connections 128; }
http {
    access_log off;
    client_body_temp_path /tmp/body;
    proxy_temp_path /tmp/proxy;
    fastcgi_temp_path /tmp/fastcgi;
    uwsgi_temp_path /tmp/uwsgi;
    scgi_temp_path /tmp/scgi;
    server {
        listen 127.0.0.1:8082;
        location / { return 200 'ready'; }
    }
    server {
        listen 9443 ssl;
        ssl_certificate /run/tls/fullchain.pem;
        ssl_certificate_key /run/tls/privkey.pem;
        default_type application/json;
        location = /.well-known/openid-configuration { return 200 'DISCOVERY'; }
        location / { UPSTREAM }
    }
}
""".replace("DISCOVERY", discovery).replace("UPSTREAM", upstream))
    return proxy_secret


def override(root, image, oidc, exchange=False):
    # !override replaces the base mounts in full, including the Docker socket.
    mapping = "      - ./identity/groups.json:/run/identity/groups.json:ro" if oidc else ""
    contents = f"""
services:
  zentauri:
    image: {json.dumps(image)}
    environment:
      ZENTAURI_SSO_SECRET_FILE: /run/identity/proxy-secret
    volumes: !override
      - data:/data
      - ./identity/proxy-secret:/run/identity/proxy-secret:ro
{mapping}
  gateway:
    networks: [default, ingress]
volumes:
  data:
    labels:
      io.zentauri.protected: "true"
networks:
  default:
    internal: true
  ingress: {{}}
""".replace("./identity/", str(root / "identity") + "/")
    if oidc:
        issuer = f"      - {root}/issuer:/run/issuer:ro" if exchange else ""
        contents = contents.replace("  gateway:", f"""
  idp-fixture:
    image: {NGINX}
    user: "${{ZENTAURI_PROXY_UID}}:${{ZENTAURI_PROXY_GID}}"
    entrypoint: [nginx, -g, "daemon off;"]
    read_only: true
    tmpfs: [/tmp]
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    volumes:
      - {root}/fixture.conf:/etc/nginx/nginx.conf:ro
      - {root}/tls:/run/tls:ro
{issuer}
    healthcheck:
      test: ["CMD", "wget", "--quiet", "--spider", "http://127.0.0.1:8082/"]
      interval: 1s
      timeout: 2s
      retries: 5
  oidc:
    depends_on:
      idp-fixture:
        condition: service_healthy
    environment:
      SSL_CERT_FILE: /run/identity/test-ca.pem
    volumes:
      - {root}/ca.pem:/run/identity/test-ca.pem:ro
  gateway:""")
    path = root / "override.yaml"
    path.write_text(contents)
    return path


def verify_plan(plan, project, root, port, oidc):
    expected = {"zentauri", "gateway"} | ({"oidc", "idp-fixture"} if oidc else set())
    check(set(plan["services"]) == expected and plan["name"] == project, "Unexpected Compose services")
    check(set(plan["volumes"]) == {"data"} and plan["volumes"]["data"]["name"] == project + "_data"
          and not plan["volumes"]["data"].get("external"), "Unsafe data volume")
    check(all(n["name"].startswith(project + "_") and not n.get("external")
              for n in plan["networks"].values()), "Unsafe network")
    for name, service in plan["services"].items():
        check(not any(service.get(k) for k in ("privileged", "container_name", "network_mode", "devices")),
              "Unexpected privileged or shared service")
        for mount in service.get("volumes", []):
            if mount["type"] == "volume":
                check(name == "zentauri" and mount["source"] == "data" and mount["target"] == "/data",
                      "Unexpected named mount")
            else:
                source = Path(mount["source"]).resolve(strict=True)
                check(mount["type"] == "bind" and mount.get("read_only") and not source.is_socket()
                      and (source.is_relative_to(root) or source.is_relative_to(ROOT / "ops")),
                      "Unexpected or writable host mount")
        ports = service.get("ports", [])
        if name == "gateway":
            check(len(ports) == 1 and ports[0]["host_ip"] == "127.0.0.1"
                  and int(ports[0]["published"]) == port and ports[0]["target"] == 8443, "Unsafe TLS binding")
        else:
            check(not ports, f"{name} must not expose a host port")


def test(image, oidc, exchange=False):
    with tempfile.TemporaryDirectory(prefix="zentauri-gateway-") as work, ExitStack() as stack:
        root = Path(work).resolve()
        tls = certificates(root)
        secret = identity(root, exchange)
        project = "zentauri-gw-" + secrets.token_hex(10)
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            port = reservation.getsockname()[1]
        origin = f"https://127.0.0.1:{port}"
        if exchange:
            from test_oidc import provider, verify_login
            authorize = stack.enter_context(provider(root, ISSUER, origin))
        # Preserve a user-installed Compose plugin without reading Docker credentials.
        plugin = Path.home() / ".docker/cli-plugins/docker-compose"
        if plugin.is_file():
            plugins = root / ".docker/cli-plugins"
            plugins.mkdir(parents=True)
            (plugins / plugin.name).symlink_to(plugin)
        env = dict(PATH=os.defpath, HOME=work, ZENTAURI_TLS_DIR=str(root / "tls"),
                   ZENTAURI_PROXY_UID=str(os.getuid()), ZENTAURI_PROXY_GID=str(os.getgid()),
                   ZENTAURI_HTTPS_PORT=str(port), ZENTAURI_IDENTITY_DIR=str(root / "identity"),
                   ZENTAURI_OIDC_ISSUER=ISSUER, ZENTAURI_OIDC_CLIENT="fixture", ZENTAURI_ORIGIN=origin,
                   ZENTAURI_EMAIL_DOMAIN="example.invalid")
        cli = ["docker", "--context", "default"]
        compose = ["compose", "--project-name", project, "--env-file", "/dev/null",
                   "-f", "compose.yaml", "-f", "compose.https.yaml"]
        if oidc:
            compose.extend(["-f", "compose.oidc.yaml"])
        compose.extend(["-f", override(root, image, oidc, exchange)])

        def command(*args):
            result = subprocess.run([*cli, *args], cwd=ROOT, env=env, text=True, capture_output=True, timeout=80)
            if result.returncode:
                raise RuntimeError(result.stderr[-1200:])
            return result.stdout.strip()

        def run(*args):
            return command(*compose, *args)

        plan = json.loads(run("config", "--format", "json"))
        verify_plan(plan, project, root, port, oidc)
        for ref in {s["image"] for s in plan["services"].values()}:
            command("image", "inspect", "--format", "{{.Id}}", ref)
        label = "label=com.docker.compose.project=" + project
        check(not command("ps", "-aq", "--filter", label), "Project name already in use")
        check(not command("volume", "ls", "-q", "--filter", "name=^" + project + "_data$"), "Volume exists")
        try:
            run("up", "--detach", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "45")
            for name in plan["services"]:
                cid = run("ps", "-q", name)
                check(cid, name + " is not running")
                published = json.loads(command("inspect", "-f", "{{json .HostConfig.PortBindings}}", cid))
                expected = {"8443/tcp": [{"HostIp": "127.0.0.1", "HostPort": str(port)}]}
                check((published or {}) == (expected if name == "gateway" else {}), "Unexpected published port")
            health = run("exec", "-T", "gateway", "wget", "-qO-", "http://127.0.0.1:8081/healthz")
            check(json.loads(health)["status"] == "ok", "Private health check failed")

            def request(path, body=None, headers=None):
                connection = http.client.HTTPSConnection("127.0.0.1", port, context=tls, timeout=8)
                try:
                    fields = {"Origin": origin, "X-Zentauri": "1", "Content-Type": "application/json"}
                    fields.update(headers or {})
                    connection.request("POST" if body is not None else "GET", path,
                                       json.dumps(body) if body is not None else None, fields)
                    res = connection.getresponse()
                    payload = res.read()
                    check(res.getheader("Strict-Transport-Security") == "max-age=31536000", "Missing HSTS")
                    return res.status, res.headers, payload
                finally:
                    connection.close()

            spoof = {"X-Zentauri-User": "tester", "X-Zentauri-Groups": "ops", "X-Zentauri-Secret": secret}
            if oidc:
                status, _, page = request("/api/session", headers=spoof)
                check(status in (200, 403) and b"/oauth2/start" in page and b'"setup"' not in page,
                      f"Expected the OIDC challenge, got HTTP {status}")
                status, headers, _ = request("/oauth2/start")
                endpoint = urlsplit(headers.get("Location", ""))
                params = parse_qs(endpoint.query)
                check(status == 302 and endpoint.geturl().split("?")[0] == ISSUER + "/authorize",
                      f"Unexpected OIDC redirect, HTTP {status}")
                check(params.get("redirect_uri") == [origin + "/oauth2/callback"]
                      and params.get("client_id") == ["fixture"] and params.get("state")
                      and params.get("nonce") and params.get("code_challenge_method") == ["S256"],
                      "OIDC redirect parameters missing or incorrect")
                check("Secure" in headers.get("Set-Cookie", ""), "Missing secure OAuth cookie")
                print("PASS  isolated HTTPS discovery, OIDC challenge, redirect, nonce, PKCE and cookie")
                if exchange:
                    setup_code = run("exec", "-T", "zentauri", "cat", "/data/setup-token")
                    verify_login(request, authorize, setup_code)
            else:
                status, _, payload = request("/healthz")
                check(status == 200 and json.loads(payload)["status"] == "ok", "HTTPS health check")
                check(request("/")[0] == 200, "Bundled page unavailable")
                login = dict(username="tester", password=secrets.token_hex(20))
                code = run("exec", "-T", "zentauri", "cat", "/data/setup-token")
                setup = dict(method="setup", code=code, **login)
                check(request("/api/auth", setup, {"Origin": "https://other.invalid"})[0] == 403,
                      "Mismatched origin accepted")
                check(request("/api/auth", setup)[0] == 200, "Setup failed")
                check(request("/api/sso", {}, spoof)[0] == 403, "Unexpected client identity headers")
                status, headers, _ = request("/api/auth", dict(method="login", **login))
                check(status == 200, "Password login failed")
                session = SimpleCookie(headers["Set-Cookie"])["zentauri"]
                check(session["secure"] and session["httponly"] and session["samesite"] == "Strict",
                      "Missing cookie security attributes")
                status, _, payload = request("/api/session", headers={"Cookie": "zentauri=" + session.value})
                check(status == 200 and json.loads(payload)["user"]["name"] == "tester",
                      "Authenticated session not recognized")
                print("PASS  HTTPS health, TLS, HSTS, cookie, origin, identity header stripping and loopback ports")
        except Exception:
            # OAuth diagnostics can contain temporary codes, cookies or tokens.
            for name in ([] if exchange else plan["services"]):
                logs = run("logs", "--no-color", "--tail", "6", name)
                if logs:
                    print(logs.replace(secret, "[redacted]")[-850:], file=sys.stderr)
            raise
        finally:
            run("down", "--volumes", "--timeout", "8")
        check(not command("ps", "-aq", "--filter", label), "Test containers left behind")
        check(not command("volume", "ls", "-q", "--filter", label), "Test volume left behind")
        check(not command("network", "ls", "-q", "--filter", label), "Test network left behind")
        print("PASS  temporary gateway project removed", flush=True)


if __name__ == "__main__":
    if len(sys.argv) not in (2, 3) or sys.argv[1].startswith("-") or (
            len(sys.argv) == 3 and sys.argv[2] != "--oidc-e2e"):
        sys.exit("Usage: python3 -B scripts/test_gateway.py LOCAL_ZENTAURI_IMAGE [--oidc-e2e]")
    if len(sys.argv) == 2:
        test(sys.argv[1], False)
    test(sys.argv[1], True, exchange=len(sys.argv) == 3)
