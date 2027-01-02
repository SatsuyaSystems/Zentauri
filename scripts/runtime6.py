"""Start on demand. A restricted, ephemeral network relay never sees the Docker socket."""
import asyncio
import contextlib
import html
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import sys
import tempfile
import time

ROOT = Path('/data')
CONFIG = ROOT / 'runtime6.json'
COUNTERS = ROOT / 'runtime6-stats.json'
MAINT = ROOT / 'maintenance-profile.json'
SCRIPT = '/usr/local/lib/zentauri/runtime6.py'


def require(test, message='Check the wake rule and the selected service.'):
    if not test:
        raise ValueError(message)


def rules():
    return json.loads(CONFIG.read_bytes()) if CONFIG.exists() else []


def counters():
    return json.loads(COUNTERS.read_bytes()) if COUNTERS.exists() else {}


def persist(path, value):
    with tempfile.NamedTemporaryFile('w', dir=ROOT, delete=False) as out:
        json.dump(value,out)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name,path)


def checked(id, port=None, java=False):
    from control import eligible
    c=eligible(id)
    require(c["State"]["Status"] in ('created','exited','running'), 'Service is paused, restarting or unavailable.')
    require(not c["HostConfig"]["NetworkMode"].startswith("container:") and not c['HostConfig']['Privileged'] and c['HostConfig']['NetworkMode'] not in ('host','none')
            and not any(m.get('Source','').endswith(('/docker.sock','/containerd.sock')) for m in c.get('Mounts',[])),
            'Choose a non-privileged service with no engine socket.')
    if port is not None:
        candidates=[]
        for dest, bindings in (c['HostConfig']['PortBindings'] or {}).items():
            if not dest.endswith('/tcp') or dest.split('/')[0] in ('2375','2376','25575'):continue
            for b in bindings or []:
                if b['HostPort']==str(port) and b.get('HostIp') in ('','0.0.0.0','127.0.0.1'):
                    candidates.append(dest)
        require(len(candidates)==1,'Publish one fixed TCP backend port on loopback or all IPv4 interfaces.')
        if java:
            require(c['Config']['Image'].split('@')[0].split(':')[0] in (
                    'itzg/minecraft-server','docker.io/itzg/minecraft-server',
                    'index.docker.io/itzg/minecraft-server','registry-1.docker.io/itzg/minecraft-server'),
                    'Select an itzg Minecraft Java service.')
        if c['State']['Status']=='running':
            require(any(v['HostPort']==str(port) and v.get('HostIp') in ('0.0.0.0','127.0.0.1')
                    for v in (c['NetworkSettings']['Ports'].get(candidates[0]) or [])),
                    'The running port no longer matches the rule.')
    return c


def validate(a):
    depend=a.get('dependencies',[])
    require(type(depend) is list and len(depend)<=6 and len(set(depend))==len(depend) and a['id'] not in depend)
    for k in ['listen','backend']:
        require(type(a[k]) is int and 1024<=a[k]<=65535 and a[k] not in (2375,2376,7878,25575),
                'Choose unreserved TCP ports from 1024 to 65535.')
    require(a['listen']!=a['backend'] and a['protocol'] in ('http','java'))
    require(type(a['idle']) is int and (a['idle']==0 or 5<=a['idle']<=1440))
    for k in ['from','until']:
        require(type(a[k]) is int and 0<=a[k]<24)
    require(isinstance(a['title'],str) and 1<=len(a['title'])<=80 and a['title'].isprintable())
    address=ipaddress.IPv4Address(a.get('bind','127.0.0.1'))
    require(str(address)=='127.0.0.1' or any(address in ipaddress.ip_network(n)
        for n in ('10.0.0.0/8','192.168.0.0/16','172.16.0.0/12')), 'Enter loopback or a specific private LAN IPv4 address.')
    require(str(address)=="127.0.0.1" or a.get("allowLan") is True,"Explicitly allow connections from the selected LAN.")
    c=checked(a['id'],a['backend'],a['protocol']=='java')
    require(a['confirm']==c['Name'][1:],'Type the exact service name.')
    for id in depend:checked(id)
    out={k:a[k] for k in ('id','title','backend','listen','protocol','from','until','idle')}
    return dict(out,name=c['Name'][1:],dependencies=depend,bind=str(address),revision=os.urandom(16).hex())


def scheduled(rule,hour):
    a,b=rule['from'],rule['until']
    return a==b or (a<=hour<b if a<b else hour>=a or hour<b)


def edit(op,a):
    rows=rules()
    if op=='runtime6.status':
        return dict(rules=rows,stats=counters(),maintenance=MAINT.exists())
    if op=='runtime6.remove':
        other=[r for r in rows if r['revision']!=a['revision']]
        require(len(other)<len(rows),'This rule is no longer active.')
        persist(CONFIG,other)
    elif op=='runtime6.save':
        require(len(rows)<8,'Remove a rule before adding another. Eight listeners are supported.')
        row=validate(a)
        require(not any(r['id']==row['id'] or row['listen'] in (r['listen'],r['backend'])
                        or row['backend']==r['listen'] for r in rows),
                'A rule already uses the service or port.')
        from operations import ports
        require(not any(p['port']==row['listen'] and p['proto']=='tcp' for p in ports()),
                'The listener port is already in use.')
        persist(CONFIG,rows+[row])
    else:raise ValueError('Unknown operation.')
    return {}


def varint(n):
    out=bytearray()
    while n>127:
        out.append(128+(n&127))
        n >>= 7
    return bytes(out)+bytes([n])


def readvar(buf,at):
    value=0
    for i in range(5):
        b=buf[at+i]
        value |= (b&127) << (7*i)
        if b<128:return value,at+i+1
    raise ValueError('Invalid handshake')


def handshake(buf):
    size,i=readvar(buf,0)
    require(size<=1024 and size+i==len(buf) and buf[i]==0)
    version,i=readvar(buf,i+1)
    length,i=readvar(buf,i)
    require(0<length<=255 and len(buf)==i+length+3 and buf[-1] in (1,2))
    buf[i:i+length].decode('utf8')
    return version,buf[-1]


async def receive(reader,java):
    if java:
        size=bytearray()
        for _ in range(3):
            size.extend(await reader.readexactly(1))
            if size[-1]<128:break
        n,_=readvar(size,0)
        require(0<n<=1024)
        buf=bytes(size)+await reader.readexactly(n)
        version,phase=handshake(buf)
        return buf,phase==1,version
    head=await reader.readuntil(b'\r\n\r\n')
    require(len(head)<32768 and re.match(br'(?:GET|HEAD|POST|OPTIONS|PUT|DELETE|PATCH) /[^ \r\n]* HTTP/1\.[01]\r\n',head))
    return head,False,0


async def wait_page(writer, title, java, status, version, phase):
    label=title+' · '+phase
    if java:
        msg={'text':label}
        if status:
            msg={'description':msg,'players':{'max':0,'online':0},'version':{'name':'Zentauri','protocol':version}}
        data=json.dumps(msg).encode()
        record=b'\0'+varint(len(data))+data
        writer.write(varint(len(record))+record)
    else:
        body=('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
              '<meta http-equiv="refresh" content="5"><title>Starting</title>'
              '<style>body{display:grid;place-content:center;background:#100e18;color:white;min-height:90vh;'
              'font:17px system-ui}progress{accent-color:#ad86ff}small{color:#c6bbdc}</style>'
              '<small>ZENTAURI</small><h2>'+html.escape(title)+'</h2><p>'+html.escape(phase)+'</p>'
              '<progress></progress><p>Checking again in 5 seconds.</p>').encode()
        writer.write(b'HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nCache-Control: no-store\r\n'
                     b'Content-Type: text/html; charset=utf-8\r\nConnection: close\r\nContent-Length: '+
                     str(len(body)).encode()+b'\r\n\r\n'+body)
    await writer.drain()


async def pump(source,dest):
    while chunk:=await source.read(65536):
        dest.write(chunk)
        await dest.drain()


async def relay(rule):
    # The only arguments are presentation and port settings. The parent
    # must authorize each stream after checking the exact Docker binding.
    java=rule['protocol']=='java'
    jobs={}
    number=0
    def emit(**event):print(json.dumps(event),flush=True)

    async def client(reader,writer):
        nonlocal number
        if len(jobs)>=64:
            writer.close()
            return
        number+=1
        rid=str(number)
        jobs[rid]=asyncio.get_running_loop().create_future()
        tasks=[]
        upstream=None
        try:
            head,status,version=await asyncio.wait_for(receive(reader,java),5)
            emit(connect=rid,status=status)
            phase=await asyncio.wait_for(jobs[rid],8)
            if phase=='Ready':
                try:
                    upstream_reader,upstream=await asyncio.wait_for(asyncio.open_connection('127.0.0.1',rule['backend']),3)
                except OSError:phase='Waiting for the service'
            if phase!='Ready':
                await wait_page(writer,rule['title'],java,status,version,phase)
                return
            upstream.write(head)
            await upstream.drain()
            tasks=[asyncio.create_task(pump(reader,upstream)),asyncio.create_task(pump(upstream_reader,writer))]
            await asyncio.wait(tasks,return_when=asyncio.FIRST_COMPLETED)
        except (ValueError,IndexError,OSError,EOFError,TimeoutError,asyncio.LimitOverrunError):
            pass
        finally:
            for task in tasks:task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
            jobs.pop(rid,None)
            emit(close=rid)
            if upstream:upstream.close()
            writer.close()

    pipe=asyncio.StreamReader()
    await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(pipe),sys.stdin)
    server=await asyncio.start_server(client,rule['bind'],rule['listen'],limit=32768)
    async with server:
        emit(ready=True)
        while line:=await asyncio.wait_for(pipe.readline(),20):
            event=json.loads(line)
            future=jobs.get(event.get('id'))
            if future and not future.done():future.set_result(event['state'])


def still_allowed(rule):
    return not MAINT.exists() and rule in rules() and scheduled(rule,time.gmtime().tm_hour)


def transition(rule,cid,command):
    from resilience import verify
    import subprocess
    require(rule in rules() and not MAINT.exists())
    if command=='start':
        require(still_allowed(rule))
    verify(dict(ids=[cid]))
    item=target(rule) if cid==rule['id'] else checked(cid)
    require(rule in rules() and not MAINT.exists())
    require(item['State']['Status'] in (('created','exited') if command=='start' else ('running',)))
    subprocess.run(['docker','--context','default',command,cid],timeout=45,check=True,
                   stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)


def target(rule):
    c=checked(rule['id'],rule['backend'],rule['protocol']=='java')
    require(c["Name"][1:]==rule['name'],'Target changed')
    return c


def health(c):
    return c['State']['Status']=='running' and (c['State'].get('Health') or {}).get('Status','healthy')=='healthy'


def estimate(cid):
    from inspector import read
    s=read('/containers/'+cid+'/stats?stream=false&one-shot=true')
    return s.get('memory_stats',{}).get('usage')


def idle_safe(rule, since):
    from operations import helper
    c=target(rule)
    if not health(c) or c['State']['StartedAt']!=since:return False
    # Do not stop a workload when its network namespace cannot be inspected.
    # Require successful IPv4 enumeration. IPv6 may be disabled on the host.
    probe = """
import json,os
def active(table):
    with open(table) as rows:
        next(rows)
        return any(row.split()[3] in ("01","02","03","08") for row in rows)
print(json.dumps(active("/proc/net/tcp") or
                 (os.path.exists("/proc/net/tcp6") and active("/proc/net/tcp6"))))
"""
    return helper(probe,[],options=['--network=container:'+rule['id']]) is False


def command(rule,image):
    # The helper's label prevents it from being managed as a normal service.
    public={k:rule[k] for k in ('title','bind','protocol','listen','backend')}
    return ['docker','--context','default','run','--rm','--pull=never','--network=host','-i',
        '--user=65534:65534','--read-only','--label=io.zentauri.protected=true',
        '--security-opt=no-new-privileges','--cap-drop=ALL','--cpus=0.25','--memory=128m','--pids-limit=16',
        '--entrypoint=python3',image,'-IB',SCRIPT,'relay',json.dumps(public)]


class Watch:
    def __init__(self,rule,s):
        self.r=rule
        self.s=s
        self.s.update(state='Starting listener',active=0)
        self.active=set()
        self.last=0
        self.since=''
        self.retry=0
        self.task=None
        self.ready=False

    def touch(self):
        self.last=int(time.time())
        self.s.update(last=self.last)

    async def wake(self):
        try:
            for index,cid in enumerate([*self.r['dependencies'],self.r['id']]):
                require(still_allowed(self.r))
                is_app=cid==self.r['id']
                self.s['state']='Starting service' if is_app else 'Starting dependency '+str(index+1)
                item=await asyncio.to_thread(target,self.r) if is_app else await asyncio.to_thread(checked,cid)
                if item['State']['Status']!='running':
                    await asyncio.to_thread(transition,self.r,cid,'start')
                    if is_app:self.s['wakes']=self.s.get('wakes',0)+1
                for _ in range(90):
                    require(still_allowed(self.r))
                    item=await asyncio.to_thread(checked,cid)
                    if health(item):break
                    await asyncio.sleep(1)
                else:raise ValueError('Startup timeout')
                if is_app:
                    self.since=item['State']['StartedAt']
                    self.touch()
            self.s['state']='Ready'
        except Exception:
            self.s['state']='Start failed · check service and storage'
            self.retry=time.monotonic()+60

    async def handle(self, status):
        c=await asyncio.to_thread(target,self.r)
        if health(c):
            self.s['state']='Ready'
            return 'Ready'
        if c['State']['Status']=='running':return 'Waiting for health check'
        if not still_allowed(self.r):return 'Outside wake hours or under maintenance'
        if not status and (not self.task or self.task.done()) and self.retry<=time.monotonic():
            self.task=asyncio.create_task(self.wake())
            return 'Starting service'
        return self.s['state']

    async def control(self, io):
        while self.r in rules():
            io.write(b'{}\n')
            await io.drain()
            await asyncio.sleep(4)

    async def monitor(self):
        while self.r in rules():
            try:
                c=await asyncio.to_thread(target,self.r)
                self.s['checked']=int(time.time())
                if c['State']['Status']!='running':
                    self.since=''
                    if not self.s.get('offAt'):self.s['offAt']=int(time.time())
                    if (not self.task or self.task.done()) and self.retry<=time.monotonic():
                        self.s['state']='Asleep' if still_allowed(self.r) else 'Quiet hours'
                else:
                    off=self.s.pop('offAt',None)
                    if off:self.s['saved']=int(self.s.get('saved',0))+max(0,int(time.time())-off)
                    if self.since!=c['State']['StartedAt']:
                        self.since=c['State']['StartedAt']
                        self.touch()
                    self.s['state']='Ready' if health(c) else 'Waiting for health check'
                    if self.ready and self.r['idle'] and not MAINT.exists() and not self.active and time.time()-self.last>self.r['idle']*60:
                        # Idle is opt-in. Account for direct connections as well
                        # as connections held open through this relay.
                        if await asyncio.to_thread(idle_safe,self.r,self.since):
                            self.s['memory']=await asyncio.to_thread(estimate,self.r['id'])
                            if not self.active and time.time()-self.last>self.r['idle']*60:
                                self.s['state']='Stopping idle service'
                                await asyncio.to_thread(transition,self.r,self.r['id'],'stop')
                                self.since=''
                                self.s['offAt']=int(time.time())
                                self.s['state']='Asleep'
                        else:self.touch()
            except Exception:
                self.s['state']='Check target, storage and Docker'
            await asyncio.sleep(12)

    async def serve(self, proc):
        while data:=await proc.stdout.readline():
            event=json.loads(data)
            if event.get('ready'):
                self.ready=True
                self.s['state']='Listening'
            if 'close' in event:
                if event['close'] in self.active:self.touch()
                self.active.discard(event['close'])
            elif 'connect' in event:
                key=event['connect']
                status=bool(event['status'])
                if not status:
                    self.touch()
                    self.active.add(key)
                try:state=await self.handle(status)
                except Exception:state='Service unavailable'
                proc.stdin.write((json.dumps(dict(id=key,state=state))+'\n').encode())
                await proc.stdin.drain()
            self.s['active']=len(self.active)

    async def run(self,image):
        while self.r in rules():
            proc=await asyncio.create_subprocess_exec(*command(self.r,image),stdin=asyncio.subprocess.PIPE,
                      stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.DEVNULL)
            jobs=[asyncio.create_task(f) for f in (self.serve(proc),self.control(proc.stdin),self.monitor())]
            try:
                await asyncio.wait(jobs,return_when=asyncio.FIRST_COMPLETED)
            finally:
                if self.task:jobs.append(self.task)
                for job in jobs:job.cancel()
                await asyncio.gather(*jobs,return_exceptions=True)
                self.ready=False
                self.active.clear()
                self.s.update(state='Listener unavailable · check the host address and port',active=0)
                proc.stdin.close()
                with contextlib.suppress(TimeoutError):await asyncio.wait_for(proc.wait(),5)
                if proc.returncode is None:proc.kill()
            await asyncio.sleep(20)


async def supervisor():
    from inspector import read
    image=read('/containers/'+socket.gethostname()+'/json')['Image']
    require(re.fullmatch(r'sha256:[a-f0-9]{64}',image))
    owner=os.getppid()
    stats=counters()
    children={}
    last=None
    while os.getppid()==owner:
        current={r['revision']:r for r in rules()}
        for key in list(children):
            if key not in current or children[key].done():
                job=children.pop(key)
                job.cancel()
                await asyncio.gather(job,return_exceptions=True)
                stats.pop(key,None)
        for key,rule in current.items():
            if key not in children:
                children[key]=asyncio.create_task(Watch(rule,stats.setdefault(key,{})).run(image))
        stats={k:v for k,v in stats.items() if k in current}
        data=json.dumps(stats)
        if last!=data:persist(COUNTERS,stats)
        last=data
        if not current:break
        await asyncio.sleep(1)


if __name__=='__main__':
    os.umask(0o077)
    sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
    mode=sys.argv[1]
    if mode=='relay':asyncio.run(relay(json.loads(sys.argv[2])))
    elif mode=='monitor':asyncio.run(supervisor())
    else:
        try:print(json.dumps(edit(mode,json.load(sys.stdin))))
        except ValueError as e:print(json.dumps(dict(error=str(e)[:187])))
        except Exception:print(json.dumps(dict(error='Check the service, host and listener settings.')))

