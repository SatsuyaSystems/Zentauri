#!/usr/bin/env python3
"""Optional local snapshot producer. No network listener, Docker socket or background process."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import time


def text(path):
    try:
        return path.read_text().strip()[:100]
    except OSError:
        return ''


def query(args):
    try:
        return subprocess.run(args, capture_output=True, timeout=8, text=True).stdout
    except (OSError,subprocess.TimeoutExpired):
        return ''


def inventory():
    import hashlib
    usb = []
    for p in sorted(Path('/sys/bus/usb/devices').glob('*')):
        bus, number = text(p/'busnum'), text(p/'devnum')
        if not bus.isdigit() or not number.isdigit() or text(p/'bDeviceClass') == '09':
            continue
        path = f'/dev/bus/usb/{int(bus):03d}/{int(number):03d}'
        if not Path(path).is_char_device():
            continue
        vendor, product = text(p/'idVendor'), text(p/'idProduct')
        identity = hashlib.sha256(':'.join((p.name,path,vendor,product,text(p/'serial'))).encode()).hexdigest()
        usb.append(dict(path=path, identity=identity, vendor=vendor, product=product,
                        label=text(p/'product') or f'{vendor}:{product}'))
    disks = []
    try:
        # Flat listing includes partitions without exposing drive serial numbers.
        raw = json.loads(query(['lsblk','-Jbl','-o','NAME,TYPE,SIZE,FSTYPE,MOUNTPOINT']))['blockdevices']
        for d in raw:
            if d['type'] not in ('loop','rom'):
                disks.append(dict(name=d['name'],kind=d['type'],size=int(d['size']),
                                  fs=d.get('fstype'),mount=(d.get('mountpoint') or '')[:180]))
    except (ValueError,TypeError,KeyError):
        pass
    return dict(usb=usb[:64],disks=disks[:128])


def disk_stats():
    stats = {}
    for line in Path('/proc/diskstats').read_text().splitlines():
        p = line.split()
        if len(p)>=14 and Path('/sys/block',p[2]).is_dir() and not p[2].startswith(('loop','ram')):
            stats[p[2]] = (int(p[3])+int(p[7]), int(p[6])+int(p[10]))
    return stats


def policy(path,root):
    if not path:
        return {}
    if not path.is_absolute() or path.is_symlink() or path.resolve().is_relative_to(root.resolve()):
        raise ValueError('Keep the host policy outside the controller data directory.')
    info = path.stat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode&0o077 or info.st_size>16384:
        raise ValueError('Use a private host policy owned by the account running this script.')
    data = json.loads(path.read_bytes())
    if not isinstance(data,dict) or data.keys()-{'games','wake','shares'}:
        raise ValueError('Expected games, wake or shares.')
    games = data.get('games',[])
    if not isinstance(games,list) or not all(isinstance(s,str) and 1<=len(s)<=15 for s in games):
        raise ValueError('Use exact Linux comm names up to 15 characters.')
    for group in ('wake','shares'):
        items = data.get(group,{})
        if not isinstance(items,dict) or len(items)>32 or not all(re.fullmatch(r'[A-Za-z0-9._-]{1,48}',key) for key in items):
            raise ValueError('Use up to 32 short names per host command group.')
        for v in items.values():
            if group=='wake':
                if not re.fullmatch(r'([A-Fa-f0-9]{2}:){5}[A-Fa-f0-9]{2}',v):
                    raise ValueError('Use a colon-separated MAC address.')
            elif not re.fullmatch(r'/mnt/[A-Za-z0-9_-]+',v) or not Path(v).is_dir() or str(Path(v).resolve())!=v:
                raise ValueError('Use existing share directories directly under /mnt.')
    return data


def commands(config):
    result = [dict(verb='wake',name=k) for k in config.get('wake',{})]
    if config.get('shares'):
        allowed = {p[1] for l in Path('/etc/fstab').read_text().splitlines()
                   if len(p:=l.split())>=3 and not p[0].startswith('#') and p[2] in ('cifs','nfs','nfs4')}
        mounted = {p[1]:p[2] for l in Path('/proc/mounts').read_text().splitlines() if len(p:=l.split())>=3}
        for name,path in config['shares'].items():
            if path in allowed and mounted.get(path) in (None,'cifs','nfs','nfs4'):
                result.append(dict(verb='unmount' if path in mounted else 'mount',name=name))
    return result


def perform(config,verb,name):
    if dict(verb=verb,name=name) not in commands(config):
        raise ValueError('Request is outside the local host policy.')
    if verb=='wake':
        import socket
        mac = bytes.fromhex(config['wake'][name].replace(':',''))
        with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as client:
            client.setsockopt(socket.SOL_SOCKET,socket.SO_BROADCAST,1)
            client.sendto(b'\xff'*6+mac*16, ('255.255.255.255',9))
    else:
        task = 'mount' if verb=='mount' else 'umount'
        subprocess.run([task,'--',config['shares'][name]],check=True,capture_output=True,timeout=20)


def process_request(root,config):
    if not (config.get('shares') or config.get('wake')):
        return
    import secrets
    path = root/('.host-claim-'+secrets.token_hex(16))
    try:
        (root/'host-command.json').rename(path)
    except FileNotFoundError:
        return
    try:
        # The controller supplies an alias, never a command, path or address.
        with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
            if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
                return
            a = json.loads(f.read(2048))
        if not (0<=time.time()-a['at']<=90 and re.fullmatch('[a-f0-9]{32}',a['request'])):
            return
        verb,name = a['verb'],a['name']
        if dict(verb=verb,name=name) not in commands(config):
            return
        ok = False
        try:
            perform(config,verb,name)
            ok = True
        finally:
            persist(root,'host-result.json',dict(at=int(time.time()),name=name,verb=verb,ok=ok,request=a['request']))
    except (OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError):
        pass
    finally:
        path.unlink(missing_ok=True)


def battery(name,threshold):
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}',name):
        raise ValueError('Use a local NUT device name.')
    fields = dict(l.split(': ',1) for l in query(['upsc',name+'@localhost']).splitlines() if ': ' in l)
    state = fields.get('ups.status','').split()
    raw = fields.get('battery.charge','')
    charge = int(raw) if raw.isdigit() and 0<=int(raw)<=100 else None
    if threshold and charge is not None and charge<=threshold and 'OB' in state and not set(state)&{'OL','OFF','CAL','TEST'}:
        subprocess.run(['systemctl','poweroff'],capture_output=True,check=True,timeout=15)
    return dict(name=name,status=' '.join(state) or 'Unknown',charge=charge,threshold=threshold)


def persist(root,name,snapshot):
    with tempfile.NamedTemporaryFile(mode='w',dir=root,delete=False) as f:
        try:
            json.dump(snapshot,f)
            f.flush()
            os.fsync(f.fileno())
            os.replace(f.name,root/name)
        finally:
            Path(f.name).unlink(missing_ok=True)



def sample(root, devices):
    start = disk_stats()
    values=[]
    def add(label,value):
        values.append(dict(label=label,value=value))
    mem={k:int(n) for k,n in re.findall(r'^(\w+):\s+(\d+) kB',Path('/proc/meminfo').read_text(),re.M)}
    for label,total,free in [('RAM','MemTotal','MemAvailable'),('Swap','SwapTotal','SwapFree')]:
        if total in mem and free in mem:
            add(label,f"{(mem[total]-mem[free])/1048576:.2f} / {mem[total]/1048576:.2f} GiB")
    disk=shutil.disk_usage(root)
    add('Storage',f'{disk.used/2**30:.1f} / {disk.total/2**30:.1f} GiB')
    for p in sorted(Path('/sys/class/hwmon').glob('hwmon*/temp*_input'))[:80]:
        value=text(p)
        if re.fullmatch(r'-?\d+',value):
            label=text(p.with_name(p.name.replace('_input','_label'))) or p.name.split('_')[0]
            add((text(p.parent/'name')+' '+label).strip(),f'{int(value)/1000:.1f} °C')
    for p in sorted(Path('/sys/class/hwmon').glob('hwmon*/energy*_input'))[:24]:
        value=text(p)
        if value.isdigit():
            add(text(p.parent/'name')+' energy counter',f'{int(value)/3600000000:.4f} Wh')
    for dev in devices:
        if not re.fullmatch(r'/dev/(?:sd[a-z]+|nvme\d+n\d+|hd[a-z]+)',dev) or not stat.S_ISBLK(os.stat(dev).st_mode):
            raise ValueError('Choose an explicit block device.')
        try:
            ok=json.loads(query(['smartctl','-H','-j',dev]))['smart_status']['passed']
        except (ValueError,TypeError,KeyError):
            ok=None
        add(dev+' SMART',{True:'Passed',False:'Failed',None:'Unknown'}[ok])
    gpu={}
    if shutil.which('nvidia-smi'):
        fmt='--format=csv,noheader,nounits'
        for i,row in enumerate(query(['nvidia-smi','--query-gpu=temperature.gpu,power.draw',fmt]).splitlines()):
            fields=[s.strip() for s in row.split(',')]
            if len(fields)!=2:continue
            for key,measurement,unit in zip(['temperature','board power'],fields,['°C','W']):
                if re.fullmatch(r'\d+(?:\.\d+)?',measurement):
                    add(f'GPU {i} {key}',measurement+' '+unit)
        for pid,mib in re.findall(r'^(\d+),\s*(\d+)$',query(['nvidia-smi','--query-compute-apps=pid,used_gpu_memory',fmt]),re.M):
            cgroup=Path('/proc',pid,'cgroup')
            try:owner=re.search(r'(?:docker-|/docker/)([a-f0-9]{64})',cgroup.read_text())
            except OSError:continue
            if owner:gpu[owner[1]]=gpu.get(owner[1],0)+int(mib)
    for p in sorted(Path('/sys/class/hwmon').glob('hwmon*/fan*_input'))[:32]:
        rpm = text(p)
        if rpm.isdigit():
            add(text(p.parent/'name')+' '+p.name.split('_')[0],rpm+' RPM')
    time.sleep(.25)
    for device,(ops,ms) in disk_stats().items():
        if device in start and ops>start[device][0] and ms>=start[device][1]:
            add(device+' I/O latency',f"{(ms-start[device][1])/(ops-start[device][0]):.2f} ms")
    # Board power cannot be reliably divided by processes or their memory usage.
    return dict(**inventory(),at=int(time.time()),readings=values,gpu=[dict(id=k,memory=v) for k,v in gpu.items()])


def write(root,devices,candidate=None,config=None,ups=None,threshold=None):
    config = config or {}
    process_request(root,config)
    snapshot=sample(root,devices)
    snapshot['commands']=commands(config)
    if config.get('games'):
        snapshot['gaming']=any(text(p) in config['games'] for p in Path('/proc').glob('[0-9]*/comm'))
    if ups:
        snapshot['ups']=battery(ups,threshold)
    if candidate is not None:
        if candidate.is_symlink() or not candidate.is_file() or candidate.stat().st_size>1048576:
            raise ValueError('Choose a local JSON file up to 1 MiB.')
        import hashlib
        data=candidate.read_bytes()
        if not isinstance(json.loads(data),dict):raise ValueError('Expected JSON object')
        with tempfile.NamedTemporaryFile() as f:
            f.write(data)
            f.flush()
            checked=subprocess.run(['dockerd','--validate','--config-file',f.name],capture_output=True,timeout=12)
        snapshot['readings'].append(dict(label='Docker daemon validation · '+hashlib.sha256(data).hexdigest()[:16],
                                          value='Passed' if checked.returncode==0 else 'Rejected'))
        if checked.returncode:print('Rejected. Run dockerd --validate locally to review the error details.')
    persist(root,'host-metrics.json',snapshot)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,default=Path('/srv/zentauri'))
    parser.add_argument('--smart',action='append',default=[])
    parser.add_argument('--validate',type=Path,help='Validate a candidate with the installed Docker daemon. Never applies it.')
    parser.add_argument('--policy',type=Path,help='Private local allowlist for game detection, Wake-on-LAN and fstab shares.')
    parser.add_argument('--ups',help='Name of a local NUT device.')
    parser.add_argument('--poweroff-below',type=int,help='Opt into OS shutdown on battery at or below this percentage (1-50).')
    args=parser.parse_args()
    if args.poweroff_below is not None and not (args.ups and 1<=args.poweroff_below<=50):
        parser.error('Choose a local UPS and a threshold from 1 to 50.')
    write(args.root,args.smart,args.validate,policy(args.policy,args.root),args.ups,args.poweroff_below)
