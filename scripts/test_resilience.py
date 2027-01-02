"""Local deterministic checks without Docker. Run python3 -B scripts/test_resilience.py."""
import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch
import resilience as r


class ResilienceTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        loc=patch.object(r,"ROOT",Path(temp.name))
        loc.start()
        self.addCleanup(loc.stop)

    def test_scoped_drive_matching_and_share_type(self):
        path="/mnt/nas/apps"
        row=dict(identity="a"*64,filesystem="nfs4")
        args=dict(kind="smb",path=path,identity=row["identity"],confirm=path,verb="save")
        with patch.object(r,"mounts",return_value=[row]):
            with self.assertRaises(r.Problem):
                r.guard(args)
            r.guard(dict(args,kind="nfs"))
        with patch.object(r,"mounts",return_value=[dict(row,identity="b"*64)]) as probe:
            r.verify(dict(paths=[path+"-other/files"]))
            probe.assert_not_called()
            with self.assertRaises(r.Problem):
                r.verify(dict(paths=[path+"/db/files"]))
        r.guard(dict(args,verb="remove"))
        self.assertFalse(r.read_guards())

    def test_invalid_registration_fails_closed(self):
        for path in ["/","/srv/zentauri","/srv/zentauri/deployments","/var/lib/docker","/tmp/../drive"]:
            self.assertFalse(r.valid(path))
        (r.ROOT/r.GUARDS).write_text("{}")
        with self.assertRaises(r.Problem):
            r.verify({"paths":["/mnt/ssd/projects"]})

    def test_growth_excludes_partial_results(self):
        now=1717200000
        data=dict(size=200,free=400,partial=False)
        r.forecast("target",dict(data,size=100),now)
        r.forecast("target",dict(data,partial=True,size=10000),now+3600)
        estimate=r.forecast("target",data,now+86400)
        self.assertEqual(estimate["days"],4)
        self.assertEqual(estimate["samples"],2)
        spike=r.forecast("target",dict(data,size=2**28),now+86500)
        self.assertTrue(spike["rapid"])

    def test_loop_is_opt_in_and_latches_before_action(self):
        row=dict(Id="0"*64,Name="/server",Config={},HostConfig=dict(AutoRemove=False),
                 State=dict(Status="running",Health=dict(Status="healthy")),RestartCount=10)
        with patch.object(r.ops,"inspect",return_value=row):
            self.assertEqual(r.tick()["repairs"],[])
            req=dict(id=row["Id"],confirm="server",when="loop",limit=2)
            r.policy(req)
            row["RestartCount"]=11
            self.assertEqual(r.tick()["repairs"],[])
            row["RestartCount"]=12
            repair=r.tick()["repairs"][0]
            self.assertEqual(repair["action"],"stop")
            self.assertEqual(r.tick()["repairs"],[])
            r.result(dict(repair,ok=False))
            self.assertTrue(r.state()["rules"][row["Id"]]["held"])
            row["State"]["Status"]="exited"
            start=r.resume(req)
            self.assertEqual(start["action"],"start")
            r.result(dict(start,ok=True))
            self.assertFalse(r.state()["rules"][row["Id"]]["held"])
            r.policy(dict(req,when="off"))
            self.assertFalse(r.state()["rules"])

    def test_consecutive_health_and_windows(self):
        row=dict(Id="1"*64,Name="/app",Config={},HostConfig=dict(AutoRemove=False),
                 State=dict(Status="running",Health=dict(Status="unhealthy")),RestartCount=10)
        rule=dict(id=row["Id"],name="app",when="loop",limit=2,baseline=4,since=0,held=False)
        self.assertIsNone(r.observe(rule,row,400))
        rule["when"]="unhealthy"
        self.assertIsNone(r.observe(rule,row,401))
        row["State"]["Health"]["Status"]="healthy"
        self.assertIsNone(r.observe(rule,row,402))
        row["State"]["Health"]["Status"]="unhealthy"
        self.assertIsNone(r.observe(rule,row,403))
        self.assertEqual(r.observe(rule,row,404)["action"],"restart")
        self.assertIsNone(r.observe(rule,row,405))

    def test_unit_closure_covers_database_network_and_data(self):
        rows={"stack:web":{"deps":["container:db","container:web"]},
              "container:db":{"deps":["network:private","volume:db"]},
              "container:web":{"deps":["network:private","folder:/srv/zentauri/apps/web/data"]},
              "network:private":{"deps":[]},"volume:db":{"deps":[]},
              "folder:/srv/zentauri/apps/web/data":{"deps":[]}}
        self.assertEqual(r.closure(rows,"stack:web"),sorted(rows))


if __name__=="__main__":
    unittest.main()

