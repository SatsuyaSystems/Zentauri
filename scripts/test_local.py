"""Opt-in local Docker test. Uses isolated settings, images and a loopback registry."""
import os
import socket
import secrets
import sys
from http.client import HTTPConnection
import json
import subprocess
import tempfile
import time
import base64
from pathlib import Path
from contextlib import contextmanager, closing
from urllib.parse import urlencode


def docker(*args, check=True):
    return subprocess.run(['docker','--context','default',*args],check=check,
                          text=True,stdout=subprocess.PIPE,timeout=150).stdout.strip()


@contextmanager
def sandbox(binary,root):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1",0))
        port=sock.getsockname()[1]
    addr=f'127.0.0.1:{port}'
    config=root/'.docker'
    plugins=config/'cli-plugins'
    plugins.mkdir(parents=True)
    for plugin in ('docker-buildx','docker-compose'):
        tool=Path(os.environ.get("DOCKER_CONFIG",Path.home()/'.docker'))/'cli-plugins'/plugin
        if tool.is_file():
            (plugins/plugin).symlink_to(tool.resolve())
    env=dict(PATH=os.defpath,HOME=str(root),DOCKER_CONFIG=str(config),ZENTAURI_BIND=addr,ZENTAURI_DATA=str(root/'state'))
    proc=subprocess.Popen([binary],cwd=root,env=env,stdout=subprocess.DEVNULL)
    try:
        for i in range(120):
            try:
                with socket.create_connection(('127.0.0.1',port),timeout=1):
                    break
            except OSError:
                time.sleep(.05)
        yield addr
    finally:
        proc.terminate()
        proc.wait(timeout=15)


def terminal(addr,cid,cookie,forbidden=False):
    # Check the browser protocol including a cross-origin refusal.
    def dial(origin):
        ws=socket.create_connection(('127.0.0.1',int(addr.split(':')[1])),timeout=10)
        key=base64.b64encode(os.urandom(16)).decode()
        query=urlencode(dict(context='default',id=cid,shell='/bin/sh',cols=90,rows=30))
        msg=(f"GET /api/terminal?{query} HTTP/1.1\r\nHost: {addr}\r\nCookie: {cookie}\r\n"
             f"Origin: http://{origin}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"
             f"Sec-WebSocket-Protocol: zentauri.pty\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\n\r\n")
        ws.sendall(msg.encode())
        data=ws.recv(8192)
        return ws,data
    ws,out=dial('invalid.local')
    ws.close()
    assert b'403' in out.splitlines()[0]
    ws,out=dial(addr)
    with closing(ws):
        if forbidden:
            assert b'403' in out.splitlines()[0]
            return
        assert b'101' in out.splitlines()[0],out[:60]
        def frame(kind,data):
            mask=os.urandom(4)
            ws.sendall(bytes([128+kind,128+len(data)])+mask+bytes(v^mask[i%4] for i,v in enumerate(data)))
        time.sleep(.4)
        frame(1,b'[112,27]')
        frame(2,b"printf 'ZENTAURI-%s\\n' SHELL; stty size\r")
        while b'ZENTAURI-SHELL' not in out or b'27 112' not in out:
            part=ws.recv(4096)
            assert part and len(out)<100000, out[-120:]
            out+=part
        frame(2,b'exit\r')


def test(binary,root):
    prefix="zen-local-"+secrets.token_hex(8)
    label="tools.test="+prefix
    container=network=registry=None
    tag=prefix+':local'
    pushed=None
    with sandbox(binary,root) as addr:
        def http(route,body,cookie='',token=None,expect=200):
            headers={'Origin':'http://'+addr,'X-Zentauri':'1','Cookie':cookie}
            if token:
                headers['Authorization']='Bearer '+token
            if isinstance(body,dict):
                headers['Content-Type']='application/json'
                body=json.dumps(body)
            with closing(HTTPConnection(addr,timeout=150)) as client:
                client.request('POST','/api/'+route,body,headers)
                res=client.getresponse()
                data=res.read()
                assert res.status in (expect if isinstance(expect,tuple) else (expect,)),(route, res.status, data[:300])
                return (json.loads(data) if res.getheader("Content-Type","").startswith("application/json") else data,
                        res.getheader('Set-Cookie','').split(';')[0])
        def act(op,args=None,**options):
            if 'token' not in options:
                options.setdefault('cookie',owner)
            return http('action',dict(op=op,args=args or {},context='default'),**options)[0]
        password=secrets.token_hex(18)
        _,owner=http('auth',dict(method='setup',username='owner',password=password,
                                 code=(root/'state/setup-token').read_text().strip()))
        try:
            assert not docker('ps','-aq','--filter','name='+prefix)
            assert not docker('network','ls','-q','--filter','name='+prefix)
            assert not docker('image','ls','-q',tag)
            container=docker('run','--pull=never','-d','--name',prefix,'--label',label,'--cap-drop=ALL',
                             '--security-opt=no-new-privileges:true','--read-only','node:24-bookworm-slim','sleep','850')
            terminal(addr,container,owner)
            print('PASS  real Docker PTY, keyboard, resize and rejected foreign origin',flush=True)
            act('user.save',dict(name='sam',password=password,admin=False,grants={'default':'operator'}))
            _,sam=http('auth',dict(method='login',username='sam',password=password))
            terminal(addr,container,sam,True)
            key=act('token.issue',dict(name='local',days=1),cookie=sam)['token']
            act('scope.save',dict(name='sam',ids=[container]))
            assert [v['id'] for v in act('snapshot',token=key)['containers']]==[container]
            act('container.logs',dict(id=container),token=key)
            act('container.logs',dict(id='f'*64),token=key,expect=403)
            act('stack.restart',dict(name='invalid',members=[container]),token=key,expect=403)
            act('local.map',token=key,expect=403)
            act('token.issue',dict(name='loop',days=1),token=key,expect=403)
            act('token.revoke',dict(id=act('token.list',cookie=sam)[0]['id']),cookie=sam)
            act('snapshot',token=key,expect=401)
            if os.environ.get("ZENTAURI_TEST_GPU") == "1":
                gname = prefix + "-gpu"
                spec = dict(image="node:24-bookworm-slim", gpu="all", labels=label, network="none",
                            command=json.dumps(["sleep","60"]), readOnly=True, capDrop="ALL")
                try:
                    result = act("workload.create",dict(name=gname,confirm=gname,spec=spec,start=True,pull=False),expect=(200,400))
                    if "id" in result:
                        print("PASS  GPU-enabled container started")
                    else:
                        assert "GPU" in result["error"], result["error"]
                        print("PASS  GPU request rejected with specific setup guidance")
                finally:
                    owned = docker("ps","-aq","--no-trunc","--filter","label="+label,"--filter","name="+gname)
                    if owned:
                        docker("rm","-fv",owned)
            print('PASS  restricted inventory, API tokens, permission enforcement and revocation',flush=True)
            act('local.network',dict(name=prefix,driver='bridge',internal=True))
            network=docker('network','inspect','--format','{{.Id}}',prefix)
            net=dict(network=network,id=container,alias='sample',name=prefix)
            act('local.connect',net)
            def links():
                return next(n for n in act('local.map') if n['id']==network)['members']
            assert links()[0]['id']==container
            act('local.disconnect',net)
            assert not links()
            print('PASS  isolated bridge network, attach, topology and disconnect',flush=True)
            registry=docker('run','-d','--pull=never','--label',label,'--name',prefix+'-registry','-p',
                            '127.0.0.1::5000','--tmpfs','/var/lib/registry','registry:2')
            host=docker('port',registry,'5000/tcp')
            assert host.startswith('127.0.0.1:')
            pushed=host+'/'+prefix+':test'
            act('local.build',dict(name=tag,dockerfile=f'FROM scratch\nLABEL {label}\nCMD ["/true"]\n'))
            act('local.tag',dict(source=tag,name=pushed))
            act('local.push',dict(name=pushed,confirm=pushed))
            assert prefix in act('local.registry',dict(name=host))['items']
            assert 'test' in act('local.registry',dict(name=host,repo=prefix))['items']
            print('PASS  Dockerfile, tag, loopback registry push, catalog and tags',flush=True)
            docker('image','rm',pushed)
            pushed=None
            data,_=http('archive?'+urlencode(dict(mode='save',context='default',name=tag)),b'',owner)
            assert len(data)>512
            docker('image','rm',tag)
            http('archive?mode=load&context=default',data,owner)
            assert docker('image','inspect','--format','{{index .Config.Labels "tools.test"}}',tag)==prefix
            candidate=next(i for i in act('local.unused') if i['names']==[tag])
            act('local.cleanup',dict(images=[candidate],confirm='REMOVE'))
            assert not docker('image','ls','-q',tag)
            print('PASS  image save, load, preview and targeted removal',flush=True)
            act('notify.save',dict(name='telegram',token='123:fixture',chat='123'))
            assert act('notify.status')==['telegram']
            act('notify.disconnect',dict(name='telegram'))
            assert not act('notify.status')
            print('PASS  channel configuration and removal, no messages sent',flush=True)
        finally:
            for cid in (registry,container):
                if cid and docker('inspect','--format','{{index .Config.Labels "tools.test"}}',cid)==prefix:
                    docker('rm','-fv',cid)
            if network:
                docker('network','rm',network)
            for ref in (pushed,tag):
                if ref and docker('image','ls','-q',ref) and docker('image','inspect','--format','{{index .Config.Labels "tools.test"}}',ref)==prefix:
                    docker('image','rm',ref)
            assert not docker('ps','-aq','--filter','label='+label)
            print('PASS  scoped cleanup',flush=True)


if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='zentauri-tools-') as name:
        test(Path(sys.argv[1]).resolve(),Path(name))
