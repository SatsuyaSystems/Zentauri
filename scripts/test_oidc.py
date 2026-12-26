"""Private, synthetic OIDC issuer for test_gateway.py --oidc-e2e only."""

from base64 import b64encode, urlsafe_b64encode
from contextlib import contextmanager
import hashlib
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler
import json
import secrets
from socketserver import UnixStreamServer
from threading import Thread
import time
from urllib.parse import parse_qs, urlencode, urlsplit


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def b64(data):
    return urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def encode(value):
    return b64(json.dumps(value, separators=(",", ":")).encode())


@contextmanager
def provider(root, issuer, origin):
    # Imported only for this opt-in test. No key files or external endpoints.
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding, rsa

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_numbers()
    jwk = dict(kty="RSA", use="sig", alg="RS256", kid="test",
               n=b64(public.n.to_bytes(256, "big")), e=b64(public.e.to_bytes(3, "big")))
    callback = origin + "/oauth2/callback"
    secret = (root / "identity/client-secret").read_text()
    basic = "Basic " + b64encode(("fixture:" + secret).encode()).decode()
    pending, sessions = {}, {}

    def authorize(location, groups):
        # Simulate the IdP consent screen locally, without following a supplied URL.
        params = parse_qs(urlsplit(location).query)
        check(location.split("?")[0] == issuer + "/authorize"
              and params.get("client_id") == ["fixture"]
              and params.get("response_type") == ["code"]
              and params.get("redirect_uri") == [callback]
              and params.get("code_challenge_method") == ["S256"]
              and {"openid", "email", "groups"} <= set(params["scope"][0].split()),
              "Incorrect authorization request")
        code = secrets.token_urlsafe(32)
        pending[code] = (params["nonce"][0], params["code_challenge"][0], groups)
        return "/oauth2/callback?" + urlencode(dict(code=code, state=params["state"][0]))

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass  # Never log OAuth credentials.

        def reply(self, body, status=200):
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/keys":
                self.reply({"keys": [jwk]})
            elif self.path == "/userinfo" and self.headers.get("Authorization") in sessions:
                self.reply(sessions[self.headers["Authorization"]])
            else:
                self.reply({"error": "invalid_request"}, 400)

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            if self.path != "/token" or not 0 < length < 8192:
                return self.reply({"error": "invalid_request"}, 400)
            params = parse_qs(self.rfile.read(length).decode(), max_num_fields=16)
            client = (self.headers.get("Authorization") == basic
                      or (params.get("client_id") == ["fixture"]
                          and params.get("client_secret") == [secret]))
            grant = pending.pop(params.get("code", [""])[0], None)
            verifier = params.get("code_verifier", [""])[0].encode()
            if not (client and grant and params.get("grant_type") == ["authorization_code"]
                    and params.get("redirect_uri") == [callback]
                    and verifier and b64(hashlib.sha256(verifier).digest()) == grant[1]):
                return self.reply({"error": "invalid_grant"}, 400)

            now = int(time.time())
            claims = dict(sub="casey", preferred_username="casey", email="casey@example.invalid",
                          email_verified=True, groups=grant[2])
            header = encode(dict(alg="RS256", typ="JWT", kid=jwk["kid"]))
            payload = encode(dict(claims, iss=issuer, aud="fixture", iat=now, exp=now + 300, nonce=grant[0]))
            message = header + "." + payload
            signature = key.sign(message.encode(), padding.PKCS1v15(), hashes.SHA256())
            access = secrets.token_urlsafe(32)
            sessions["Bearer " + access] = claims
            self.reply(dict(access_token=access, token_type="Bearer", expires_in=300,
                            id_token=message + "." + b64(signature)))

    # NGINX terminates HTTPS on the internal network. Only the issuer container
    # sees this read-only directory. The host opens no additional TCP listener.
    folder = root / "issuer"
    folder.mkdir(mode=0o700)
    path = folder / "http.sock"
    with UnixStreamServer(str(path), Handler) as server:
        path.chmod(0o600)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield authorize
        finally:
            server.shutdown()
            thread.join()


def verify_login(request, authorize, setup_code):
    def cookie(headers, name):
        jar = SimpleCookie()
        for field in headers.get_all("Set-Cookie", []):
            jar.load(field)
        item = jar.get(name)
        check(item and item.value and item["secure"] and item["httponly"], "Missing secure " + name)
        return name + "=" + item.value

    def sign_in(groups):
        status, headers, _ = request("/oauth2/start")
        check(status == 302, "Missing authorization redirect")
        csrf = cookie(headers, "_oauth2_proxy_csrf")
        callback = authorize(headers["Location"], groups)
        status, headers, _ = request(callback, headers={"Cookie": csrf})
        check(status == 302 and headers.get("Location") == "/", f"OIDC callback failed, HTTP {status}")
        return cookie(headers, "_oauth2_proxy")

    oauth = sign_in(["other", "ops"])
    status, headers, _ = request("/api/auth", dict(method="setup", username="tester", code=setup_code,
                                                  password=secrets.token_hex(24)), {"Cookie": oauth})
    check(status == 200, "Administrator setup failed behind gateway")
    admin = {"Cookie": oauth + "; " + cookie(headers, "zentauri")}
    team = dict(name="Ops", members=[], grants={"default": "viewer"})
    check(request("/api/action", dict(op="team.save", args=team), admin)[0] == 200, "Team creation failed")

    # A browser must be unable to choose the asserted username or groups.
    spoof = {"X-Zentauri-User": "tester", "X-Zentauri-Groups": "unauthorized"}
    status, headers, _ = request("/api/sso", {}, dict(spoof, Cookie=oauth))
    check(status == 200, f"Mapped SSO sign-in failed, HTTP {status}")
    app = cookie(headers, "zentauri")
    member = {"Cookie": oauth + "; " + app}
    status, _, data = request("/api/session", headers=member)
    user = json.loads(data)["user"]
    check(status == 200 and user["name"] == "casey" and user["provider"] == "proxy.fixture"
          and user["admin"] is False and user["grants"] == team["grants"], "Incorrect mapped identity or grants")
    check(request("/api/action", {"op": "user.list"}, member)[0] == 403,
          "Mapped viewer could list the access directory")

    def members():
        status, _, data = request("/api/action", {"op": "user.list"}, admin)
        check(status == 200, "Unable to inspect memberships")
        return json.loads(data)["teams"][0]["members"]

    check(members() == ["casey"], "Mapped team membership missing")
    print("PASS  OIDC code exchange, PKCE verifier, callback, signed identity and mapped viewer access")

    removed = sign_in(["other"])
    changed = {"Cookie": removed + "; " + app, "X-Zentauri-Groups": "ops"}
    check(json.loads(request("/api/session", headers=changed)[2])["user"] is None,
          "Session retained access under changed group claims")
    check(request("/api/sso", {}, changed)[0] == 403 and members() == [],
          "Unmapped sign-in accepted or former membership retained")
    check(json.loads(request("/api/session", headers=member)[2])["user"] is None,
          "Revoked session remained active")
    print("PASS  client header stripping, unmapped group rejection and prior session revocation")
