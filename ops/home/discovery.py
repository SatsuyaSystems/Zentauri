"""Local Linux interface discovery. No network scans or Docker API access."""
import hashlib
import ipaddress
import json
from pathlib import Path
import re
import subprocess

from zeroconf import IPVersion, ServiceInfo, Zeroconf

PRIVATE = tuple(map(ipaddress.IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
INTERFACE = re.compile(r"[a-zA-Z0-9_.-]{1,15}")
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local")


def table(*args):
    return json.loads(subprocess.check_output(
        ["ip", "-j", "-4", *args], timeout=1, stderr=subprocess.DEVNULL
    ))


def physical(name):
    interface = Path("/sys/class/net") / name
    # Avoid Docker bridges, veth pairs, VPNs and loopback.
    if not (interface / "device").exists():
        return None
    return (interface / "wireless").is_dir() or (interface / "phy80211").exists()


def candidates(routes, links, neighbors, kind=physical):
    """Only trust a known router on the same link. A DHCP lease is not an identity."""
    links = {item["ifname"]: item for item in links}
    macs = {}
    for entry in neighbors:
        mac = entry.get("lladdr", "").lower()
        if (set(entry.get("state", [])) & {"REACHABLE", "STALE", "DELAY", "PROBE", "PERMANENT"}
                and re.fullmatch(r"(?:[a-f0-9]{2}:){5}[a-f0-9]{2}", mac)
                and mac != "00:00:00:00:00:00" and not int(mac[:2], 16) & 1):
            macs[entry["dev"], entry["dst"]] = mac
    result = {}
    for route in sorted(routes, key=lambda route: route.get("metric", 0)):
        name = route.get("dev", "")
        router = route.get("gateway", "")
        mac = macs.get((name, router))
        if (not mac or name in result or not INTERFACE.fullmatch(name)
                or name in (".", "..") or route.get("dst") != "default"
                or "linkdown" in route.get("flags", [])):
            continue
        link = links.get(name, {})
        wireless = kind(name)
        if wireless is None or not {"UP", "LOWER_UP"} <= set(link.get("flags", [])):
            continue
        for address in link.get("addr_info", []):
            if (address.get("scope") != "global" or address.get("family") != "inet"
                    or address.get("tentative") or address.get("deprecated")
                    or address.get("secondary") or address.get("preferred_life_time") == 0):
                continue
            host = ipaddress.IPv4Interface(f'{address["local"]}/{address["prefixlen"]}')
            subnet = host.network
            if (not any(subnet.subnet_of(block) for block in PRIVATE)
                    or ipaddress.IPv4Address(router) not in subnet
                    or route.get("prefsrc", str(host.ip)) != str(host.ip)):
                continue
            identity = hashlib.sha256(f"{name}|{subnet}|{router}|{mac}".encode()).hexdigest()[:32]
            result[name] = dict(name=name, address=str(host.ip), subnet=str(subnet), gateway=router,
                                networkId=identity, wireless=wireless)
            break
    return list(result.values())


def discover():
    return candidates(table("route", "show", "default"), table("address", "show", "up"),
                      table("neigh", "show"))


class Advertisement:
    """Bind the multicast membership and advertise the A record on one link."""
    def __init__(self, address, hostname, port):
        self.zc = Zeroconf(interfaces=[address], ip_version=IPVersion.V4Only)
        try:
            self.info = ServiceInfo(
                "_https._tcp.local.", hostname.split(".")[0] + "._https._tcp.local.",
                server=hostname + ".", port=port, parsed_addresses=[address],
            )
            self.zc.register_service(self.info, allow_name_change=False, ttl=30)
        except Exception:
            self.zc.close()
            raise

    def close(self):
        try:
            self.zc.unregister_service(self.info)
        finally:
            self.zc.close()
