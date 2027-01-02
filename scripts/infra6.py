"""Read local metrics and validate whole Compose projects using disposable clones."""
import json
from pathlib import Path
import re
import secrets
import sys
import time
from urllib.parse import quote

sys.path.insert(0,str(Path(__file__).resolve().parent))
import operations
import recovery as rec
from recovery import require, Problem
import upgrade_lab as lab


def telemetry(cid):
    require(lab.ID.fullmatch(cid), lab.STALE)
    base = "containers/" + cid
    c = rec.api(base + "/json")
    state = c["State"]
    result = dict(oom=state.get("OOMKilled"), running=state["Running"],
                  status=state["Status"], limit=c["HostConfig"].get("Memory"), processes=[])
    if not state["Running"]:
        return result
    stats = rec.api(base + "/stats?stream=false&one-shot=true")
    memory = stats.get("memory_stats", {})
    fields = memory.get("stats", {})
    result["memory"] = dict(usage=memory.get("usage"), peak=memory.get("max_usage"),
                            anon=fields.get("anon",fields.get("total_rss")),
                            file=fields.get("file",fields.get("total_cache")),
                            kernel=fields.get("kernel"), swap=fields.get("total_swap"))
    result["io"] = [{"device":f"{item['major']}:{item['minor']}", "op":item["op"].lower(), "bytes":item["value"]}
                    for item in stats.get("blkio_stats",{}).get("io_service_bytes_recursive") or []
                    if item["op"].lower() in ("read","write")][:128]
    try:
        # Docker top uses the host's ps. Never request command-line arguments.
        output = rec.docker("top",cid,"-eo","pid,pcpu,rss,comm")
        for line in output.splitlines()[1:]:
            parts = line.split(None,3)
            if len(parts)==4 and re.fullmatch(r"[0-9]+(?:[.,][0-9]+)?",parts[1]):
                result["processes"].append(dict(pid=int(parts[0]),cpu=float(parts[1].replace(",",".")),
                                               rss=int(parts[2])*1024,name=parts[3][:80]))
        result["processes"] = sorted(result["processes"],key=lambda p:-p["cpu"])[:100]
    except Exception:
        result["processes"] = []
    return result


def catalog(stack):
    require(isinstance(stack,str) and re.fullmatch("[a-z0-9][a-z0-9_-]{0,62}",stack), "Select a Compose project.")
    project = "com.docker.compose."
    ids = sorted(row["Id"] for row in rec.api("containers/json?all=1")
                 if (row.get("Labels") or {}).get(project+"project")==stack)
    require(1<=len(ids)<=4, "Select a project with one to four services.")
    services,proof = {},[]
    for cid in ids:
        require(lab.ID.fullmatch(cid),lab.STALE)
        c = rec.api("containers/"+cid+"/json")
        cfg, host, state = c["Config"], c["HostConfig"], c["State"]
        labels = cfg.get("Labels") or {}
        service = labels.get(project+"service","")
        require(c["Id"]==cid and state["Running"] and not state["Paused"]
                and not host.get("Privileged") and not host.get("AutoRemove") and not host.get("Devices")
                and host.get("NetworkMode") not in ("host","none") and not host.get("NetworkMode","").startswith("container:")
                and not (set(labels) & {"com.docker.swarm.service.id","com.docker.swarm.service.name","io.zentauri.protected"})
                and labels.get(project+"oneoff","").lower()!="true" and labels.get(project+"project")==stack
                and re.fullmatch("[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}",service) and service not in services,
                "Choose a running, unprotected project with one container per service and private networking.")
        ref = cfg["Image"]
        require(re.fullmatch(r"[\w/:@.\-]{1,512}",ref) and ".." not in ref,lab.STALE)
        image = rec.api("images/"+quote(ref,safe="/:@")+"/json")
        meta = image["Config"].get("Labels") or {}
        require(lab.DIGEST.fullmatch(image["Id"]) and not rec.protected(meta), lab.STALE)
        dependencies = sorted({s.split(":")[0] for s in labels.get(project+"depends_on","").split(",") if s})
        db = bool(re.search(r"postgres|mongo|mysql|mariadb|redis|mssql|cassandra|cockroach|influx|clickhouse|elastic|valkey",
                            ref,re.I))
        source = meta.get("org.opencontainers.image.source","")
        publisher = re.fullmatch(r"https://github\.com/([a-zA-Z0-9_-]+)/([a-zA-Z0-9_.-]+?)(?:\.git)?/?",source)
        releases = ("https://github.com/"+publisher[1]+"/"+publisher[2]+"/releases"
                    if publisher and publisher[2] not in {".",".."} else "")
        row = dict(releases=releases,id=cid,name=c["Name"].lstrip("/"),image=image["Id"],current=c["Image"],
                   service=service,ref=ref,dependencies=dependencies,database=db,
                   version=meta.get("org.opencontainers.image.version","")[:80],
                   notes=meta.get("org.opencontainers.image.description","")[:512],
                   revision=meta.get("org.opencontainers.image.revision","")[:64],
                   mounts=len(c["Mounts"]),health=bool(cfg.get("Healthcheck")))
        services[service] = (row,c,image)
        proof.append([row,state["StartedAt"],host,cfg,sorted(c["Mounts"],key=lambda v:v["Destination"])])
    # A missing dependency, e.g. a stopped optional service, is never silently ignored.
    ordered = {}
    while services:
        ready = [key for key,v in services.items() if set(v[0]["dependencies"])<=ordered.keys()]
        require(ready,"Resolve missing or cyclic service dependencies before testing.")
        for key in ready:
            ordered[key] = services.pop(key)
    return dict(stack=stack,members=[v[0] for v in ordered.values()],proof=rec.digest(proof)),ordered


def ready(cid,image):
    c = rec.api("containers/"+cid+"/json")
    state = c["State"]
    require(state["Running"] and not c["RestartCount"] and c["Image"]==image,
            "A candidate stopped, restarted or changed image.")
    return not state.get("Health") or state["Health"]["Status"]=="healthy"


def trial(args):
    report,services = catalog(args["stack"])
    require(args.get("confirm")==report["stack"] and args.get("proof")==report["proof"]
            and args.get("copy") is True, "Review the current project and approve the temporary copy.")
    net = "zentauri-trial-"+secrets.token_hex(10)
    isolation = "com.docker.network.bridge.gateway_mode_ipv4"
    netid = rec.api("networks/create",dict(Name=net,Internal=True,Driver="bridge",Options={isolation:"isolated"},
                                          Labels={"io.zentauri.protected":"true"}))["Id"]
    require(lab.ID.fullmatch(netid),lab.BROKEN)
    budget = [0,0]
    clones = {}
    try:
        n = rec.api("networks/"+netid)
        require(n["Internal"] and n["Name"]==net and n["Options"].get(isolation)=="isolated"
                and not any(pool.get("Gateway") for pool in n["IPAM"]["Config"] or []),
                "Docker needs support for isolated internal bridges without a host gateway.")
        for service,(row,c,image) in services.items():
            body,mounts = lab.clone_body(c,image,args)
            body["HostConfig"]["NetworkMode"] = net
            body["NetworkingConfig"] = {"EndpointsConfig":{net:{"Aliases":[service]}}}
            cid = rec.api("containers/create",body)["Id"]
            require(lab.ID.fullmatch(cid),lab.BROKEN)
            clones[service] = cid
            clone = rec.api("containers/"+cid+"/json")
            host = clone["HostConfig"]
            require(host["NetworkMode"]==net and not host["Privileged"] and not host.get("PortBindings")
                    and all(m["Type"]=="tmpfs" for m in clone["Mounts"]),lab.BROKEN)
            lab.command("start",cid)
            for path in mounts:
                lab.stream(row["id"],cid,path,budget)
        start = time.monotonic()
        for service,cid in clones.items():
            for dependency in services[service][0]["dependencies"]:
                while not ready(clones[dependency],services[dependency][0]["image"]):
                    require(time.monotonic()-start<45,"A dependency did not become healthy.")
                    time.sleep(1)
            lab.command("exec",cid,"touch","/tmp/.start")
        time.sleep(5)
        while not all(ready(cid,services[key][0]["image"]) for key,cid in clones.items()):
            require(time.monotonic()-start<60,"A service did not become healthy within the test window.")
            time.sleep(1)
        require(catalog(report["stack"])[0]["proof"]==report["proof"],lab.STALE)
        return dict(report,passed=True,copied=budget[0],message="All isolated processes stayed up and reported health checks passed.")
    finally:
        cleanup = []
        for cid in reversed(list(clones.values())):
            try:
                lab.command("rm","-fv",cid)
            except Exception:
                cleanup.append(cid[:12])
        try:
            lab.command("network","rm",netid)
        except Exception:
            cleanup.append(net)
        require(not cleanup, "Inspect remaining trial resources: "+", ".join(cleanup))


def check(args):
    trial = args["trial"]
    current,services = catalog(trial["stack"])
    require(current["proof"]==trial["proof"],lab.STALE)
    parts = args["target"].split(":")
    require(len(parts)==3 and lab.ID.fullmatch(parts[0]) and all(p.isdigit() and 1<=int(p)<=65535 for p in parts[1:]),
            "Select a published HTTP target.")
    target = None
    for row,c,_ in services.values():
        require(row["current"]==row["image"] and (c["State"].get("Health") or {}).get("Status","healthy")=="healthy",
                "The running green services must use the tested images and report healthy.")
        if row["id"]==parts[0]:
            target = c
    require(target is not None, "Select a tested service.")
    # Check the same host loopback route as the app proxy. A service bound
    # only to localhost inside its container would pass a namespace probe.
    ports = target["NetworkSettings"].get("Ports") or {}
    published = ports.get(parts[2]+"/tcp") or []
    require(1024<=int(parts[1])<=65535 and int(parts[1]) not in (2375,2376,7878)
            and int(parts[2]) not in (2375,2376)
            and any(p["HostIp"] in ("0.0.0.0","127.0.0.1") and p["HostPort"]==parts[1] for p in published),
            "The reviewed HTTP port is no longer published.")
    result = operations.helper(operations.PROBE,["http",parts[1],"/",""],options=["--network=host"])
    require(result["ok"],"The green HTTP readiness check failed.")
    return dict(ok=True)


if __name__=="__main__":
    try:
        args = json.load(sys.stdin)
        handler = {"infra6.telemetry": lambda a: telemetry(a["id"]), "infra6.catalog": lambda a:catalog(a["stack"])[0],
                   "infra6.trial":trial,"check":check}[sys.argv[1]]
        rec.emit(**handler(args))
    except Problem as e:
        rec.emit(error=str(e))
    except Exception:
        rec.emit(error=lab.BROKEN)

