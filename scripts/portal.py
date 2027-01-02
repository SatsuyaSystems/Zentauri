"""Local TOTP and optional payload-free Web Push. All secret inputs use stdin."""
import base64
import json
import re
import secrets
import signal
import subprocess
import sys
import time
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, utils
from cryptography.hazmat.primitives.twofactor import InvalidToken
from cryptography.hazmat.primitives.twofactor.totp import TOTP


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def otp(raw):
    return TOTP(raw, 6, hashes.SHA1(), 30)


def start(user):
    raw = secrets.token_bytes(20)
    uri = otp(raw).get_provisioning_uri(user, "Zentauri")
    try:
        png = subprocess.run(["qrencode", "-t", "PNG", "-o", "-", "-s", "5"],
                             input=uri.encode(), timeout=3, capture_output=True, check=True).stdout
    except (OSError, subprocess.SubprocessError):
        png = b""
    return dict(secret=base64.b32encode(raw).decode(), qr=base64.b64encode(png).decode())


def verify(secret, value, now):
    if not re.fullmatch(r"[0-9]{6}", value):
        return None
    validator = otp(base64.b32decode(secret))
    for n in (now, now - 30, now + 30):
        try:
            validator.verify(value.encode(), n)
            return n // 30
        except InvalidToken:
            pass
    return None


def vapid_key():
    key = ec.generate_private_key(ec.SECP256R1())
    private = key.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption())
    public = key.public_key().public_bytes(serialization.Encoding.X962,
                                          serialization.PublicFormat.UncompressedPoint)
    return dict(private=base64.b64encode(private).decode(), public=b64(public))


def push(req):
    # No redirects, no payload and no caller-provided origin. Never send customer data.
    import http.client
    import ssl

    key = serialization.load_der_private_key(base64.b64decode(req["private"]), None)
    contact = req["contact"]
    if not re.fullmatch(r"mailto:[A-Za-z0-9_+.-]+@[A-Za-z0-9.-]+", contact):
        raise ValueError()
    target = urlsplit(req["endpoint"])
    if target.scheme != "https" or not re.fullmatch(
            r"(?:fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com)",
            target.netloc):
        raise ValueError()
    if not re.fullmatch(r"/[A-Za-z0-9_:.%+/=-]{12,2048}", target.path) or target.query or target.fragment:
        raise ValueError()
    header = b64(b'{"typ":"JWT","alg":"ES256"}')
    claims = dict(aud="https://" + target.netloc, sub=contact, exp=int(time.time()) + 600)
    data = header + "." + b64(json.dumps(claims, separators=(",", ":")).encode())
    sig = key.sign(data.encode(), ec.ECDSA(hashes.SHA256()))
    r, s = utils.decode_dss_signature(sig)
    jwt = data + "." + b64(r.to_bytes(32, "big") + s.to_bytes(32, "big"))
    client = http.client.HTTPSConnection(target.netloc, timeout=5, context=ssl.create_default_context())
    try:
        client.request("POST", target.path, body=b"", headers={
            "TTL": "180", "Authorization": "vapid t=" + jwt + ", k=" + req["public"]})
        return dict(status=client.getresponse().status)
    finally:
        client.close()


def main(args):
    match args["op"]:
        case "begin":
            return start(args["user"])
        case "otp":
            return dict(step=verify(args["secret"], args["code"], int(time.time())))
        case "key":
            return vapid_key()
        case "push":
            return push(args)
        case _:
            raise ValueError()


if __name__ == "__main__":
    signal.alarm(9)
    try:
        print(json.dumps(main(json.load(sys.stdin))))
    except Exception:
        sys.exit(1)
