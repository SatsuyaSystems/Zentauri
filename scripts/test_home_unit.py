"""Run with the home image on an isolated loopback network, as described in docs/testing.md."""
import json
from pathlib import Path
import socket
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

from discovery import candidates, discover
from gateway import Problem
from home import Controller, valid


def sample(ip="192.168.9.4", router="192.168.9.1", mac="02:10:20:30:40:50",
           flags=("UP", "LOWER_UP"), kind=True):
    return candidates(
        [dict(dst="default", dev="wifi", gateway=router, prefsrc=ip)],
        [dict(ifname="wifi", flags=flags, addr_info=[
            dict(local=ip, prefixlen=24, family="inet", scope="global")])],
        [dict(dev="wifi", dst=router, lladdr=mac, state=["REACHABLE"])],
        lambda name: kind,
    )


class HomeTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.network = sample()[0]
        self.network.update(address="127.0.0.2", subnet="127.0.0.0/8")
        self.links = self.enterContext(patch("home.discover", return_value=[self.network]))
        self.ready = self.enterContext(patch("home.ready", return_value=True))
        self.ad = self.enterContext(patch("home.Advertisement"))
        self.app = Controller(self.directory)
        self.addCleanup(self.app.stop)
        self.config = dict(self.app.config, enabled=True, interface="wifi",
                           networkId=self.network["networkId"])

    def save(self, **args):
        return self.app.action(dict(op="home.save", args=dict(self.config, **args)))

    def test_inventory_lists_virtual_and_disconnected_links_without_auto_trust(self):
        def link(name, ip, kind, flags=("UP", "LOWER_UP")):
            return dict(ifname=name, flags=flags, linkinfo={"info_kind": kind}, ifindex=4,
                        addr_info=[dict(family="inet", local=ip, prefixlen=24, scope="global")])
        links = [link("br0", "172.20.1.1", "bridge"), link("eth0.20", "10.1.1.1", "vlan"),
                 link("down0", "10.0.0.1", "veth", ()), link("tun0", "10.5.0.1", "tun"),
                 link("external", "203.0.113.1", "dummy"), dict(ifname="lo",flags=["LOOPBACK"])]
        with patch("discovery.direct_id",return_value="1"*32):
            rows = {r["name"]:r for r in candidates([], links, [], lambda _:None, inventory=True)}
        self.assertEqual(len(rows),len(links))
        self.assertEqual({"br0","eth0.20","tun0"}, {k for k,v in rows.items() if v["networkId"]})
        self.assertEqual("Disconnected", rows["down0"]["reason"])
        self.assertEqual("Host only", rows["lo"]["reason"])
        self.assertEqual("Requires private IPv4", rows["external"]["reason"])

    def test_lan_discovery_rechecks_missing_router_by_device(self):
        name = "enx001122334455"
        routes = [dict(dst="default",dev=name,gateway="192.168.9.1")]
        links = [dict(ifname=name, flags=["UP","LOWER_UP"], addr_info=[
            dict(local="192.168.9.3",prefixlen=24,scope="global",family="inet")])]
        router = dict(dev=name,dst="192.168.9.1",lladdr="02:10:20:30:40:50",state=["REACHABLE"])
        wrong = dict(router,dev="wlan0")
        pending = candidates(routes,links,[wrong], lambda _:False, inventory=True)[0]
        self.assertEqual("LAN",pending["kind"])
        self.assertFalse(pending["networkId"])
        self.assertEqual("Verifying router",pending["reason"])
        with (patch("discovery.table",side_effect=[routes, [wrong], routes, [router]]),
              patch("discovery.addresses",return_value=links), patch("discovery.time.sleep"),
              patch("discovery.resolve_router",return_value=True) as resolve):
            self.assertTrue(discover()[0]["networkId"])
            self.assertEqual(name,resolve.call_args.args[0]["name"])

    def test_explicit_scan_rechecks_interfaces(self):
        self.app.action(dict(op="home.scan",args={}))
        self.links.assert_called_once()
        self.assertFalse(self.app.active())

    def test_identity_follows_dhcp_but_stops_at_other_router(self):
        key = self.network["networkId"]
        self.assertEqual(key, sample(ip="192.168.9.5")[0]["networkId"])
        self.assertNotEqual(key, sample(router="192.168.9.2")[0]["networkId"])
        self.assertNotEqual(key, sample(mac="02:10:20:30:40:51")[0]["networkId"])
        self.assertFalse(sample(mac=""))
        self.assertTrue(sample(kind=None), "virtual adapters are also discoverable")
        self.assertFalse(sample(ip="100.64.10.2", router="100.64.10.1"))
        self.assertFalse(sample(flags=("UP",)))

    def test_reject_unsafe_settings(self):
        for bad in [dict(port=7878), dict(port=22), dict(port=99999), dict(hostname="bad..local"),
                    dict(hostname="a;\n.local"), dict(interface="*"), dict(extra=True),
                    dict(enabled=1), dict(networkId=""), dict(port=True)]:
            self.assertFalse(valid(dict(self.config, **bad)))
        self.ready.return_value = False
        with self.assertRaises(Problem):
            self.save()
        self.assertFalse(self.app.active())

    def test_renewal_restart_and_safe_disable(self):
        status = self.save()
        ca = status["certificate"]["fingerprint"]
        before = self.app.proxy
        before.expiry = time.time() + 29 * 86400
        before.renew_at = time.time() - 1
        self.app.tick()
        self.assertIsNot(before, self.app.proxy)
        self.assertEqual(ca, self.app.status()["certificate"]["fingerprint"])
        self.app.stop()
        restarted = Controller(self.directory)
        self.addCleanup(restarted.stop)
        restarted.tick()
        self.assertEqual(ca, restarted.status()["certificate"]["fingerprint"])
        self.links.return_value = []
        restarted.tick()
        self.assertEqual("waiting", restarted.state)
        self.assertFalse(restarted.active())
        restarted.action(dict(op="home.save", args=dict(restarted.config, enabled=False)))
        self.assertFalse(Controller(self.directory).config["enabled"])
        self.assertNotIn("PRIVATE KEY", json.dumps(status))

    def test_reuse_leaf_until_renewal_or_address_change(self):
        self.save()
        bundle = self.directory / "server.pem"
        original = bundle.read_bytes()
        ca = (self.directory / "issuer.pem").read_bytes()
        self.assertEqual(bundle.stat().st_mode & 0o777, 0o600)
        self.app.stop()
        self.app = Controller(self.directory)
        self.addCleanup(self.app.stop)
        self.app.tick()
        self.assertTrue(self.app.active())
        self.assertEqual(bundle.read_bytes(), original)
        self.app.action(dict(op="home.renew", args=dict(revision=self.app.config["revision"])))
        renewed = bundle.read_bytes()
        self.assertNotEqual(original, renewed)
        self.network["address"] = "127.0.0.3"
        self.app.tick()
        self.assertTrue(self.app.active())
        self.assertNotEqual(renewed, bundle.read_bytes())
        self.assertEqual(ca, (self.directory / "issuer.pem").read_bytes())

    def test_busy_port_keeps_previous_listener(self):
        status = self.save()
        with socket.socket() as other:
            other.bind(("127.0.0.2", 0))
            other.listen(1)
            with self.assertRaises(Problem):
                self.save(port=other.getsockname()[1], revision=status["revision"])
        self.assertTrue(self.app.active())
        self.assertEqual(status["revision"], self.app.config["revision"])
        self.assertEqual(8443, self.app.proxy.port)

    def test_corrupt_ca_is_not_replaced(self):
        damaged = self.directory / "issuer.pem"
        damaged.write_bytes(b"damaged")
        with self.assertRaises(subprocess.CalledProcessError):
            self.save()
        self.assertFalse(self.app.active())
        self.assertEqual(b"damaged", damaged.read_bytes())

    def test_missing_mdns_retains_ip_access(self):
        self.ad.side_effect = OSError("unavailable")
        result = self.save()
        self.assertEqual("", result["url"])
        self.assertFalse(result["mdns"])
        self.assertTrue(result["ipQr"].startswith("data:image/png;base64,"))
        self.assertEqual("active", result["state"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
