"""An optional, non-recursive A-record responder for the configured private names."""
from ipaddress import ip_address, ip_network
from socketserver import BaseRequestHandler, TCPServer, UDPServer
from struct import pack, unpack_from
from threading import Thread

from gateway import Problem


def answer(packet, names, address):
    # Only ordinary single, uncompressed IN questions. Do not copy EDNS options.
    if len(packet) < 17:
        return
    query, flags, count, answers, authority, _ = unpack_from("!6H", packet)
    if flags & 0xf800 or (count, answers, authority) != (1, 0, 0):
        return
    end, labels = 12, []
    while end < len(packet):
        size = packet[end]
        end += 1
        if not size:
            break
        label = packet[end:end+size]
        if size > 63 or b"." in label or not label.isascii():
            return
        labels.append(label.decode("ascii").lower())
        end += size
    if end > 267 or end + 4 > len(packet):
        return
    kind, cls = unpack_from("!HH", packet, end)
    if cls != 1:
        return
    reply, record = 0x8000 | (flags & 0x0100), b""
    if labels[-2:] != ["home", "arpa"] and ".".join(labels) not in names:
        reply |= 5  # REFUSED outside our zone, no forwarding
    elif ".".join(labels) not in names:
        reply |= 0x0403  # NXDOMAIN
    else:
        reply |= 0x0400
        if kind == 1:  # AAAA and other types get NODATA
            record = pack("!HHHIH4s", 0xc00c, 1, 1, 30, 4, address.packed)
    return pack("!6H", query, reply, 1, bool(record), 0, 0) + packet[12:end+4] + record


class Handler(BaseRequestHandler):
    def handle(self):
        if ip_address(self.client_address[0]) not in self.server.subnet:
            return
        if isinstance(self.request, tuple):
            packet, sock = self.request
            reply = answer(packet, self.server.names, self.server.address)
            if reply:
                sock.sendto(reply, self.client_address)
            return
        self.request.settimeout(0.5)
        try:
            with self.request.makefile("rb") as stream:
                header = stream.read(2)
                if len(header) != 2:
                    return
                size = int.from_bytes(header, "big")
                if not 17 <= size <= 4096:
                    return
                packet = stream.read(size)
                if len(packet) == size:
                    reply = answer(packet, self.server.names, self.server.address)
                    if reply:
                        self.request.sendall(pack("!H", len(reply)) + reply)
        except OSError:
            return


class TcpDns(TCPServer):
    # A previous TCP query may still be in TIME_WAIT during a route change.
    allow_reuse_address = True


class Dns:
    def __init__(self, link, port, names):
        self.servers = []
        host = link["address"]
        try:
            for protocol in (UDPServer, TcpDns):
                server = protocol((host, port), Handler)
                server.names = names
                server.address = ip_address(host)
                server.subnet = ip_network(link["subnet"])
                Thread(target=server.serve_forever, args=(0.1,), daemon=True).start()
                self.servers.append(server)
        except OSError:
            self.close()
            raise Problem("DNS needs a free TCP and UDP port on the trusted address.") from None

    def close(self):
        for server in self.servers:
            server.shutdown()
            server.server_close()
        self.servers.clear()
