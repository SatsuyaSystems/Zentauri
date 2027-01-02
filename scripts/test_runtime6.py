"""Local deterministic checks for wake scheduling, Java login and terrain sampling."""
import asyncio
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zlib

import runtime6 as runtime
from test_game_worlds import SCRIPT, run


def nbt_chunk():
    def text(s):
        return struct.pack('>H', len(s)) + s

    name = b'\x08' + text(b'Name') + text(b'minecraft:grass_block')
    palette = b'\x09' + text(b'palette') + struct.pack('>BI', 10, 1) + name + b'\0'
    states = b'\x0a' + text(b'block_states') + palette + b'\0'
    section = b'\x01' + text(b'Y') + b'\x04' + states + b'\0'
    sections = b'\x09' + text(b'sections') + struct.pack('>BI', 10, 1) + section
    return zlib.compress(b'\x0a\x00\x00' + sections + b'\0')


class RuntimeTests(unittest.TestCase):
    def test_schedule(self):
        for start, end, hours in [(23, 1, [0, 23]), (6, 9, [6, 7, 8]), (3, 3, list(range(24)))]:
            selected = dict(until=end)
            selected["from"] = start
            self.assertEqual(hours, [i for i in range(24) if runtime.scheduled(selected, i)])

    def test_handshake(self):
        for phase in (1, 2):
            h = b'\0' + runtime.varint(770) + b'\x04test\x63\xdd' + bytes([phase])
            self.assertEqual((770, phase), runtime.handshake(runtime.varint(len(h)) + h))
        for bad in (b'\x02\0\0\0', b'\x01\xff', b'\x07\0\0\x01a\0\0\x03'):
            with self.assertRaises((ValueError, IndexError)):
                runtime.handshake(bad)

    def test_quiet_and_status_requests(self):
        async def exercise():
            rule = {'id': 'f' * 64, 'idle': 0}
            watcher = runtime.Watch(rule, {})
            with patch.object(asyncio, "to_thread", return_value={"State": {"Status": "exited"}}):
                with patch.object(runtime, 'still_allowed', return_value=False):
                    self.assertIn('Outside', await watcher.handle(False))
                with patch.object(runtime, 'still_allowed', return_value=True):
                    await watcher.handle(True)
                self.assertIsNone(watcher.task)
        asyncio.run(exercise())

    def test_idle_only_when_identity_and_connections_are_safe(self):
        server = {'State': {'Status': 'running', 'StartedAt': 'current'}}
        rule = {'id': 'a' * 64}
        with patch.object(runtime, 'target', return_value=server), patch('operations.helper') as probe:
            self.assertFalse(runtime.idle_safe(rule, 'previous'))
            probe.assert_not_called()
            for active in (True, False, None):
                probe.return_value = active
                self.assertEqual(runtime.idle_safe(rule, 'current'), active is False)

    def test_idle_arms_only_on_confirmed_listener_and_no_traffic(self):
        cid = 'a' * 64
        rule = {'id': cid, 'idle': 5}
        current = {'State': {'Status': 'running', 'StartedAt': 'now'}}

        async def thread(fn, *args):
            return fn(*args)

        for ready, active, stop in ((False, False, False), (True, True, False), (True, False, True)):
            watcher = runtime.Watch(rule, {})
            watcher.ready = ready
            watcher.since = 'now'
            if active:
                watcher.active.add('one')
            with (patch.object(runtime, 'rules', return_value=[rule]),
                  patch.object(runtime, 'MAINT') as maintenance,
                  patch.object(runtime, 'target', return_value=current),
                  patch.object(runtime, 'idle_safe', return_value=True),
                  patch.object(runtime, 'estimate', return_value=4096),
                  patch.object(runtime, 'transition') as transition,
                  patch.object(asyncio, 'to_thread', side_effect=thread),
                  patch.object(asyncio, 'sleep', side_effect=asyncio.CancelledError)):
                maintenance.exists.return_value = False
                with self.assertRaises(asyncio.CancelledError):
                    asyncio.run(watcher.monitor())
                if stop:
                    transition.assert_called_once_with(rule, cid, 'stop')
                    self.assertEqual(watcher.s['memory'], 4096)
                else:
                    transition.assert_not_called()

    def test_address_consent_and_control_port_restrictions(self):
        args = dict(id='b' * 64, listen=8088, backend=9099, title='Fixture', protocol='http',
                    idle=0, until=0, confirm='test', bind='127.0.0.1')
        args['from'] = 0
        with patch.object(runtime, 'checked', return_value={'Name': '/test'}):
            self.assertEqual(runtime.validate(args)['name'], 'test')
            for invalid in [dict(bind='0.0.0.0', allowLan=True), dict(bind='192.168.1.40'),
                            dict(bind='8.8.8.8', allowLan=True), dict(backend=2375), dict(listen=7878),
                            dict(idle=2), dict(backend=8088), dict(dependencies=[args['id']])]:
                with self.assertRaises(ValueError):
                    runtime.validate({**args, **invalid})
            accepted = runtime.validate({**args, 'bind': '192.168.1.40', 'allowLan': True})
            self.assertEqual(accepted['bind'], '192.168.1.40')

    def test_terrain_and_partial_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / 'world' / 'region'
            folder.mkdir(parents=True)
            file = folder / 'r.0.0.mca'
            data = bytearray(12288)
            block = nbt_chunk()
            struct.pack_into('>I', data, 0, 513)
            struct.pack_into('>IB', data, 8192, len(block) + 1, 2)
            data[8197:8197 + len(block)] = block
            file.write_bytes(data)
            result = run(root, 'Players', report='map', path='stats', world='world')
            self.assertEqual(result['surface'], {'0': [79, 'grass_block']})
            player = root / 'world' / 'playerdata' / '00000000-0000-4000-8000-000000000001.dat'
            player.parent.mkdir()
            player.write_bytes(b'original')
            cmd = [sys.executable, '-IBSc', SCRIPT]
            content = subprocess.check_output(cmd + ['backup', 'game'], cwd=root)
            player.write_bytes(b'changed')
            file.write_bytes(bytes(len(data)))
            other = folder / 'r.0.1.mca'
            other.write_bytes(b'unchanged')
            for region, confirm in [('../r.0.0.mca', b'1'), ('r.0.0.mca', b'0'), ('r.0.0.mca', b'1')]:
                args = ['restore', 'game', str(len(content)), hashlib.sha256(content).hexdigest(),
                        'region:' + json.dumps(dict(region=region, world='world'))]
                p = subprocess.run(cmd + args, input=content + confirm, capture_output=True, cwd=root)
                ok = region == 'r.0.0.mca' and confirm == b'1'
                self.assertEqual(p.returncode == 0, ok, p.stderr[-200:])
                self.assertEqual(file.read_bytes(), data if ok else bytes(len(data)))
                self.assertEqual(other.read_bytes(), b'unchanged')
                self.assertEqual(player.read_bytes(), b'changed')
            for name in ('../level.dat', 'unknown.dat', player.name):
                args = ['restore', 'game', str(len(content)), hashlib.sha256(content).hexdigest(),
                        'region:' + json.dumps(dict(region=name, world='world', player=True))]
                p = subprocess.run(cmd + args, input=content + b'1', capture_output=True, cwd=root)
                self.assertEqual(p.returncode == 0, name == player.name, p.stderr[-200:])
                self.assertEqual(player.read_bytes(), b'original' if name == player.name else b'changed')
                self.assertEqual(file.read_bytes(), data)


if __name__ == '__main__':
    unittest.main()
