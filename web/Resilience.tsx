import { useState, useEffect } from 'react'
import { RefreshCw, ShieldCheck, DatabaseBackup, HardDrive, HeartPulse } from 'lucide-react'
import type { Call } from './Resources'
import { bytes, type Snapshot, type Args } from './model'

type Location = { path: string; kind: string; filesystem: string; identity: string; available?: number }
type Point = { id: string; time: number; size: number; label: string; keys: string[]; warnings: string[] }
type App = {
  key: string
  name: string
  keys: string[]
  ids: string[]
  working: boolean
  warnings: string[]
  point?: Point
  good?: { time: number; revision: string; fingerprint: string; images: Record<string, string> }
  missing: string[]
  stale: boolean
  paths: { id: string; path: string }[]
  movable: boolean
  move?: { destination: string }
}
type Drill = { time: number; passed: boolean; message: string; filesystems: number; id: string; key: string }
type Target = { id: string; name: string; restarts: number; health?: string; restarting: boolean }
type Rule = { id: string; name: string; when: string; limit: number; held: boolean; failures: number }
type Inventory = {
  apps: App[]
  locations: Location[]
  orphans: string[]
  damaged: number
  track: boolean
  targets: Target[]
  rules: Rule[]
  events: { id: string; name: string; time: number; action: string; ok: boolean | null }[]
  schedule: { hours?: number; next?: number; key?: string }
  evidence: Drill[]
}
type Plan = { review: string; stop: string[]; changes: string[]; warnings: string[] }
type Measure = {
  size: number
  free: number
  days?: number
  partial: boolean
  rapid: boolean
  growth?: number
  largest: [number, string][]
  duplicates: { bytes: number; count: number; paths: string[] }[]
}
type Props = { data: Snapshot; call: Call; hash: string }
type Task = {
  busy: boolean
  run: <T>(op: string, args: Args, done?: (result: T) => void, refresh?: boolean) => void
  state: Inventory
}
const when = (time: number) => new Date(time * 1000).toLocaleString()
const tabs = ['Applications', 'Drills', 'Storage', 'Repairs']
function route(tab: string, app?: string) {
  return '#/recovery?tab=' + tab.toLowerCase() + (app ? '&app=' + encodeURIComponent(app) : '')
}
function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : 'Request failed.'
}
function Notes({ items }: { items: string[] }) {
  return items.length ? (
    <div className="notice">
      {items.map((item, i) => (
        <div key={i}>{item}</div>
      ))}
    </div>
  ) : null
}
function Confirm({
  name,
  value,
  onChange,
}: {
  name: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label>
      Type {name} to confirm
      <input value={value} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

export function Resilience({ call, hash }: Props) {
  const query = new URLSearchParams(hash.split('?')[1]),
    appId = query.get('app'),
    tab = tabs.find((t) => t.toLowerCase() === query.get('tab')) || tabs[0]
  const [state, set] = useState<Inventory>(),
    [version, refresh] = useState(0),
    [busy, wait] = useState(false),
    [error, warn] = useState(''),
    [notice, say] = useState('')
  useEffect(() => {
    let active = true
    call<Inventory>('resilience.status')
      .then((r) => {
        if (active) set(r)
      })
      .catch((e) => {
        if (active) warn(errorMessage(e))
      })
    return () => {
      active = false
    }
  }, [call, version])
  function run<T>(op: string, args: Args, done?: (result: T) => void, reload = true) {
    if (busy) return
    wait(true)
    warn('')
    say('')
    call<T>(op, args)
      .then((result) => {
        done?.(result)
        if (reload) refresh((v) => v + 1)
        if (op === 'recovery.apply')
          say('Job submitted. Follow its progress in Backups and refresh here when it finishes.')
        if (op === 'resilience.drill') say((result as Drill).message)
        if (op === 'resilience.move')
          say('Copy verified and stack deployed. Check application health before retiring the old directory.')
        if (op === 'resilience.retire')
          say('Original folder retained at ' + (result as { path: string }).path)
      })
      .catch((e) => warn(errorMessage(e)))
      .finally(() => wait(false))
  }
  const selected = state?.apps.find((a) => a.key === appId || a.name === appId)
  const controls = state && { state, busy, run }
  return (
    <div className="col">
      <div className="row tools">
        <nav className="tabs" aria-label="Recovery sections">
          {tabs.map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              className={tab === t ? 'active' : ''}
              onClick={() => (location.hash = route(t, appId || undefined))}
            >
              {t}
            </button>
          ))}
        </nav>
        <a href="#/backups">Backups</a>
        <button
          disabled={busy}
          onClick={() => {
            warn('')
            say('')
            refresh((v) => v + 1)
          }}
        >
          <RefreshCw />
          Refresh
        </button>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {(busy || (!state && !error)) && <p role="status">Checking local resources…</p>}
      {notice && (
        <p role="status" className="notice">
          {notice}
        </p>
      )}
      {controls && state && (
        <>
          {tab === 'Applications' && (
            <>
              <section className="panel pad col">
                <div className="row tools">
                  <h2>
                    <DatabaseBackup /> Application coverage
                  </h2>
                  <button disabled={busy} onClick={() => run('resilience.schedule', { track: !state.track })}>
                    {state.track ? 'Pause' : 'Enable'} background health history
                  </button>
                </div>
                <p className="muted">
                  Checks Docker health or one minute of stable running time. Background history checks every
                  five minutes. Shared and external files may need separate backups.
                </p>
                {state.damaged > 0 && (
                  <div className="error">{state.damaged} unreadable recovery points. Check Backups.</div>
                )}
                {state.apps.length === 0 && (
                  <p>
                    No supported applications. Use Backups for deleted, protected or unavailable resources.
                  </p>
                )}
                {state.apps.map((app) => (
                  <div key={app.key} className="w4-key">
                    <b>
                      <a href={route('Applications', app.key)}>{app.name}</a>
                    </b>
                    <div className="row tools">
                      <span>
                        {app.ids.length} {app.ids.length === 1 ? 'container' : 'containers'} ·{' '}
                        {!app.point
                          ? 'No backup'
                          : (app.missing.length || app.warnings.length || app.point.warnings.length
                              ? 'Partial'
                              : 'Covered') +
                            (app.stale ? ' · Over 7 days old' : '') +
                            ' · ' +
                            when(app.point.time)}
                      </span>
                      <a href={route('Applications', app.key)}>Review</a>
                    </div>
                  </div>
                ))}
              </section>
              {selected ? (
                <Coverage key={selected.key} app={selected} {...controls} />
              ) : (
                appId && (
                  <div className="notice">
                    This application is no longer available. Review its saved points in{' '}
                    <a href="#/backups">Backups</a>.
                  </div>
                )
              )}
            </>
          )}
          {tab === 'Drills' && <Drills {...controls} key={appId} selected={selected} />}
          {tab === 'Storage' && <Storage {...controls} key={appId} selected={selected} />}
          {tab === 'Repairs' && <Repairs {...controls} />}
        </>
      )}
    </div>
  )
}

function Coverage({ app, state, busy, run }: Task & { app: App }) {
  const [plan, review] = useState<{ args: Args; result: Plan }>(),
    [confirmation, confirm] = useState('')
  const point = app.point,
    good = app.good
  const proof = state.evidence.find((row) => row.key === app.key && row.id === point?.id && row.passed)
  function preview(action: string) {
    const args = {
      action,
      label: ('Application · ' + app.name).slice(0, 72),
      id: action === 'restore' ? point?.id : undefined,
      keys: action === 'restore' ? point?.keys : app.keys,
    }
    confirm('')
    review(undefined)
    run<Plan>('recovery.plan', args, (result) => review({ args, result }), false)
  }
  return (
    <section className="panel pad col">
      <div className="row tools">
        <h2>{app.name}</h2>
        <a href={route('Storage', app.key)}>Storage</a>
        <a
          href={
            app.key.startsWith('stack:')
              ? '#/stacks/view/' + encodeURIComponent(app.name)
              : '#/containers/view/' + app.ids[0]
          }
        >
          Open {app.key.startsWith('stack:') ? 'stack' : 'container'}
        </a>
      </div>
      <div className="w4-grid">
        <div>
          <small>Last working configuration</small>
          <h3>{good ? when(good.time) : 'Not observed'}</h3>
          {good?.revision && <code>{good.revision}</code>}
        </div>
        <div>
          <small>Recovery point</small>
          <h3>{point?.label || 'Missing'}</h3>
          {point && (
            <small>
              {when(point.time)} · {bytes(point.size)} total
            </small>
          )}
        </div>
        <div>
          <small>Last isolated restore of this copy</small>
          <h3>{proof ? when(proof.time) : 'Not verified'}</h3>
        </div>
      </div>
      {good && (
        <details>
          <summary>Working configuration and images</summary>
          <div className="w4-key">
            <b>Configuration fingerprint</b>
            <code>{good.fingerprint}</code>
          </div>
          {Object.entries(good.images).map(([name, value]) => (
            <div className="w4-key" key={name}>
              <b>{name}</b>
              <code>{value}</code>
            </div>
          ))}
        </details>
      )}
      <details>
        <summary>Included resources · {app.keys.length}</summary>
        {app.keys.map((k) => (
          <div className="w4-key" key={k}>
            <b>{k.split(':')[0]}</b>
            <span>
              {k.slice(k.indexOf(':') + 1)}
              {app.missing.includes(k) ? ' · No copy' : ''}
            </span>
          </div>
        ))}
      </details>
      <Notes items={Array.from(new Set([...app.warnings, ...(point?.warnings || [])]))} />
      <p className="muted">
        A container rollback cannot undo database writes, external services or file changes on mounted
        storage. Application restore replaces the selected saved data, including database volumes. Later
        writes will be lost.
      </p>
      <div className="row tools">
        <button className="primary" disabled={busy} onClick={() => preview('capture')}>
          Review application backup
        </button>
        <button disabled={busy || !point || !!app.missing.length} onClick={() => preview('restore')}>
          Review application restore
        </button>
        {point && <a href={route('Drills', app.key)}>Test this backup</a>}
      </div>
      {plan && (
        <div className="col">
          <h3>{plan.args.action === 'restore' ? 'Restore' : 'Backup'} plan</h3>
          {plan.result.changes.map((text) => (
            <div key={text}>{text}</div>
          ))}
          {!!plan.result.stop.length && <p>Temporary downtime for {plan.result.stop.join(', ')}.</p>}
          <Notes items={plan.result.warnings} />
          <Confirm name={app.name} value={confirmation} onChange={confirm} />
          <div className="row tools">
            <button disabled={busy} onClick={() => review(undefined)}>
              Cancel
            </button>
            <button
              className={plan.args.action === 'restore' ? 'danger' : 'primary'}
              disabled={busy || confirmation !== app.name}
              onClick={() =>
                run('recovery.apply', { ...plan.args, review: plan.result.review, confirm: true }, () =>
                  review(undefined),
                )
              }
            >
              {plan.args.action === 'restore' ? 'Restore application' : 'Create recovery point'}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function Choose({
  apps,
  selected,
  change,
}: {
  apps: App[]
  selected?: App
  change: (app: App | undefined) => void
}) {
  return (
    <label>
      Application
      <select
        value={selected?.key || ''}
        onChange={(e) => change(apps.find((a) => a.key === e.target.value))}
      >
        <option value="">Choose an application</option>
        {apps.map((a) => (
          <option key={a.key} value={a.key}>
            {a.name} · {a.key.split(':')[0]}
          </option>
        ))}
      </select>
    </label>
  )
}
function Drills({ state, busy, run, selected }: Task & { selected?: App }) {
  const [key, pick] = useState(selected?.key || state.schedule.key || ''),
    [hours, interval] = useState(168)
  const app = state.apps.find((a) => a.key === key)
  return (
    <>
      <section className="panel pad col">
        <h2>
          <ShieldCheck /> Isolated restore drills
        </h2>
        <p className="muted">
          Verify checksums, saved image archives and network records. Restore each saved data archive into a
          separate offline helper with 256 MiB temporary space. Application code and external dependencies are
          never run.
        </p>
        <div className="w4-grid">
          <Choose apps={state.apps} selected={app} change={(a) => pick(a?.key || '')} />
          <label>
            Repeat
            <select value={hours} onChange={(e) => interval(Number(e.target.value))}>
              <option value={24}>Daily</option>
              <option value={168}>Weekly</option>
            </select>
          </label>
        </div>
        {app && (
          <p>
            {app.point ? app.point.label + ' · ' + when(app.point.time) : 'Create a recovery point first.'}
          </p>
        )}
        {app && <Notes items={app.warnings} />}
        {state.schedule.next && (
          <div className="notice">
            Next drill for {state.schedule.key} on {when(state.schedule.next)} · Every {state.schedule.hours}{' '}
            hours
          </div>
        )}
        <div className="row tools">
          <button
            className="primary"
            disabled={busy || !app?.point}
            onClick={() => run('resilience.drill', { key, id: app?.point?.id })}
          >
            Run drill
          </button>
          <button disabled={busy || !app?.point} onClick={() => run('resilience.schedule', { hours, key })}>
            {state.schedule.next ? 'Replace schedule' : 'Schedule latest complete point'}
          </button>
          {state.schedule.next && (
            <button disabled={busy} onClick={() => run('resilience.schedule', { hours: 0 })}>
              Disable schedule
            </button>
          )}
        </div>
      </section>
      <section className="panel pad col">
        <h2>Drill history</h2>
        {!state.evidence.length && <p>No evidence yet.</p>}
        {state.evidence.map((d, i) => (
          <div className="w4-key" key={i}>
            <b>
              {d.key} · {d.passed ? 'Passed' : 'Failed'}
            </b>
            <div>
              {when(d.time)} · {d.id.slice(0, 12)} · {d.filesystems} data restores<p>{d.message}</p>
            </div>
          </div>
        ))}
      </section>
    </>
  )
}
function Storage({ state, busy, run, selected }: Task & { selected?: App }) {
  const [path, input] = useState(''),
    [kind, choose] = useState('local'),
    [probe, set] = useState<Location>(),
    [confirm, sign] = useState(''),
    [remove, unregister] = useState<Location>()
  const active = state.locations.find((row) => row.path === path)
  function clear() {
    set(undefined)
    sign('')
    unregister(undefined)
  }
  function reset() {
    clear()
    input('')
  }
  return (
    <>
      <section className="panel pad col">
        <h2>
          <HardDrive /> Protected locations
        </h2>
        <p className="muted">
          Mount the drive or share on the Docker host. Register its existing folder while connected. Zentauri
          checks matching bind paths before starting or changing a workload. Docker’s own automatic restarts
          bypass these checks.
        </p>
        {state.locations.map((row) => (
          <div key={row.path} className="w4-key">
            <b>{row.path}</b>
            <div className="row tools">
              <span>
                {row.kind.toUpperCase()} · {row.filesystem} · {row.identity.slice(0, 12)}
              </span>
              <button
                disabled={busy}
                onClick={() => {
                  clear()
                  input(row.path)
                  choose(row.kind)
                  run<Location>('resilience.guard', { verb: 'probe', path: row.path }, set, false)
                }}
              >
                Verify
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  clear()
                  input(row.path)
                  unregister(row)
                }}
              >
                Remove protection
              </button>
            </div>
          </div>
        ))}
        <div className="w4-grid">
          <label>
            Host folder
            <input
              disabled={busy}
              placeholder="/mnt/nas/apps"
              value={path}
              onChange={(e) => {
                input(e.target.value)
                clear()
              }}
            />
          </label>
          <label>
            Location type
            <select disabled={busy || !!active} value={kind} onChange={(e) => choose(e.target.value)}>
              <option value="local">Local drive</option>
              <option value="smb">Mounted SMB share</option>
              <option value="nfs">Mounted NFS share</option>
            </select>
          </label>
        </div>
        {!remove && (
          <div className="row tools">
            <button
              disabled={busy || !path}
              onClick={() => {
                clear()
                run<Location>('resilience.guard', { verb: 'probe', path }, set, false)
              }}
            >
              Check folder
            </button>
            {probe && (
              <span>
                {probe.filesystem} · {bytes(probe.available || 0)} free · {probe.identity.slice(0, 12)}
              </span>
            )}
          </div>
        )}
        {active && probe && (
          <p className={probe.identity === active.identity ? 'notice' : 'error'}>
            {probe.identity === active.identity
              ? 'Storage identity matches.'
              : 'Identity mismatch. Reconnect the registered storage.'}
          </p>
        )}
        {(remove || (probe && !active)) && (
          <>
            <Confirm name={path} value={confirm} onChange={sign} />
            <div className="row tools">
              <button disabled={busy} onClick={reset}>
                Cancel
              </button>
              <button
                className={remove ? 'danger' : 'primary'}
                disabled={busy || !path || confirm !== path}
                onClick={() =>
                  run(
                    'resilience.guard',
                    {
                      verb: remove ? 'remove' : 'save',
                      kind,
                      path,
                      identity: (remove || probe)?.identity,
                      confirm,
                    },
                    reset,
                  )
                }
              >
                {remove ? 'Remove guard' : 'Protect location'}
              </button>
            </div>
          </>
        )}
      </section>
      <section className="panel pad col">
        <h2>Application storage</h2>
        <Choose
          apps={state.apps}
          selected={selected}
          change={(app) => (location.hash = route('Storage', app?.key))}
        />
        {selected && <MeasureApp key={selected.key} app={selected} {...{ state, busy, run }} />}
      </section>
      <section className="panel pad col">
        <h2>Possibly unused folders</h2>
        <p className="muted">
          No visible container references these directories. Check stopped projects and other host services
          before removing data.
        </p>
        {state.orphans.length ? (
          state.orphans.map((path) => (
            <code className="wrap" key={path}>
              {path}
            </code>
          ))
        ) : (
          <small>No candidates found.</small>
        )}
      </section>
    </>
  )
}

function MeasureApp({ app, busy, run, state }: Task & { app: App }) {
  const [report, show] = useState<Measure>(),
    [path, pick] = useState(app.paths[0]?.path || ''),
    [dupes, check] = useState(false)
  const [destination, set] = useState(''),
    [plan, preview] = useState<{ review: string; revision: string; source: string }>(),
    [confirmation, confirm] = useState(''),
    [health, verified] = useState<boolean>()
  const folder = app.paths.find((p) => p.path === path)
  const req = { name: app.name, ids: app.ids, destination }
  return (
    <>
      {folder ? (
        <>
          <label>
            Bind mount
            <select
              disabled={busy}
              value={path}
              onChange={(e) => {
                show(undefined)
                pick(e.target.value)
              }}
            >
              {app.paths.map((p) => (
                <option key={p.path}>{p.path}</option>
              ))}
            </select>
          </label>
          <div className="row tools">
            <label className="check">
              <input type="checkbox" checked={dupes} onChange={(e) => check(e.target.checked)} />
              Compare duplicate files
            </label>
            <button
              disabled={busy}
              onClick={() =>
                run<Measure>('resilience.measure', { ...folder, duplicates: dupes }, show, false)
              }
            >
              Measure folder
            </button>
          </div>
          {report && (
            <>
              <div className="w4-grid">
                <div>
                  <small>Allocated</small>
                  <h3>{bytes(report.size)}</h3>
                </div>
                <div>
                  <small>Free on drive</small>
                  <h3>{bytes(report.free)}</h3>
                </div>
                <div>
                  <small>Projected time to full</small>
                  <h3>{report.days === undefined ? 'Insufficient growth data' : report.days + ' days'}</h3>
                </div>
              </div>
              <small>
                Estimates need two complete measurements at least a day apart. Other applications can consume
                the same free space.
              </small>
              {report.partial && (
                <p className="notice">
                  Partial scan. Some files were inaccessible or exceeded the scan limits.
                </p>
              )}
              {report.rapid && (
                <p className="notice">
                  Unexpected growth of {bytes(report.growth || 0)} since the previous sample.
                </p>
              )}
              <details>
                <summary>Largest files · {report.largest.length}</summary>
                {report.largest.map(([size, name]) => (
                  <div className="w4-key" key={name}>
                    <b>{bytes(size)}</b>
                    <span>{name}</span>
                  </div>
                ))}
              </details>
              <details>
                <summary>Duplicate groups · {report.duplicates.length}</summary>
                {report.duplicates.map((group, i) => (
                  <div className="w4-key" key={i}>
                    <b>
                      {group.count} × {bytes(group.bytes)}
                    </b>
                    <span>{group.paths.join('\n')}</span>
                  </div>
                ))}
              </details>
            </>
          )}
        </>
      ) : (
        <small>No supported bind mounts. Check volumes in Backups.</small>
      )}
      {app.movable && (
        <details>
          <summary>Move application to another drive</summary>
          <div className="col">
            <p>
              Stop this stack first and take a backup. Choose an existing empty directory below a protected
              location. The verified copy is deployed as a new editor revision. Keep a separate backup for
              external mounts.
            </p>
            <label>
              Destination folder
              <input
                disabled={busy}
                value={destination}
                placeholder={(state.locations[0]?.path || '/mnt/drive') + '/' + app.name}
                onChange={(e) => {
                  set(e.target.value)
                  preview(undefined)
                  confirm('')
                }}
              />
            </label>
            <div>
              <button
                disabled={busy || !destination}
                onClick={() =>
                  run<{ review: string; revision: string; source: string }>(
                    'resilience.preview',
                    req,
                    preview,
                    false,
                  )
                }
              >
                Review move
              </button>
            </div>
            {plan && (
              <>
                <p className="notice wrap">
                  {plan.source} → {destination} · From revision {plan.revision}
                </p>
                <Confirm name={app.name} value={confirmation} onChange={confirm} />
                <button
                  className="primary"
                  disabled={busy || confirmation !== app.name}
                  onClick={() =>
                    run(
                      'resilience.move',
                      { ...req, review: plan.review, revision: plan.revision, confirm: confirmation },
                      () => {
                        preview(undefined)
                        confirm('')
                      },
                    )
                  }
                >
                  Copy, verify and deploy
                </button>
              </>
            )}
          </div>
        </details>
      )}
      {app.move && (
        <>
          <div className="row tools">
            <span>Retained original · New path {app.move.destination}</span>
            <button
              disabled={busy}
              onClick={() =>
                run<{ healthy: boolean }>(
                  'resilience.health',
                  { name: app.name, destination: app.move?.destination },
                  (r) => verified(r.healthy),
                  false,
                )
              }
            >
              Check new deployment
            </button>
          </div>
          {health === false && (
            <p className="notice">
              Wait for healthy containers or a minute of stable running time. Check mounts before retiring the
              original.
            </p>
          )}
          {health && (
            <>
              <p className="notice">
                New mounts and health verified. Retirement moves the old folder to /srv/zentauri/retired-apps
                and keeps all files. Older revisions need the original path.
              </p>
              <Confirm name={app.name} value={confirmation} onChange={confirm} />
              <button
                disabled={busy || confirmation !== app.name}
                onClick={() =>
                  run(
                    'resilience.retire',
                    { name: app.name, destination: app.move?.destination, confirm: confirmation },
                    () => verified(undefined),
                  )
                }
              >
                Retire original folder
              </button>
            </>
          )}
        </>
      )}
    </>
  )
}

function Repairs({ state, busy, run }: Task) {
  const [id, pick] = useState(''),
    [condition, choose] = useState('loop'),
    [limit, set] = useState(3),
    [confirm, sign] = useState('')
  const target = state.targets.find((t) => t.id === id)
  const rule = state.rules.find((t) => t.id === id)
  const name = target?.name || rule?.name
  function select(value: string) {
    pick(value)
    sign('')
    choose('loop')
  }
  const locked = busy || !name || confirm !== name
  return (
    <>
      <section className="panel pad col">
        <h2>
          <HeartPulse /> Restart protection
        </h2>
        <p className="muted">
          Rules are opt-in and tied to one container ID. Each rule pauses after one attempt, even if the
          action fails. Review the event and correct the cause before resuming.
        </p>
        {state.targets
          .filter((row) => row.restarting)
          .map((row) => (
            <div className="notice" key={row.id}>
              {row.name} is restarting · {row.restarts} Docker retries
            </div>
          ))}
        {state.rules.map((r) => (
          <div key={r.id} className="w4-key">
            <b>
              {r.name} · {r.id.slice(0, 12)}
            </b>
            <div className="row tools">
              {r.when === 'loop' ? 'Stop on restart loop' : 'Restart if unhealthy'} · {r.failures}/{r.limit} ·{' '}
              {r.held ? 'Paused' : 'Armed'}
              <button disabled={busy} onClick={() => select(r.id)}>
                Review rule
              </button>
            </div>
          </div>
        ))}
        <label>
          Container
          <select disabled={busy} value={id} onChange={(e) => select(e.target.value)}>
            <option value="">Choose a running container</option>
            {state.targets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · {t.restarts} restarts
              </option>
            ))}
            {state.rules
              .filter((r) => !state.targets.some((t) => t.id === r.id))
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} · {r.id.slice(0, 12)} · Stopped or missing
                </option>
              ))}
          </select>
        </label>
        {name && (
          <>
            {!rule && (
              <div className="w4-grid">
                <label>
                  Approved repair
                  <select value={condition} onChange={(e) => choose(e.target.value)}>
                    <option value="loop">Stop after repeated Docker retries in five minutes</option>
                    <option value="unhealthy" disabled={!target?.health}>
                      Restart once after unhealthy checks
                    </option>
                  </select>
                </label>
                <label>
                  {condition === 'loop' ? 'Retry limit' : 'Consecutive unhealthy samples'}
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={limit}
                    onChange={(e) => set(Number(e.target.value))}
                  />
                </label>
              </div>
            )}
            <Confirm name={name} value={confirm} onChange={sign} />
            <div className="row tools">
              {!rule && (
                <button
                  className="primary"
                  disabled={locked || limit < 1 || limit > 10}
                  onClick={() =>
                    run('resilience.policy', { id, when: condition, limit, confirm }, () => select(''))
                  }
                >
                  Approve repair
                </button>
              )}
              {rule?.held && (
                <button
                  className="primary"
                  disabled={locked}
                  onClick={() => run('resilience.resume', { id, confirm }, () => select(''))}
                >
                  Resume container and rule
                </button>
              )}
              {rule && (
                <button
                  disabled={locked}
                  onClick={() => run('resilience.policy', { id, when: 'off', confirm }, () => select(''))}
                >
                  Remove rule
                </button>
              )}
            </div>
          </>
        )}
      </section>
      <section className="panel pad col">
        <h2>Repair history</h2>
        {!state.events.length && <p>No repair actions yet.</p>}
        {state.events.map((event, i) => (
          <div key={i} className="w4-key">
            <b>{event.name}</b>
            <span>
              {when(event.time)} · {event.action} ·{' '}
              {event.ok === null ? 'Requested' : event.ok ? 'Succeeded' : 'Failed'}
            </span>
          </div>
        ))}
      </section>
    </>
  )
}
