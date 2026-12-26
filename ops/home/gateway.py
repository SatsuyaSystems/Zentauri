"""A private per-installation issuer and a single, address-bound TLS proxy."""
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import ssl
import subprocess
import tempfile
import time


class Problem(Exception):
    """Short, public message suitable for an administrator."""


def command(*args, data=b""):
    return subprocess.run(args, input=data, capture_output=True, check=True, timeout=3).stdout


def write_private(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
        output.write(data)
        output.flush()
        os.fsync(output.fileno())
    os.replace(output.name, path)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def ready():
    # A reset controller must finish account setup on loopback.
    conn = http.client.HTTPConnection("127.0.0.1", 7878, timeout=1)
    try:
        conn.request("GET", "/api/session")
        response = conn.getresponse()
        session = json.loads(response.read(65536))
        return (response.status == 200 and session.get("packaged") is True
                and session.get("setup") is False and session.get("user") is None)
    except (OSError, ValueError, AttributeError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def qr(url):
    png = command("qrencode", "-l", "Q", "-s", "8", "-m", "4", "-o", "-", url)
    return "data:image/png;base64," + base64.b64encode(png).decode()


def issuer(directory):
    # Store a single atomic PEM bundle. Only its extracted public certificate
    # crosses the socket. Never include this directory in controller backups.
    bundle = directory / "issuer.pem"
    if bundle.exists():
        # A damaged identity must never be treated as an expired CA.
        command("openssl", "x509", "-in", bundle, "-noout")
    if not bundle.exists() or subprocess.run(
        ["openssl", "x509", "-in", bundle, "-checkend", "0", "-noout"],
        capture_output=True, timeout=3,
    ).returncode == 1:
        with tempfile.TemporaryDirectory() as work:
            key = Path(work) / "key"
            certificate = command(
                "openssl", "req", "-new", "-x509", "-newkey", "ec",
                "-pkeyopt", "ec_paramgen_curve:prime256v1", "-noenc", "-sha256",
                "-days", "3650", "-keyout", key, "-subj", "/CN=Zentauri Home",
                "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0",
                "-addext", "keyUsage=critical,keyCertSign,cRLSign",
                "-addext", "subjectKeyIdentifier=hash",
            )
            write_private(bundle, certificate + key.read_bytes())
    public = command("openssl", "x509", "-in", bundle, "-outform", "PEM").decode("ascii")
    return bundle, public


def generate(ca, run, ip, hostname):
    csr = command("openssl", "req", "-new", "-newkey", "ec", "-pkeyopt",
                  "ec_paramgen_curve:prime256v1", "-noenc", "-sha256", "-keyout",
                  run / "server.key", "-subj", "/CN=" + hostname)
    (run / "request").write_bytes(csr)
    extensions = (
        "basicConstraints=critical,CA:FALSE\n"
        "keyUsage=critical,digitalSignature\n"
        "extendedKeyUsage=serverAuth\n"
        f"subjectAltName=IP:{ip},DNS:{hostname}\n"
        "subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n"
    )
    command("openssl", "x509", "-req", "-in", run / "request", "-CA", ca, "-CAkey", ca,
            "-set_serial", "0x" + os.urandom(16).hex(), "-days", "365", "-sha256",
            "-out", run / "server.crt", "-extfile", "/dev/stdin", data=extensions.encode())


def reuse(bundle, ca, run, ip, hostname):
    if not bundle.is_file():
        return False
    try:
        # A cached key must match the certificate and the current issuer.
        command("openssl", "verify", "-CAfile", ca, "-purpose", "sslserver",
                "-verify_hostname", hostname, "-verify_ip", ip, bundle)
        command("openssl", "x509", "-in", bundle, "-noout", "-checkend", str(30 * 86400))
        ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(bundle)
        (run / "server.crt").write_bytes(command("openssl", "x509", "-in", bundle))
        (run / "server.key").write_bytes(command("openssl", "pkey", "-in", bundle))
        return True
    except (ssl.SSLError, subprocess.CalledProcessError):
        return False


def issue(directory, run, ip, hostname, renew=False):
    ca, public = issuer(directory)
    bundle = directory / "server.pem"
    if renew or not reuse(bundle, ca, run, ip, hostname):
        generate(ca, run, ip, hostname)
        write_private(bundle, (run / "server.crt").read_bytes() + (run / "server.key").read_bytes())

    def expiry(file):
        end = command("openssl", "x509", "-in", file, "-noout", "-enddate").decode().strip()
        return ssl.cert_time_to_seconds(end.split("=", 1)[1])
    end = min(expiry(run / "server.crt"), expiry(ca))
    fingerprint = hashlib.sha256(ssl.PEM_cert_to_DER_cert(public)).hexdigest().upper()
    return dict(pem=public, fingerprint=":".join(fingerprint[i:i+2] for i in range(0, 64, 2)),
                expires=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(end))), end


def configuration(run, link, hostname, port):
    # All substitutions are from validated single DNS labels, ipaddress
    # objects, integers or private temporary directory names.
    ip = link["address"]
    # Nginx runs in single-process mode with all Linux capabilities dropped.
    # Keep its temp paths owned by the current container user (no chown).
    return f"""user root;
daemon off;
master_process off;
worker_shutdown_timeout 2s;
pid {run}/nginx.pid;
error_log /dev/stderr crit;
events {{ worker_connections 512; }}
http {{
    map $http_upgrade $connection_upgrade {{ default upgrade; "" ""; }}
    map $http_host $valid_origin {{
        default 0;
        "{ip}:{port}" 1;
        "{hostname}:{port}" 1;
    }}
    access_log off;
    server_tokens off;
    client_body_temp_path {run}/body;
    proxy_temp_path {run}/proxy;
    fastcgi_temp_path {run}/fastcgi;
    uwsgi_temp_path {run}/uwsgi;
    scgi_temp_path {run}/scgi;
    client_max_body_size 2m;
    client_body_timeout 20s;
    client_header_timeout 10s;
    keepalive_timeout 35s;
    limit_req_zone $binary_remote_addr zone=logins:2m rate=15r/m;
    limit_req_status 429;
    server {{
        listen {ip}:{port} ssl;
        ssl_certificate {run}/server.crt;
        ssl_certificate_key {run}/server.key;
        ssl_protocols TLSv1.2 TLSv1.3;
        ssl_session_tickets off;
        add_header Strict-Transport-Security "max-age=31536000" always;
        allow {link['subnet']};
        deny all;
        if ($valid_origin = 0) {{ return 403; }}
        proxy_cookie_flags zentauri secure httponly samesite=strict;
        set $backend 127.0.0.1:7878;
        include /etc/nginx/local.conf;
    }}
}}
"""


def check_port(ip, port):
    try:
        with socket.socket() as test:
            test.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            test.bind((ip, port))
            test.listen(1)
    except OSError:
        raise Problem("This address or port is unavailable. Choose a free HTTPS port.") from None


class Gateway:
    def __init__(self, directory, link, hostname, port, renew=False):
        self.temp = tempfile.TemporaryDirectory()
        self.process = None
        self.ip, self.port, self.name = link["address"], port, hostname
        run = Path(self.temp.name)
        try:
            self.certificate, self.expiry = issue(directory, run, self.ip, hostname, renew)
            self.urls = {}
            for key, address in (("url", hostname), ("ipUrl", self.ip)):
                url = f"https://{address}:{port}/"
                self.urls[key] = url
                self.urls["qr" if key == "url" else "ipQr"] = qr(url)
            config = run / "nginx.conf"
            config.write_text(configuration(run, link, hostname, port))
            self.args = ("nginx", "-e", "stderr", "-c", str(config))
            command(*self.args, "-t")
        except Exception:
            self.close()
            raise

    def start(self):
        self.process = subprocess.Popen(self.args, stdin=subprocess.DEVNULL)
        context = ssl.create_default_context(cadata=self.certificate["pem"])
        for _ in range(25):
            if self.process.poll() is not None:
                break
            try:
                with socket.create_connection((self.ip, self.port), timeout=0.4) as connection:
                    with context.wrap_socket(connection, server_hostname=self.name):
                        return
            except ConnectionRefusedError:
                time.sleep(0.04)
        raise Problem("HTTPS did not start. Check the address and choose a free port.")

    def close(self, graceful=False):
        if self.process and self.process.poll() is None:
            self.process.send_signal(signal.SIGQUIT if graceful else signal.SIGTERM)
            try:
                self.process.wait(timeout=2.5 if graceful else 0.6)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
        self.temp.cleanup()
