"""Local Linux interface discovery. No network scans or Docker API access."""
import hashlib
import ipaddress
import json
from pathlib import Path
import re
import subprocess
import socket
import time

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
    # Virtual adapters are classified separately.
    if not (interface / "device").exists():
        return None
    return (interface / "wireless").is_dir() or (interface / "phy80211").exists()


def adapter_type(name, link, wireless):
    kind = link.get("linkinfo", {}).get("info_kind", "")
    if "LOOPBACK" in link.get("flags", []):
        return "Loopback"
    if wireless:
        return "Wi-Fi"
    if kind == "bridge" or (Path("/sys/class/net") / name / "bridge").is_dir():
        return "Bridge"
    if kind in ("wireguard", "tun", "tap", "tailscale") or "POINTOPOINT" in link.get("flags", []):
        return "VPN / tunnel"
    if kind:
        return {"vlan": "VLAN", "bond": "Bond", "veth": "Virtual Ethernet"}.get(kind, kind)
    return "LAN" if wireless is False else "Virtual"


def direct_id(link, host):
    # No router fingerprint on an isolated LAN or tunnel. Invalidate this
    # opt-in on address, carrier, device or boot changes. Never reuse router trust.
    try:
        boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
        changes = (Path("/sys/class/net") / link["ifname"] / "carrier_changes").read_text().strip()
    except OSError:
        return ""
    if not boot or not changes.isdecimal() or not link.get("ifindex"):
        return ""
    identity = f'direct|{boot}|{link["ifindex"]}|{link["ifname"]}|{link.get("address")}|{changes}|{host}'
    return hashlib.sha256(identity.encode()).hexdigest()[:32]


def candidates(routes, links, neighbors, kind=physical, *, inventory=False):
    """Keep disabled devices visible. Only a verified, selectable address has an ID."""
    macs = {}
    for entry in neighbors:
        mac = (entry.get("lladdr") or "").lower()
        if (set(entry.get("state", [])) & {"REACHABLE", "STALE", "DELAY", "PROBE", "PERMANENT"}
                and re.fullmatch(r"(?:[a-f0-9]{2}:){5}[a-f0-9]{2}", mac)
                and mac != "00:00:00:00:00:00" and not int(mac[:2], 16) & 1):
            macs[entry.get("dev"), entry.get("dst")] = mac
    defaults = {}
    for route in sorted(routes, key=lambda route: route.get("metric", 0)):
        if route.get("dst") == "default" and route.get("dev"):
            defaults.setdefault(route["dev"], route)
    result = []
    for link in links:
        name = link.get("ifname", "")
        if not name:
            continue
        flags = set(link.get("flags", []))
        valid_name = INTERFACE.fullmatch(name) and name not in (".", "..")
        wireless = kind(name) if valid_name else None
        category = adapter_type(name, link, wireless) if valid_name else "Adapter"
        route = defaults.get(name, {})
        base = dict(name=name, wireless=bool(wireless), kind=category, networkId="",
                    gateway="", address="", subnet="")
        reason = ""
        if not valid_name:
            reason = "Unsupported interface name"
        elif "LOOPBACK" in flags:
            reason = "Host only"
        elif not {"UP", "LOWER_UP"} <= flags or "linkdown" in route.get("flags", []):
            reason = "Disconnected"
        addresses = []
        if not reason:
            reason = "No IPv4 address"
            for address in link.get("addr_info", []):
                if address.get("family") != "inet":
                    continue
                try:
                    host = ipaddress.IPv4Interface(f'{address["local"]}/{address["prefixlen"]}')
                except (KeyError, ValueError):
                    continue
                if (address.get("scope") != "global" or address.get("tentative")
                        or address.get("deprecated") or address.get("preferred_life_time") == 0):
                    reason = "IPv4 address unavailable"
                    continue
                if not any(host.network.subnet_of(block) for block in PRIVATE):
                    reason = "Requires private IPv4"
                    continue
                if host.network.prefixlen == 32:
                    reason = "No connected IPv4 subnet"
                    continue
                item = dict(base, address=str(host.ip), subnet=str(host.network))
                gateway = route.get("gateway")
                if gateway and "NOARP" not in flags:
                    try:
                        router = ipaddress.IPv4Address(gateway)
                    except ValueError:
                        reason = "Invalid gateway"
                        continue
                    if router in host.network:
                        item["gateway"] = str(router)
                        mac = macs.get((name, str(router)))
                        if not mac:
                            item["reason"] = "Verifying router"
                        else:
                            # Keep existing trust IDs for DHCP addresses.
                            key = f"{name}|{host.network}|{router}|{mac}"
                            if address.get("secondary") or route.get("prefsrc", str(host.ip)) != str(host.ip):
                                key += "|" + str(host.ip)
                            item["networkId"] = hashlib.sha256(key.encode()).hexdigest()[:32]
                if not item["gateway"]:
                    item["networkId"] = direct_id(link, host)
                    if not item["networkId"]:
                        item["reason"] = "Cannot verify link"
                addresses.append(item)
        if inventory:
            result.extend(addresses or [dict(base, reason=reason)])
        else:
            result.extend(item for item in addresses if item["networkId"])
    return sorted(result, key=lambda item: (not item["networkId"], defaults.get(item["name"], {}).get("metric", 2**32),
                                            item["name"], item["address"]))


def resolve_router(link):
    # Trigger kernel neighbor resolution on this exact device, including
    # when Ethernet and Wi-Fi reach the same router. No raw socket or scan.
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_ICMP) as probe:
            probe.setblocking(False)
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, link["name"].encode() + b"\0")
            probe.setsockopt(socket.IPPROTO_IP, socket.IP_TTL, 1)
            probe.bind((link["address"], 0))
            probe.sendto(b"\x08\0\0\0\0\0\0\x01", (link["gateway"], 0))
    except OSError:
        # A host may disable unprivileged ping. Wait for normal traffic.
        return False
    return True


def addresses():
    return json.loads(subprocess.check_output(
        ["ip", "-j", "-d", "address", "show"], timeout=1, stderr=subprocess.DEVNULL))


def discover():
    # IPv4-only address dumps can omit disconnected and IPv6-only devices.
    routes = table("route", "show", "default")
    links = addresses()

    def inventory():
        return candidates(routes, links, table("neigh", "show"), inventory=True)
    items = inventory()
    pending = {item["name"]: item for item in items if item.get("reason") == "Verifying router"}
    sent = [resolve_router(link) for link in pending.values()]
    if any(sent):
        for delay in (0.05, 0.15, 0.3):
            time.sleep(delay)
            # Re-read links too: DHCP and routes can change during resolution.
            routes = table("route", "show", "default")
            links = addresses()
            items = inventory()
            if not any(item.get("reason") == "Verifying router" for item in items):
                break
    return items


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
