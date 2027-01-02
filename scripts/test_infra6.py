"""Deterministic host and stack tests. Never call mount, network or systemctl."""
from contextlib import contextmanager
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import time
import host_metrics as host
import infra6 as infra


@contextmanager
def fixture():
    with tempfile.TemporaryDirectory() as path:
        root = Path(path)
        data = root/'data'
        data.mkdir()
        config = root/'policy.json'
        config.write_text(json.dumps({"games":["game"],"wake":{"media":"02:00:00:00:00:01"}}))
        config.chmod(0o600)
        yield data,config


class HostTest(unittest.TestCase):
    def test_explicit_private_policy_and_one_shot(self):
        with fixture() as (root,config), patch.object(host,'perform') as run:
            configured = host.policy(config,root)
            request = root/'host-command.json'
            def send(name,delta=0):
                request.write_text(json.dumps({"verb":"wake","at":int(time.time())+delta,
                                               "name":name,"request":"a"*32}))
                host.process_request(root,configured)
            send("media",-120)
            send("guest")
            run.assert_not_called()
            send("media")
            host.process_request(root,configured)
            run.assert_called_once_with(configured,"wake","media")
            self.assertTrue(json.loads((root/'host-result.json').read_text())['ok'])
            config.chmod(0o644)
            with self.assertRaises(ValueError):
                host.policy(config,root)
            config.rename(root/'policy.json')
            with self.assertRaises(ValueError):
                host.policy(root/'policy.json',root)

    @patch.object(host.subprocess,'run')
    @patch.object(host,'query')
    def test_battery_requires_optin_and_confirmed_outage(self,query,run):
        for state in ['OL','TEST OB','OB OL','CAL OB','']:
            query.return_value = f'ups.status: {state}\nbattery.charge: 8'
            host.battery('desk',15)
        query.return_value='ups.status: OB\nbattery.charge: 8'
        host.battery('desk',None)
        host.battery('desk',7)
        run.assert_not_called()
        host.battery('desk',8)
        run.assert_called_once_with(['systemctl','poweroff'],capture_output=True,check=True,timeout=15)

    def test_mount_is_restricted_to_explicit_fstab_share(self):
        config = {"shares":{"library":"/mnt/library","local":"/mnt/local","other":"/mnt/other"}}
        def read(path):
            return {'/etc/fstab':'server:/share /mnt/library nfs ro 0 0\n/dev/disk /mnt/local ext4 defaults 0 0',
                    '/proc/mounts':''}[str(path)]
        with patch.object(Path,'read_text',read),patch.object(host.subprocess,'run') as run:
            self.assertEqual(host.commands(config),[dict(verb='mount',name='library')])
            for verb,name in [('mount','local'),('unmount','library'),('mount','other'),('custom','other')]:
                with self.assertRaises(ValueError):
                    host.perform(config,verb,name)
            run.assert_not_called()
            host.perform(config,'mount','library')
            run.assert_called_once_with(['mount','--','/mnt/library'],check=True,capture_output=True,timeout=20)


class TrialTest(unittest.TestCase):
    def test_probe_requires_live_green_image_and_published_port(self):
        cid = "a"*64
        row = dict(id=cid,current="old",image="new")
        target = dict(State={},NetworkSettings={"Ports":{"80/tcp":[dict(HostIp="127.0.0.1",HostPort="9801")]}})
        args = dict(trial=dict(stack="green",proof="matched"),target=cid+":9801:80")
        with patch.object(infra,'catalog',return_value=({"proof":"matched"},{'app':(row,target,{})})),\
             patch.object(infra.operations,'helper',return_value={"ok":True}) as probe:
            with self.assertRaises(infra.Problem):
                infra.check(args)
            row['current'] = row['image']
            with self.assertRaises(infra.Problem):
                infra.check(dict(args,target=cid+":9802:80"))
            probe.assert_not_called()
            self.assertTrue(infra.check(args)['ok'])
            probe.assert_called_once_with(infra.operations.PROBE,["http","9801","/",""],options=["--network=host"])
            probe.return_value = {"ok":False}
            with self.assertRaises(infra.Problem):
                infra.check(args)

    def test_failed_clones_remove_only_their_own_resources(self):
        cid,net = 'a'*64,'b'*64
        report = {"proof":"ok","stack":"demo"}
        services = {'app':({"id":"c"*64},{},{})}
        def api(path,body=None):
            if path=='networks/create':
                api.name=body['Name']
                return dict(Id=net)
            if path=='networks/'+net:
                return dict(Name=api.name,Internal=True,Options={'com.docker.network.bridge.gateway_mode_ipv4':'isolated'},
                            IPAM={'Config':[]})
            if path=='containers/create':
                return dict(Id=cid)
            if path=='containers/'+cid+'/json':
                return dict(HostConfig={'NetworkMode':api.name,'Privileged':True},Mounts=[])
            raise AssertionError(path)
        with patch.object(infra,'catalog',return_value=(report,services)),patch.object(infra.rec,'api',api),\
             patch.object(infra.lab,'clone_body',return_value=({'HostConfig':{}},[])),\
             patch.object(infra.lab,'command') as cmd:
            with self.assertRaises(infra.Problem):
                infra.trial(dict(stack='demo',proof='stale',confirm='demo',copy=True))
            cmd.assert_not_called()
            with self.assertRaises(infra.Problem):
                infra.trial(dict(stack='demo',proof='ok',confirm='demo',copy=True))
            self.assertEqual([call.args for call in cmd.call_args_list],[('rm','-fv',cid),('network','rm',net)])


if __name__=='__main__':
    unittest.main()

