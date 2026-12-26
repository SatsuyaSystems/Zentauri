"""Loopback-only OCI tag lifecycle tests. Optionally pass the native Zentauri binary."""
import hashlib
import json
import secrets
import sys
import tempfile
import threading
import unittest
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import connectors

BINARY = Path(sys.argv.pop(1)).resolve() if len(sys.argv) > 1 and not sys.argv[1].startswith('-') else None
MANIFEST = b'{"schemaVersion":2,"manifests":[]}'
ROOT = "/v2/team/app/manifests/"


def digest(body):
    return "sha256:" + hashlib.sha256(body).hexdigest()


@contextmanager
def fixture(capability="ok"):
    tags = {"source": MANIFEST, "shared": MANIFEST}
    writes = []

    class Registry(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def respond(self, status, **headers):
            self.send_response(status)
            for name, value in headers.items():
                self.send_header(name, value)
            self.end_headers()

        def do_OPTIONS(self):
            self.respond(200, Allow="HEAD, GET, PUT" + ("" if capability == "unsupported" else ", DELETE"))

        def do_HEAD(self):
            body = tags.get(self.path.removeprefix(ROOT))
            if body is None:
                return self.respond(404)
            value = digest(body)
            etag = '"' + value + '"'
            if self.headers.get("If-Match",etag) != etag and capability != "ignored":
                return self.respond(412)
            self.respond(200, **{"Content-Type": "application/vnd.oci.image.index.v1+json",
                                 "Docker-Content-Digest": value if capability != "bad-digest" else digest(b""),
                                 "ETag": etag})
            if self.command == "GET":
                self.wfile.write(body)

        do_GET = do_HEAD

        def do_PUT(self):
            writes.append(("PUT", self.path, self.headers.get("If-None-Match")))
            tag = self.path.removeprefix(ROOT)
            if tag in tags or self.headers.get("If-None-Match") != "*":
                return self.respond(412)
            tags[tag] = self.rfile.read(int(self.headers["Content-Length"]))
            if capability == "race":
                tags["source"] = MANIFEST + b" "
            self.respond(201)

        def do_DELETE(self):
            writes.append(("DELETE", self.path, self.headers.get("If-Match")))
            if capability == "denied":
                return self.respond(403)
            if self.path != ROOT+"source" or self.headers.get("If-Match") != '"' + digest(tags["source"]) + '"':
                return self.respond(412)
            del tags["source"]
            self.respond(202)

    with ThreadingHTTPServer(("127.0.0.1", 0), Registry) as server:
        thread = threading.Thread(target=server.serve_forever, args=(.02,))
        thread.start()
        try:
            yield dict(host=f"127.0.0.1:{server.server_port}", repo="team/app", source="source",
                       action="rename", target="new", mode="local.registryReview"), tags, writes
        finally:
            server.shutdown()
            thread.join()


class Tests(unittest.TestCase):
    def test_change_keeps_shared_tag(self):
        for rename in (True, False):
            with fixture() as (args, tags, writes):
                if not rename:
                    args.update(action="remove",target="")
                preview = connectors.browse(args)
                self.assertEqual(preview, {"digest": digest(MANIFEST)})
                self.assertFalse(writes)
                result = connectors.browse(dict(args, **preview, mode="local.registryRename" if rename else "local.registryRemove"))
                self.assertTrue(result["removed"])
                self.assertEqual(tags, {"shared": MANIFEST, **({"new": MANIFEST} if rename else {})})
                self.assertEqual(writes, ([("PUT",ROOT+"new","*")] if rename else [])
                                 + [("DELETE",ROOT+"source",'"'+digest(MANIFEST)+'"')])

    def test_refuse_unsupported_and_invalid_tags(self):
        for option in ("unsupported","ignored","bad-digest"):
            with fixture(option) as (args, tags, writes):
                self.assertFalse(connectors.browse(args)["ok"])
                self.assertFalse(writes)
        with fixture() as (args, tags, writes):
            for source in (digest(MANIFEST), "a"*64, "../source"):
                self.assertFalse(connectors.browse(dict(args,source=source))["ok"])
            self.assertFalse(connectors.browse(dict(args,target="shared"))["ok"])
            preview = connectors.browse(args)
            tags["source"] += b" "
            self.assertFalse(connectors.browse(dict(args,**preview,mode="local.registryRename"))["ok"])
            self.assertFalse(writes)

    def test_partial_rename(self):
        for option in ("race","denied"):
            with fixture(option) as (args, tags, writes):
                preview = connectors.browse(args)
                result = connectors.browse(dict(args, **preview, mode="local.registryRename"))
                self.assertFalse(result["ok"])
                self.assertIn("permission denied" if option == "denied" else "No deletion", result["status"])
                self.assertEqual(set(tags), {"source", "new", "shared"})
                self.assertEqual(len(writes), 2 if option == "denied" else 1)

    @unittest.skipUnless(BINARY, "pass the native binary for API coverage")
    def test_api(self):
        from test_local import sandbox
        with tempfile.TemporaryDirectory() as d, sandbox(BINARY,Path(d)) as address:
            headers = {"Origin":"http://"+address,"X-Zentauri":"1","Content-Type":"application/json"}

            def post(route, data, expected=200):
                with closing(HTTPConnection(address,timeout=10)) as client:
                    client.request("POST","/api/"+route,json.dumps(data),headers)
                    response = client.getresponse()
                    body = response.read()
                    self.assertEqual(response.status, expected, body[:160])
                    if route == "auth":
                        headers["Cookie"] = response.getheader("Set-Cookie").split(";")[0]
                    elif expected == 200:
                        return json.loads(body)

            def action(op, args, expected=200):
                return post("action", dict(op="local.registry"+op,context="default",args=args), expected)

            post("auth",dict(method="setup", username="owner", password=secrets.token_hex(18),
                             code=(Path(d)/"state/setup-token").read_text().strip()))
            with fixture() as (args, tags, writes):
                args.pop("mode")
                args["name"] = args.pop("host")
                review = action("Review",args)
                self.assertEqual(review["digest"],digest(MANIFEST))
                args["proof"] = review["proof"]
                action("Rename",args,400)
                args["confirm"] = args["name"]+"/team/app:source"
                action("Rename",dict(args,target="forged"),400)
                self.assertFalse(writes)
                args["proof"] = action("Review",args)["proof"]
                self.assertTrue(action("Rename",args)["removed"])
                action("Rename",args,400)
                self.assertEqual(tags,{"shared":MANIFEST,"new":MANIFEST})


if __name__ == "__main__":
    unittest.main()
