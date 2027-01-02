"""Packaged local controller. Fixed probes and reversible, reviewed host profiles."""
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import subprocess
import sys
import time
from contextlib import closing

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from operations import helper, inspect, ports, read, require

ROOT = Path('/data')
MAINTENANCE = ROOT / 'maintenance-profile.json'
PROFILES = ('Gaming', 'Normal', 'Power Saving', 'Maintenance', 'Night', 'Budget')


def database():
    db = sqlite3.connect(ROOT / 'control.sqlite3', timeout=3)
    try:
        db.execute('BEGIN IMMEDIATE')
        version = db.execute('PRAGMA user_version').fetchone()[0]
        require(version in (0, 1), 'Unknown Host Manager data version.')
        if not version:
            db.execute('CREATE TABLE reservation(port INTEGER, proto TEXT, label TEXT, PRIMARY KEY(port,proto))')
            db.execute('CREATE TABLE profile(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT)')
            db.execute('PRAGMA user_version=1')
        db.commit()
        return db
    except Exception:
        db.close()
        raise


def reservations(db):
    return [dict(port=p, proto=t, label=l) for p,t,l in db.execute('SELECT * FROM reservation ORDER BY port, proto')]


def reserve(db, args, release):
    p, proto, label = args['port'], args['proto'], args['label']
    require(type(p) is int and 1 <= p <= 65535 and proto in ('tcp','udp') and
            re.fullmatch(r'[\w .-]{1,60}',label) and label.strip(), 'Check the port, protocol and reservation name.')
    taken = [] if release else ports()
    with db:
        db.execute('BEGIN IMMEDIATE')
        if release:
            require(db.execute('DELETE FROM reservation WHERE port=? AND proto=? AND label=?',
                               (p,proto,label)).rowcount, 'Reservation changed. Refresh first.')
        else:
            used = {r['port'] for r in taken+reservations(db) if r['proto']==proto}
            if p in used:
                other = next((i for i in [*range(p+1,65536),*range(1024,p)] if i not in used),None)
                raise ValueError('Port already in use or reserved.' + (f' Try {other}/{proto}.' if other else ''))
            db.execute('INSERT INTO reservation VALUES(?,?,?)',(p,proto,label))
    return {'reserved':reservations(db)}


def eligible(cid):
    c = inspect(cid)
    labels = c['Config'].get('Labels') or {}
    require('io.zentauri.protected' not in labels and 'com.docker.swarm.service.name' not in labels
            and not cid.startswith(socket.gethostname()) and not c['HostConfig'].get('AutoRemove'),
            'Choose an unprotected, persistent Docker container.')
    return c


def running(cid):
    c = eligible(cid)
    require(c['State']['Status']=='running' and c['HostConfig']['NetworkMode'] not in ('host','none')
            and not c['HostConfig']['NetworkMode'].startswith('container:'), 'Choose a running, independently networked service.')
    return c


SOCKETS = r"""
import json,socket,struct
def decode(field):
    ip,p=field.split(':')
    raw=b''.join(struct.pack("=I",int(ip[i:i+8],16)) for i in range(0,len(ip),8))
    return [socket.inet_ntop(socket.AF_INET6 if len(raw)==16 else socket.AF_INET,raw),int(p,16)]
rows=[]
for name in ['tcp','tcp6']:
    try:
        with open('/proc/net/'+name) as f:
            next(f)
            for line in f:
                parts=line.split()
                if parts[3]=='01' and len(rows)<256:rows.append(decode(parts[1])+decode(parts[2]))
    except OSError:pass
print(json.dumps(rows))
"""
CONNECT = r"""
import socket,sys,time,json
start=time.monotonic()
try:
    with socket.create_connection((sys.argv[1],int(sys.argv[2])),timeout=3):ok=True
except OSError:ok=False
print(json.dumps(dict(ok=ok,ms=round(1000*(time.monotonic()-start)))))
"""


def network(a, probe):
    c = running(a['id'])
    opts=['--network=container:'+c['Id']]
    nets=c['NetworkSettings']['Networks']
    targets=[]
    for row in read('/containers/json'):
        if (row['Id']==c['Id'] or 'io.zentauri.protected' in (row.get('Labels') or {})
                or row['Id'].startswith(socket.gethostname())):continue
        for name,n in row['NetworkSettings']['Networks'].items():
            if name not in nets or not n.get('NetworkID') or nets[name]['NetworkID']!=n['NetworkID'] or not n.get('IPAddress'):continue
            ip=n['IPAddress']
            if not ipaddress.ip_address(ip).is_private:continue
            for port in sorted({p['PrivatePort'] for p in row.get('Ports',[]) if p['Type']=='tcp'}-{2375,2376}):
                targets.append(dict(id=row['Id'],name=row['Names'][0].lstrip('/'),ip=ip,port=port,network=name))
    if not probe:
        return dict(networks=list(nets), targets=targets, sockets=helper(SOCKETS,[],options=opts))
    item=next((x for x in targets if x==a['target']),None)
    require(item,'Check the target, network and published TCP port.')
    running(item['id'])
    return helper(CONNECT,[item['ip'],str(item['port'])],options=opts)


def current(db):
    row=db.execute('SELECT body FROM profile WHERE id=1').fetchone()
    return json.loads(row[0]) if row else dict(mode='Maintenance' if MAINTENANCE.exists() else 'Normal',changes=[])


def idle(cid):
    stats=read('/containers/'+cid+'/stats?stream=false')
    cpu,prev=stats['cpu_stats'],stats['precpu_stats']
    dt=cpu.get('system_cpu_usage',0)-prev.get('system_cpu_usage',0)
    require(prev.get('system_cpu_usage') and dt>0 and
            0 <= (cpu['cpu_usage']['total_usage']-prev['cpu_usage']['total_usage'])*cpu.get('online_cpus',1)/dt < .01,
            'CPU is active or unknown. Power Saving requires less than 1% of one core.')
    require(not helper(SOCKETS,[],options=['--network=container:'+running(cid)['Id']]),
            'An established TCP connection is still present.')


def snapshot(c):
    host=c['HostConfig']
    # Docker ignores --cpus=0, so an initially unlimited service uses a
    # reversible CFS quota with -1 as the documented unlimited value.
    nano=host['NanoCpus']
    effective=nano or max(0,host['CpuQuota'])*10000
    return dict(id=c['Id'],name=c['Name'].lstrip('/'),state=c['State']['Status'],
                since=c['State']['StartedAt'],cpu=effective,quota=not bool(nano),period=host['CpuPeriod'])


def preview(db, a):
    active=current(db)
    mode=a['mode']
    require(mode in PROFILES and (mode=='Normal') != (active['mode']=='Normal'),
            'Restore Normal before switching to another profile.')
    items=[]
    if mode=='Normal':
        for saved in active['changes']:
            try:
                c=eligible(saved['id'])
            except (OSError,ValueError,RuntimeError,KeyError):
                items.append(dict(saved,action='skip',state='unavailable'))
                continue
            row=snapshot(c)
            expected={'pause':'paused','stop':'exited','budget':'running'}[saved['action']]
            valid=row['since']==saved['since'] and row['name']==saved['name'] and row['state']==expected and row['cpu']==saved['after'] and row['quota']==saved['quota'] and row['period']==saved['period']
            items.append(dict(row,action={'pause':'unpause','stop':'start','budget':'budget'}[saved['action']] if valid else 'skip',after=saved['cpu']))
    elif mode in ('Gaming','Power Saving','Budget'):
        ids=a['ids']
        require(isinstance(ids,list) and 1<=len(ids)<=8 and len(set(ids))==len(ids),'Choose 1 to 8 distinct services.')
        for cid in ids:
            c=eligible(cid)
            row=snapshot(c)
            require(row['state']=='running','Choose running services only.')
            after=row['cpu']
            if mode=='Power Saving':idle(cid)
            if mode=='Budget':
                total=a.get('cores')
                require(type(total) in (float,int) and .01*len(ids)<=total<=1024 and
                        not row['period'] and c['HostConfig']['CpuQuota']<=0,
                        'Check the group CPU budget. Existing period or quota overrides cannot be changed here.')
                after=int(total*1e9/len(ids))
                if row['quota']:after=after//10000*10000
                require(not row['cpu'] or row['cpu']>=after, 'This would raise an existing CPU limit. Choose a smaller budget.')
            items.append(dict(row,after=after,action={'Gaming':'pause','Power Saving':'stop','Budget':'budget'}[mode]))
    evidence=json.dumps([active,mode,items],sort_keys=True).encode()
    return dict(mode=mode,changes=items,starts=[r['id'] for r in items if r['action']=='start'],
                proof=hashlib.sha256(evidence).hexdigest())


def save(db, mode, changes):
    with db:
        db.execute('INSERT OR REPLACE INTO profile VALUES(1,?)',(json.dumps(dict(mode=mode,changes=changes)),))


def apply(db,a):
    plan=preview(db,a)
    mode=plan['mode']
    require(a.get('confirm')==mode and a.get('proof')==plan['proof'],'Review this profile again and confirm its name.')
    old=current(db)
    remaining=old['changes'].copy()
    if mode=='Maintenance':
        MAINTENANCE.write_text('{}')
    if mode!='Normal':save(db,mode,remaining)
    for r in plan['changes']:
        cid,action=r['id'],r['action']
        if action=='skip':continue
        now=snapshot(eligible(cid))
        require(all(now[k]==r[k] for k in now),'A target changed. Review Normal to recover.')
        args=['update',f"--cpus={r['after']/1e9:.9f}"] if action=='budget' else [action]
        if action=='budget' and r['quota']:
            args=['update','--cpu-quota='+str(r['after']//10000 or -1)]
        if mode!='Normal':
            remaining.append(r)
            save(db,mode,remaining)
        subprocess.run(['docker','--context','default',*args,cid],capture_output=True,check=True,timeout=25)
        if action=='budget':
            require(snapshot(eligible(cid))['cpu']==r['after'],'Docker did not apply the requested CPU budget. Review the current limits.')
        if mode=='Normal':
            remaining=[item for item in remaining if item['id']!=cid]
            save(db,old['mode'],remaining)
    if mode=='Normal':
        MAINTENANCE.unlink(missing_ok=True)
        save(db,mode,[])
    return plan


def run(op,a):
    if op=='control.sensors':
        path=ROOT/'host-metrics.json'
        if not path.exists():return {}
        require(not path.is_symlink() and path.stat().st_size<=262144,'Check the host metrics snapshot.')
        return json.loads(path.read_bytes())
    if op in ('control.probe','control.network'):return network(a,op=='control.probe')
    with closing(database()) as db:
        if op=='control.status':return dict(reserved=reservations(db),active=current(db))
        if op=='control.preview':return preview(db,a)
        if op=='control.apply':return apply(db,a)
        if op in ('control.reserve','control.release'):return reserve(db,a,op=='control.release')
        raise ValueError('Unknown action.')


if __name__=='__main__':
    os.umask(0o077)
    try:print(json.dumps(run(sys.argv[1],json.load(sys.stdin))))
    except ValueError as exc:print(json.dumps(dict(error=str(exc)[:220])))
    except Exception:print(json.dumps(dict(error='Check Docker and the current profile. Review Normal before retrying a partial change.')))

