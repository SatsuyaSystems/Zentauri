"""Opt-in local test. Run python3 scripts/test_console.py target/debug/zentauri rust:1-bookworm.

Uses a local Debian image, isolated data, read-only containers, no mounts,
no exposed ports, and no image pulls. Only matching test labels are removed.
"""
import base64
import json
import os
import secrets
import socket
import struct
import sys
import tempfile
import time
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from pathlib import Path
from urllib.parse import urlencode

from test_local import docker, sandbox, terminal


class Wire:
    def __init__(self, sock):
        self.socket = sock
        self.reader = sock.makefile('rb')

    def send(self, value):
        opcode = 1 if isinstance(value, str) else 2
        data = value.encode() if opcode == 1 else value
        assert len(data) < 126
        mask = os.urandom(4)
        self.socket.sendall(bytes([128+opcode,128+len(data)]) + mask +
                            bytes(v ^ mask[i%4] for i,v in enumerate(data)))

    def read(self):
        head = self.reader.read(2)
        assert len(head) == 2, 'Unexpected EOF'
        kind = head[0] & 15
        length = head[1] & 127
        if length == 126:
            length = struct.unpack('!H', self.reader.read(2))[0]
        if length == 127:
            length = struct.unpack('!Q', self.reader.read(8))[0]
        assert length < 65537
        data = self.reader.read(length)
        if kind == 8:
            return None
        return data.decode() if kind == 1 else data

    def until(self, expected):
        for _ in range(80):
            value = self.read()
            if value == expected:
                return
            assert isinstance(value, bytes), (value, expected)
        raise AssertionError(expected)


@contextmanager
def dial(addr, cid, cookie, mode='attach', expect=101, origin=None):
    query = urlencode(dict(context='default', id=cid, mode=mode, cols=80, rows=24))
    with socket.create_connection(('127.0.0.1', int(addr.split(':')[1])), timeout=8) as sock:
        wire = Wire(sock)
        with wire.reader:
            key = base64.b64encode(os.urandom(16)).decode()
            sock.sendall((f'GET /api/terminal?{query} HTTP/1.1\r\nHost: {addr}\r\nCookie: {cookie}\r\n'
                          f'Origin: http://{origin or addr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                          f'Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Protocol: zentauri.pty\r\n'
                          f'Sec-WebSocket-Version: 13\r\n\r\n').encode())
            status = int(wire.reader.readline().split()[1])
            assert status == expect, (status, expect)
            while wire.reader.readline().strip():
                pass
            yield wire


def test(binary, root, image):
    tag = 'zt-console-' + secrets.token_hex(10)
    label = 'console.test=' + tag
    proc = 'while IFS= read -r line; do printf "ok %s\\n" "$line"; printf "log %s\\n" "$line" >&2; done'

    def fixture(name, *opts, script=proc, start=True):
        run = start and name != 'once'
        cid = docker(*(['run','--detach'] if run else ['create']), '--pull=never', '--label', label, '--name', tag + '-' + name,
                     '--network=none', '--cap-drop=ALL', '--user=65534:65534', '--read-only',
                     '--security-opt=no-new-privileges:true', '--entrypoint=/bin/sh',
                     *opts, image, '-c', script)
        if start and not run:
            docker('start', cid)
        return cid

    def process(cid):
        return docker('inspect', '--format', '{{.State.Running}} {{.State.Pid}} {{.State.StartedAt}}', cid)

    with sandbox(binary, root) as addr:
        def http(route, body=None, cookie='', expect=200, token=''):
            headers = {'Origin': 'http://'+addr, 'Cookie': cookie,
                       'X-Zentauri':'1', 'Content-Type':'application/json'}
            if token:
                headers['Authorization'] = 'Bearer ' + token
            with closing(HTTPConnection(addr, timeout=15)) as client:
                client.request('POST' if body else 'GET', '/api/'+route,
                               json.dumps(body) if body else None, headers)
                result = client.getresponse()
                data = json.loads(result.read())
                assert result.status == expect, (result.status, route)
                return data, result.getheader('Set-Cookie','').split(';')[0]

        def status(cid):
            return http('terminal/status?' + urlencode(dict(context='default', id=cid)), cookie=owner)[0]

        password = secrets.token_hex(20)
        _, owner = http('auth', dict(method='setup', username='owner', password=password,
                                     code=(root/'state/setup-token').read_text().strip()))
        try:
            assert not docker('ps', '-aq', '--filter', 'label='+label)
            interactive = fixture('pipe', '-i')
            tty = fixture('tty', '-it')
            once = fixture('once','-i')
            live = fixture('service', '--env', 'ZT_TEST=never-expose-me',
                           script='while :; do echo ok; echo err >&2; sleep 0.1; done')
            protected = fixture('protected', '--label', 'io.zentauri.protected=true', script='sleep 120')
            stopped = fixture('stopped', start=False)
            initial = {cid: process(cid) for cid in (interactive, tty, live,once)}
            assert all(p.startswith('true ') for p in initial.values())
            assert not status(live)['openStdin']
            assert status(once)['stdinOnce']
            with dial(addr,once,owner) as wire:
                wire.until('readonly')
                wire.send('enable:'+once)
                wire.until('blocked')
            for cid in (interactive,tty):
                info = status(cid)
                assert info['tty'] == (cid == tty) and info['openStdin'] and not info['stdinOnce'], info
                with dial(addr, cid, owner) as wire:
                    wire.until('readonly')
                    for value in (b'raw command\n', 'line:denied', 'enable:'+live):
                        wire.send(value)
                        wire.until('blocked')
                    wire.send('enable:'+cid)
                    wire.until('writable')
                    for value in (b'\x03', 'line:\x03', 'line:foo\nbar'):
                        wire.send(value)
                        wire.until('blocked')
                    wire.send('line:fixture-marker')
                    streams = {0:b'', 1:b'', 2:b''}
                    for _ in range(20):
                        data = wire.read()
                        if data == 'sent':
                            continue
                        assert isinstance(data, bytes), data
                        streams[data[0]] += data[1:]
                        if (cid == tty and b'log fixture-marker' in streams[0] and b'ok fixture-marker' in streams[0]) or (
                            cid != tty and b'log fixture-marker' in streams[2] and b'ok fixture-marker' in streams[1]):
                            break
                    else:
                        raise AssertionError('Expected stdout and stderr')
                    wire.send('disable')
                    wire.until('readonly')
                    wire.send('line:denied')
                    wire.until('blocked')
                    wire.send('enable:'+cid)
                    wire.until('writable')
                time.sleep(.2)
                assert process(cid) == initial[cid]
            print('PASS  TTY, separate stdout/stderr, input confirmation, control-key blocking and abrupt detach', flush=True)
            with dial(addr, live, owner) as wire:
                wire.until('readonly')
                wire.send('enable:'+live)
                wire.until('blocked')
                wire.send(b'\x03')
                wire.until('blocked')
                assert isinstance(wire.read(), bytes)
            assert process(live) == initial[live]
            for cid, code in ((protected,403), (stopped,409), (tty[:12],403)):
                with dial(addr,cid,owner,expect=code):
                    pass
            with dial(addr,live,owner,origin='invalid.local',expect=403):
                pass
            http('action', dict(op='user.save',context='default',args=dict(name='guest',password=password,
                                                       grants={'default':'operator'},admin=False)),owner)
            _, guest = http('auth',dict(method='login', username='guest',password=password))
            with dial(addr,live,guest,expect=403):
                pass
            print('PASS  output-only service, stopped and protected containers, immutable ID, origin, roles', flush=True)
            def act(op, cookie='', token='', expect=200, **args):
                return http('action', dict(op=op,context='default',args=args),cookie,expect,token)[0]
            act('user.save', owner, name='support', password=password, grants={'default':'viewer'}, admin=False)
            _, support = http('auth',dict(method='login', username='support',password=password))
            key = act('token.issue',support,name='support-test',days=1)['token']
            act('container.logs', token=key, id=live, expect=403)
            act('team.save', owner, name='readers', members=['support'], grants={'default':'helpdesk'})
            act('scope.save', owner, name='support', ids=[live])
            users = act('user.list',owner)['effective']
            resolved = next(u for u in users if u['name']=='support')
            assert resolved['grants']['default']=='helpdesk' and resolved['limits']['default']==[live]
            for op in ('container.logs','container.stats','container.inspect'):
                data = act(op,token=key,id=live)
                if op=='container.inspect':
                    config = json.loads(data['text'])['Config']
                    assert 'never-expose-me' not in data['text'] and tag not in json.dumps(config['Labels'])
                    assert 'ZT_TEST=[redacted]' in config['Env']
                act(op, token=key, id=tty, expect=403)
            act('container.restart',token=key,id=live,expect=403)
            http('terminal/status?' + urlencode(dict(context='default',id=live)), cookie=support, expect=403)
            with dial(addr,live,support,expect=403):
                pass
            act('team.remove', owner, name='readers')
            act('container.logs', token=key, id=live, expect=403)
            print('PASS  Helpdesk diagnostics, team and token inheritance, scoped IDs, revocation',flush=True)
            terminal(addr, live, owner)
            with dial(addr,live,owner,'exec') as wire:
                wire.send(json.dumps(dict(command=['id','-u'],user='65533')))
                assert b'65533' in wire.read()
            with dial(addr,live,owner,'exec') as wire:
                wire.send(json.dumps(dict(command=['/missing-shell'])))
                wire.until('command-failed')
            with dial(addr,live,owner,'exec') as wire:
                wire.send(json.dumps(dict(command=['-t'],user='--privileged')))
                wire.until('invalid')
            print('PASS  exec, resize, user choice, command, missing shell and rejected CLI flags',flush=True)
            # Optional short-timeout build of the service for isolated drills.
            if os.environ.get('ZENTAURI_TEST_IDLE') == '1':
                with dial(addr,tty,owner) as wire:
                    wire.until('readonly')
                    wire.send('enable:'+tty)
                    wire.until('writable')
                    wire.until('idle')
                    assert wire.read() is None
                assert process(tty) == initial[tty]
                print('PASS  inactivity timeout leaves main process running',flush=True)
            with dial(addr,interactive,owner) as wire:
                wire.until('readonly')
                wire.send('enable:'+interactive)
                wire.until('writable')
                http('auth',dict(method='logout'), owner)
                wire.until('expired')
                assert wire.read() is None
            assert all(process(cid)==before for cid,before in initial.items())
            _, owner = http('auth',dict(method='login', username='owner',password=password))
            audit = http('action',dict(op='audit.list',context='default'),owner)[0]['events']
            assert 'fixture-marker' not in json.dumps(audit) and 'missing-shell' not in json.dumps(audit)
            ops = {ev['op'] for ev in audit}
            assert {'container.attach','container.attach.input','container.attach.end',
                    'container.console','container.console.end'}.issubset(ops)
            print('PASS  logout, unchanged processes and content-free audit events',flush=True)
        finally:
            for cid in docker('ps','-aq','--no-trunc','--filter','label='+label).splitlines():
                assert docker('inspect','--format','{{index .Config.Labels "console.test"}}',cid) == tag
                docker('rm','-f',cid)
            assert not docker('ps','-aq','--filter','label='+label)
            print('PASS  isolated cleanup',flush=True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='zentauri-console-') as name:
        test(Path(sys.argv[1]).resolve(), Path(name), sys.argv[2] if len(sys.argv)>2 else 'node:24-bookworm-slim')
