import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
import state_lab as lab


class Migration(unittest.TestCase):
    def setUp(self):
        base=Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.source,self.work=base/'snapshot',base/'candidate'
        self.source.mkdir()
        (self.source/'access.json').write_bytes(b'{"sealed":"ciphertext","folder":"/mnt/custom"}\n')
        (self.source/'installation.key').write_text('must stay separate')
        (self.source/'audit.json').write_text(json.dumps([dict(i=i,action='fixture') for i in range(1000)]))

    def test_interruption_and_replay(self):
        before=lab.records(self.source)
        with self.assertRaises(InterruptedError):lab.import_copy(self.source,self.work,True)
        db=sqlite3.connect(self.work/'candidate.sqlite3')
        self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0],0)
        db.close()
        print(lab.benchmark(self.source,self.work))
        self.assertEqual(before,lab.import_copy(self.source,self.work))
        for p in (self.source,self.work/'before',self.work/'roundtrip'):
            self.assertEqual(before,lab.records(p))
        self.assertFalse(any(self.work.rglob('installation.key')))
        (self.work/'before'/'access.json').write_text('{}')
        with self.assertRaises(ValueError):lab.import_copy(self.source,self.work)

    def test_changed_state(self):
        lab.import_copy(self.source,self.work)
        (self.source/'access.json').write_text('{}')
        with self.assertRaises(ValueError):lab.import_copy(self.source,self.work)
        with self.assertRaises(ValueError):lab.import_copy(self.source,self.source/'subdir')


if __name__=='__main__':unittest.main()
