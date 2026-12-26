"""Opt-in NVIDIA direct integration test with real Docker and a cached glibc image.

Run python3 -B scripts/test_gpu.py PATH_TO_ZENTAURI. Only test containers
tagged with this invocation's random label are changed and removed.
"""
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile

from test_kube import check, serve

IMAGE = "rust:1-bookworm"
CUDA = """
import ctypes as c
gpu, handle, ptr, size = c.CDLL("libcuda.so.1"), c.c_void_p(), c.c_uint64(), 4096
def check(rc):
    if rc:
        raise RuntimeError("CUDA error " + str(rc))
check(gpu.cuInit(0))
check(gpu.cuDevicePrimaryCtxRetain(c.byref(handle),0))
check(gpu.cuCtxSetCurrent(handle))
check(gpu.cuMemAlloc_v2(c.byref(ptr),c.c_size_t(size)))
check(gpu.cuMemsetD8_v2(ptr,42,c.c_size_t(size)))
buf=c.create_string_buffer(size)
check(gpu.cuMemcpyDtoH_v2(buf,ptr,c.c_size_t(size)))
if buf.raw != b'*'*size:
    raise RuntimeError("CUDA readback mismatch")
check(gpu.cuMemFree_v2(ptr))
"""


def test(binary, root):
    name = "zentauri-gpu-" + secrets.token_hex(12)
    label = "zentauri.gpu.test=" + name
    tools = root / "bin"
    tools.mkdir()
    (tools / "docker").symlink_to(shutil.which("docker"))
    plugin = Path.home() / ".docker/cli-plugins/docker-compose"
    if plugin.is_file():
        dest = root / ".docker/cli-plugins"
        dest.mkdir(parents=True)
        (dest / plugin.name).symlink_to(plugin)
    env = dict(PATH=os.defpath, HOME=str(root))

    def docker(*args, stdin=None):
        return subprocess.run(["docker", "--context", "default", *args], input=stdin, env=env, cwd=root,
                              text=True, stdout=subprocess.PIPE, check=True, timeout=60).stdout.strip()

    def owned():
        return docker("ps", "-aq", "--no-trunc", "--filter", "label=" + label).splitlines()

    def verify(cid):
        check(cid in owned(), "Unexpected container ID")
        device = docker("exec", cid, "nvidia-smi", "--query-gpu=name", "--format=csv,noheader")
        check(device, "Missing GPU")
        docker("exec", cid, "python3", "-c", CUDA)
        print("PASS  NVML + CUDA device memory write and read on", device, flush=True)

    check(not owned(), "Fixture collision")
    docker("image", "inspect", "-f", "{{.Id}}", IMAGE)
    try:
        with serve(binary, root) as api:
            def act(verb, **args):
                return api("action", dict(op="workload." + verb, context="default", args=args))

            def switch(cid, preset):
                check(cid in owned(), "Fixture missing")
                result = act("edit", id=cid, name=name, confirm=name, proof=act("inspect", id=cid)["proof"],
                             spec={"gpu": preset})
                return result["changed"][0]["id"]

            settings = dict(image=IMAGE, labels=label, network="none", readOnly=True, capDrop="ALL",
                            command=json.dumps(["sleep", "180"]), gpu="nvidia-direct")
            one = act("create", name=name, confirm=name, spec=settings, start=True, pull=False)["id"]
            verify(one)
            check(act("inspect", id=one)["spec"]["gpu"] == "nvidia-direct", "GPU preset lost")
            compose = act("compose", ids=[one])["yaml"]
            check("/dev/nvidia0" in compose and "libcuda.so.1" in compose, "Compose lost GPU resources")
            docker("compose", "-f", "-", "config", "--no-interpolate", "--quiet", stdin=compose)
            off = switch(one, "")
            check(off in owned(), "Replacement missing")
            config = json.loads(docker("inspect", off, "-f", "{{json .HostConfig}}"))
            check(not config.get("Devices") and not config.get("Mounts") and not config.get("DeviceRequests"),
                  "Preset removal left GPU resources")
            print("PASS  Compose export and removal of direct GPU access", flush=True)
            again = switch(off, "nvidia-direct")
            verify(again)
            check(act("inspect", id=again)["spec"]["gpu"] == "nvidia-direct", "Edit lost GPU setting")
            print("PASS  GPU assigned to an existing CPU-only container", flush=True)

        # Exercise the actual override emitted by the web editor. This service
        # has no network, published ports, persistent data or Docker socket.
        generator = Path(__file__).resolve().parents[1] / "web" / "gpuOverride.ts"
        js = "import {gpuOverride} from " + json.dumps(generator.as_uri()) + "; console.log(gpuOverride('worker'))"
        override = subprocess.check_output(["node", "--experimental-strip-types", "--input-type=module", "-e", js],
                                           text=True, timeout=10)
        service = dict(image=IMAGE, labels=[label], network_mode="none", read_only=True, cap_drop=["ALL"],
                       security_opt=["no-new-privileges:true"])
        (root / "compose.yaml").write_text(json.dumps({"services": {"worker": service}}))
        (root / "gpu.yaml").write_text(override)
        docker("compose", "-p", name, "-f", "compose.yaml", "-f", "gpu.yaml", "run", "--rm", "--no-deps",
               "--pull", "never", "worker", "python3", "-c", CUDA)
        print("PASS  Compose override and CUDA memory readback", flush=True)
    finally:
        for cid in owned():
            docker("rm", "-fv", cid)
        check(not owned(), "Test container cleanup failed")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="zentauri-gpu-") as work:
        test(Path(sys.argv[1]).resolve(), Path(work))
