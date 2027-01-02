"""Deterministic fixtures, all HTTP traffic replaced by in-memory responses."""
import hashlib
import json
from pathlib import Path
import tempfile
from unittest.mock import patch
import zipfile

import players
from test_game_worlds import run


def test_region_and_mods():
    with tempfile.TemporaryDirectory() as tmp:
        root=Path(tmp)
        region=root/'world'/'region'
        region.mkdir(parents=True)
        data=bytearray(12288)
        data[:4]=bytes([0,0,2,1])
        data[4096:4100]=bytes([0,0,0,3])
        (region/'r.-4.1.mca').write_bytes(data)
        (region/'r.0.0.mca').symlink_to('r.-4.1.mca')
        wanted=dict(path='stats',report='map',world='world')
        result=run(root,'Players',**wanted)
        assert result["tiles"]==[[0,3,1]] and result["regions"]==['r.-4.1.mca']
        run(root,'Players',False,**wanted,region='../region/r.-4.1.mca')
        mods=root/'mods'
        mods.mkdir()
        (mods/'broken.jar').write_text('not a jar')
        (mods/'link.jar').symlink_to('broken.jar')
        with zipfile.ZipFile(mods/'fabric.jar','w') as archive:
            archive.writestr('fabric.mod.json',json.dumps(dict(id='mod',version='1.0',environment='server',depends={'loader':'>=1.0'})))
        with zipfile.ZipFile(mods/'forge.jar','w') as archive:
            archive.writestr('META-INF/mods.toml','[[mods]]\nmodId="forge_mod"\nversion="1.0"\n')
        items=run(root,'Players',path='stats',report='mods')['mods']
        assert len(items)==3 and items[0]['serverOnly'] and items[1]['serverOnly']
        assert items[1]['dependencies']==[{'id':'loader','range':'>=1.0'}]
        assert items[2]['id']=='forge_mod' and items[2]['sha512']==hashlib.sha512((mods/'forge.jar').read_bytes()).hexdigest()


def test_portal():
    c=dict(Config=dict(Env=['SERVER_PORT=2459']),HostConfig=dict(PortBindings={'2460/udp':[]}))
    assert players.query_port('valheim',c)==2460
    assert players.query_port('bedrock',c) is None
    assert players.query_port('unknown',c) is None
    namespace={'__name__':'fixture'}
    exec(players.QUERY,namespace)
    parse=namespace['parse']
    motd=b'MCPE;Server;1;2;0;16;'
    packet=b'\x1c'+bytes(16)+namespace['magic']+len(motd).to_bytes(2,'big')+motd
    assert parse(packet,True)==0 and parse(packet[:-1],True) is None
    a2s=b'\xff\xff\xff\xffI\x11Server\0Map\0Folder\0Game\0'+bytes([1,0,3,10])+bytes(6)
    assert parse(a2s,False)==3 and parse(a2s[:20],False) is None
    assert players.player("player.count",{"id":"id","game":"bedrock"},lambda _:dict(State={"Status":"running"},HostConfig={"NetworkMode":"host"}),None)=={"count":None}
    h='e'*128
    f=dict(filename='demo.jar',url='https://cdn.modrinth.com/data/demo.jar',hashes={'sha512':h})
    v={h:dict(project_id='abc123',files=[f],status='listed')}
    project=dict(id='abc123',client_side='required',project_type='mod')
    for client,url,count in [('required',f['url'],1),('unsupported',f['url'],0),('required','https://invalid.example/data/demo.jar',0)]:
        project['client_side']=client
        f['url']=url
        with patch.object(players,'fetch',side_effect=[v,[project]]):
            assert len(players.downloads([h]))==count
    channel='12345678912345678'
    message=dict(id='123',type=0,author={'id':'444'},content='!zt wake',channel_id=channel)
    with patch.object(Path,'read_text',return_value='local-placeholder'),patch.object(players,'fetch',return_value=[message,{**message,'content':'!zt stop'},{**message,'webhook_id':'111'}]):
        result=players.discord('player.poll',{'channel':channel,'cursor':'100'})
        assert result['commands']==[dict(cursor='123',action='wake',user='444')]


if __name__=='__main__':
    test_region_and_mods()
    test_portal()
    print("Player portal protocol, Modrinth, bot, region and mod fixtures passed")

