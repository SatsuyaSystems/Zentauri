"""Exercise release decisions without changing images, sources or Docker state."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import build_release as release


class AgentRelease(unittest.TestCase):
    def test_build_inputs_and_retag(self):
        image = "sha256:" + "a" * 64
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            agent = root / "agent"
            (agent / "src").mkdir(parents=True)
            inputs = ["Dockerfile", ".dockerignore", "Cargo.toml", "Cargo.lock", "src/main.rs"]
            for name in inputs:
                (agent / name).write_text(name)
            with (patch.object(release, "AGENT", agent),
                  patch.object(release, "CACHE", root / "stamp.json"),
                  patch.object(release, "build") as build,
                  patch.object(release, "docker", return_value=image) as docker,
                  patch.dict(release.os.environ, DOCKER_DEFAULT_PLATFORM="linux/amd64")):
                release.sync_agent("1.0.0")
                build.assert_called_once_with(agent, "zentauri-agent:1.0.0")
                build.reset_mock()
                release.sync_agent("1.0.1")
                build.assert_not_called()
                docker.assert_called_with("image", "tag", image, "zentauri-agent:1.0.1")
                for name in inputs:
                    (agent / name).write_text("new input")
                    release.sync_agent("1.0.2")
                    build.assert_called_once_with(agent, "zentauri-agent:1.0.2")
                    build.reset_mock()
                release.os.environ["DOCKER_DEFAULT_PLATFORM"] = "linux/arm64"
                release.sync_agent("1.0.3")
                build.assert_called_once()
                build.reset_mock()
                docker.side_effect = [release.subprocess.CalledProcessError(1, "inspect"), image]
                release.sync_agent("1.0.4")
                build.assert_called_once()


if __name__ == "__main__":
    unittest.main()
