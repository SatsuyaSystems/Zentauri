"""Exercise native OIDC with a disposable HTTPS issuer and signed ID tokens.

Requires Linux, OpenSSL and the Python cryptography package. No production
identity provider, user account, trust store, or Docker daemon is used.
"""
from base64 import b64encode
from contextlib import contextmanager
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import ssl
import sys
import tempfile
from threading import Thread
import time
from urllib.parse import parse_qs, urlencode, urlsplit

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from test_gateway import certificates
from test_oidc import b64, encode
from test_recovery import check, serve


@contextmanager
def identity(root, secret):
    signing_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = signing_key.public_key().public_numbers()
    jwk = dict(kty="RSA", use="sig", alg="RS256", kid="test",
               n=b64(public.n.to_bytes(256, "big")), e=b64(public.e.to_bytes(3, "big")))
    credentials = "Basic " + b64encode(("demo:" + secret).encode()).decode()
    pending = {}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def reply(self, body, status=200):
            result = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(result)))
            self.end_headers()
            self.wfile.write(result)

        def do_GET(self):
            if self.path == "/.well-known/openid-configuration":
                self.reply(dict(issuer=issuer, authorization_endpoint=issuer+"/authorize",
                                token_endpoint=issuer+"/token", jwks_uri=issuer+"/keys",
                                subject_types_supported=["public"], response_types_supported=["code"],
                                id_token_signing_alg_values_supported=["RS256"]))
            elif self.path == "/keys":
                self.reply(dict(keys=[jwk]))
            else:
                self.reply({}, 404)

        def do_POST(self):
            length = int(self.headers.get("Content-Length", 0))
            if self.path != "/token" or not 0 < length < 8192:
                return self.reply({}, 404)
            form = parse_qs(self.rfile.read(length).decode())
            grant = pending.pop(form.get("code", [""])[0], None)
            verifier = form.get("code_verifier", [""])[0]
            if not (grant and verifier and self.headers.get("Authorization") == credentials
                    and form.get("redirect_uri") == [grant["redirect"]]
                    and form.get("grant_type") == ["authorization_code"]
                    and b64(hashlib.sha256(verifier.encode()).digest()) == grant["challenge"]):
                return self.reply(dict(error="invalid_grant"), 400)
            now = int(time.time())
            claims = dict(iss=issuer, sub=grant["subject"], aud="demo", nonce=grant["nonce"],
                          iat=now, exp=now+120, preferred_username="Owner")
            message = encode(dict(alg="RS256", kid="test", typ="JWT")) + "." + encode(claims)
            sig = signing_key.sign(message.encode(), padding.PKCS1v15(), hashes.SHA256())
            self.reply(dict(access_token=secrets.token_urlsafe(24), token_type="Bearer",
                            expires_in=120, id_token=message+"."+b64(sig)))

    certificates(root)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(root / "tls/fullchain.pem", root / "tls/privkey.pem")
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        issuer = f"https://127.0.0.1:{server.server_port}"
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield issuer, pending
        finally:
            server.shutdown()
            thread.join(3)


def run(binary, root):
    tools = root / "tools"
    tools.mkdir(mode=0o700)
    cli = tools / "docker"
    cli.write_text("#!/bin/sh\n[ \"$*\" = 'context ls --quiet' ] && echo default\n")
    cli.chmod(0o700)
    secret, password = secrets.token_hex(24), secrets.token_hex(24)
    env = dict(PATH=str(tools), HOME=str(root), DOCKER_HOST="unix:///absent",
               ZENTAURI_LOCAL_VAULT="1", ZENTAURI_SECURE_COOKIE="1",
               ZENTAURI_OIDC_CA_FILE=str(root / "ca.pem"))
    data = root / "state"
    with identity(root, secret) as (issuer, pending), serve(binary, data, env) as api:
        owner = api.login("Owner", password, (data / "setup-token").read_text().strip())
        origin = "https://" + api.address
        api.action(owner, "team.save", dict(name="Reviewers", grants={"default": "viewer"}, members=[]))
        settings = dict(issuer=issuer, client="demo", origin=origin, secret=secret, version="",
                        members=[dict(username="Alex", subject="stable-user-7", team="Reviewers")])
        config = api.action(owner, "account.oauth", settings)["oauth"]
        check(secret not in str(config) and secret not in (data / "access.json").read_text(),
              "Plaintext client credential found")

        def request(route, cookie="", expected=200):
            conn = http.client.HTTPConnection(api.address, timeout=15)
            try:
                headers = {"Origin": origin, "Cookie": cookie, "X-Zentauri": "1"}
                conn.request("GET" if cookie else "POST", "/api/oauth/"+route, headers=headers)
                response = conn.getresponse()
                check(response.status == expected, f"Unexpected OIDC status {response.status}")
                cookies = response.headers.get_all("Set-Cookie", [])
                return response.read(), cookies
            finally:
                conn.close()

        def begin(subject):
            response, cookies = request("start")
            check(len(cookies) == 1 and cookies[0].startswith("__Host-zta_oidc=")
                  and "Secure" in cookies[0] and "SameSite=Lax" in cookies[0], "Missing temporary cookie")
            location = json.loads(response)["url"]
            params = parse_qs(urlsplit(location).query)
            redirect = origin + "/api/oauth/callback"
            check(location.split("?")[0] == issuer + "/authorize"
                  and params["code_challenge_method"] == ["S256"]
                  and params["client_id"] == ["demo"] and params["response_type"] == ["code"]
                  and params["redirect_uri"] == [redirect] and "openid" in params["scope"][0].split(),
                  "Incorrect authorization request")
            code = secrets.token_urlsafe(24)
            pending[code] = dict(redirect=redirect, challenge=params["code_challenge"][0],
                                 subject=subject, nonce=params["nonce"][0])
            route = "callback?" + urlencode(dict(code=code, state=params["state"][0], iss=issuer))
            return route, cookies[0].split(";")[0]

        request(*begin("unmapped"), expected=403)
        callback, cookie = begin("stable-user-7")
        _, fresh = request(callback, cookie, expected=303)
        session = next(c.split(";")[0] for c in fresh if c.startswith("zentauri="))
        profile = api.session(session)["user"]
        check(profile["name"] == "Alex" and not profile["admin"]
              and profile["grants"] == {"default": "viewer"}, "Unexpected user mapping")
        request(callback, cookie, expected=403)
        print("PASS  local HTTPS discovery, PKCE, signed ID token, exact issuer subject and team mapping")
        request_in_flight = begin("stable-user-7")
        api.action(owner, "account.oauth", dict(disable=True, version=config["version"]))
        check(api.session(session)["user"] is None, "Disabling OIDC must revoke active sessions")
        request(*request_in_flight, expected=403)
        check(api.session(owner)["user"]["admin"], "Local administrator lost access")
        print("PASS  one-use login state, pending sign-in cancellation and session revocation")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="zt-issuer-") as work:
        run(Path(sys.argv[1]).resolve(strict=True), Path(work))
