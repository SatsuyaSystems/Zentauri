"""Narrow player status, game metadata and opt-in outbound requests."""
import json
import re
import urllib.request
from pathlib import Path
from urllib.parse import urlparse, urlencode

QUERY = r"""
import json,socket,sys,time,os
magic=bytes.fromhex("00ffff00fefefefefdfdfdfd12345678")
def parse(data,bedrock):
    if bedrock:
        if len(data)<35 or data[:1]!=b'\x1c' or data[17:33]!=magic: return
        if int.from_bytes(data[33:35],"big")!=len(data)-35:return
        fields=data[35:].split(b';')
        if len(fields)<6 or fields[0]!=b'MCPE' or not all(i.isdigit() for i in fields[4:6]):return
        n,total=map(int,fields[4:6])
    else:
        if data[:5]!=b'\xff\xff\xff\xffI':return
        parts=data[6:].split(b'\0',4)
        if len(parts)!=5 or len(parts[4])<10:return
        n,total=parts[4][2:4]
    if 0<=n<=total<=100000 and total>0:return n

def query(bedrock,port):
    with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as sock:
        sock.settimeout(2)
        sock.connect(("127.0.0.1",int(port)))
        msg=(b'\x01'+int(time.time()*1000).to_bytes(8,'big')+magic+os.urandom(8)
             if bedrock else b'\xff\xff\xff\xffTSource Engine Query\x00')
        sock.send(msg)
        data=sock.recv(4096)
        if not bedrock and data[:5]==b'\xff\xff\xff\xffA' and len(data)==9:
            sock.send(msg+data[-4:])
            data=sock.recv(4096)
        if bedrock and data[1:9]!=msg[1:9]:return
        return parse(data,bedrock)
if __name__=="__main__":
    print(json.dumps({"count":query(sys.argv[1]=="bedrock",sys.argv[2])}))
"""
QUERY_PORTS = {"bedrock":19132,"cs2":27015,"valheim":2457,"ark":27015,"rust":28016,"vrising":9877,"palworld":27015}


def query_port(game,container):
    default=QUERY_PORTS.get(game)
    if not default:return None
    key,offset={
        "rust":("RUST_SERVER_QUERYPORT",0),"ark":("SERVER_LIST_PORT",0),
        "valheim":("SERVER_PORT",1),"cs2":("CS2_PORT",0),
        "bedrock":("SERVER_PORT",0),"vrising":("QUERY_PORT",0),"palworld":("QUERY_PORT",0),
    }[game]
    settings=container.get("Config",{}).get("Env") or []
    value=next((v for k,_,v in (i.partition("=") for i in settings) if k==key),None)
    if value is None:return default
    if not re.fullmatch("[0-9]{1,5}",value):return None
    port=int(value)+offset
    if port==default:return port
    published=container.get("HostConfig",{}).get("PortBindings") or {}
    return port if 1024<=port<=65535 and str(port)+"/udp" in published else None


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):
        return None


def fetch(url,body=None,token=None):
    headers={"User-Agent":"Zentauri/5.0 (game server manager)"}
    data=None
    if token:
        headers["Authorization"]="Bot "+token
    if body is not None:
        data=json.dumps(body).encode()
        headers["Content-Type"]="application/json"
    request=urllib.request.Request(url,data=data,headers=headers)
    with urllib.request.build_opener(NoRedirect).open(request,timeout=6) as result:
        return json.loads(result.read(4*1024*1024))


def downloads(hashes):
    if not isinstance(hashes,list) or not 1<=len(hashes)<=100 or not all(re.fullmatch('[a-f0-9]{128}',h) for h in hashes):
        raise ValueError("Select up to 100 mod checksums.")
    versions=fetch('https://api.modrinth.com/v2/version_files',dict(hashes=hashes,algorithm="sha512"))
    ids=list({v['project_id'] for v in versions.values() if re.fullmatch('[a-zA-Z0-9]+',v['project_id'])})
    if not ids: return []
    projects=fetch('https://api.modrinth.com/v2/projects?'+urlencode({"ids":json.dumps(ids)}))
    client={p['id'] for p in projects if p.get("client_side") in ("required","optional") and p.get("project_type")=="mod"}
    found=[]
    for h,v in versions.items():
        if h not in hashes or v["project_id"] not in client or v.get("status")!="listed":continue
        for f in v["files"]:
            url=urlparse(f['url'])
            if (f["hashes"]["sha512"]==h and url.scheme=="https" and url.netloc=="cdn.modrinth.com"
                and not url.query and not url.params and not url.fragment and url.path.startswith('/data/')
                and re.fullmatch(r'[a-zA-Z0-9_+(). -]{1,140}\.jar',f["filename"])):
                found.append(dict(name=f['filename'],url=f['url'],sha512=h))
                break
    return found


def discord(op,a):
    channel=a['channel']
    if not re.fullmatch('[1-9][0-9]{16,19}',channel):raise ValueError("Invalid channel.")
    token=Path('/run/secrets/zentauri-game-bot').read_text().strip()
    if not token or len(token)>256:raise ValueError("Check bot token.")
    url='https://discord.com/api/v10/channels/'+channel+'/messages'
    if op=='player.reply':
        fetch(url,dict(content=a['text'][:250],allowed_mentions={"parse":[]}),token)
        return {}
    cursor=int(a["cursor"])
    messages=fetch(url+f'?limit=25&after={cursor}',None,token)
    commands=[dict(cursor=m["id"],action=m["content"][4:],user=m["author"]["id"]) for m in messages
              if m.get('channel_id')==channel and not m.get("webhook_id") and not m['author'].get('bot')
              and m.get('type')==0 and m.get("content") in ("!zt status","!zt wake")]
    return dict(cursor=str(max([cursor]+[int(m['id']) for m in messages])),commands=commands)


def player(op,a,inspect,helper):
    if op=="player.downloads":
        return {"files":downloads(a['hashes'])}
    if op in ("player.reply","player.poll"):
        return discord(op,a)
    c=inspect(a["id"])
    if op=="player.runtime":
        if (c["Config"].get("Labels") or {}).get("io.zentauri.protected") not in (None,"","false"):
            raise ValueError("Protected resource.")
        safe={"TYPE","VERSION","FABRIC_LOADER_VERSION","FORGE_VERSION","NEOFORGE_VERSION","LEVEL"}
        env={k:v for k,_,v in (item.partition('=') for item in c["Config"].get("Env") or []) if k in safe and len(v)<=96}
        return dict(env=env,cpus=c['HostConfig'].get("NanoCpus",0),state=c['State']['Status'],health=(c['State'].get('Health') or {}).get('Status'),
                    started=c['State'].get('StartedAt'),restarts=c['RestartCount'],name=c['Name'].lstrip('/'))
    port=query_port(a.get("game"),c)
    if (op!="player.count" or not port or c["State"]["Status"]!="running" or
        c["HostConfig"]["NetworkMode"].split(':')[0] in ('host','container','none')):
        return {"count":None}
    return helper(QUERY,[a["game"],str(port)],options=["--network=container:"+c["Id"]])

