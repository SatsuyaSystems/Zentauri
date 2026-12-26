"""Offline release checks. No Docker or registry writes."""
import os
import unittest
from unittest.mock import patch, call
import controller_update as update
import publish_release as release

DIGEST = "sha256:" + "f" * 64
IMAGE = {"config": {"Labels": {update.OCI + "version": "1.10.0", update.OCI + "source": update.SOURCE,
                               "io.zentauri.protected": "true"}}}
MANIFEST = {"digest": DIGEST}


class Releases(unittest.TestCase):
    def test_local_does_not_contact_registry(self):
        with patch.dict(os.environ, {"ZENTAURI_VERSION": "1.0.0"}, clear=True), patch.object(update, "remote") as remote:
            self.assertFalse(update.action("controller.status", {})["enabled"])
            for op in ("check", "install"):
                with self.assertRaises(update.Refused):
                    update.action("controller." + op, {})
            remote.assert_not_called()

    def test_resolution(self):
        for current, available in [("1.9.9", True), ("1.10.0", False), ("2.0.0", False)]:
            with patch.object(update, "remote", side_effect=[MANIFEST, IMAGE, MANIFEST]) as remote:
                self.assertEqual(update.resolve(current)["available"], available)
                self.assertEqual(remote.call_args_list, [call(":stable", "Manifest"), call("@" + DIGEST, "Image"),
                                                         call(":1.10.0", "Manifest")])

    def test_wrong_labels_digest_and_stale_review(self):
        for steps in [[{"digest": "latest"}], [MANIFEST, {"config": {"Labels": {}}}],
                      [MANIFEST, IMAGE, {"digest": "sha256:" + "1" * 64}]]:
            with patch.object(update, "remote", side_effect=steps), self.assertRaises(update.Refused):
                update.resolve("1.0.0")
        with self.assertRaises(update.Refused):
            update.launch("1.0.0", {"target": "1.7.0", "digest": DIGEST},
                          {"available": True, "target": "1.7.1", "digest": DIGEST})
        for bad in ["latest", "1.0", "-1.0.2", "01.2.3", "1.2.3rc", "1.2.3\n"]:
            with self.assertRaises(update.Refused):
                update.version(bad)

    def test_publish_last_and_block_mismatched_images(self):
        plan = [("a", update.REPO + "-agent:1.7.0"), ("c", update.REPO + ":1.7.0")]
        with (patch.object(release, "manifest", side_effect=[None, None, DIGEST, None, DIGEST, None, DIGEST]),
              patch.object(release, "docker", side_effect=[None, "", "a", None, "", "c", None]) as run,
              patch.object(release.subprocess, "run") as push, patch("builtins.print")):
            release.publish("1.7.0", plan)
            self.assertEqual([c.args[0][-1] for c in push.call_args_list], [x[1] for x in plan])
            self.assertEqual(run.call_args.args[-2:], (update.REPO + ":stable", update.REPO + "@" + DIGEST))
        with (patch.object(release, "manifest", side_effect=[None, DIGEST]),
              patch.object(release, "docker", return_value="other") as run,
              patch.object(release.subprocess, "run") as push, self.assertRaises(SystemExit)):
            release.publish("1.7.0", plan)
        push.assert_not_called()
        self.assertNotIn("create", str(run.call_args_list))


if __name__ == "__main__":
    unittest.main()
