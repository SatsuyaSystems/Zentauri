import { useEffect, useState } from 'react'
import {
  Archive,
  ArrowLeft,
  Box,
  CheckCheck,
  Database,
  Folder,
  HardDrive,
  Layers,
  LoaderCircle,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { bytes, formatDate } from './model'
import type { Call } from './Resources'
import { choose, type Resource } from './recovery'
import { Loading, IconButton } from './ui'
import './recovery.css'

type Point = { id: string; time: number; size: number; label: string; items: Resource[] }
type Inventory = { items: Resource[]; points: Point[]; excluded: string[]; damaged: string[]; free: number }
type Action = 'capture' | 'restore' | 'verify' | 'delete'
type Plan = { review: string; changes: string[]; warnings: string[]; stop: string[] }
type Job = { id: string; running: boolean; error?: boolean; message: string; staged?: string }
const groups = [
  ['stack', 'Stacks', Layers],
  ['container', 'Containers', Box],
  ['volume', 'Volumes', Database],
  ['network', 'Networks', Network],
  ['folder', 'App & game folders', Folder],
  ['installation', 'Zentauri', Server],
] as const
const titles = {
  capture: 'New backup',
  restore: 'Roll back resources',
  verify: 'Verify backup',
  delete: 'Delete backup',
}
const commands = {
  capture: 'Create backup',
  restore: 'Restore selected',
  verify: 'Verify checksums',
  delete: 'Delete permanently',
}
const reviewText = {
  capture: 'Review backup',
  restore: 'Review rollback',
  verify: 'Review verification',
  delete: 'Review deletion',
}

function summary(rows: Resource[]) {
  return groups
    .flatMap(([kind, label]) => {
      const count = rows.filter((x) => x.kind === kind).length
      return count
        ? [
            kind === 'installation'
              ? label
              : count + ' ' + (kind === 'folder' ? 'folder' : kind) + (count === 1 ? '' : 's'),
          ]
        : []
    })
    .join(' · ')
}

export function RecoveryPoints({ call }: { call: Call }) {
  const [inventory, setInventory] = useState<Inventory>()
  const [error, warn] = useState(''),
    [job, setJob] = useState<Job | null>(null)
  const [action, show] = useState<Action>(),
    [point, open] = useState<Point>()
  const [keys, select] = useState<string[]>([]),
    [related, link] = useState(true),
    [query, filter] = useState('')
  const [label, name] = useState(''),
    [plan, setPlan] = useState<Plan>(),
    [confirm, sign] = useState('')
  const [version, refresh] = useState(0),
    [waiting, wait] = useState(false)
  const busy = waiting || !!job?.running
  const rows = point?.items || inventory?.items || []
  const selected = rows.filter((row) => keys.includes(row.key))
  const editable = action === 'capture' || action === 'restore'
  useEffect(() => {
    let live = true
    let timer: number
    async function load() {
      try {
        const { job: j } = await call<{ job: Job | null }>('recovery.job')
        if (!live) return
        setJob(j)
        if (j?.running) {
          timer = window.setTimeout(load, 1100)
          return
        }
        const data = await call<Inventory>('recovery.list')
        if (live) setInventory(data)
      } catch (e) {
        if (live) warn((e as Error).message)
      }
    }
    void load()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [version, call])
  function change(next?: Action, source?: Point) {
    show(next)
    window.scrollTo(0, 0)
    open(source)
    select(next === 'restore' ? [] : source?.items.map((r) => r.key) || [])
    link(true)
    filter('')
    setPlan(undefined)
    warn('')
    sign('')
    name('Backup · ' + new Date().toLocaleString('en-GB'))
  }
  function pick(items: Resource[], checked: boolean) {
    select((current) =>
      choose(
        rows,
        current,
        items.map((r) => r.key),
        checked,
        related,
      ),
    )
  }
  async function submit() {
    if (!action || busy) return
    wait(true)
    warn('')
    try {
      const args = { action, label: label.trim(), id: point?.id, keys }
      if (!plan) {
        setPlan(await call<Plan>('recovery.plan', args))
        sign('')
        window.scrollTo(0, 0)
      } else {
        const j = await call<Job>('recovery.apply', { ...args, review: plan.review, confirm: true })
        change()
        setJob(j)
        refresh((n) => n + 1)
      }
    } catch (e) {
      warn((e as Error).message)
    } finally {
      wait(false)
    }
  }
  const guard = action === 'restore' ? 'RESTORE' : action === 'delete' ? 'DELETE' : ''
  return (
    <div className="rp col">
      {job && (!action || job.running) && (
        <section aria-live="polite" className={'rp-status ' + (job.error ? 'error' : 'notice')}>
          {job.running ? <LoaderCircle className="spin" /> : !job.error && <ShieldCheck />}
          <div>
            {job.message}
            {job.running && <small>You can leave this page. Return to Backups to check progress.</small>}
            {job.staged && (
              <div className="rp-stage">
                <strong>Offline activation required</strong>
                <code>/srv/zentauri/recovery-points/{job.staged}</code>
                <small>
                  Keep the original installation key. Stop the controller before switching directories. Follow
                  the offline activation guide in Help &amp; docs.
                </small>
              </div>
            )}
          </div>
        </section>
      )}
      {error && !action && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {!inventory && !job?.running && !error && <Loading />}
      {!inventory && error && (
        <button
          onClick={() => {
            warn('')
            refresh((v) => v + 1)
          }}
        >
          Retry
        </button>
      )}
      {inventory && !action && (
        <>
          <section className="panel pad col">
            <header className="rp-bar">
              <div className="rp-heading">
                <span className="rp-icon">
                  <Archive />
                </span>
                <div>
                  <h2>Recovery points</h2>
                  <small>Save individual resources or bring them back together.</small>
                </div>
              </div>
              <div className="rp-buttons">
                <IconButton
                  label="Refresh recovery points"
                  disabled={busy}
                  onClick={() => {
                    warn('')
                    refresh((v) => v + 1)
                  }}
                >
                  <RefreshCw />
                </IconButton>
                <button className="primary" disabled={busy} onClick={() => change('capture')}>
                  <Plus />
                  New backup
                </button>
              </div>
            </header>
            <div className="backup-facts">
              <div>
                <small>Latest backup</small>
                <strong>{inventory.points.length ? formatDate(inventory.points[0].time) : 'None yet'}</strong>
              </div>
              <div>
                <small>Local recovery points</small>
                <strong>
                  {inventory.points.length} · {bytes(inventory.points.reduce((n, x) => n + x.size, 0))}
                </strong>
              </div>
              <div>
                <small>Free on this host</small>
                <strong>{bytes(inventory.free)}</strong>
              </div>
            </div>
            <small className="rp-path">
              <HardDrive />
              /srv/zentauri/recovery-points
            </small>
          </section>
          {!!inventory.damaged.length && (
            <div className="error">
              {inventory.damaged.length} unreadable points. Check the original installation key and local
              files.
            </div>
          )}
          <section className="panel pad col">
            <header className="rp-bar">
              <h2>Backup history</h2>
              {!!inventory.points.length && (
                <input
                  type="search"
                  placeholder="Search backups…"
                  aria-label="Search backups"
                  value={query}
                  onChange={(e) => filter(e.target.value)}
                />
              )}
            </header>
            {!inventory.points.length && (
              <div className="rp-empty">
                <Layers />
                <strong>No recovery points yet</strong>
                <small>Start with a stack, a single volume or a full backup.</small>
              </div>
            )}
            {inventory.points.length > 0 &&
              !inventory.points.some((p) => p.label.toLowerCase().includes(query.toLowerCase())) && (
                <small>No matching backups.</small>
              )}
            {inventory.points
              .filter((p) => p.label.toLowerCase().includes(query.toLowerCase()))
              .map((p) => (
                <article className="rp-bar rp-history" key={p.id}>
                  <div>
                    <strong>{p.label}</strong>
                    <small>
                      {formatDate(p.time)} · {bytes(p.size)} · {p.id.slice(0, 10)}
                    </small>
                    <small>{summary(p.items)}</small>
                    <details>
                      <summary>Files on host</summary>
                      <code>/srv/zentauri/recovery-points/{p.id}</code>
                    </details>
                  </div>
                  <div className="rp-buttons">
                    <button disabled={busy} onClick={() => change('restore', p)}>
                      <RotateCcw />
                      Restore
                    </button>
                    <button disabled={busy} onClick={() => change('verify', p)}>
                      <CheckCheck />
                      Verify
                    </button>
                    <IconButton
                      label={'Delete ' + p.label}
                      disabled={busy}
                      onClick={() => change('delete', p)}
                    >
                      <Trash2 />
                    </IconButton>
                  </div>
                </article>
              ))}
          </section>
        </>
      )}
      {inventory && action && (
        <div className="rp-layout">
          <section className="panel pad col">
            <header className="rp-bar">
              <div className="rp-heading">
                <button aria-label="Back to recovery points" disabled={waiting} onClick={() => change()}>
                  <ArrowLeft />
                </button>
                <div>
                  <h2>{titles[action]}</h2>
                  {point && (
                    <small>
                      {point.label} · {formatDate(point.time)}
                    </small>
                  )}
                </div>
              </div>
            </header>
            {plan ? (
              <>
                <h3>Planned changes</h3>
                {plan.stop.length > 0 && (
                  <div className="notice col">
                    <strong>Temporary downtime · {plan.stop.length}</strong>
                    <span>{plan.stop.join(', ')}</span>
                    <small>
                      Stop external writers first. Docker can force a stop after 60 seconds. Shared storage
                      may affect other applications.
                    </small>
                  </div>
                )}
                {plan.warnings.map((x) => (
                  <div key={x} className="notice">
                    {x}
                  </div>
                ))}
                <ul className="rp-lines">
                  {plan.changes.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </>
            ) : editable ? (
              <>
                {action === 'capture' && (
                  <label>
                    Backup name
                    <input
                      value={label}
                      maxLength={72}
                      onChange={(e) => name(e.target.value)}
                      disabled={busy}
                    />
                  </label>
                )}
                <div className="rp-buttons">
                  <button onClick={() => select(rows.map((r) => r.key))}>
                    <CheckCheck />
                    {point ? 'Select everything' : 'Full backup'}
                  </button>
                  <button
                    onClick={() => select(rows.filter((r) => r.kind !== 'installation').map((r) => r.key))}
                  >
                    Docker only
                  </button>
                  <button onClick={() => select([])}>Clear selection</button>
                </div>
                <label className="rp-check">
                  <input type="checkbox" checked={related} onChange={(e) => link(e.target.checked)} />
                  Include related storage and networks when selecting resources
                </label>
                <input
                  type="search"
                  placeholder="Search resources…"
                  aria-label="Search resources"
                  value={query}
                  onChange={(e) => filter(e.target.value)}
                />
                {groups.map(([kind, title, Icon]) => {
                  const all = rows.filter((r) => r.kind === kind)
                  const matches = all.filter((r) =>
                    (r.name + ' ' + r.detail).toLowerCase().includes(query.trim().toLowerCase()),
                  )
                  if (!matches.length) return null
                  const count = all.filter((r) => keys.includes(r.key)).length
                  const checked = matches.every((r) => keys.includes(r.key))
                  return (
                    <div className="rp-group" key={kind}>
                      <div className="rp-bar">
                        <h3>
                          <Icon />
                          {title}
                          <small>
                            {count} / {all.length}
                          </small>
                        </h3>
                        <button
                          disabled={busy}
                          className="action-link"
                          onClick={() => pick(matches, !checked)}
                        >
                          {(checked ? 'Deselect ' : 'Select ') + (query ? 'matches' : 'all')}
                        </button>
                      </div>
                      {matches.map((r) => (
                        <label key={r.key} className={'rp-option ' + (keys.includes(r.key) ? 'chosen' : '')}>
                          <input
                            type="checkbox"
                            checked={keys.includes(r.key)}
                            onChange={(e) => pick([r], e.target.checked)}
                            disabled={busy}
                          />
                          <span>
                            <strong>{r.name}</strong>
                            <small>{r.detail}</small>
                            {r.warnings.map((x) => (
                              <small key={x}>{x}</small>
                            ))}
                          </span>
                        </label>
                      ))}
                    </div>
                  )
                })}
                {!point && inventory.excluded.length > 0 && (
                  <details>
                    <summary>Protected or unsupported · {inventory.excluded.length}</summary>
                    <ul className="rp-lines">
                      {inventory.excluded.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            ) : (
              <>
                <p>
                  {action === 'verify'
                    ? 'Check the signed manifest and every saved file without changing Docker.'
                    : 'This permanently deletes the selected point. Live resources stay in place.'}
                </p>
                <small>{summary(rows)}</small>
              </>
            )}
          </section>
          <aside className="panel pad col">
            <h2>{keys.length} selected</h2>
            <small>{summary(selected) || 'Choose resources to continue.'}</small>
            {action === 'capture' && (
              <>
                <small>
                  Running containers stop during capture and resume afterwards. Allow space for full image
                  copies.
                </small>
                <small>
                  These local files can contain credentials. Keep a separate protected copy and your
                  installation key off this disk.
                </small>
              </>
            )}
            {action === 'restore' && (
              <small>
                Existing Docker resources are backed up before replacement. Unselected files stay in place.
                Restored containers receive new IDs.
              </small>
            )}
            {editable && selected.some((r) => r.kind === 'installation') && (
              <div className="notice">
                Zentauri includes configuration and history. Activate it offline with the original key. Keep
                TLS certificates and external credentials separately.
              </div>
            )}
            {plan && guard && (
              <label>
                Type {guard} to confirm
                <input autoComplete="off" value={confirm} onChange={(e) => sign(e.target.value)} />
              </label>
            )}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            <button
              disabled={busy || !keys.length || !label.trim() || !!(plan && guard && confirm !== guard)}
              onClick={() => void submit()}
              className={plan && guard ? 'danger' : 'primary'}
            >
              {waiting ? 'Checking…' : plan ? commands[action] : reviewText[action]}
            </button>
            <button disabled={busy} onClick={() => (plan ? setPlan(undefined) : change())}>
              {plan ? 'Back' : 'Cancel'}
            </button>
          </aside>
        </div>
      )}
    </div>
  )
}
