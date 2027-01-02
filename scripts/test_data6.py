"""Fast local guards. No Docker daemon or initialized controller required."""
from pathlib import Path
import copy
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parent))
import data6
import data6_migration as migration
from recovery import Problem, item


class DatabaseInputs(unittest.TestCase):
    def test_select_reconstruction(self):
        sql=data6.select_statement("SELECT id, name FROM notes WHERE id = 4 ORDER BY name DESC LIMIT 25;",True)
        self.assertEqual(sql,'SELECT "id","name" FROM public."notes" WHERE "id"=4 ORDER BY "name" DESC LIMIT 25')
        for q in ["SELECT * FROM notes; SELECT * FROM other",
                  "SELECT * FROM notes LIMIT 0", "SELECT * FROM notes LIMIT 500",
                  "SELECT * FROM pg_catalog.pg_roles", "SELECT * FROM pg_roles",
                  "SELECT title FROM notes WHERE id = 2 AND id = 3"]:
            with self.subTest(q=q), self.assertRaises(Problem):
                data6.select_statement(q,True)

    def test_write_reconstruction(self):
        sql=data6.insert_statement("INSERT INTO notes (id, title) VALUES (10, 'New title')")
        self.assertEqual(sql,dict(action="import",table="notes",rows=[dict(id=10,title="New title")]))
        for q in ["INSERT INTO notes (id) VALUES (1), (2)",
                  "INSERT INTO notes (id,id) VALUES (1,2)",
                  "INSERT INTO notes (id) VALUES ('hello'); DELETE FROM notes"]:
            with self.subTest(q=q), self.assertRaises(Problem):
                data6.insert_statement(q)

    def test_limits(self):
        for v in ["postgres","mysql","template0","information_schema","my-db","config","admin"]:
            with self.subTest(v=v), self.assertRaises(Problem):
                data6.database(v)
        with self.assertRaises(Problem):
            data6.records(dict(rows=[dict(a=1)]*201))
        self.assertEqual(data6.literal("O'Brien"),"'O''Brien'")


class AppMetadata(unittest.TestCase):
    def setUp(self):
        self.src="/srv/zentauri/apps/example/data"
        self.dest="/srv/zentauri/apps/copy/data"
        folder=item("folder",self.src,"Folder")
        container=item("container","fixture","Container",[folder["key"]])
        stack=item("stack","fixture","Fixture",[container["key"]])
        data=dict(config={},mounts=[dict(Type="bind",Source=self.src)],
                  host=dict(Binds=[self.src+":/db"],PortBindings={"80/tcp":[dict(HostIp="127.0.0.1",HostPort="8080")]}))
        self.doc=dict(format=1,items=[folder,container,stack],records={
            folder["key"]:dict(data=None,sha256="0"*64),
            container["key"]:dict(data=data,sha256="1"*64),
            stack["key"]:dict(data={"project":"original"}),
        })

    def test_mapping_is_explicit(self):
        args=dict(folders={self.src:self.dest},ports={"fixture/80/tcp/0":"9080"})
        with self.assertRaises(Problem):migration.rewrite(copy.deepcopy(self.doc),args)
        migration.rewrite(self.doc,dict(args,runtimeOnly=True))
        records=self.doc["records"]
        self.assertIn("folder:"+self.dest,records)
        self.assertIsNone(records["stack:fixture"]["data"])
        host=records["container:fixture"]["data"]["host"]
        self.assertEqual(host["Binds"],[self.dest+":/db"])
        self.assertEqual(host["PortBindings"]["80/tcp"][0],dict(HostIp="127.0.0.1",HostPort="9080"))

    def test_invalid_packages(self):
        for args in [dict(folders={self.src:"/tmp/other"}), dict(folders={self.src:"/srv/zentauri/apps/../data"}),
                     dict(ports={"fixture/80/tcp/0":"65536"}),dict(ports={"missing":"8080"})]:
            with self.subTest(args=args), self.assertRaises(Problem):
                migration.rewrite(copy.deepcopy(self.doc),dict(args,runtimeOnly=True))
        self.doc["records"]["container:fixture"]["data"]["host"]["Privileged"]=True
        with self.assertRaises(Problem):migration.validate(self.doc)


if __name__=="__main__":
    unittest.main()

