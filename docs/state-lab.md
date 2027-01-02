# Controller data and SQLite

A standard installation mounts `/srv/zentauri` at `/data`. Existing installations retain their current data paths, including custom bind mounts. Zentauri uses embedded SQLite alongside files. No database server or extra volume is required.

## What lives where

- Account, sharing, workflow and configuration records continue to use their existing files. The installation key remains separate from backups. Keep an independent protected copy of the original key.
- `control.sqlite3` contains port reservations and the current host profile with its reversal plan. Schema version 1 is initialized on first use. Unknown versions are rejected. The configuration backup includes this file and the maintenance marker. Return to Normal before a planned backup when possible.
- Measurement caches can be rebuilt. Host readings and disposable recovery measurements are excluded from controller backups. Historical graphs have their own storage.
- Docker images, game worlds, application databases and bind-mounted user files need separate data backups. Restoring controller settings alone cannot recover their contents.

## Offline rehearsal

The optional source tool evaluates a future migration of selected structured records. It reads a private, offline copy of an existing controller backup. Use an empty, separate private work directory. Never use a live directory as the destination.

```sh
umask 077
python3 scripts/state_lab.py /path/to/offline-copy /path/to/private-rehearsal
python3 scripts/test_state_lab.py
```

The rehearsal copies only listed JSON files, verifies each against the original bytes and imports them in one transaction. Schema version 1 stores exact bytes under each filename. It checks SQLite integrity, exports into `roundtrip` and verifies content again. It excludes the installation key. The resulting copies still contain sensitive controller configuration.

Run the same command again to check repeat startup. A changed input, mismatched backup or unknown schema stops the run. The test injects an interruption before commit, checks rollback to schema zero and repeats the import. The source remains untouched, so abandoning the rehearsal simply means continuing to use the original controller. Never substitute the candidate for a production database.

## Interpretation and recovery

The tool reports timings in milliseconds. File copy includes verification. SQLite insert timing includes the transaction. Repeated reads use warm caches. These are local observations rather than representative production benchmarks. Multi-record updates such as a reservation conflict check and insert benefit from a transaction. The current evidence does not justify moving all account or backup state automatically.

For a real recovery, stop controller writers, retain the current directory and restore a verified archive to an empty staging directory. Reconnect the matching installation key separately. Verify access, mount paths and maintenance state before allowing jobs. After a restore, review any saved Host Manager reversal plan against actual container IDs. If verification fails, keep the restored copy offline and return to the previous image and matching saved configuration.
