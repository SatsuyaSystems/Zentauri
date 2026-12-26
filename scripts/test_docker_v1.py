"""Opt-in local Docker tests. No pulls, external loads, privileged containers or global cleanup."""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile
import time

from test_kube import serve


SCANNER = """
import os, json, socket, sys
from pathlib import Path
assert os.environ.get("TRIVY_DISABLE_TELEMETRY")=="true"
assert not os.environ.get("DOCKER_CONFIG")
assert Path("image.tar").stat().st_size>10000
assert sys.argv[1:4]==["image","--input","image.tar"]
assert all(key in sys.argv for key in ["--offline-scan","--skip-db-update","--skip-java-db-update"])
for family in (socket.AF_UNIX, socket.AF_INET):
    try:
        socket.socket(family)
    except PermissionError:
        pass
    else:
        raise AssertionError("Scanner should not be able to open sockets.")
issue = dict(Severity="HIGH",VulnerabilityID="CVE-TEST",PkgName="fixture",Description="fixture-private")
print(json.dumps(dict(SchemaVersion=2,Results=[dict(Class="os-pkgs",Vulnerabilities=[issue])])))
"""


def test(binary, root, gpu):
    tools = root / "bin"
    tools.mkdir()
    (tools / "docker").symlink_to(shutil.which("docker"))
    env = dict(PATH=os.defpath, HOME=str(root))
    prefix = "zt-local-v1-" + secrets.token_hex(10)
    label = "docker.fixture=" + prefix

    def docker(*args):
        return subprocess.run(["docker", "--context", "default", *args], env=env, cwd=root,
                              text=True, capture_output=True, check=True, timeout=60).stdout.strip()

    def owned(kind):
        return docker(kind, "ls", *(["--all"] if kind == "container" else []),
                      "--filter", "label=" + label, "--format", "{{.Name}}" if kind == "volume" else "{{.ID}}").splitlines()

    image = docker("image", "inspect", "--format", "{{.Id}}", "node:24-bookworm-slim")
    assert image.startswith("sha256:")
    kinds = ("container", "network", "volume")
    assert all(not owned(k) for k in kinds)
    scanner = root / "trivy-fixture"
    cache = root / "offline-db"
    with serve(binary, root, ZENTAURI_TRIVY_BINARY=str(scanner), ZENTAURI_TRIVY_CACHE=str(cache)) as api:
        def act(op, expected=200, **args):
            return api("action", dict(op=op, args=args, context="default"), expected)

        try:
            net = prefix + "-net"
            vol = prefix + "-volume"
            name = prefix + "-one"
            duplicate = prefix + "-copy"
            subnet = "fd" + secrets.token_hex(1) + ":" + secrets.token_hex(2) + "::"
            act("local.network", name=net, driver="bridge", labels=label, ipv6=True, internal=True,
                subnet6=subnet+"0/64", gateway6=subnet+"1", excludes6="reserved=" + subnet + "7",
                options="com.docker.network.driver.mtu=1420")
            network = json.loads(docker("network","inspect",net))[0]
            assert network["Options"]["com.docker.network.driver.mtu"] == "1420"
            assert any(n.get("AuxiliaryAddresses",{}).get("reserved")==subnet+"7" for n in network["IPAM"]["Config"])
            act("local.volume", name=vol, mode="tmpfs", size="16", permissions="700", labels=label)
            act("local.volume", 400, name=vol, mode="local")
            volume = json.loads(docker("volume","inspect",vol))[0]
            assert volume["Options"]["type"]=="tmpfs" and "size=16m" in volume["Options"]["o"]
            spec = dict(image=image, labels=label, network=net, readOnly=True, memory="96", memoryReservation="32",
                        extraHosts="sample=192.0.2.5", runtime="runc", sysctls="net.ipv4.ip_forward=1",
                        shmSize="22", noNewPrivileges=True, capDrop="ALL")
            one = act("workload.create", name=name, confirm=name, spec=spec, start=False)["id"]
            inspected = act("workload.inspect", id=one)
            assert inspected["spec"]["shmSize"]=="22" and inspected["spec"]["memoryReservation"]=="32"
            clone = act("workload.duplicate", id=one, proof=inspected["proof"], name=duplicate, confirm=duplicate,
                        start=False, spec=dict(shmSize="14"))["id"]
            config=json.loads(docker("container","inspect",clone))[0]["HostConfig"]
            assert config["ShmSize"]==14*1048576 and config["MemoryReservation"]==32*1048576
            assert config["ExtraHosts"]==["sample:192.0.2.5"] and config["Sysctls"]["net.ipv4.ip_forward"]=="1"
            assert config["Privileged"] is False and "no-new-privileges:true" in config["SecurityOpt"]
            assert "pci" in act("local.hardware")
            assert "gpus" in act("local.gpus")
            detail = act("local.explore",imageId=image)
            assert detail["id"] == image and detail["layers"] and detail["historyAvailable"]
            assert any(row["size"] for row in detail["history"]),detail["history"][:2]
            assert "CreatedBy" not in json.dumps(detail)
            assert act("local.scannerStatus")["ready"] is False
            act("local.scanImage",400,imageId=image,confirm=image)
            scanner.write_text("#!" + sys.executable + "\n" + SCANNER)
            scanner.chmod(0o700)
            database = cache / "db"
            database.mkdir(parents=True)
            (database/"metadata.json").write_text(json.dumps({"UpdatedAt":"2026-02-01T10:00:00Z"}))
            (database/"trivy.db").write_bytes(b"fixture database")
            assert act("local.scannerStatus")["ready"] is True
            act("local.scanImage",400,imageId=image,confirm="different")
            report=act("local.scanImage",imageId=image,confirm=image)
            assert report["total"]==1 and report["findings"][0]["id"]=="CVE-TEST"
            assert "fixture-private" not in json.dumps(report)
            assert not list((root/"state").glob(".scan-*"))
            print("Verified image history, offline scanner fixture, socket isolation and archive cleanup")
            if gpu:
                session = act("local.gpuTest",mode="direct",confirm="TEST GPU")["session"]
                try:
                    for _ in range(10):
                        time.sleep(.5)
                        status=act("local.gpus")
                        if status["gpus"]:
                            break
                    assert status["running"] and status["session"]==session and status["gpus"][0]["uuid"].startswith("GPU-")
                    assert status["gpus"][0]["total"]>0
                    print("Verified isolated device test with live NVIDIA metrics")
                finally:
                    act("local.gpuStop",session=session)
        finally:
            for kind in kinds:
                for target in owned(kind):
                    docker(kind,"rm",target)
                assert not owned(kind)
    print("Docker v1 fixtures verified and removed")


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as root:
        test(Path(sys.argv[1]).resolve(), Path(root), "--gpu" in sys.argv)
