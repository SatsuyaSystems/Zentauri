"""Verify local release images. Publishing requires --publish VERSION and a clean checkout."""
import argparse
import hashlib
import json
import os
import subprocess
import sys
import tomllib
import zipfile

from build_release import ROOT, CACHE, docker, fingerprint
from controller_update import REPO, SOURCE, OCI, version, image_version


def require(condition, reason):
    if not condition:
        raise SystemExit(reason)


def plan(tag):
    version(tag)
    require(docker("compose", "-f", "compose.ghcr.yaml", "config", "--images") == REPO + ":stable",
            "Check the download Compose file.")
    images = []
    for suffix in ("-agent", ""):
        local = "zentauri" + suffix + ":" + tag
        info = json.loads(docker("image", "inspect", local))[0]
        require(info["Os"] == "linux" and info["Architecture"] == "amd64", "Expected Linux amd64.")
        require(info["Config"]["Labels"].get(OCI + "source") == SOURCE, "Missing source label.")
        if suffix:
            stamp = json.loads(CACHE.read_text())
            require(stamp == {"id": info["Id"], "key": fingerprint("linux/amd64")},
                    "Build the matching agent first.")
        else:
            require(image_version(info) == tag, "Unexpected controller version.")
        images.append((info["Id"], REPO + suffix + ":" + tag))
    return images


def bundle(tag):
    version(tag)
    dest = ROOT / "target" / ("zentauri-" + tag + "-linux-amd64.zip")
    dest.parent.mkdir(exist_ok=True)
    guide = (ROOT / "docs/releases.md").read_text()
    guide = guide.replace("](setup.md)", "](" + SOURCE + "/blob/main/docs/setup.md)")
    guide = guide.replace("](operations.md)", "](" + SOURCE + "/blob/main/docs/operations.md)")
    guide = guide.replace("](backup.md)", "](" + SOURCE + "/blob/main/docs/backup.md)")
    guide = guide.replace("](../README.md)", "](" + SOURCE + "/blob/main/README.md)")
    guide = guide.replace("Obtain `compose.ghcr.yaml` from the [GitHub release](https://github.com/SatsuyaSystems/Zentauri/releases/latest). Save it as `compose.yaml` in a new directory.", "Extract the included `compose.yaml` into a new directory and open a terminal there.")
    compose = (ROOT / "compose.ghcr.yaml").read_text()
    installer = (ROOT / "install.sh").read_text()
    require("<<'ZENTAURI_COMPOSE'\n" + compose + "ZENTAURI_COMPOSE\n" in installer,
            "The installer and Compose download must match.")
    with zipfile.ZipFile(dest, "w") as archive:
        for name, content in [("README.md", guide), ("compose.yaml", compose), ("install.sh", installer)]:
            archive.writestr(zipfile.ZipInfo(name), content.encode())
    checksum = hashlib.sha256(dest.read_bytes()).hexdigest()
    dest.with_suffix(".zip.sha256").write_text(checksum + "  " + dest.name + "\n")
    print("Installer:", dest.name, checksum)


def manifest(ref, missing_ok=False):
    result = subprocess.run(["docker", "buildx", "imagetools", "inspect", ref,
                             "--format", "{{json .Manifest}}"], capture_output=True, text=True)
    if result.returncode:
        # Never interpret a denied request, network error or missing plugin as a free tag.
        if missing_ok and (ref + ": not found") in result.stderr:
            return None
        raise SystemExit("Cannot verify " + ref + ". Check GHCR access and Buildx.")
    return json.loads(result.stdout)["digest"]


def publish(tag, images):
    stable = REPO + ":stable"
    prior = manifest(stable, True)
    if prior:
        config = json.loads(docker("buildx", "imagetools", "inspect", REPO + "@" + prior,
                                   "--format", "{{json .Image}}"))
        require(version(image_version(config.get("linux/amd64", config))) < version(tag),
                "Stable is already at this version or newer.")
    digests = {}
    for image, ref in images:
        digest = manifest(ref, True)
        if not digest:
            docker("image", "tag", image, ref)
            subprocess.run(["docker", "push", ref], check=True)
            digest = manifest(ref)
        # Allows resuming an interrupted publish without rewriting a numbered tag.
        pinned = ref.split(":")[0] + "@" + digest
        docker("pull", pinned)
        require(docker("image", "inspect", "-f", "{{.Id}}", pinned) == image,
                "Numbered tag differs from the local build. Use a new version.")
        digests[ref] = digest
    require(manifest(stable, True) == prior, "Stable changed during publication. Review it.")
    digest = digests[REPO + ":" + tag]
    docker("buildx", "imagetools", "create", "--prefer-index=false", "--tag", stable, REPO + "@" + digest)
    require(manifest(stable) == digest, "Verify the stable digest before announcing the release.")
    print("Published", stable, digest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--publish", metavar="VERSION")
    args = parser.parse_args()
    tag = tomllib.loads((ROOT / "Cargo.toml").read_text())["package"]["version"]
    if args.publish is not None:
        require(args.publish == tag, "Supply the exact version from Cargo.toml.")
        require(not subprocess.check_output(["git", "status", "--porcelain"], cwd=ROOT),
                "Review and commit the release before publishing.")
        subprocess.run([sys.executable, "-B", "scripts/build_release.py"], cwd=ROOT, check=True,
                       env={**os.environ, "DOCKER_DEFAULT_PLATFORM": "linux/amd64"})
    images = plan(tag)
    bundle(tag)
    for image, ref in images:
        print(ref, image)
    if args.publish is not None:
        publish(tag, images)
    else:
        print("Dry run. No upload. Final promotion:", REPO + ":stable")
