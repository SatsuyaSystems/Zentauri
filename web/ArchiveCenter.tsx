import { useEffect, useRef, useState } from 'react'
import {
  Archive,
  BookOpen,
  CalendarClock,
  Database,
  FileSearch,
  HardDrive,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import type { Call } from './Resources'
import { bytes, formatDate } from './model'
import './archive-center.css'

type Inventory = {
  targets: Record<string, string>
  points: { id: string; label: string; size: number; time: number }[]
  databases: { id: string; kind: string; name: string }[]
}
type Snapshot = { id: string; time: string; size?: number; added?: number }
type Files = { files: { path: string; size: number }[]; more: boolean }
type Job = {
  id: string
  action: string
  running: boolean
  message: string
  error?: boolean
  path?: string
  added?: number
  total?: number
}
type Connection = { target: string; repository: string; prefix: string; password: string }

function toggle(items: string[], id: string) {
  return items.includes(id) ? items.filter((item) => item !== id) : [...items, id]
}
function describe(e: unknown) {
  return e instanceof Error ? e.message : 'Archive request failed.'
}
export function ArchiveCenter({ call }: { call: Call }) {
  const [inventory, setInventory] = useState<Inventory>()
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const [job, setJob] = useState<Job>()
  const [target, setTarget] = useState('local')
  const [repository, setRepository] = useState('primary')
  const [prefix, setPrefix] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [create, setCreate] = useState(false)
  const [snapshots, setSnapshots] = useState<Snapshot[]>()
  const [selected, select] = useState('')
  const [files, setFiles] = useState<Files>()
  const [search, filter] = useState('')
  const [points, setPoints] = useState<string[]>([])
  const [databases, setDatabases] = useState<string[]>([])
  const [testRestore, verify] = useState(false)
  const [includeKey, approveKey] = useState(false)
  const [cleartext, approveExport] = useState(false)
  const [replica, setReplica] = useState<Connection>({
    target: 'local',
    prefix: '',
    repository: 'replica',
    password: '',
  })
  const [policy, setPolicy] = useState({ daily: 7, weekly: 4, monthly: 12, yearly: 3 })
  const [plan, preview] = useState<{ review: string; remove: string[]; keep: number }>()
  const [approval, setApproval] = useState('')
  function resetPlan() {
    preview(undefined)
    setApproval('')
    setReplica((previous) => ({ ...previous, password: '' }))
  }
  const own = useRef('')
  const disabled = busy || job?.running
  const remote = target.startsWith('remote-')
  const connection: Connection = { target, repository, prefix, password }

  function choose(id: string) {
    resetPlan()
    select(id)
    setFiles(undefined)
    filter('')
    approveExport(false)
  }
  function lock() {
    setSnapshots(undefined)
    choose('')
    setPassword('')
    setRepeat('')
    approveKey(false)
    warn('')
  }
  async function list() {
    const data = await call<{ snapshots: Snapshot[] }>('archives.list', connection)
    setSnapshots(data.snapshots)
    choose(data.snapshots[0]?.id || '')
    setCreate(false)
    setRepeat('')
  }
  async function request(task: () => Promise<void>) {
    warn('')
    wait(true)
    try {
      await task()
    } catch (e) {
      warn(describe(e))
    } finally {
      wait(false)
    }
  }
  async function refresh() {
    const info = await call<Inventory>('archives.list', {})
    setInventory(info)
    setPoints((previous) => previous.filter((id) => info.points.some((p) => p.id === id)))
    setDatabases((previous) => previous.filter((id) => info.databases.some((db) => db.id === id)))
  }
  function start(action: string, path?: string) {
    void request(async () => {
      const state = await call<Job>('archives.run', {
        ...connection,
        action,
        id: selected,
        path,
        confirm: true,
        ...(action === 'replicate' ? { destination: replica } : {}),
        ...(action === 'retain' ? { ...policy, approval, review: plan?.review } : {}),
        ...(action === 'capture' ? { includeKey, points, databases, testRestore } : {}),
      })
      resetPlan()
      own.current = state.id
      setJob(state)
      approveKey(false)
      approveExport(false)
    })
  }
  useEffect(() => {
    let active = true
    async function load() {
      try {
        const { job: current } = await call<{ job: Job | null }>('archives.job')
        if (!active) return
        setJob(current || undefined)
        if (!current?.running) await refresh()
      } catch (e) {
        if (active) warn(describe(e))
      }
    }
    void load()
    return () => {
      active = false
    }
  }, [call])
  useEffect(() => {
    if (!job?.running) return
    let active = true,
      timer = 0
    async function poll() {
      try {
        const data = await call<{ job: Job | null }>('archives.job')
        if (!active) return
        const current = data.job
        setJob(current || undefined)
        if (!current?.running) {
          if (
            current &&
            !current.error &&
            current.id === own.current &&
            ['capture', 'init', 'retain'].includes(current.action)
          ) {
            void request(list)
          } else if (!inventory) await refresh()
          return
        }
      } catch (e) {
        if (active) warn(describe(e))
      }
      if (active) timer = window.setTimeout(poll, 1600)
    }
    timer = window.setTimeout(poll, 1000)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [job?.running, job?.id, call])

  function browse() {
    void request(async () =>
      setFiles(await call<Files>('archives.files', { ...connection, id: selected, search })),
    )
  }

  return (
    <div className="archive-center">
      {job && (
        <section role="status" className={job.error ? 'error' : 'notice'}>
          <strong>{job.running ? 'In progress' : job.error ? 'Failed' : 'Last operation'}</strong> ·{' '}
          {job.message}
          {job.added != null && job.total != null && (
            <div>
              {bytes(job.added)} added · {bytes(job.total)} processed
            </div>
          )}
          {job.path && (
            <div>
              <code>{job.path}</code>
            </div>
          )}
          {job.running && <div>You can leave this page. The job continues on the controller.</div>}
        </section>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <section className="panel">
        <header className="panel-head">
          <h2>
            <LockKeyhole /> Encrypted repository
          </h2>
          <div className="row">
            <a className="action-link" href="#/docs/archive-center">
              <BookOpen /> Setup & recovery
            </a>
            <button disabled={disabled} onClick={() => request(refresh)}>
              <RefreshCw /> Refresh sources
            </button>
          </div>
        </header>
        <form
          className="pad col"
          onSubmit={(event) => {
            event.preventDefault()
            if (disabled) return
            if (create) {
              if (password !== repeat) {
                warn('The passphrases do not match.')
                return
              }
              start('init')
            } else void request(list)
          }}
        >
          <div className="archive-fields">
            <label>
              Destination
              <select
                disabled={disabled || !!snapshots}
                value={target}
                onChange={(event) => setTarget(event.target.value)}
              >
                {Object.entries(inventory?.targets || { local: 'Local disk' }).map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {remote && (
              <label>
                Bucket, share or folder
                <input
                  required
                  disabled={disabled || !!snapshots}
                  value={prefix}
                  onChange={(event) => setPrefix(event.target.value)}
                  placeholder="backups/production"
                />
              </label>
            )}
            <label>
              Repository name
              <input
                required
                disabled={disabled || !!snapshots}
                maxLength={48}
                value={repository}
                onChange={(event) => setRepository(event.target.value)}
              />
            </label>
            {!snapshots && (
              <label>
                Passphrase
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  maxLength={256}
                  disabled={disabled}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="At least 12 characters"
                />
              </label>
            )}
            {create && (
              <label>
                Repeat passphrase
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={12}
                  maxLength={256}
                  disabled={disabled}
                  value={repeat}
                  onChange={(event) => setRepeat(event.target.value)}
                />
              </label>
            )}
          </div>
          {target === 'local' && (
            <small>
              Local repositories live under /srv/zentauri/recovery-points/archives-v1/repositories. Use an
              independent destination for disaster recovery.
            </small>
          )}
          {create && (
            <p className="notice">
              Keep the passphrase in a separate password manager. It cannot be recovered from Zentauri.
            </p>
          )}
          <div className="archive-actions">
            {snapshots ? (
              <button type="button" disabled={disabled} onClick={lock}>
                <LockKeyhole /> Close repository
              </button>
            ) : (
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  lock()
                  setCreate(!create)
                }}
              >
                {create ? 'Use existing repository' : 'Create new repository'}
              </button>
            )}
            <button className="primary" type="submit" disabled={disabled || !inventory}>
              {create ? 'Initialize repository' : snapshots ? 'Refresh timeline' : 'Open repository'}
            </button>
          </div>
        </form>
      </section>
      {snapshots && inventory && (
        <>
          <div className="archive-pair">
            <section className="panel">
              <header className="panel-head">
                <h2>
                  <Archive /> New snapshot
                </h2>
              </header>
              <div className="col pad">
                <p>
                  Include controller state and history. Add recovery points for Docker resources and logical
                  dumps for supported databases.
                </p>
                <strong>Recovery points</strong>
                <div className="archive-options">
                  {!inventory.points.length && (
                    <small>
                      Create a recovery point first to include stacks, containers, networks or storage.
                    </small>
                  )}
                  {inventory.points.map((point) => (
                    <label key={point.id} className="check">
                      <input
                        type="checkbox"
                        checked={points.includes(point.id)}
                        disabled={disabled}
                        onChange={() => setPoints(toggle(points, point.id))}
                      />
                      <span>
                        {point.label}
                        <small>
                          {formatDate(point.time)} · {bytes(point.size)}
                        </small>
                      </span>
                    </label>
                  ))}
                </div>
                <strong>Logical database dumps</strong>
                <div className="archive-options">
                  {!inventory.databases.length && (
                    <small>No running PostgreSQL, MongoDB or MariaDB containers found.</small>
                  )}
                  {inventory.databases.map((database) => (
                    <label className="check" key={database.id}>
                      <input
                        disabled={disabled}
                        type="checkbox"
                        checked={databases.includes(database.id)}
                        onChange={() => setDatabases(toggle(databases, database.id))}
                      />
                      {database.name} · {database.kind}
                    </label>
                  ))}
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={testRestore}
                    disabled={disabled}
                    onChange={(e) => verify(e.target.checked)}
                  />
                  Automatically test this snapshot after saving (downloads the full archive).
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={includeKey}
                    disabled={disabled}
                    onChange={(e) => approveKey(e.target.checked)}
                  />
                  Include the installation key in this encrypted repository.
                </label>
                <div>
                  <button
                    className="primary"
                    disabled={disabled || !includeKey}
                    onClick={() => start('capture')}
                  >
                    <Archive /> Save snapshot
                  </button>
                </div>
              </div>
            </section>
            <section className="panel">
              <header className="panel-head">
                <h2>
                  <CalendarClock /> Timeline · {snapshots.length}
                </h2>
              </header>
              <div className="col pad">
                {!snapshots.length && <p className="muted">The first saved snapshot will appear here.</p>}
                <div className="archive-options">
                  {snapshots.map((s) => (
                    <label key={s.id} className="check">
                      <input
                        type="radio"
                        name="archive-selection"
                        disabled={disabled}
                        checked={selected === s.id}
                        onChange={() => choose(s.id)}
                      />
                      <span>
                        {new Date(s.time).toLocaleString()}
                        <small>
                          {s.id.slice(0, 12)}
                          {s.added != null ? ' · ' + bytes(s.added) + ' added' : ''}
                          {s.size != null ? ' · ' + bytes(s.size) + ' total' : ''}
                        </small>
                      </span>
                    </label>
                  ))}
                </div>
                {selected && (
                  <>
                    <small>
                      Verify the restored files and check the controller database in a disposable, offline
                      container. Workloads and database dumps are not started.
                    </small>
                    <div className="archive-actions">
                      <button disabled={disabled} onClick={() => start('replay')}>
                        Test database imports
                      </button>
                      <button disabled={disabled} onClick={() => start('test')}>
                        <ShieldCheck /> Test restore
                      </button>
                    </div>
                  </>
                )}
              </div>
            </section>
          </div>
          {selected && (
            <details className="panel pad">
              <summary>Copy to another encrypted repository</summary>
              <div className="col pad">
                <p>
                  Copy snapshot {selected.slice(0, 12)} to an initialized repository with its own passphrase.{' '}
                  <a href="#/docs/update-lab">Setup guide</a>
                </p>
                <div className="archive-fields">
                  <label>
                    Destination
                    <select
                      disabled={disabled}
                      value={replica.target}
                      onChange={(e) =>
                        setReplica({ ...replica, target: e.target.value, prefix: '', password: '' })
                      }
                    >
                      {Object.entries(inventory?.targets || { local: 'Local disk' }).map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {replica.target.startsWith('remote-') && (
                    <label>
                      Bucket, share or folder
                      <input
                        disabled={disabled}
                        value={replica.prefix}
                        onChange={(e) => setReplica({ ...replica, prefix: e.target.value })}
                      />
                    </label>
                  )}
                  <label>
                    Repository name
                    <input
                      disabled={disabled}
                      value={replica.repository}
                      onChange={(e) => setReplica({ ...replica, repository: e.target.value })}
                    />
                  </label>
                  <label>
                    Destination passphrase
                    <input
                      type="password"
                      autoComplete="new-password"
                      disabled={disabled}
                      value={replica.password}
                      onChange={(e) => setReplica({ ...replica, password: e.target.value })}
                    />
                  </label>
                </div>
                <div>
                  <button
                    disabled={disabled || !replica.password || !replica.repository}
                    onClick={() => start('replicate')}
                  >
                    Copy snapshot
                  </button>
                </div>
              </div>
            </details>
          )}
          {selected && (
            <details className="panel pad">
              <summary>Snapshot retention</summary>
              <div className="col pad">
                <p>
                  Keep one snapshot per period for each interval. Review the combined result before removing
                  references. Shared chunks remain on disk.
                </p>
                <div className="archive-fields">
                  {Object.entries(policy).map(([key, n]) => (
                    <label key={key}>
                      {key[0].toUpperCase() + key.slice(1)}
                      <input
                        disabled={disabled}
                        type="number"
                        min={1}
                        max={100}
                        value={n || ''}
                        onChange={(e) => {
                          resetPlan()
                          setPolicy({ ...policy, [key]: Number(e.target.value) })
                        }}
                      />
                    </label>
                  ))}
                </div>
                <div>
                  <button
                    disabled={disabled}
                    onClick={() => {
                      resetPlan()
                      void request(async () =>
                        preview(
                          await call<{ review: string; remove: string[]; keep: number }>(
                            'archives.retention',
                            { ...connection, ...policy },
                          ),
                        ),
                      )
                    }}
                  >
                    Preview retention
                  </button>
                </div>
                {plan && (
                  <>
                    <strong>
                      Keep {plan.keep} · Remove {plan.remove.length}
                    </strong>
                    {plan.remove.length > 0 && (
                      <>
                        <pre className="archive-options">
                          {plan.remove.map((id) => id.slice(0, 12)).join(' · ')}
                        </pre>
                        <label>
                          Type FORGET to remove these snapshots
                          <input
                            disabled={disabled}
                            value={approval}
                            onChange={(e) => setApproval(e.target.value)}
                          />
                        </label>
                        <div>
                          <button
                            className="danger"
                            disabled={disabled || approval !== 'FORGET'}
                            onClick={() => start('retain')}
                          >
                            Remove snapshot references
                          </button>
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            </details>
          )}
          {selected && (
            <section className="panel">
              <header className="panel-head">
                <h2>
                  <HardDrive /> Recover files · {selected.slice(0, 12)}
                </h2>
              </header>
              <div className="col pad">
                <p>
                  Restore to a new private directory on the controller. Existing containers and live data stay
                  unchanged.
                </p>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={cleartext}
                    disabled={disabled}
                    onChange={(e) => approveExport(e.target.checked)}
                  />
                  I understand extracted files are stored unencrypted.
                </label>
                <div className="archive-actions">
                  <button type="button" disabled={disabled || !cleartext} onClick={() => start('stage')}>
                    <Database /> Stage full recovery
                  </button>
                  <a href="#/docs/archive-center">Recover on a new machine</a>
                </div>
                <form
                  className="archive-filter"
                  onSubmit={(e) => {
                    e.preventDefault()
                    browse()
                  }}
                >
                  <label>
                    Find a single file
                    <input
                      type="search"
                      maxLength={256}
                      placeholder="Path or filename"
                      value={search}
                      disabled={disabled}
                      onChange={(e) => filter(e.target.value)}
                    />
                  </label>
                  <button disabled={disabled}>
                    <FileSearch /> Browse files
                  </button>
                </form>
                {files && (
                  <>
                    {files.more && (
                      <small>Showing the first 300 matches. Narrow your search to see others.</small>
                    )}
                    {!files.files.length && <small>No matching files.</small>}
                    <div className="archive-options">
                      {files.files.map((file) => (
                        <div key={file.path} className="archive-file">
                          <span>
                            <code>{file.path}</code>
                            <small>{bytes(file.size)}</small>
                          </span>
                          <button
                            disabled={disabled || !cleartext}
                            onClick={() => start('extract', file.path)}
                          >
                            Extract
                          </button>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}
