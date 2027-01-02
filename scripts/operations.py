"""Fixed local observations and reviewable copies of stopped Docker mounts."""
import json
import os
import re
import socket
import sqlite3
from contextlib import closing
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from inspector import read, diagnose, safe_path


def require(condition, error):
    if not condition:
        raise ValueError(error)


def inspect(cid):
    require(isinstance(cid,str) and re.fullmatch('[a-f0-9]{64}',cid), "Select a current container.")
    c=read('/containers/'+cid+'/json')
    require(c["Id"]==cid,"Container changed.")
    return c


def helper(code, args, mounts=(), options=(), timeout=12):
    me=read("/containers/"+socket.gethostname()+"/json")
    image=me["Image"]
    require(re.fullmatch("sha256:[a-f0-9]{64}", image), "Unknown image")
    cmd=["docker","--context","default","run","--rm","--pull=never","--read-only",
         "--cpus=0.6","--pids-limit=24","--memory=192m","--cap-drop=ALL",
         "--security-opt=no-new-privileges","--entrypoint=python3",*options]
    for m in mounts:
        cmd.extend(["--mount",m])
    data=subprocess.check_output([*cmd,image,"-IBc",code,*args],timeout=timeout,stderr=subprocess.DEVNULL)
    return json.loads(data)


PORTS=r"""
import glob,json,os,socket,struct
table={}
for proto in ("tcp","udp","tcp6","udp6"):
    try:
        lines=open('/proc/net/'+proto).readlines()[1:]
    except OSError:
        continue
    for line in lines:
        fields=line.split()
        if fields[3]!=('0A' if proto.startswith('tcp') else '07'):continue
        ip,port=fields[1].split(':')
        raw=b''.join(struct.pack("=I",int(ip[i:i+8],16)) for i in range(0,len(ip),8))
        address=socket.inet_ntop(socket.AF_INET6 if len(raw)==16 else socket.AF_INET,raw)
        table[fields[9]]=dict(ip=address,port=int(port,16),proto=proto[:3],owner='',pid=None)
for path in glob.iglob('/proc/[0-9]*/fd'):
    try:
        pid=path.split('/')[2]
        for fd in os.listdir(path):
            try:link=os.readlink(path+'/'+fd)
            except OSError:continue
            if link.startswith('socket:[') and link[8:-1] in table:
                table[link[8:-1]].update(pid=int(pid),owner=open('/proc/'+pid+'/comm').read().strip()[:64])
    except OSError:continue
print(json.dumps(list(table.values())[:8192]))
"""


def ports():
    items=helper(PORTS,[],options=["--network=host","--pid=host"])
    for c in read('/containers/json?all=1'):
        for p in c.get("Ports") or []:
            if "PublicPort" not in p:continue
            ip=p.get("IP") or "0.0.0.0"
            record=next((x for x in items if x["ip"]==ip and x["port"]==p["PublicPort"] and x["proto"]==p["Type"]),None)
            if record is None:
                record=dict(ip=ip,port=p["PublicPort"],proto=p["Type"])
                items.append(record)
            record.update(id=c["Id"],owner=c["Names"][0].lstrip("/"),target=p["PrivatePort"])
    return sorted(items,key=lambda p:(p["port"],p["proto"],p["ip"]))


def dependencies():
    rows=read("/containers/json?all=1")
    out=[]
    for c in rows:
        labels=c.get("Labels") or {}
        project=labels.get("com.docker.compose.project")
        nodes=[]
        for dependency in (labels.get("com.docker.compose.depends_on") or "").split(","):
            if not project or not dependency:continue
            name,_,condition=dependency.partition(":")
            targets=[x["Id"] for x in rows if (x.get("Labels") or {}).get("com.docker.compose.project")==project and (x.get("Labels") or {}).get("com.docker.compose.service")==name]
            nodes.append(dict(name=name,kind=condition.split(":")[0] or 'depends_on',ids=targets))
        mode=(c.get('HostConfig') or {}).get('NetworkMode','')
        if mode.startswith('container:'):
            link=mode.split(':',1)[1]
            nodes.append(dict(name=link[:12],kind="network namespace",ids=[x["Id"] for x in rows if x["Id"]==link or '/'+link in x["Names"]]))
        out.append(dict(id=c["Id"],name=c["Names"][0].lstrip("/"),stack=project,dependencies=nodes))
    return out


COPY=r"""
import hashlib,json,os,signal,shutil,stat
signal.alarm(1800)
def onerror(e):raise e
def traverse(base,dest=None):
    total=count=0
    digest=hashlib.sha256()
    for path,dirs,files in os.walk(base,onerror=onerror):
        dirs.sort();files.sort()
        for leaf in dirs+files:
            src=os.path.join(path,leaf)
            st=os.lstat(src)
            if not (stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode)) or stat.S_ISREG(st.st_mode) and st.st_nlink!=1: raise ValueError()
            if os.listxattr(src,follow_symlinks=False):raise ValueError()
            rel=os.path.relpath(src,base)
            digest.update(os.fsencode(rel)+b'\0')
            if dest:dst=os.path.join(dest,rel)
            if stat.S_ISDIR(st.st_mode):
                if dest:os.mkdir(dst,0o700)
            else:
                h=hashlib.sha256()
                with os.fdopen(os.open(src,os.O_NOFOLLOW|os.O_RDONLY),'rb') as f:
                    out=open(dst,'xb') if dest else None
                    try:
                        while block:=f.read(262144):
                            total+=len(block)
                            h.update(block)
                            if out:out.write(block)
                    finally:
                        if out:out.close()
                count+=1
                digest.update(h.digest())
            if dest:
                os.chown(dst,st.st_uid,st.st_gid,follow_symlinks=False)
                shutil.copystat(src,dst,follow_symlinks=False)
    return total,count,digest.digest()
if os.listdir('/to'):raise ValueError()
a=traverse('/from','/to')
if a!=traverse('/to') or a!=traverse('/from'):raise ValueError()
st=os.stat('/from')
os.chown('/to',st.st_uid,st.st_gid)
shutil.copystat('/from','/to')
print(json.dumps(dict(bytes=a[0],files=a[1])))
"""


def overlaps(a,b):
    return a==b or a.startswith(b.rstrip("/")+"/") or b.startswith(a.rstrip("/")+"/")


def migrate(args):
    c=inspect(args.get('id'))
    labels=c['Config'].get('Labels') or {}
    require(c['State']['Status'] in ('created','exited') and c['Name'].lstrip('/')==args.get('confirm')
            and not any(k in labels for k in ('com.docker.compose.project','com.docker.swarm.service.name','io.zentauri.protected')),
            "Select a stopped standalone container and confirm its name.")
    mounts=c["Mounts"]
    target=args.get("target")
    m=next((x for x in mounts if x["Destination"]==target),None)
    require(m and m["Type"] in ('volume','bind') and all(x['Type'] in ('bind','volume') for x in mounts)
            and not any(x!=m and overlaps(x['Destination'],target) for x in mounts),
            "Use simple non-overlapping mounts.")
    require(not any(x.get('VolumeOptions',{}).get('Subpath') or x.get("BindOptions",{}).get("Propagation") not in (None,"","rprivate") for x in c["HostConfig"].get("Mounts") or []),
            "Volume subpaths and custom propagation are not supported.")
    def source(x):
        return x["Name"] if x["Type"]=="volume" else x["Source"]
    def valid(path):
        return safe_path(path) and not overlaps(path,'/srv/zentauri') or bool(re.fullmatch('/srv/zentauri/(?:migrations|apps|games)/[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*',path))
    old=source(m)
    require((m["Type"]=='volume' and m.get('Driver')=='local' and re.fullmatch('[a-zA-Z0-9_.-]+',old)) or (m["Type"]=='bind' and valid(old)),'This source cannot be migrated safely.')
    new=args.get('destination','')
    folder=args.get('kind')=='bind'
    require(isinstance(new,str) and (valid(new) if folder else re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_.-]{1,93}',new)), 'Use a dedicated absolute folder or a new Docker volume name.')
    require(new!=old and not(folder and overlaps(m["Source"],new)), "Source and destination overlap.")
    for row in read("/containers/json?all=1"):
        for other in row.get("Mounts") or []:
            src=other.get("Source","")
            if not src:continue
            if folder and overlaps(new,src):
                if src=='/srv/zentauri' and other['Destination']=='/data' and row['Id'].startswith(socket.gethostname()):continue
                raise ValueError("Destination is already attached.")
            if row["Id"]!=c["Id"] and row["State"] not in ("created","exited") and overlaps(m["Source"],src):
                if src=='/srv/zentauri' and row['Id'].startswith(socket.gethostname()):continue
                raise ValueError("Another running container uses this source.")
    if not folder:
        names={v["Name"] for v in read('/volumes').get('Volumes') or []}
        require(new not in names,"Use a new volume name.")
        subprocess.run(["docker","--context","default","volume","create","--label","io.zentauri.migration="+c["Id"],new],check=True,capture_output=True,timeout=20)
        v=read('/volumes/'+new)
        require(v["Driver"]=='local' and (v.get("Labels") or {}).get("io.zentauri.migration")==c["Id"] and not v.get("Options"),"New volume changed.")
    src="type="+m['Type']+",src="+old+",dst=/from,readonly,"+("bind-recursive=disabled" if m['Type']=='bind' else 'volume-nocopy')
    dst=("type=bind,src="+new+",dst=/to,bind-recursive=disabled") if folder else ("type=volume,src="+new+",dst=/to,volume-nocopy")
    try:
        result=helper(COPY,[],[src,dst],["--network=none","--cap-add=CHOWN","--cap-add=FOWNER","--cap-add=DAC_OVERRIDE"],1830)
    except Exception:
        raise ValueError("Copy or verification failed. Use an existing empty folder. Check capacity, permissions and links. Source retained. Inspect the destination before retrying.")
    result.update(old=old,new=new,target=target)
    return result


PROBE=r"""
import http.client,socket,subprocess,sys,time,json
kind,port,path,ip=sys.argv[1:]
t=time.monotonic()
try:
    if kind=='http':
        conn=http.client.HTTPConnection('127.0.0.1',int(port),timeout=4)
        conn.request('GET',path)
        status=conn.getresponse().status
        ok=200<=status<400
        text='HTTP '+str(status)
    elif kind=='tcp':
        socket.create_connection(('127.0.0.1',int(port)),4).close()
        ok=True;text='Connected'
    else:
        ok=subprocess.run(['ping','-n','-c','1','-W','3',ip],capture_output=True,timeout=5).returncode==0
        text='Echo reply' if ok else 'No echo reply'
except Exception:
    ok=False;text='No response'
print(json.dumps(dict(ok=ok,message=text,ms=int((time.monotonic()-t)*1000))))
"""


def probe(a,c):
    if not c['State']['Running']:return dict(ok=False,message="Stopped",ms=None)
    require(c['HostConfig']['NetworkMode']!='host','Host-network probes are unavailable.')
    kind=a["trigger"]
    ip=next((n['IPAddress'] for n in c['NetworkSettings']['Networks'].values() if n.get('IPAddress')),None)
    opts=["--network=container:"+c["Id"]]
    if kind=='ping':
        require(ip,"This container has no IPv4 address.")
        opts=["--network=host","--cap-add=NET_RAW"]
    return helper(PROBE,[kind,str(a.get("port",80)),a.get("path","/"),ip or ""],options=opts)


def disk():
    fs=os.statvfs('/data')
    return dict(free=fs.f_bavail*fs.f_frsize,total=fs.f_blocks*fs.f_frsize)


def measure():
    now=int(time.time())
    d=disk()
    with closing(sqlite3.connect('/data/capacity.sqlite3',timeout=4)) as db, db:
        db.execute('create table if not exists disk(at integer primary key,free integer,total integer)')
        db.execute('delete from disk where at < ? or at>?',(now-30*86400,now+300))
        db.execute('insert or replace into disk values (?,?,?)',(now//3600*3600,d['free'],d['total']))
        samples=db.execute('select at,free from disk where total=? order by at',(d['total'],)).fetchall()
    daily=days=None
    if len(samples)>1 and samples[-1][0]-samples[0][0]>=86400:
        avg=sum(x[0] for x in samples)/len(samples)
        daily=-86400*sum((x-avg)*y for x,y in samples)/sum((x-avg)**2 for x,y in samples)
        if daily>0:days=round(d['free']/daily,2)
    return dict(**d,daily=daily,days=days,samples=samples[-720:])


def run(op,a):
    if op.startswith("player."):
        from players import player
        return player(op,a,inspect,helper)
    if op=='tools.weather':
        from directory import weather
        return weather(a)
    if op=='tools.files':
        from directory import files
        return files(a)
    if op=='tools.doctor':
        from directory import doctor
        return doctor(a)
    if op=='tools.migrate':return migrate(a)
    if op=='tools.dependencies':return dependencies()
    if op=='tools.ports':return ports()
    if op=='tools.forecast':return measure()
    if op=='tools.crash':
        c=inspect(a["id"])
        info=diagnose(c["Id"])
        logs=[]
        db=Path('/data/timeline.sqlite3')
        if db.exists():
            with closing(sqlite3.connect("file:/data/timeline.sqlite3?mode=ro",uri=True)) as conn:
                logs=conn.execute("select at,kind from events where ctx='default' and id=? order by at desc limit 25",(c["Id"],)).fetchall()
        return dict(**info,events=logs,exit=c["State"]["ExitCode"],ended=c["State"].get("FinishedAt"),oom=c["State"].get("OOMKilled"))
    if op=='probe':
        if a['trigger']=='disk':
            d=disk()
            return dict(ok=d['free']*100>=a['limit']*d['total'],message=f"{100*d['free']/d['total']:.1f}% free")
        c=inspect(a['id'])
        require(c['Name'].lstrip('/')==a['name'] and not (c['Config'].get('Labels') or {}).get('io.zentauri.protected'),"Target changed or protected.")
        if a['trigger']=='restart':
            total=c['RestartCount']
            return dict(ok=True,counter=total,message=f"{total} restarts")
        if a['trigger']=='health':
            good=c['State']['Running'] and (c['State'].get('Health') or {}).get("Status","healthy")=="healthy"
            return dict(ok=good,message="Ready" if good else "Unavailable")
        if a['trigger']=='weekly':
            return dict(ok=True,message="Scheduled")
        require(a['trigger'] in ['http','tcp','ping'],'Unknown probe.')
        return probe(a,c)
    raise ValueError("Unknown observation")


if __name__=="__main__":
    try:
        print(json.dumps(run(sys.argv[1],json.load(sys.stdin)),separators=(',',':')))
    except ValueError as ex:
        # Never return a raw engine response or process output.
        msg=str(ex)
        print(json.dumps({"error":msg if type(ex)==ValueError and len(msg)<220 else "Invalid observation."}))
    except Exception:
        print(json.dumps({"error":"Operation unavailable. Check container state, engine access and permissions."}))

