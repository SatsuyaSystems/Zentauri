"""Registry browser unit tests. No credentials, registry or Docker daemon required."""
from email.message import Message
import json
from unittest import TestCase, main
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

import connectors


class RegistryTests(TestCase):
    def test_pagination_never_follows_links(self):
        names = [f"image-{i:04d}" for i in range(613)]
        endpoints = []

        def page(endpoint, headers):
            self.assertEqual(headers, {})
            endpoints.append(endpoint)
            parts = urlsplit(endpoint)
            self.assertEqual(parts.netloc, "localhost:5000")
            query = parse_qs(parts.query)
            offset = names.index(query["last"][0])+1 if "last" in query else 0
            return json.dumps({"repositories": names[offset:offset+100]}), {
                "Link": '<https://other.invalid/private>; rel="next"' if offset<600 else ""
            }

        with patch.object(connectors, "registry_request", side_effect=page):
            collected = []
            cursor = ""
            for _ in range(7):
                data = connectors.browse({"host": "localhost:5000", "repo": "", "last": cursor})
                collected.extend(data["items"])
                cursor = data["next"]
            self.assertEqual(cursor, "")
            self.assertEqual(collected, names)

    def test_copy_preserves_manifest_and_rejects_replacement(self):
        raw = b'{"schemaVersion":2, "manifests":[]}'
        meta = Message()
        meta["Content-Type"] = connectors.MANIFESTS[-1]
        args = {"host": "localhost:5000", "repo": "app", "mode": "local.registryTag",
                "source": "build", "target": "release"}
        missing = HTTPError("", 404, "", {}, None)
        with patch.object(connectors, "registry_request", side_effect=[missing, (raw,meta), (b"",meta), (raw,meta)]) as api:
            self.assertTrue(connectors.browse(args)["created"])
            endpoint, headers, method, body = api.call_args_list[2].args
            self.assertEqual(endpoint, "http://localhost:5000/v2/app/manifests/release")
            self.assertEqual(headers["If-None-Match"], "*")
            self.assertEqual(method, "PUT")
            self.assertEqual(body, raw)
        with patch.object(connectors, "registry_request", return_value=(b"",meta)) as api:
            self.assertTrue(connectors.browse(args)["exists"])
            self.assertEqual(api.call_count, 1)

    def test_test_access_does_not_return_private_material(self):
        with patch.object(connectors, "auth", return_value={"Authorization":"Basic secret"}), \
             patch.object(connectors, "registry_request", side_effect=HTTPError("", 401, "secret", {}, None)):
            output = connectors.browse({"host": "example.invalid", "repo":"", "mode":"local.registryTest"})
            self.assertFalse(output["ok"])
            self.assertNotIn("secret", json.dumps(output))


if __name__ == "__main__":
    main()
