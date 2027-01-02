import { useEffect, useRef, useState } from 'react'
import {
  Database,
  RefreshCw,
  ShieldCheck,
  ArrowRight,
  FileArchive,
  ArrowDownToLine,
  HardDrive,
  Search,
  Activity,
  KeyRound,
  FileCode2,
  Table2,
} from 'lucide-react'
import { bytes, type Snapshot, type Args } from './model'
import type { Call } from './Resources'
import './data6.css'

type Props = { call: Call; data: Snapshot; hash: string }
type Connection = { name: string; id: string; kind: string }
type Row = Record<string, unknown>
type Response = {
  rows: Row[]
  message: string
  password?: string
  next?: string
  path?: string
  size?: number
}
const when = (t: number) => new Date(t * 1000).toLocaleString()
const cell = (v: unknown) => (v == null ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v))
const engines: Record<string, string> = {
  postgres: 'PostgreSQL',
  mysql: 'MySQL',
  mariadb: 'MariaDB',
  mongo: 'MongoDB',
  redis: 'Redis',
}
function useOperations() {
  const [error, warn] = useState(''),
    [busy, wait] = useState(false)
  const lock = useRef(false)
  async function run(task: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    wait(true)
    warn('')
    try {
      await task()
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Operation failed. Refresh and retry.')
    } finally {
      lock.current = false
      wait(false)
    }
  }
  return { run, busy, error }
}
function Nav({
  views,
  selected,
  onSelect,
}: {
  views: Record<string, string>
  selected: string
  onSelect: (k: string) => void
}) {
  return (
    <div className="tabs" role="group" aria-label="View">
      {Object.entries(views).map(([k, title]) => (
        <button
          key={k}
          className={selected === k ? 'active' : ''}
          aria-pressed={selected === k}
          onClick={() => onSelect(k)}
        >
          {title}
        </button>
      ))}
    </div>
  )
}
function DataTable({ rows }: { rows: Row[] }) {
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))]
  return rows.length ? (
    <div className="d6-table">
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c}>{cell(r[c])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p className="muted">No matching records.</p>
  )
}
function download(rows: Row[]) {
  const anchor = document.createElement('a')
  anchor.href = URL.createObjectURL(new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' }))
  anchor.download = 'zentauri-rows.json'
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(anchor.href), 5000)
}

export function DatabaseCenter({ call }: Props) {
  const { run, error, busy } = useOperations()
  const [servers, show] = useState<Connection[]>(),
    [selected, pick] = useState('')
  function load() {
    void run(async () => {
      const { databases } = await call<{ databases: Connection[] }>('data6.list')
      show(databases || [])
      if (!databases?.some((v) => v.id === selected)) pick('')
    })
  }
  useEffect(load, [call])
  const server = servers?.find((v) => v.id === selected)
  return (
    <div className="col v5-panel d6">
      <div className="v5-row">
        <strong>Local database containers</strong>
        <a href="#/docs/data6">Database guide</a>
        <button disabled={busy} onClick={load}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {!server ? (
        <div className="v5-grid">
          {servers?.map((v) => (
            <button key={v.id} className="d6-server" onClick={() => pick(v.id)}>
              <Database />
              <span>
                <strong>{v.name}</strong>
                <small>{engines[v.kind]}</small>
              </span>
              <ArrowRight />
            </button>
          ))}
          <section className="panel pad col">
            <h2>
              <ShieldCheck />
              Read-only by default
            </h2>
            <p className="muted">
              {servers?.length
                ? 'Choose a trusted container to inspect its databases.'
                : 'Start a supported container to inspect databases, storage and connections.'}{' '}
              Zentauri uses the clients inside PostgreSQL, MariaDB, MySQL, MongoDB and Redis images.
            </p>
            <a href="#/docs/data6">Supported configurations →</a>
          </section>
        </div>
      ) : (
        <DatabaseWorkspace key={server.id} server={server} call={call} leave={() => pick('')} />
      )}
    </div>
  )
}

function DatabaseWorkspace({ call, server, leave }: { call: Call; server: Connection; leave: () => void }) {
  const { run, busy, error } = useOperations()
  const [view, setView] = useState('explore')
  const [db, choose] = useState(''),
    [table, setTable] = useState('')
  const [databases, list] = useState<Row[]>([]),
    [tables, show] = useState<Row[]>([])
  const [result, display] = useState<Response>(),
    [operation, describe] = useState('')
  const [sql, write] = useState(''),
    [json, edit] = useState('')
  const [filter, search] = useState(''),
    [offset, page] = useState(0),
    [cursor, more] = useState('')
  const [readOnly, protect] = useState(true),
    [confirmation, confirm] = useState('')
  const [action, mode] = useState('reader'),
    [name, change] = useState(''),
    [account, user] = useState('zt_'),
    [drop, repeat] = useState('')
  const [uid, selectDump] = useState(''),
    [dumps, updateDumps] = useState<Row[]>([])
  const { kind, id } = server
  const redis = kind === 'redis',
    relational = !redis && kind !== 'mongo'
  const object = redis ? 'key' : relational ? 'table' : 'collection'
  const views: Record<string, string> = {
    explore: 'Browse',
    ...(relational ? { sql: 'SQL editor' } : {}),
    import: 'Import data',
    ...(!redis ? { restore: 'Table backups' } : {}),
    activity: 'Activity',
    manage: 'Administration',
  }
  const canWrite = !readOnly && confirmation === server.name
  const reset = () => {
    display(undefined)
    describe('')
    confirm('')
    repeat('')
    page(0)
  }
  const select = (tab: string) => {
    setView(tab)
    reset()
    mode('reader')
    change('')
    selectDump('')
    if (tab === 'restore') void run(async () => updateDumps((await query('dumps')).rows))
    if (tab === 'activity') inspect('connections')
    if (tab === 'manage' && db) inspect('users')
  }
  const query = (action: string, args: Args = {}) =>
    call<Response>('data6.query', { id, db, table, action, ...args })
  const refresh = async () => {
    list((await query('databases')).rows)
  }
  useEffect(() => {
    void run(refresh)
  }, [id])
  function inspect(action: string, args: Args = {}) {
    void run(async () => {
      display(undefined)
      display(await query(action, args))
      describe(action)
      page(Number(args.offset || 0))
    })
  }
  function browse(database: string, cursor = '') {
    void run(async () => {
      reset()
      show([])
      setTable('')
      choose(database)
      search('')
      write('')
      edit('')
      more('')
      const response = await query('tables', { db: database, offset: cursor || 0 })
      show(response.rows)
      more(response.next || '')
    })
  }
  function manage(operation: string, args: Args = {}) {
    void run(async () => {
      display(undefined)
      const result = await call<Response>('data6.manage', {
        id,
        action: operation,
        db,
        table,
        account,
        drop,
        readOnly,
        confirm: confirmation,
        ...args,
      })
      protect(true)
      reset()
      display(result)
      if (operation === 'drop') {
        choose('')
        show([])
        setTable('')
      }
      if (operation === 'import') edit('')
      change('')
      user('zt_')
      await refresh()
    })
  }
  const filtered = tables.filter((r) => String(r.name).toLowerCase().includes(filter.toLowerCase()))
  const max = Math.max(1, ...databases.map((v) => Number(v.bytes || v.keys) || 0))
  const resultArea = result && (
    <section className="panel pad col" role="status">
      {result.message && <strong>{result.message}</strong>}
      {result.password && (
        <>
          <label>
            Generated password · save it now
            <input type="text" readOnly value={result.password} onFocus={(e) => e.target.select()} />
          </label>
          <button onClick={() => display(undefined)}>Hide password</button>
        </>
      )}
      {result.path && (
        <code>
          {result.path} · {bytes(result.size || 0)}
        </code>
      )}
      {operation && (
        <>
          <div className="v5-row">
            <strong>
              {operation === 'browse'
                ? db + ' / ' + table
                : operation === 'slow'
                  ? 'Slow operations'
                  : operation === 'users'
                    ? 'Accounts'
                    : operation === 'connections'
                      ? 'Connections'
                      : operation === 'columns'
                        ? 'Table columns'
                        : 'Result'}{' '}
              · {result.rows.length}
            </strong>
            <button disabled={!result.rows.length} onClick={() => download(result.rows)}>
              <ArrowDownToLine />
              Export visible JSON
            </button>
          </div>
          <DataTable rows={result.rows} />
          {operation === 'browse' && !redis && (
            <div className="v5-row">
              <button disabled={!offset} onClick={() => inspect('browse', { offset: offset - 100 })}>
                Previous
              </button>
              <span>Page {1 + offset / 100}</span>
              <button
                disabled={result.rows.length < 100}
                onClick={() => inspect('browse', { offset: offset + 100 })}
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
  const safety = (
    <>
      <label>
        <input
          type="checkbox"
          checked={readOnly}
          onChange={(e) => {
            protect(e.target.checked)
            confirm('')
          }}
        />
        Read-only mode
      </label>
      {!readOnly && (
        <label>
          Type {server.name} to authorize one change
          <input value={confirmation} autoComplete="off" onChange={(e) => confirm(e.target.value)} />
        </label>
      )}
    </>
  )
  const insert = /^\s*insert\b/i.test(sql)
  return (
    <fieldset disabled={busy} className="col d6-field" aria-busy={busy}>
      <section className="panel pad col">
        <div className="v5-row">
          <button onClick={leave}>← All servers</button>
          <strong>
            {server.name} · {engines[kind]}
          </strong>
          <label>
            Database
            <select
              value={db}
              onChange={(e) => {
                if (e.target.value) {
                  setView('explore')
                  browse(e.target.value)
                }
              }}
            >
              <option disabled value="">
                Select a database
              </option>
              {databases.map((r) => (
                <option key={String(r.name)} value={String(r.name)}>
                  {cell(r.name)}
                </option>
              ))}
            </select>
          </label>
          <button onClick={() => void run(refresh)}>
            <RefreshCw />
            Refresh databases
          </button>
        </div>
        <Nav views={views} selected={view} onSelect={select} />
      </section>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {busy && <div role="status">Waiting for {server.name}…</div>}
      {view === 'explore' && (
        <div className="v5-grid">
          <section className="panel pad col">
            <h2>
              <HardDrive />
              {redis ? 'Keys per database' : 'Database storage'}
            </h2>
            <div className="d6-scroll">
              {databases.map((r) => (
                <button
                  key={String(r.name)}
                  className="d6-usage"
                  aria-pressed={db === r.name}
                  onClick={() => browse(String(r.name))}
                >
                  <span>{cell(r.name)}</span>
                  <small>{redis ? cell(r.keys) + ' keys' : bytes(Number(r.bytes) || 0)}</small>
                  <span className="d6-track">
                    <span style={{ width: (100 * (Number(r.bytes || r.keys) || 0)) / max + '%' }} />
                  </span>
                </button>
              ))}
            </div>
            {!databases.length && !busy && <p>No application databases. Create one in Administration.</p>}
          </section>
          <section className="panel pad col">
            <h2>
              <Table2 />
              {db || 'Select a database'} · {redis ? 'Keys' : relational ? 'Tables' : 'Collections'}
            </h2>
            <input
              type="search"
              placeholder={'Filter ' + object + 's'}
              aria-label={'Filter ' + object + 's'}
              value={filter}
              onChange={(e) => search(e.target.value)}
            />
            <div className="d6-scroll">
              {filtered.map((r) => (
                <div className="v5-row v5-item" key={String(r.name)}>
                  <strong>{cell(r.name)}</strong>
                  {r.bytes != null && <small>{bytes(Number(r.bytes))}</small>}
                  <button
                    onClick={() => {
                      const name = String(r.name)
                      setTable(name)
                      write('SELECT * FROM ' + name + ' LIMIT 100')
                      inspect('browse', { table: name })
                    }}
                  >
                    Browse
                  </button>
                </div>
              ))}
            </div>
            {db && !filtered.length && <p>No {object}s on this page.</p>}
            {!!cursor && cursor !== '0' && <button onClick={() => browse(db, cursor)}>Scan next keys</button>}
          </section>
        </div>
      )}
      {view === 'explore' && table && (
        <div className="v5-row">
          <strong>
            {db} / {table}
          </strong>
          {relational && <button onClick={() => inspect('columns')}>Columns</button>}
          {!redis && (
            <button
              onClick={() =>
                void run(async () => {
                  reset()
                  display(await call<Response>('data6.tableBackup', { id, db, table }))
                })
              }
            >
              <FileArchive />
              Back up {object}
            </button>
          )}
        </div>
      )}
      {view === 'activity' && (
        <section className="panel pad col">
          <h2>
            <Activity />
            Server activity
          </h2>
          <div className="v5-row">
            <button onClick={() => inspect('connections')}>Connections</button>
            <button onClick={() => inspect('slow')}>Slow operations</button>
          </div>
          <small>
            {redis
              ? 'The latest 100 Redis slow log entries. Commands are withheld.'
              : 'Live operations running for at least one second. Query text is withheld.'}
          </small>
        </section>
      )}
      {view === 'sql' && (
        <section className="panel pad col">
          <h2>
            <FileCode2 />
            SQL editor
          </h2>
          <textarea
            rows={7}
            spellCheck={false}
            aria-label="SQL statement"
            value={sql}
            onChange={(e) => write(e.target.value)}
            placeholder="SELECT * FROM notes WHERE id = 1 LIMIT 100"
          />
          <small>
            Run a single SELECT with optional equality, ORDER BY and LIMIT up to 200 rows. With read-only mode
            off, you can insert one row using INSERT INTO notes (id, title) VALUES (1, 'Hello').
          </small>
          {safety}
          <button
            className="primary"
            disabled={!db || !sql.trim() || (insert && !canWrite)}
            onClick={() => (insert ? manage('insert', { sql }) : inspect('select', { sql }))}
          >
            {insert ? 'Insert row' : 'Run query'}
          </button>
        </section>
      )}
      {view === 'import' && (
        <section className="panel pad col">
          <h2>
            <Table2 />
            Append JSON records
          </h2>
          {!redis && (
            <label>
              Destination {object}
              <input value={table} onChange={(e) => setTable(e.target.value)} />
            </label>
          )}
          <small>
            {redis
              ? 'One new string key. Existing keys are preserved.'
              : 'Supply an array of 1–200 records, up to 400 KiB. Check constraints first. Imports may stop after a partial write.'}
          </small>
          <input
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file)
                void run(async () => {
                  if (file.size > 409600) throw Error('Choose a file up to 400 KiB.')
                  edit(await file.text())
                })
            }}
          />
          <textarea
            rows={6}
            value={json}
            aria-label="JSON records"
            onChange={(e) => edit(e.target.value)}
            placeholder={redis ? '[{"key":"sample","value":"hello"}]' : '[{"id":1,"title":"hello"}]'}
          />
          {safety}
          <button
            className="primary"
            disabled={!canWrite || !db || (!redis && !table) || !json}
            onClick={() => {
              let rows: unknown
              try {
                rows = JSON.parse(json)
              } catch {
                void run(async () => {
                  throw Error('Enter valid JSON.')
                })
                return
              }
              manage('import', { rows })
            }}
          >
            Append records
          </button>
        </section>
      )}
      {view === 'restore' && (
        <section className="panel pad col">
          <h2>
            <FileArchive />
            Recover a {object}
          </h2>
          <p className="muted">
            Back up a {object} in Browse, then restore its native dump to a new database on this container.
            Trust only your own data. Cross-table dependencies may need a full backup.
          </p>
          <label>
            Verified local dump
            <select value={uid} onChange={(e) => selectDump(e.target.value)}>
              <option value="">Select a dump</option>
              {dumps.map((d) => (
                <option key={String(d.uid)} value={String(d.uid)}>
                  {cell(d.db)} / {cell(d.table)} · {when(Number(d.time))} · {bytes(Number(d.size))}
                </option>
              ))}
            </select>
          </label>
          <label>
            New database
            <input value={name} onChange={(e) => change(e.target.value)} />
          </label>
          <label>
            Repeat database name
            <input value={drop} onChange={(e) => repeat(e.target.value)} />
          </label>
          {safety}
          <button
            disabled={!canWrite || !uid || !name || drop !== name}
            onClick={() => manage('restore', { uid, db: name, newDatabase: drop })}
          >
            Restore to new database
          </button>
        </section>
      )}
      {view === 'manage' && (
        <section className="panel pad col">
          <h2>
            <KeyRound />
            Database administration
          </h2>
          <div className="v5-row">
            <label className="fill">
              Operation
              <select
                value={action}
                onChange={(e) => {
                  mode(e.target.value)
                  reset()
                }}
              >
                <option value="reader">Create reader</option>
                <option value="writer">Create writer</option>
                <option value="revoke">{relational ? 'Revoke database grants' : 'Remove user'}</option>
                {!redis && (
                  <>
                    <option value="create">Create database</option>
                    <option value="drop">Delete database</option>
                  </>
                )}
              </select>
            </label>
            <button disabled={!db} onClick={() => inspect('users')}>
              List accounts
            </button>
          </div>
          {action === 'create' ? (
            <label>
              New database name
              <input value={name} onChange={(e) => change(e.target.value)} />
            </label>
          ) : action === 'drop' ? (
            <label>
              Permanent deletion · type {db || 'the selected database name'}
              <input value={drop} onChange={(e) => repeat(e.target.value)} />
            </label>
          ) : (
            <>
              <label>
                Dedicated account
                <input value={account} onChange={(e) => user(e.target.value)} />
              </label>
              <small>
                {redis
                  ? 'ACL access applies to the account prefix across the server. Save ACLs separately for persistence.'
                  : 'Use a new zt_ account. Writers can change and delete data. SQL grants cover the selected database and current PostgreSQL public tables.'}
              </small>
            </>
          )}
          {safety}
          <button
            className={action === 'drop' ? 'danger' : 'primary'}
            disabled={!canWrite || (action === 'create' ? !name : !db) || (action === 'drop' && db !== drop)}
            onClick={() => manage(action, { db: action === 'create' ? name : db })}
          >
            Apply change
          </button>
        </section>
      )}
      {resultArea}
    </fieldset>
  )
}

type Item = { key: string; kind: string; name: string }
type Point = { id: string; time: number; size: number; items: Item[]; label: string }
type Listing = { points: Point[]; enabled: boolean; targets: Record<string, string> }
type Preview = Point & { folders: string[]; ports: Record<string, { ip: string; port: string }> }
type SnapshotInfo = { id: string; time: string; size?: number; added?: number }
type Transfer = {
  running: boolean
  result?: { fingerprint?: string; message: string; path?: string }
  error?: string
}
type Compare = { rows: Row[]; more: boolean }
type ListingFiles = { files: { path: string; size: number }[]; more: boolean }

const migrationViews = {
  move: 'Move a host',
  export: 'Export app',
  import: 'Import app',
  files: 'Recover files',
  compare: 'Compare',
  policy: 'Protection',
}
function Points({
  points,
  id,
  pick,
  label = 'Recovery point',
}: {
  points: Point[]
  id: string
  pick: (value: string) => void
  label?: string
}) {
  return (
    <label>
      {label}
      <select value={id} onChange={(e) => pick(e.target.value)}>
        <option value="">Select a recovery point</option>
        {points.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label} · {when(p.time)} · {bytes(p.size)}
          </option>
        ))}
      </select>
    </label>
  )
}
export function MigrationCenter({ call }: Props) {
  const { run, error, busy } = useOperations()
  const [view, setView] = useState('move')
  const [listing, load] = useState<Listing>({ points: [], enabled: false, targets: { local: 'Local disk' } })
  const [job, track] = useState<Transfer | null>(null)
  const [id, pick] = useState(''),
    [other, second] = useState('')
  const [key, setKey] = useState(''),
    [search, filter] = useState('')
  const [files, found] = useState<ListingFiles>(),
    [path, saved] = useState('')
  const [archive, mode] = useState(false),
    [snaps, snapshots] = useState<SnapshotInfo[]>([]),
    [diff, compare] = useState<Compare>()
  const [repository, repo] = useState(''),
    [target, destination] = useState('local'),
    [prefix, base] = useState(''),
    [password, secret] = useState('')
  const [fingerprint, proof] = useState(''),
    [preview, peek] = useState<Preview>()
  const [folders, paths] = useState<Record<string, string>>({}),
    [ports, bind] = useState<Record<string, string>>({})
  const [confirm, approve] = useState(''),
    [trusted, trust] = useState(false),
    [runtimeOnly, remap] = useState(false),
    [step, next] = useState(0)
  const point = listing.points.find((p) => p.id === id)
  const connection = { repository, password, target, prefix }
  const importing = view === 'import'
  const transfer = view === 'import' || view === 'export'
  const edited =
    preview &&
    (preview.folders.some((f) => folders[f] !== f) ||
      Object.entries(preview.ports).some(([k, r]) => ports[k] !== r.port))
  const refresh = async () => {
    const data = await call<Listing>('data6.migrations')
    if (data?.points) load(data)
  }
  useEffect(() => {
    void run(async () => {
      await refresh()
      track(await call<Transfer | null>('data6.job'))
    })
  }, [call])
  useEffect(() => {
    if (!job?.running) return
    let alive = true
    const timer = setInterval(async () => {
      try {
        const j = await call<Transfer | null>('data6.job')
        if (alive) {
          track(j)
          if (!j?.running) await refresh()
        }
      } catch {
        if (alive) track({ running: false, error: 'Could not check the transfer. Refresh to reconnect.' })
      }
    }, 3000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [job?.running, call])
  function clearPreview() {
    peek(undefined)
    approve('')
    trust(false)
    remap(false)
    snapshots([])
    compare(undefined)
    if (view === 'compare') {
      pick('')
      second('')
    }
  }
  function select(tab: string) {
    setView(tab)
    clearPreview()
    pick('')
    second('')
    setKey('')
    filter('')
    found(undefined)
    saved('')
    mode(false)
    repo('')
    destination('local')
    base('')
    secret('')
    proof('')
    void run(async () => {})
  }
  function filesFor() {
    void run(async () => {
      saved('')
      found(undefined)
      found(await call<ListingFiles>('data6.browse', { id, key, search }))
    })
  }
  function getPreview() {
    void run(async () => {
      clearPreview()
      const p = await call<Preview>('data6.preview', { ...connection, fingerprint })
      peek(p)
      paths(Object.fromEntries(p.folders.map((f) => [f, f])))
      bind(Object.fromEntries(Object.entries(p.ports).map(([k, v]) => [k, v.port])))
    })
  }
  function submit() {
    void run(async () => {
      const job = await call<Transfer>('data6.transfer', {
        ...connection,
        id,
        confirm,
        action: view,
        fingerprint,
        folders: importing ? folders : {},
        ports: importing ? ports : {},
        trusted,
        runtimeOnly,
      })
      track(job)
      clearPreview()
      secret('')
      proof('')
      pick('')
    })
  }
  const credentials = (
    <>
      {!transfer && (
        <div className="v5-grid">
          <label>
            Destination
            <select
              value={target}
              onChange={(e) => {
                clearPreview()
                destination(e.target.value)
              }}
            >
              {Object.entries(listing.targets).map(([k, name]) => (
                <option key={k} value={k}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {target.startsWith('remote-') && (
            <label>
              Remote folder
              <input
                value={prefix}
                onChange={(e) => {
                  clearPreview()
                  base(e.target.value)
                }}
              />
            </label>
          )}
        </div>
      )}
      <div className="v5-grid">
        <label>
          {transfer ? 'Package name' : 'Repository name'}
          <input
            autoComplete="off"
            placeholder="project-backup"
            value={repository}
            onChange={(e) => {
              clearPreview()
              repo(e.target.value)
            }}
          />
        </label>
        <label>
          Passphrase
          <input
            type="password"
            autoComplete="new-password"
            placeholder="At least 12 bytes"
            value={password}
            onChange={(e) => {
              clearPreview()
              secret(e.target.value)
            }}
          />
        </label>
      </div>
    </>
  )
  const stages = [
    [
      'Inventory the source',
      'Review storage, Compose files, credentials, bind mounts, external services and target disk space. Keep the original host available for rollback.',
    ],
    [
      'Capture workloads',
      'In Backups, create a recovery point containing the stacks, containers, managed storage and networks you need. Check the dependencies. Back up external paths and game or database data separately where needed.',
    ],
    [
      'Build the offline archive',
      'In Backups → Incremental archives, create a local encrypted repository. Include the verified recovery points and database dumps. Run a test restore. Save the full snapshot ID and passphrase separately.',
    ],
    [
      'Prepare the destination',
      'Stop writes and make a final snapshot. Transfer the entire repository, trusted installer and matching controller image to the new host. Load the image with docker load. Keep the old host offline before switching over.',
    ],
    [
      'Restore with the installer',
      'On a fresh target run bash install.sh, choose Restore, and provide the local tagged image, repository directory, snapshot ID and passphrase. The installer uses a private helper without a Docker socket.',
    ],
    [
      'Review before cutover',
      'Sign in using the archived account. Check policies, certificates, paths and automation. Review each recovery plan in Backups, restore workloads and test data and access before directing traffic to the new host.',
    ],
  ]
  return (
    <div className="col v5-panel d6">
      <div className="v5-row">
        <strong>
          {listing.points.length} recovery points · Protection {listing.enabled ? 'on' : 'off'}
        </strong>
        <a href="#/docs/data6">Migration guide</a>
        <a href="#/backups">Open Backups →</a>
        <button
          disabled={busy}
          onClick={() =>
            void run(async () => {
              await refresh()
              track(await call<Transfer | null>('data6.job'))
            })
          }
        >
          <RefreshCw />
          Refresh
        </button>
      </div>
      {job && (
        <section role="status" className="panel pad col">
          {job.running ? (
            <strong>Transferring encrypted data… You can leave this page.</strong>
          ) : (
            <>
              {job.error ? <div className="error">{job.error}</div> : <strong>{job.result?.message}</strong>}
              {job.result?.path && <code>{job.result.path}</code>}
              {job.result?.fingerprint && (
                <label>
                  Original package fingerprint · save separately before leaving
                  <input readOnly value={job.result.fingerprint} onFocus={(e) => e.target.select()} />
                </label>
              )}
              <div>
                <button onClick={() => track(null)}>Dismiss</button>
              </div>
            </>
          )}
        </section>
      )}
      <fieldset className="col d6-field" disabled={busy}>
        <Nav views={migrationViews} selected={view} onSelect={select} />
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {busy && <span role="status">Checking local data…</span>}
        {view === 'move' && (
          <div className="v5-grid">
            <section className="panel pad col">
              <h2>
                <HardDrive />
                Transfer the installation
              </h2>
              {stages.map(([title], index) => (
                <button
                  key={title}
                  aria-pressed={step === index}
                  className="d6-step"
                  onClick={() => next(index)}
                >
                  <span>{index + 1}</span>
                  {title}
                </button>
              ))}
            </section>
            <section className="panel pad col">
              <small>
                STEP {step + 1} OF {stages.length}
              </small>
              <h2>{stages[step][0]}</h2>
              <p>{stages[step][1]}</p>
              <div className="v5-row">
                <button disabled={step === 0} onClick={() => next(step - 1)}>
                  Back
                </button>
                {step < stages.length - 1 ? (
                  <button className="primary" onClick={() => next(step + 1)}>
                    Continue <ArrowRight />
                  </button>
                ) : (
                  <a href="#/backups">Review recovery points →</a>
                )}
              </div>
              <small>
                Moving a single app? Use Export app on the source and Import app on the destination. Your
                existing controller accounts stay in place.
              </small>
            </section>
          </div>
        )}
        {transfer && (
          <section className="panel pad col">
            <h2>
              <FileArchive />
              {importing ? 'Inspect an encrypted package' : 'Package an application'}
            </h2>
            {importing ? (
              <>
                <p>
                  Copy a trusted app package to <code>/srv/zentauri/recovery-points/transfers/</code> as a
                  private directory. Use the original administrator’s fingerprint from a separate channel.
                </p>
              </>
            ) : (
              <>
                <p>
                  Capture the app in Backups first. Include all containers, networks and managed storage. Each
                  container includes an image snapshot. Exclude the controller.
                </p>
                <Points
                  points={listing.points}
                  id={id}
                  pick={(v) => {
                    pick(v)
                    approve('')
                  }}
                />
                {point && <p>{point.items.map((i) => i.name).join(' · ')}</p>}
              </>
            )}
            {credentials}
            {importing && (
              <>
                <label>
                  Source fingerprint
                  <input
                    spellCheck={false}
                    value={fingerprint}
                    onChange={(e) => {
                      clearPreview()
                      proof(e.target.value.trim())
                    }}
                  />
                </label>
                <div>
                  <button
                    disabled={!!job?.running || !repository || !password || !fingerprint}
                    onClick={getPreview}
                  >
                    Inspect package
                  </button>
                </div>
              </>
            )}
            {preview && (
              <>
                <strong>
                  {preview.label} · {when(preview.time)} · {bytes(preview.size)}
                </strong>
                <p>{preview.items.map((i) => i.name).join(' · ')}</p>
                {preview.folders.map((f) => (
                  <label key={f}>
                    Destination for {f}
                    <input
                      value={folders[f] || ''}
                      onChange={(e) => {
                        remap(false)
                        paths({ ...folders, [f]: e.target.value })
                      }}
                    />
                  </label>
                ))}
                <div className="v5-grid">
                  {Object.entries(preview.ports).map(([k, r]) => (
                    <label key={k}>
                      {k} · {r.ip || 'All interfaces'}
                      <input
                        inputMode="numeric"
                        value={ports[k] || ''}
                        onChange={(e) => {
                          remap(false)
                          bind({ ...ports, [k]: e.target.value })
                        }}
                      />
                    </label>
                  ))}
                </div>
                {edited && (
                  <label>
                    <input type="checkbox" checked={runtimeOnly} onChange={(e) => remap(e.target.checked)} />
                    Import runtime only. I will recreate Compose files for the changed paths and ports.
                  </label>
                )}
                <label>
                  <input type="checkbox" checked={trusted} onChange={(e) => trust(e.target.checked)} />I trust
                  the source administrator, images and configuration.
                </label>
              </>
            )}
            {(!importing || preview) && (
              <>
                <small>
                  {importing
                    ? 'No containers start automatically. Review the staged recovery point separately in Backups.'
                    : 'Keep the complete encrypted directory. If you lose the passphrase the data cannot be recovered.'}
                </small>
                <label>
                  Type {repository || 'the package name'} to confirm
                  <input value={confirm} onChange={(e) => approve(e.target.value)} />
                </label>
                <div>
                  <button
                    className="primary"
                    disabled={
                      !!job?.running ||
                      !password ||
                      !repository ||
                      confirm !== repository ||
                      (importing ? !trusted || (!!edited && !runtimeOnly) : !id)
                    }
                    onClick={submit}
                  >
                    {importing ? 'Stage recovery point' : 'Export encrypted package'}
                  </button>
                </div>
              </>
            )}
          </section>
        )}
        {view === 'policy' && (
          <section className="panel pad col">
            <h2>
              <ShieldCheck />
              Pre-change configuration backups
            </h2>
            <p>
              Save a signed controller recovery point before supported local stack, container and storage
              changes. A backup failure blocks the request. Review these points and reclaim space in Backups.
            </p>
            <small>
              Configuration snapshots contain sensitive controller state. Workload contents, image layers and
              database data require separate backups. Direct Docker operations and background tasks are
              outside this policy.
            </small>
            <label>
              Type POLICY to change protection
              <input value={confirm} onChange={(e) => approve(e.target.value)} />
            </label>
            <div>
              <button
                disabled={confirm !== 'POLICY'}
                onClick={() =>
                  void run(async () => {
                    await call('data6.policy', { confirm, enabled: !listing.enabled })
                    approve('')
                    await refresh()
                  })
                }
              >
                {listing.enabled ? 'Disable' : 'Enable'} protection
              </button>
            </div>
          </section>
        )}
        {view === 'files' && (
          <section className="panel pad col">
            <h2>
              <Search />
              Recover a single file
            </h2>
            <p>
              Recover a private copy without modifying running workloads. Select a dated point with a folder
              or volume.
            </p>
            <div className="v5-grid">
              <Points
                points={listing.points.filter((p) =>
                  p.items.some((i) => ['folder', 'volume'].includes(i.kind)),
                )}
                id={id}
                pick={(v) => {
                  pick(v)
                  setKey('')
                  found(undefined)
                  saved('')
                }}
              />
              <label>
                Source
                <select
                  value={key}
                  onChange={(e) => {
                    setKey(e.target.value)
                    found(undefined)
                    saved('')
                  }}
                >
                  <option value="">Choose storage</option>
                  {point?.items
                    .filter((i) => ['folder', 'volume'].includes(i.kind))
                    .map((i) => (
                      <option key={i.key} value={i.key}>
                        {i.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <div className="v5-row">
              <input
                className="fill"
                type="search"
                aria-label="Filter by file path"
                placeholder="Filter by file path"
                value={search}
                onChange={(e) => filter(e.target.value)}
              />
              <button disabled={!key} onClick={filesFor}>
                Browse files
              </button>
            </div>
            {path && <code role="status">Recovered to {path}</code>}
            {files && !files.files.length && <p>No regular files match this filter.</p>}
            {files?.files.map((f) => (
              <div key={f.path} className="v5-row v5-item">
                <strong>{f.path}</strong>
                <small>{bytes(f.size)}</small>
                <button
                  onClick={() =>
                    void run(async () => {
                      saved('')
                      saved((await call<{ path: string }>('data6.extract', { id, key, path: f.path })).path)
                    })
                  }
                >
                  Recover copy
                </button>
              </div>
            ))}
            {files?.more && <small>Showing the first 300 matches. Narrow your search.</small>}
          </section>
        )}
        {view === 'compare' && (
          <section className="panel pad col">
            <h2>
              <Activity />
              Compare two dates
            </h2>
            <label>
              <input
                type="checkbox"
                checked={archive}
                onChange={(e) => {
                  clearPreview()
                  mode(e.target.checked)
                }}
              />
              Compare encrypted incremental archives
            </label>
            {archive ? (
              <>
                {credentials}
                <div>
                  <button
                    disabled={!repository || !password}
                    onClick={() =>
                      void run(async () => {
                        clearPreview()
                        snapshots(
                          (await call<{ snapshots: SnapshotInfo[] }>('archives.list', connection)).snapshots,
                        )
                      })
                    }
                  >
                    Load snapshots
                  </button>
                </div>
                <div className="v5-grid">
                  {['Earlier snapshot', 'Later snapshot'].map((k, i) => (
                    <label key={k}>
                      {k}
                      <select
                        value={i ? other : id}
                        onChange={(e) => {
                          compare(undefined)
                          ;(i ? second : pick)(e.target.value)
                        }}
                      >
                        <option value="">Select a snapshot</option>
                        {snaps.map((s) => (
                          <option key={s.id} value={s.id}>
                            {new Date(s.time).toLocaleString()} · {s.id.slice(0, 8)} · {bytes(s.added || 0)}{' '}
                            added
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              </>
            ) : (
              <div className="v5-grid">
                <Points
                  label="Earlier point"
                  points={listing.points}
                  id={id}
                  pick={(v) => {
                    pick(v)
                    compare(undefined)
                  }}
                />
                <Points
                  label="Later point"
                  points={listing.points}
                  id={other}
                  pick={(v) => {
                    second(v)
                    compare(undefined)
                  }}
                />
              </div>
            )}
            <div>
              <button
                disabled={!id || !other || id === other}
                onClick={() =>
                  void run(async () => {
                    compare(
                      await call<Compare>('data6.diff', {
                        ...connection,
                        id,
                        other,
                        mode: archive ? 'archive' : 'points',
                      }),
                    )
                  })
                }
              >
                Compare changes
              </button>
            </div>
            {archive && <small>+ added · − removed · M modified · U metadata updated · T changed type</small>}
            {diff && (
              <>
                <DataTable rows={diff.rows} />
                {diff.more && <small>First 500 changes shown.</small>}
              </>
            )}
          </section>
        )}
      </fieldset>
    </div>
  )
}
