#!/usr/bin/env python3
"""Offline SQLite migration rehearsal on a copy. Never writes to the original installation."""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from time import perf_counter

FILES = ('access.json','governance.json','audit.json','config-backup.json','workflows.json',
         'updates.json','automation.json','automation-studio.json','enrollment.json')


def records(source):
    result={}
    for name in FILES:
        path=source/name
        if path.is_symlink():raise ValueError('Refusing linked state')
        if not path.exists():continue
        if not path.is_file() or path.stat().st_size>64*1024**2:raise ValueError('Unsupported input')
        data=path.read_bytes()
        json.loads(data)
        result[name]=data
    if 'access.json' not in result:raise ValueError('Choose an offline controller snapshot')
    return result


def digest(rows):
    return {name:hashlib.sha256(data).hexdigest() for name,data in rows.items()}


def emit(root,rows):
    root.mkdir(mode=0o700)
    for name,data in rows.items():
        with (root/name).open('xb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
    if records(root)!=rows:raise ValueError('Copy verification failed')


def import_copy(source,work,interrupt=False):
    if work.resolve().is_relative_to(source.resolve()) or work.is_symlink():
        raise ValueError('Use a separate private folder')
    rows=records(source)
    if not work.exists():work.mkdir(mode=0o700)
    if work.stat().st_mode & 0o077:raise ValueError('The rehearsal folder must be private')
    backup=work/'before'
    if not backup.exists():
        with tempfile.TemporaryDirectory(dir=work) as tmp:
            out=Path(tmp)/'snapshot'
            emit(out,rows)
            out.rename(backup)
    if backup.is_symlink() or digest(records(backup))!=digest(rows):
        raise ValueError('Backup or source changed. Start in a new directory.')
    path=work/'candidate.sqlite3'
    if path.is_symlink():raise ValueError('Refusing linked output')
    with closing(sqlite3.connect(path)) as db:
        with db:
            db.execute('BEGIN IMMEDIATE')
            version=db.execute('PRAGMA user_version').fetchone()[0]
            if version==0:
                db.execute('CREATE TABLE state(name TEXT PRIMARY KEY, content BLOB NOT NULL)')
                db.executemany('INSERT INTO state VALUES(?,?)',rows.items())
                if interrupt:raise InterruptedError('Injected test interruption')
                db.execute('PRAGMA user_version=1')
            elif version!=1:raise ValueError('Unknown schema version')
            restored=dict(db.execute('SELECT name,content FROM state'))
            if restored!=rows or db.execute('PRAGMA integrity_check').fetchone()!=('ok',):
                raise ValueError('Migration verification failed')
            if records(source)!=rows:raise ValueError('Source changed during rehearsal')
        if not (work/'roundtrip').exists():emit(work/'roundtrip',restored)
        if records(work/'roundtrip')!=rows:raise ValueError('Restored bytes differ')
    return rows


def benchmark(source,work):
    start=perf_counter()
    rows=import_copy(source,work)
    elapsed=perf_counter()-start
    with tempfile.TemporaryDirectory(dir=work) as temp,closing(sqlite3.connect(Path(temp)/'sample.db')) as db:
        base=Path(temp)/'json'
        start=perf_counter()
        emit(base,rows)
        file_write=perf_counter()-start
        start=perf_counter()
        with db:
            db.execute('CREATE TABLE state(name TEXT PRIMARY KEY, content BLOB)')
            db.executemany('INSERT INTO state VALUES(?,?)',rows.items())
        db_write=perf_counter()-start
        start=perf_counter()
        for _ in range(10):records(base)
        file_read=(perf_counter()-start)/10
        start=perf_counter()
        for _ in range(10):
            for (record,) in db.execute('SELECT content FROM state'):json.loads(record)
        db_read=(perf_counter()-start)/10
    return dict(records=len(rows),**{k:round(v*1000,3) for k,v in (
        ('migration_ms',elapsed),('copy_verify_ms',file_write),('insert_ms',db_write),
        ('read_files_ms',file_read),('read_sqlite_ms',db_read))})


if __name__=='__main__':
    os.umask(0o077)
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('work',type=Path)
    args=parser.parse_args()
    print(json.dumps(benchmark(args.source,args.work)))
