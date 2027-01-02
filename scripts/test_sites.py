"""Run in the packaged image with --network=none and no Docker socket."""
import base64
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import socket
import ssl
import struct
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

from gateway import Problem
from home import Controller
from sites import Manager
from sites_bridge import dispatch, targets
from sites_dns import answer

IP = "127.0.0.2"
LINK = dict(address=IP, name="eth0", networkId="b"*32, subnet="127.0.0.0/8")
CID = "a"*64
NAME = "photos.home.arpa"


class Origin(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(dict(self.headers)).encode())

    def log_message(self, *_):
        pass


def question(host=NAME, kind=1):
    return (struct.pack("!6H", 42, 256, 1, 0, 0, 0)
            + b"".join(bytes([len(label)])+label.encode() for label in host.split("."))
            + struct.pack("!BHH", 0, kind, 1))


class Sites(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch("home.discover", return_value=[LINK]))
        self.enterContext(patch("home.ready", return_value=True))
        self.enterContext(patch("home.Advertisement"))
        self.app = Controller(self.root)
        self.addCleanup(self.app.stop)
        self.home = self.app.action(dict(op="home.save", args=dict(
            self.app.config, enabled=True, interface="eth0", networkId=LINK["networkId"])))
        self.upstream = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Origin))
        Thread(target=self.upstream.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
        self.addCleanup(self.upstream.shutdown)
        self.target = f"{CID}:{self.upstream.server_port}:80"
        self.route = dict(label="photos", target=self.target, user="", password="")
        self.args = dict(enabled=True, port=19443, dns=True, dnsPort=15354, routes=[self.route],
                         revision="0"*32, networkRevision=self.home["revision"])

    def save(self, **args):
        return self.app.action(dict(op="sites.save", args=dict(self.args, **args)))

    def status(self):
        return self.app.action(dict(op="sites.status", args={}))

    def get(self, name=NAME, host=None, auth="", ip=IP):
        context = ssl.create_default_context(cadata=self.home["certificate"]["pem"])
        with socket.create_connection((ip, self.args["port"]), timeout=2) as raw:
            with context.wrap_socket(raw, server_hostname=name) as sock:
                headers = f"GET / HTTP/1.1\r\nHost: {host or name}\r\nX-Forwarded-For: forged\r\n"
                if auth:
                    headers += "Authorization: Basic " + base64.b64encode(auth.encode()).decode() + "\r\n"
                sock.sendall((headers+"Connection: close\r\n\r\n").encode())
                reply = http.client.HTTPResponse(sock)
                reply.begin()
                return reply.status, reply.read()

    def closed(self):
        for port in (19443, 15354):
            with self.assertRaises(OSError):
                with socket.create_connection((IP, port), timeout=0.25):
                    self.fail("unexpected listener")

    def test_private_domain_certificate_and_dns(self):
        domain = 'photos.example.test'
        report = self.save(routes=[dict(self.route, label=domain)])
        self.assertIn(domain, report["active"])
        self.assertGreater(report["expires"], 0)
        self.assertEqual(self.get(domain)[0], 200)
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
            udp.settimeout(1)
            udp.sendto(question(domain), (IP, 15354))
            self.assertTrue(udp.recv(4096).endswith(socket.inet_aton(IP)))

    def test_https_dns_authentication_and_recovery(self):
        self.assertEqual(self.status()["state"], "disabled")
        self.closed()
        self.route.update(user="alice", password="random-app-secret")
        result = self.save(routes=[self.route, dict(self.route, label="media", user="", password="")])
        self.assertEqual(result["state"], "active")
        self.assertNotIn("random-app-secret", (self.root/"sites.json").read_text())
        self.assertNotIn("hash", json.dumps(result))
        self.assertTrue((self.root/"sites.enabled").exists())
        self.assertEqual(self.get()[0], 401)
        self.assertEqual(self.get(auth="alice:incorrect")[0], 401)
        status, body = self.get(auth="alice:random-app-secret")
        self.assertEqual(status, 200)
        headers = json.loads(body)
        self.assertNotIn("Authorization", headers)
        self.assertEqual(headers["X-Forwarded-Proto"], "https")
        self.assertNotEqual(headers["X-Forwarded-For"], "forged")
        self.assertEqual(self.get("media.home.arpa")[0], 200)
        self.assertEqual(self.get(host="media.home.arpa")[0], 421)
        with self.assertRaises(ssl.SSLError):
            self.get("unknown.home.arpa")
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
            udp.settimeout(1)
            udp.sendto(question(), (IP, 15354))
            response = udp.recv(512)
            self.assertEqual(response[-4:], socket.inet_aton(IP))
        with socket.create_connection((IP, 15354), timeout=1) as tcp:
            tcp.sendall(struct.pack("!H", len(question())) + question())
            self.assertEqual(tcp.makefile("rb").read()[2:], response)
        self.route.update(password="")
        self.save(revision=result["revision"], dns=False)
        self.assertEqual(self.get(auth="alice:random-app-secret")[0], 200)
        with self.assertRaises(Problem):
            self.save()  # stale revision
        self.app.sites.stop()
        self.app.sites = Manager(self.root, self.root)
        self.app.tick()
        self.closed()
        self.sync([self.target])
        self.assertEqual(self.get()[0], 401)
        result = self.app.action(dict(op="sites.save", args=dict(
            revision=self.status()["revision"], enabled=False)))
        self.assertEqual(result["state"], "disabled")
        self.assertFalse((self.root/"sites.enabled").exists())
        self.closed()

    def sync(self, live):
        self.app.action(dict(op="sites.sync", args=dict(revision=self.status()["revision"], live=live)))

    def test_lease_change_of_network_and_dhcp(self):
        self.save()
        self.assertEqual(self.get()[0], 200)
        self.sync([])
        self.closed()
        self.sync([self.target])
        self.app.sites.deadline = 0
        self.app.tick()
        self.closed()
        self.sync([self.target])
        with patch("home.discover", return_value=[]):
            self.app.tick()
            self.closed()
        with patch("home.discover", return_value=[dict(LINK, address="127.0.0.3")]):
            self.app.tick()
            self.assertEqual(self.get(ip="127.0.0.3")[0], 200)
            self.closed()
        with patch("home.discover", return_value=[dict(LINK, networkId="d"*32)]):
            self.app.action(dict(op="home.save", args=dict(self.app.config, networkId="d"*32)))
            self.app.tick()
            self.assertEqual(self.status()["state"], "waiting")
            self.closed()

    def test_validation_and_rollback(self):
        for args in [dict(routes=[dict(self.route, label="evil;")]),
                     dict(routes=[dict(self.route, target=CID+":7878:80")]),
                     dict(routes=[self.route, self.route]), dict(port=22),
                     dict(networkRevision="0"*32)]:
            with self.assertRaises(Problem):
                self.save(**args)
        self.closed()
        result = self.save()
        with self.assertRaises(Problem):
            self.save(revision=result["revision"], port=self.home["port"])
        self.assertEqual(self.app.state, "active")
        self.assertEqual(self.status()["revision"], result["revision"])
        self.assertEqual(self.get()[0], 200)

    def test_controller_rechecks_the_exact_docker_binding(self):
        self.enterContext(patch("sites_bridge.SETTINGS", self.app.settings))
        self.enterContext(patch("sites_bridge.ROOT", self.root))
        self.enterContext(patch("sites_bridge.call", side_effect=lambda op, args=None:
                                self.app.action(dict(op=op, args=args or {}))))
        owner = CID
        ports = json.dumps({"80/tcp": [dict(HostIp="127.0.0.1", HostPort=str(self.upstream.server_port))]})

        def docker(*args):
            if args[1] == "ls":
                return owner
            self.assertEqual(args[1:3], ("inspect", "--format"))
            return f"{owner} /web true bridge app {ports}" if owner == args[-1] else ""

        self.enterContext(patch("sites_bridge.docker", side_effect=docker))
        self.assertEqual(dispatch("sites.status", {})["targets"][0]["id"], self.target)
        active = dispatch("sites.save", self.args)
        self.assertEqual(active["active"], [NAME])
        dispatch("sites.sync", {})
        self.assertEqual(self.get()[0], 200)
        owner = "e"*64
        dispatch("sites.sync", {})
        self.closed()
        with self.assertRaises(Problem):
            dispatch("sites.save", dict(self.args, revision=active["revision"]))
        self.closed()

    def test_no_forwarding_or_unpublished_ports(self):
        from ipaddress import ip_address
        for domain, code in [("example.org", 5), ("unknown.home.arpa", 3), (NAME, 0)]:
            result = answer(question(domain, kind=28), {NAME}, ip_address(IP))
            self.assertEqual(result[3] & 15, code)
            self.assertEqual(result[6:8], b"\0\0")
        self.assertIsNone(answer(question()[:12]+b"\xc0\x00\0\0\0\0", {NAME}, ip_address(IP)))
        line = CID + ' /test true bridge app {"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"8090"}]}'
        self.assertEqual(list(targets(line)), [CID+":8090:80"])
        for src, dst in [("true", "false"), ("bridge", "host"), ("app", "protected"),
                         ("tcp", "udp"), ("8090", "7878"), ("127.0.0.1", "10.1.1.1")]:
            self.assertEqual(targets(line.replace(src, dst)), {})


if __name__ == "__main__":
    unittest.main(verbosity=2)
