import { useEffect, useState, useRef } from 'react'
import {
  Activity,
  ArrowLeftRight,
  Clock,
  Cpu,
  GitBranch,
  HardDrive,
  HeartPulse,
  Layers,
  ListChecks,
  Network,
  RadioTower,
  RefreshCw,
  ShieldCheck,
  Thermometer,
  Usb,
} from 'lucide-react'
import { bytes, formatDate, now, stackNames, type Snapshot } from './model'
import type { Call } from './Resources'
import { usePreference } from './ListViews'
import { diagnose, deltas, logLines, percentile, type Point, type Signal } from './infra6-metrics'
import './infra6.css'

type Props = { data: Snapshot; call: Call; hash?: string }
type Hardware = {
  at?: number
  gaming?: boolean
  commands?: Command[]
  usb?: Device[]
  disks?: { name: string; kind: string; size: number; mount: string; fs: string }[]
  readings?: { label: string; value: string }[]
  ups?: { name: string; status: string; charge: number | null; threshold: number | null }
}
type Device = { path: string; identity: string; label: string }
type Command = { name: string; verb: string }
type Inspection = { proof: string; name: string }
type Profile = {
  mode: string
  owner?: unknown
  game: boolean
  start: number
  end: number
  ids: string[]
  failed?: boolean
  overridden?: boolean
}
type Status = {
  policy?: { hours: number; skip: string[] }
  seen?: Record<string, number>
  profile?: Profile
  result?: Command & { ok: boolean; at: number }
  trial?: Catalog
}
type Catalog = {
  stack: string
  proof: string
  members: {
    id: string
    name: string
    service: string
    image: string
    current: string
    dependencies: string[]
    ref: string
    database: boolean
    version: string
    revision: string
    releases?: string
    notes: string
    mounts: number
    health: boolean
  }[]
  message?: string
  time?: number
  passed?: boolean
  copied?: number
}
type Proxies = {
  state: string
  revision: string
  networkRevision: string
  targets: { id: string; name: string; port: number }[]
  routes: { label: string; target: string }[]
}
type Telemetry = {
  status: string
  oom: boolean
  running: boolean
  limit: number
  processes: { pid: number; cpu: number; rss: number; name: string }[]
  memory?: Record<string, number | null>
  io?: { device: string; op: string; bytes: number }[]
  history: {
    start: number
    end: number
    bucket: number
    events: { time: number; op: string }[]
    points: Point[]
  }
}
type Traffic = { targets: { name: string; ip: string }[]; sockets: [string, number, string, number][] }
type Changes = { proof: string; changes: { name: string; action: string; after: number }[] }
const err = (e: unknown) => (e instanceof Error ? e.message : 'Refresh and try again.')
const fmt = (n: number | null | undefined) => (n == null ? '—' : bytes(n))
const date = (t: number) =>
  new Date((t - new Date(t * 1000).getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 16)
const docs = <a href="#/docs/infra6">Setup guide</a>
function useTask() {
  const [busy, wait] = useState(''),
    [error, warn] = useState(''),
    [message, say] = useState('')
  const run = async (label: string, action: () => Promise<string | void>) => {
    if (busy) return
    wait(label)
    warn('')
    say('')
    try {
      say((await action()) || '')
    } catch (e) {
      warn(err(e))
    } finally {
      wait('')
    }
  }
  const feedback = (
    <>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {(busy || message) && (
        <div role="status" className="notice">
          {busy || message}
        </div>
      )}
    </>
  )
  return { run, busy: !!busy, feedback }
}
function Chart({
  history,
  label,
  values,
  percent = false,
  rate = false,
}: {
  history: Telemetry['history']
  label: string
  values: (number | null)[]
  percent?: boolean
  rate?: boolean
}) {
  const max = percentile(values, 1)
  const p95 = percentile(values, 0.95)
  const format = (v: number | null) =>
    v == null ? '—' : percent ? v.toFixed(1) + '%' : bytes(v) + (rate ? '/s' : '')
  const [selected, select] = useState<number>()
  const { start, end, points, bucket } = history
  const gap = (i: number) =>
    values[i - 1] == null || values[i] == null || points[i].time - points[i - 1].time > bucket * 2
  const x = (i: number) => ((points[i].time - start) * 300) / Math.max(1, end - start)
  const detail = selected !== undefined && points[selected] !== undefined
  const seek = (left: number) => {
    let best = 0
    for (let i = 1; i < points.length; i++) if (Math.abs(x(i) - left) < Math.abs(x(best) - left)) best = i
    select(best)
  }
  const y = (v: number) => 75 - (72 * v) / (max || 1)
  const line = values.map((v, i) => (v == null ? '' : (gap(i) ? 'M' : 'L') + x(i) + ' ' + y(v))).join(' ')
  return (
    <section className="panel pad infra6-figure">
      <small>
        {label} · {detail ? 'selected' : 'peak'}
      </small>
      <output>{format(detail ? values[selected] : max)}</output>
      {max != null && (
        <svg
          role="slider"
          aria-label={label + ' history'}
          tabIndex={0}
          aria-valuemin={0}
          aria-valuemax={points.length - 1}
          aria-valuenow={detail ? selected : points.length - 1}
          aria-valuetext={
            detail
              ? formatDate(points[selected].time) + ' ' + format(values[selected])
              : 'Peak ' + format(max)
          }
          onKeyDown={(e) => {
            if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
              e.preventDefault()
              select(
                Math.max(
                  0,
                  Math.min(
                    points.length - 1,
                    (selected ?? points.length - 1) + (e.key === 'ArrowRight' ? 1 : -1),
                  ),
                ),
              )
            }
            if (e.key === 'Escape') select(undefined)
          }}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            seek(((e.clientX - box.left) * 300) / box.width)
          }}
          onPointerLeave={() => select(undefined)}
          onBlur={() => select(undefined)}
          className="infra6-chart"
          viewBox="0 0 300 80"
          preserveAspectRatio="none"
        >
          {[4, 40, 75].map((y) => (
            <path key={y} d={'M0 ' + y + 'h300'} stroke="var(--line)" strokeDasharray="3 4" />
          ))}
          <path
            d={line}
            fill="none"
            stroke={rate ? 'var(--green)' : 'var(--primary)'}
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
          {values.map((v, i) =>
            v !== null && gap(i) && gap(i + 1) ? (
              <circle key={i} cx={x(i)} cy={y(v)} r={2.5} fill="var(--primary)" />
            ) : null,
          )}
          {detail && (
            <path
              d={'M' + x(selected) + ' 0v80'}
              stroke="currentColor"
              opacity={0.75}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      )}
      <small>
        {detail
          ? formatDate(points[selected].time)
          : p95 != null
            ? '95th percentile · ' + format(p95)
            : 'Awaiting samples'}
      </small>
    </section>
  )
}

export function MonitoringPro({ data, call, hash }: Props) {
  const [id, select] = useState(
    new URLSearchParams(hash?.split('?')[1]).get('id') ||
      data.containers.find((c) => c.state === 'running' && !c.protected)?.id ||
      data.containers[0]?.id ||
      '',
  )
  const [from, start] = useState(date(now() - 86400)),
    [until, end] = useState(date(now())),
    [range, setRange] = useState(24)
  const [stats, set] = useState<Telemetry>(),
    [traffic, observe] = useState<Traffic>(),
    [logs, show] = useState<Signal[]>(),
    [hardware, host] = useState<Hardware>()
  const [widgets, configure] = usePreference<Record<string, boolean>>('monitoring-pro:widgets', {})
  const [live, auto] = useState(false),
    [filter, search] = useState('')
  const { busy, feedback, run } = useTask()
  const seq = useRef(0)
  const c = data.containers.find((row) => row.id === id)
  const load = () =>
    run('Reading local telemetry…', async () => {
      if (!id) return
      const token = ++seq.current
      const to = range ? now() : Math.floor(Date.parse(until) / 1000)
      const since = range ? to - range * 3600 : Math.floor(Date.parse(from) / 1000)
      if (!Number.isFinite(since) || !Number.isFinite(to) || to <= since)
        throw new Error('Choose a valid date range.')
      const [next, sensors] = await Promise.all([
        call<Telemetry>('infra6.telemetry', { id, start: since, end: to }),
        call<Hardware>('control.sensors').catch(() => undefined),
      ])
      if (token === seq.current) {
        set(next)
        host(sensors)
      }
    })
  useEffect(() => {
    void load()
    return () => {
      seq.current++
    }
  }, [id, range])
  useEffect(() => {
    if (!live || !range) return
    const t = window.setInterval(() => {
      if (!document.hidden && !busy) void load()
    }, 30000)
    return () => window.clearInterval(t)
  }, [live, id, range, busy])
  const points = stats?.history.points || []
  const diagnosis = diagnose(points, stats?.limit || 0)
  const events: Signal[] = [
    ...diagnosis.alerts,
    ...(logs || []),
    ...(stats?.history.events || []).map((r) => ({ ...r, source: 'Docker' })),
  ]
  for (const row of data.events)
    if (
      row.resourceId === id ||
      row.target === id ||
      row.target === c?.name ||
      (c?.stack && row.target === c.stack)
    )
      events.push({
        time: row.time,
        op: row.op + (row.success ? '' : ' failed'),
        source: row.resourceId ? 'Docker' : 'Activity',
      })
  const project = data.deployments.find((d) => d.name === c?.stack)
  if (project)
    events.push({ time: project.updated, op: project.name + ' · ' + project.status, source: 'Deploy' })
  const flow = events
    .filter((r) => stats && r.time >= stats.history.start && r.time <= stats.history.end)
    .sort((a, b) => b.time - a.time)
  const matches = flow.filter(
    (r, i) =>
      (!i || flow[i - 1].time !== r.time || flow[i - 1].op !== r.op) &&
      (r.op + ' ' + r.source).toLowerCase().includes(filter.toLowerCase()),
  )
  const visible = (key: string) => widgets?.[key] !== false
  const latency =
    hardware?.at && now() - hardware.at < 150
      ? hardware.readings?.filter((r) => r.label.includes('I/O latency'))
      : []
  return (
    <div className="col v5-panel infra6">
      <section className="panel pad col">
        <div className="v5-row">
          <strong>Container history</strong>
          {docs}
        </div>
        <div className="infra6-grid">
          <label>
            Container
            <select
              disabled={busy}
              value={id}
              onChange={(e) => {
                select(e.target.value)
                observe(undefined)
                show(undefined)
                set(undefined)
              }}
            >
              {data.containers.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Time range
            <select
              disabled={busy}
              value={range}
              onChange={(e) => {
                setRange(+e.target.value)
                show(undefined)
                set(undefined)
              }}
            >
              {[
                [1, 'Last hour'],
                [24, 'Last 24 hours'],
                [168, 'Last week'],
                [720, 'Last 30 days'],
                [0, 'Custom range'],
              ].map(([v, s]) => (
                <option key={v} value={v}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          {!range && (
            <>
              <label>
                From
                <input type="datetime-local" value={from} onChange={(e) => start(e.target.value)} />
              </label>
              <label>
                Until
                <input type="datetime-local" value={until} onChange={(e) => end(e.target.value)} />
              </label>
            </>
          )}
          <button disabled={busy || !id} onClick={load}>
            <RefreshCw />
            Refresh
          </button>
        </div>
        <div className="v5-row">
          {stats && (
            <small className="fill">
              {formatDate(stats.history.start)} – {formatDate(stats.history.end)} · {points.length}{' '}
              {points.length === 1 ? 'sample' : 'samples'} · {stats.history.bucket || 60}s each
            </small>
          )}
          {!!range && (
            <label>
              <input type="checkbox" checked={live} onChange={(e) => auto(e.target.checked)} />
              Refresh every 30s
            </label>
          )}
        </div>
        <details>
          <summary>Customize dashboard</summary>
          <div className="infra6-toggle">
            {['CPU', 'Memory', 'Network', 'Insights', 'Processes', 'I/O', 'Connections', 'Timeline'].map(
              (k) => (
                <label key={k}>
                  <input
                    type="checkbox"
                    checked={visible(k)}
                    onChange={(e) => configure({ ...widgets, [k]: e.target.checked })}
                  />
                  {k}
                </label>
              ),
            )}
          </div>
        </details>
      </section>
      {feedback}
      {!c && <p>No container selected.</p>}
      {stats && (
        <>
          <div className="infra6-cards">
            {visible('CPU') && (
              <Chart history={stats.history} label="CPU" percent values={points.map((p) => p.cpu)} />
            )}
            {visible('Memory') && (
              <Chart history={stats.history} label="Memory" values={points.map((p) => p.memory)} />
            )}
            {visible('Network') && (
              <>
                <Chart history={stats.history} label="Received" rate values={deltas(points, 'rx')} />
                <Chart history={stats.history} label="Sent" rate values={deltas(points, 'tx')} />
              </>
            )}
          </div>
          {visible('Insights') && (
            <section className="panel pad col">
              <h2>
                <HeartPulse />
                Incident summary
              </h2>
              <p>
                {!points.length
                  ? 'No retained samples in this interval.'
                  : diagnosis.alerts.length
                    ? diagnosis.alerts.length +
                      ' signals. Latest at ' +
                      formatDate(diagnosis.alerts.at(-1)!.time) +
                      ' · ' +
                      diagnosis.alerts.at(-1)!.op +
                      '.'
                    : 'No restarts, CPU spikes or health and memory alerts detected in the retained samples.'}
                {stats.oom ? ' Docker reports an out-of-memory termination.' : ''}
              </p>
              <p>
                {diagnosis.cores
                  ? 'Suggested test budget with 25% headroom · ' +
                    diagnosis.cores +
                    ' cores based on CPU p95 and ' +
                    fmt(diagnosis.memory) +
                    ' based on peak memory. Validate under load before setting limits.'
                  : 'Six complete readings are required for sizing guidance.'}
              </p>
            </section>
          )}
          <div className="v5-grid">
            {visible('Processes') && (
              <section className="panel pad col">
                <h2>
                  <Cpu />
                  Processes now
                </h2>
                <small>Lifetime CPU average · resident memory</small>
                <div className="infra6-scroll">
                  {stats.processes.map((p) => (
                    <div key={p.pid} className="v5-item v5-row">
                      <strong>
                        {p.name} <small>#{p.pid}</small>
                      </strong>
                      <span>{p.cpu}%</span>
                      <code>{fmt(p.rss)}</code>
                    </div>
                  ))}
                  {!stats.processes.length && <p>No process data reported.</p>}
                </div>
              </section>
            )}
            {visible('Memory') && (
              <section className="panel pad col">
                <h2>
                  <Layers />
                  Current memory
                </h2>
                <div className="infra6-grid">
                  {Object.entries(stats.memory || {})
                    .filter(([, n]) => n != null)
                    .map(([k, n]) => (
                      <div key={k} className="infra6-figure">
                        <small>
                          {
                            (
                              {
                                anon: 'Anonymous',
                                usage: 'Total usage',
                                peak: 'Peak',
                                kernel: 'Kernel',
                                file: 'File cache',
                                swap: 'Swap',
                              } as Record<string, string>
                            )[k]
                          }
                        </small>
                        <strong>{fmt(n)}</strong>
                      </div>
                    ))}
                </div>
                <p>{stats.limit ? 'Configured limit · ' + fmt(stats.limit) : 'No explicit memory limit.'}</p>
              </section>
            )}
            {visible('I/O') && (
              <section className="panel pad col">
                <h2>
                  <HardDrive />
                  Disk I/O
                </h2>
                <p>Container totals by major and minor device number</p>
                {stats.io?.map((r) => (
                  <div className="v5-row v5-item" key={r.device + r.op}>
                    <strong>
                      {r.device} · {r.op}
                    </strong>
                    {fmt(r.bytes)}
                  </div>
                ))}
                {!stats.io?.length && <small>No block I/O counters reported.</small>}
                {latency?.length ? (
                  latency.map((r) => (
                    <div className="v5-row v5-item" key={r.label}>
                      <strong>Host · {r.label}</strong>
                      {r.value}
                    </div>
                  ))
                ) : (
                  <a href="#/homelab">Set up host disk latency readings</a>
                )}
              </section>
            )}
            {visible('Connections') && (
              <section className="panel pad col">
                <h2>
                  <Network />
                  TCP connections
                </h2>
                <p>See established connections and known peers on shared networks.</p>
                <button
                  disabled={busy || c?.protected || !stats.running}
                  onClick={() =>
                    run('Reading network namespace…', async () => {
                      observe(await call<Traffic>('control.network', { id }))
                    })
                  }
                >
                  Observe connections
                </button>
                <div className="infra6-scroll">
                  {traffic?.sockets.map(([ip, p, other, q], i) => (
                    <div key={i} className="v5-row v5-item">
                      <code>
                        {ip}:{p}
                      </code>{' '}
                      ↔{' '}
                      <strong>
                        {traffic.targets.find((t) => t.ip === other)?.name || other}:{q}
                      </strong>
                    </div>
                  ))}
                  {traffic && !traffic.sockets.length && <small>No established connections.</small>}
                </div>
              </section>
            )}
          </div>
          {visible('Timeline') && (
            <section className="panel pad col">
              <div className="v5-row">
                <strong>Timeline · {matches.length}</strong>
                <input
                  type="search"
                  aria-label="Filter timeline"
                  placeholder="Search signals and events"
                  value={filter}
                  onChange={(e) => search(e.target.value)}
                />
                <button
                  disabled={busy}
                  onClick={() =>
                    logs
                      ? show(undefined)
                      : run('Loading up to 300 log lines…', async () => {
                          const res = await call<{ text: string }>('container.logs', {
                            id,
                            tail: 300,
                            since: new Date(stats.history.start * 1000).toISOString(),
                            until: new Date(stats.history.end * 1000).toISOString(),
                          })
                          show(logLines(res.text))
                        })
                  }
                >
                  {logs ? 'Hide logs' : 'Include logs'}
                </button>
              </div>
              <small>
                Retained Docker events, recent activity, last deployment and metric alerts. Logs may contain
                secrets.
              </small>
              <div className="infra6-scroll">
                {matches.map((r, i) => (
                  <div className="infra6-line v5-item" key={i}>
                    <small>{formatDate(r.time)}</small>
                    <b>{r.source}</b>
                    <span className={r.source === 'Log' ? 'infra6-log' : ''}>{r.op}</span>
                  </div>
                ))}
                {!matches.length && <p>No matching events in this interval.</p>}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  )
}

export function UpdatePro({ data, call }: Props) {
  const { run, feedback, busy } = useTask()
  const [policy, set] = useState<Status>(),
    [delay, hours] = useState('0'),
    [skip, exclusions] = useState(''),
    [approval, approve] = useState('')
  const [stack, select] = useState(''),
    [preview, display] = useState<Catalog>(),
    [copy, agree] = useState(false),
    [name, type] = useState('')
  const [proxy, sites] = useState<Proxies>(),
    [label, route] = useState(''),
    [to, target] = useState(''),
    [confirm, sign] = useState('')
  const [tab, go] = useState('Stack test')
  const load = async () => {
    const status = await call<Status>('infra6.status')
    set(status)
    hours(String(status.policy?.hours || 0))
    exclusions(status.policy?.skip.join('\n') || '')
  }
  useEffect(() => {
    void run('Loading release policy…', load)
  }, [call])
  const planned = preview && !preview.passed && copy && name === stack ? preview : undefined
  const trial = planned || policy?.trial
  const fresh = planned || (trial?.passed && trial?.time && now() - trial.time < 1800)
  const current = proxy?.routes?.find((r) => r.label === label)
  const active = current && proxy?.targets.find((t) => t.id === current.target)
  const before = async () => {
    const state = await call<Proxies>('sites.status')
    sites(state)
    target('')
    route('')
    sign('')
  }
  const tabs = ['Stack test', 'Blue-green handoff', 'Release policy']
  return (
    <div className="col v5-panel infra6">
      <div className="v5-row">
        <div className="infra6-steps fill">
          {tabs.map((t) => (
            <button
              key={t}
              aria-pressed={tab === t}
              disabled={busy}
              onClick={() => {
                go(t)
                if (t === tabs[1]) void run('Reading proxy routes…', before)
              }}
            >
              {t}
            </button>
          ))}
        </div>
        {docs}
      </div>
      {feedback}
      {tab === tabs[0] && (
        <>
          <section className="panel pad col">
            <h2>
              <GitBranch />
              Rehearse a Compose update
            </h2>
            <p>
              Pull candidate tags in <a href="#/images">Images</a> first. Check one running project with up to
              four services. The original containers keep serving traffic.
            </p>
            <div className="infra6-grid">
              <label>
                Compose project
                <select
                  disabled={busy}
                  value={stack}
                  onChange={(e) => {
                    select(e.target.value)
                    display(undefined)
                    agree(false)
                    type('')
                  }}
                >
                  <option value="">Select a stack</option>
                  {stackNames(data).map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <button
                disabled={busy || !stack}
                onClick={() =>
                  run('Reading local candidate images…', async () => {
                    display(undefined)
                    agree(false)
                    type('')
                    display(await call<Catalog>('infra6.catalog', { stack }))
                  })
                }
              >
                <ListChecks />
                Review services
              </button>
            </div>
            <small>
              Updating a standalone container? Open <a href="#/update-center">Update Center</a>.
            </small>
          </section>
          {preview && (
            <>
              <div className="v5-grid">
                {preview.members.map((m, i) => (
                  <section key={m.id} className="panel pad col">
                    <div className="v5-row">
                      <strong>
                        {i + 1} · {m.service}
                      </strong>
                      <span className="pill">{m.image === m.current ? 'Same image' : 'New candidate'}</span>
                    </div>
                    <code>{m.ref}</code>
                    <p>
                      {m.current.slice(7, 19)} → {m.image.slice(7, 19)} · {m.mounts} mounts ·{' '}
                      {m.health ? 'Health check' : 'Process check'}
                    </p>
                    <small>Depends on {m.dependencies.join(', ') || 'no other services'}</small>
                    <details>
                      <summary>Release metadata</summary>
                      <p>
                        {[m.version, m.revision, m.notes].filter(Boolean).join(' · ') ||
                          'No release information in the local image labels.'}
                      </p>
                      {m.releases ? (
                        <a href={m.releases} target="_blank" rel="noopener noreferrer">
                          Release notes on GitHub ↗
                        </a>
                      ) : (
                        <small>Check the publisher’s release notes for migration steps.</small>
                      )}
                    </details>
                    {m.database && (
                      <div className="notice">
                        Possible database. Back up the data and test a restore before switching versions.
                        Schema changes can outlive an image rollback.
                      </div>
                    )}
                  </section>
                ))}
              </div>
              <section className="panel pad col">
                <h2>
                  <ShieldCheck />
                  Run isolated candidates
                </h2>
                <p>
                  The test uses private aliases on an isolated bridge, read-only roots and memory-backed
                  copies. Each service needs a shell and up to 768 MiB. No ports are published.
                </p>
                <label>
                  <input
                    type="checkbox"
                    checked={copy}
                    disabled={busy}
                    onChange={(e) => agree(e.target.checked)}
                  />
                  I trust the images with the project environment and a temporary data copy.
                </label>
                <div className="infra6-grid">
                  <label>
                    Type {stack} to approve
                    <input
                      autoComplete="off"
                      disabled={busy}
                      value={name}
                      onChange={(e) => type(e.target.value)}
                    />
                  </label>
                  <button
                    className="primary"
                    disabled={!copy || name !== stack || busy}
                    onClick={() =>
                      run('Testing services on an isolated bridge and cleaning up…', async () => {
                        const result = await call<Catalog>('infra6.trial', {
                          stack,
                          copy,
                          confirm: name,
                          proof: preview.proof,
                        })
                        display(result)
                        agree(false)
                        type('')
                        await load()
                        return result.message
                      })
                    }
                  >
                    Test stack
                  </button>
                </div>
                {planned && preview.members.every((m) => m.image === m.current) && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      go(tabs[1])
                      void run('Reading proxy routes…', before)
                    }}
                  >
                    Plan automatic handoff after test
                  </button>
                )}
                {preview.passed && (
                  <div className="v5-row">
                    <strong>Passed · {fmt(preview.copied)} copied</strong>
                    <button
                      disabled={busy}
                      onClick={() => {
                        go(tabs[1])
                        void run('Reading proxy routes…', before)
                      }}
                    >
                      Review handoff
                    </button>
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}
      {tab === tabs[1] && (
        <section className="panel pad col">
          <h2>
            <ArrowLeftRight />
            Switch a published app
          </h2>
          <p>
            Keep blue running. Deploy green as a separate stack with its own data and loopback port, then run
            a stack test on green. Rehearsal containers are disposable and never serve requests.
          </p>
          {planned && (
            <div className="notice">
              Before switching, test {planned.stack} on a disposable bridge. A failed rehearsal leaves blue
              unchanged.
            </div>
          )}
          {trial?.passed && (
            <div className="v5-row">
              <strong>{trial.stack}</strong>
              <small>Passed · {formatDate(trial.time || 0)}</small>
            </div>
          )}
          {!fresh ? (
            <div className="notice">Test green within 30 minutes of the switch.</div>
          ) : trial?.members.some((r) => r.image !== r.current) ? (
            <div className="notice">Deploy green with the tested image IDs, then run a new stack test.</div>
          ) : proxy?.state !== 'active' ? (
            <a href="#/app-proxy">Enable App proxy and publish blue first</a>
          ) : (
            <>
              <div className="infra6-grid">
                <label>
                  Blue route
                  <select
                    disabled={busy}
                    value={label}
                    onChange={(e) => {
                      route(e.target.value)
                      sign('')
                    }}
                  >
                    <option value="">Select an active route</option>
                    {proxy.routes.map((r) => (
                      <option key={r.label} value={r.label}>
                        {r.label} · {proxy.targets.find((t) => t.id === r.target)?.name || 'Offline'}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Green HTTP service
                  <select
                    disabled={busy}
                    value={to}
                    onChange={(e) => {
                      target(e.target.value)
                      sign('')
                    }}
                  >
                    <option value="">Select a tested port</option>
                    {proxy.targets
                      .filter((t) => trial?.members.some((m) => t.id.startsWith(m.id + ':')))
                      .map((t) => (
                        <option value={t.id} key={t.id}>
                          {t.name} · Host {t.port}
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              <p>
                HTTP readiness runs before the switch and three times afterwards. Failure triggers a route
                rollback. Active connections may close. This cannot reverse writes to shared data.
              </p>
              <div className="infra6-grid">
                <label>
                  Type {label || 'the route'} to approve
                  <input disabled={busy} value={confirm} onChange={(e) => sign(e.target.value)} />
                </label>
                <button
                  disabled={busy || !active || !to || current?.target === to || !label || confirm !== label}
                  className="primary"
                  onClick={() =>
                    run('Checking green and supervising the route change…', async () => {
                      await call('infra6.switch', {
                        label,
                        confirm,
                        from: active?.id,
                        to,
                        revision: proxy.revision,
                        networkRevision: proxy.networkRevision,
                        proof: trial?.proof,
                        ...(planned
                          ? { rehearse: { stack, copy, confirm: name, proof: planned.proof } }
                          : {}),
                      })
                      agree(false)
                      type('')
                      await load()
                      await before()
                      return 'The route now points to green. Blue is still running.'
                    })
                  }
                >
                  {planned ? 'Test and switch on success' : 'Switch traffic'}
                </button>
              </div>
            </>
          )}
          <div className="v5-row">
            <a href="#/app-proxy">Manage routes or switch back manually</a>
            <button disabled={busy} onClick={() => run('Refreshing proxy routes…', before)}>
              Refresh routes
            </button>
          </div>
        </section>
      )}
      {tab === tabs[2] && (
        <section className="panel pad col">
          <h2>
            <Clock />
            Automatic image update policy
          </h2>
          <p>
            Apply to local standalone update rules and editor stack image polling. Forced polls pause while a
            policy is active. Manual actions and Git-driven deployments remain available.
          </p>
          <label>
            Minimum observed age in hours
            <input
              type="number"
              step={1}
              min={0}
              max={2160}
              value={delay}
              onChange={(e) => {
                hours(e.target.value)
                approve('')
              }}
            />
          </label>
          <small>
            The clock starts when an automatic check first sees a registry digest. Set 0 to disable the delay.
          </small>
          <label>
            Skip references and digests, one per line
            <textarea
              rows={4}
              value={skip}
              placeholder="postgres:17"
              onChange={(e) => {
                exclusions(e.target.value)
                approve('')
              }}
            />
          </label>
          <p>
            Match the exact image reference used by the service or a full sha256 digest. Leave the list empty
            to allow every version.
          </p>
          <div className="infra6-grid">
            <label>
              Type POLICY to save
              <input value={approval} onChange={(e) => approve(e.target.value)} />
            </label>
            <button
              disabled={!policy || busy || approval !== 'POLICY' || !delay}
              className="primary"
              onClick={() =>
                run('Saving policy…', async () => {
                  await call('infra6.policy', {
                    hours: Number(delay),
                    skip: skip
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean),
                    confirm: approval,
                  })
                  approve('')
                  await load()
                  return 'Automatic update policy saved.'
                })
              }
            >
              Save policy
            </button>
          </div>
          <details>
            <summary>Recently observed digests</summary>
            {Object.entries(policy?.seen || {})
              .sort((a, b) => b[1] - a[1])
              .slice(0, 100)
              .map(([v, t]) => (
                <div className="v5-item v5-row" key={v}>
                  <code>{v}</code>
                  <small>{formatDate(t)}</small>
                </div>
              ))}
            {!Object.keys(policy?.seen || {}).length && <p>No digests recorded while the delay is active.</p>}
          </details>
        </section>
      )}
    </div>
  )
}

export function Homelab({ data, call }: Props) {
  const { run, feedback, busy } = useTask()
  const [state, set] = useState<Status>(),
    [info, sense] = useState<Hardware>()
  const [tab, go] = useState('Hardware')
  const [request, choose] = useState<Command>(),
    [approval, approve] = useState('')
  const [usb, attach] = useState(''),
    [id, pick] = useState(''),
    [inspection, review] = useState<Inspection>(),
    [name, type] = useState('')
  const [start, from] = useState('22'),
    [end, until] = useState('7'),
    [game, automatic] = useState(false),
    [mode, profile] = useState('Night'),
    [cores, limit] = useState('1'),
    [ids, select] = useState<string[]>([]),
    [proof, preview] = useState<Changes>(),
    [confirm, sign] = useState('')
  const clear = () => {
    preview(undefined)
    sign('')
  }
  const load = async () => {
    const [current, host] = await Promise.all([
      call<Status>('infra6.status'),
      call<Hardware>('control.sensors'),
    ])
    set(current)
    sense(host)
  }
  useEffect(() => {
    void run('Reading host status…', load)
  }, [call])
  const device = info?.usb?.find((d) => d.identity === usb)
  const fresh = !!info?.at && now() - info.at < 150
  const schedule = state?.profile
  const args = {
    mode,
    ids: mode === 'Night' ? [] : ids,
    start: Number(start),
    end: Number(end),
    cores: Number(cores),
    game,
  }
  const options = Array.from({ length: 24 }, (_, i) => (
    <option key={i} value={i}>
      {String(i).padStart(2, '0')}:00 UTC
    </option>
  ))
  const tabs = ['Hardware', 'Shares & wake', 'Profiles']
  return (
    <div className="col v5-panel infra6">
      <div className="v5-row">
        <div className="infra6-steps fill">
          {tabs.map((t) => (
            <button key={t} aria-pressed={tab === t} disabled={busy} onClick={() => go(t)}>
              {t}
            </button>
          ))}
        </div>
        {docs}
        <button disabled={busy} onClick={() => run('Reading host status…', load)}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      {feedback}
      {tab !== tabs[2] && (
        <div className="v5-row">
          <strong>{info?.at ? 'Last host snapshot · ' + formatDate(info.at) : 'No host snapshot yet'}</strong>
          {!fresh && <a href="#/docs/infra6">Set up the optional Linux host helper</a>}
        </div>
      )}
      {tab === tabs[0] && (
        <>
          <div className="v5-grid">
            <section className="panel pad col">
              <h2>
                <HardDrive />
                Disks and partitions
              </h2>
              <div className="infra6-scroll">
                {info?.disks?.map((d) => (
                  <div key={d.name} className="v5-item">
                    <div className="v5-row">
                      <strong>
                        {d.name} · {d.kind}
                      </strong>
                      <code>{fmt(d.size)}</code>
                    </div>
                    <small>
                      {d.fs || 'No filesystem reported'} {d.mount}
                    </small>
                  </div>
                ))}
                {!info?.disks?.length && (
                  <p>Run the host helper with lsblk installed to list drives and mount points.</p>
                )}
              </div>
            </section>
            <section className="panel pad col">
              <h2>
                <Thermometer />
                Host readings
              </h2>
              <div className="infra6-scroll">
                {info?.readings?.map((r, i) => (
                  <div key={i} className="v5-row v5-item">
                    <strong>{r.label}</strong>
                    <code>{r.value}</code>
                  </div>
                ))}
                {!info?.readings?.length && (
                  <p>Supported sensors report temperatures, fan speeds and disk latency.</p>
                )}
              </div>
            </section>
            <section className="panel pad col">
              <h2>
                <Usb />
                USB devices
              </h2>
              {!info?.usb?.length ? (
                <p>No usable USB devices reported.</p>
              ) : (
                <>
                  <label>
                    Device
                    <select
                      disabled={busy || !fresh}
                      value={usb}
                      onChange={(e) => {
                        attach(e.target.value)
                        review(undefined)
                        type('')
                      }}
                    >
                      <option value="">Select a device</option>
                      {info.usb.map((d) => (
                        <option key={d.identity} value={d.identity}>
                          {d.label} · {d.path}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Standalone container
                    <select
                      disabled={busy || !fresh}
                      value={id}
                      onChange={(e) => {
                        pick(e.target.value)
                        review(undefined)
                        type('')
                      }}
                    >
                      <option value="">Select a target</option>
                      {data.containers
                        .filter((c) => !c.stack && !c.protected && !c.swarmService)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    disabled={busy || !device || !id || !fresh}
                    onClick={() =>
                      run('Checking device assignment…', async () => {
                        review(await call<Inspection>('workload.inspect', { id }))
                        type('')
                      })
                    }
                  >
                    Review assignment
                  </button>
                  {inspection && device && (
                    <>
                      <p>
                        Recreate {inspection.name} with read and write access to {device.path}. Check the
                        physical device. USB addresses can change after reconnecting. Back up writable-layer
                        data before continuing.
                      </p>
                      <label>
                        Type {inspection.name} to approve
                        <input value={name} onChange={(e) => type(e.target.value)} />
                      </label>
                      <button
                        className="primary"
                        disabled={busy || !fresh || name !== inspection.name}
                        onClick={() =>
                          run('Recreating container…', async () => {
                            await call('infra6.device', {
                              id,
                              proof: inspection.proof,
                              device: device.path,
                              identity: device.identity,
                              confirm: name,
                            })
                            review(undefined)
                            pick('')
                            return 'Device assigned. Check the recreated container.'
                          })
                        }
                      >
                        Assign device
                      </button>
                    </>
                  )}
                </>
              )}
            </section>
            <section className="panel pad col">
              <h2>
                <Activity />
                UPS
              </h2>
              {info?.ups ? (
                <>
                  <div className="v5-row">
                    <strong>
                      {info.ups.name} · {info.ups.status}
                    </strong>
                    <span>{info.ups.charge == null ? 'Unknown charge' : info.ups.charge + '%'}</span>
                  </div>
                  <p>
                    {info.ups.threshold
                      ? 'On battery, the host requests shutdown at ' + info.ups.threshold + '% charge.'
                      : 'Monitoring only. Shutdown is disabled.'}
                  </p>
                </>
              ) : (
                <p>
                  Use a local NUT device for battery status. Configure automatic shutdown only on the host.
                </p>
              )}
            </section>
          </div>
        </>
      )}
      {tab === tabs[1] && (
        <section className="panel pad col">
          <h2>
            <RadioTower />
            Host actions
          </h2>
          <p>
            Only names configured on the host are available. The next helper run must collect a request within
            90 seconds.
          </p>
          {!info?.commands?.length && (
            <p>
              Use the setup guide to allow named Wake-on-LAN devices or SMB and NFS shares from the host’s
              fstab.
            </p>
          )}
          {info?.commands?.map((cmd) => (
            <div className="v5-item v5-row" key={cmd.name + cmd.verb}>
              <strong>{cmd.name}</strong>
              <button
                disabled={busy || !fresh}
                onClick={() => {
                  choose(cmd)
                  approve('')
                }}
              >
                {cmd.verb === 'wake' ? 'Wake device' : cmd.verb === 'mount' ? 'Mount share' : 'Unmount share'}
              </button>
            </div>
          ))}
          {request && (
            <div className="infra6-grid">
              <label>
                Type {request.name} to {request.verb}
                <input value={approval} onChange={(e) => approve(e.target.value)} />
              </label>
              <button
                disabled={busy || !fresh || approval !== request.name}
                className="primary"
                onClick={() =>
                  run('Queueing host request…', async () => {
                    await call('infra6.request', { ...request, confirm: approval })
                    choose(undefined)
                    approve('')
                    return 'Request queued. Refresh after the next helper run.'
                  })
                }
              >
                Queue request
              </button>
            </div>
          )}
          {state?.result && (
            <div className="v5-row">
              <strong>
                Last request · {state.result.verb} {state.result.name}
              </strong>
              <small>
                {state.result.ok ? 'Completed' : 'Failed'} · {formatDate(state.result.at)}
              </small>
            </div>
          )}
        </section>
      )}
      {tab === tabs[2] && (
        <section className="panel pad col">
          <div className="v5-row">
            <strong>Automatic operating profile</strong>
            <a href="#/host-manager">Open Host Manager</a>
          </div>
          <p>
            One schedule can run at a time. At the end, Zentauri returns to Normal and skips workloads that
            changed independently. Manual profile changes take precedence.
          </p>
          {schedule ? (
            <>
              <div className="v5-item">
                <strong>
                  {schedule.mode} ·{' '}
                  {schedule.game ? 'Game detection' : schedule.start + ':00 – ' + schedule.end + ':00 UTC'}
                </strong>
                <p>
                  {schedule.failed
                    ? 'Action failed. Review the current state in Host Manager.'
                    : schedule.overridden
                      ? 'Paused after an external change.'
                      : schedule.owner
                        ? 'Active'
                        : 'Waiting for trigger'}
                </p>
                <small>
                  {schedule.ids
                    .map((id) => data.containers.find((c) => c.id === id)?.name || id.slice(0, 12))
                    .join(', ')}
                </small>
              </div>
              {!!schedule.owner ? (
                <p>Restore Normal in Host Manager before removing an active schedule.</p>
              ) : (
                <>
                  <label>
                    Type SCHEDULE to remove
                    <input value={confirm} onChange={(e) => sign(e.target.value)} />
                  </label>
                  <button
                    disabled={busy || confirm !== 'SCHEDULE'}
                    onClick={() =>
                      run('Removing schedule…', async () => {
                        await call('infra6.schedule', { disable: true, confirm })
                        clear()
                        await load()
                        return 'Schedule removed.'
                      })
                    }
                  >
                    Remove schedule
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <div className="infra6-grid">
                <label>
                  Profile
                  <select
                    value={mode}
                    onChange={(e) => {
                      profile(e.target.value)
                      automatic(false)
                      clear()
                    }}
                  >
                    {['Night', 'Gaming', 'Power Saving', 'Budget'].map((m) => (
                      <option key={m}>{m}</option>
                    ))}
                  </select>
                </label>
                {!game && (
                  <>
                    <label>
                      Start
                      <select
                        value={start}
                        onChange={(e) => {
                          from(e.target.value)
                          clear()
                        }}
                      >
                        {options}
                      </select>
                    </label>
                    <label>
                      End
                      <select
                        value={end}
                        onChange={(e) => {
                          until(e.target.value)
                          clear()
                        }}
                      >
                        {options}
                      </select>
                    </label>
                  </>
                )}
                {mode === 'Budget' && (
                  <label>
                    Group CPU cores
                    <input
                      type="number"
                      step=".01"
                      min=".01"
                      value={cores}
                      onChange={(e) => {
                        limit(e.target.value)
                        clear()
                      }}
                    />
                  </label>
                )}
              </div>
              {mode === 'Gaming' && (
                <label>
                  <input
                    type="checkbox"
                    disabled={!fresh || info?.gaming == null}
                    checked={game}
                    onChange={(e) => {
                      automatic(e.target.checked)
                      clear()
                    }}
                  />
                  Use game detection instead of fixed times{' '}
                  {info?.gaming == null ? '· Configure game names on the host first' : ''}
                </label>
              )}
              <p>
                {mode === 'Gaming'
                  ? 'Pause the selected containers while Gaming is active.'
                  : mode === 'Night'
                    ? 'Start scheduled night operations without modifying container limits.'
                    : mode === 'Power Saving'
                      ? 'Stop selected idle workloads. Availability may be interrupted.'
                      : 'Distribute the CPU budget across selected workloads.'}
              </p>
              {mode !== 'Night' && (
                <div className="infra6-toggle">
                  {data.containers
                    .filter((c) => c.state === 'running' && !c.protected && !c.swarmService)
                    .map((c) => (
                      <label key={c.id}>
                        <input
                          type="checkbox"
                          checked={ids.includes(c.id)}
                          onChange={(e) => {
                            select(e.target.checked ? [...ids, c.id] : ids.filter((k) => k !== c.id))
                            clear()
                          }}
                        />
                        {c.name}
                      </label>
                    ))}
                </div>
              )}
              <button
                disabled={busy || !state || (!game && start === end)}
                onClick={() =>
                  run('Checking scheduled changes…', async () => {
                    clear()
                    preview(await call<Changes>('control.preview', args))
                  })
                }
              >
                Preview schedule
              </button>
              {proof && (
                <>
                  {proof.changes.map((r) => (
                    <div key={r.name} className="v5-item v5-row">
                      <strong>{r.name}</strong>
                      <code>
                        {r.action} {r.action === 'budget' && r.after / 1e9 + ' cores'}
                      </code>
                    </div>
                  ))}
                  <div className="infra6-grid">
                    <label>
                      Type SCHEDULE to enable
                      <input value={confirm} onChange={(e) => sign(e.target.value)} />
                    </label>
                    <button
                      className="primary"
                      disabled={busy || confirm !== 'SCHEDULE'}
                      onClick={() =>
                        run('Saving schedule…', async () => {
                          await call('infra6.schedule', { ...args, confirm, proof: proof.proof })
                          clear()
                          await load()
                          return 'Schedule enabled.'
                        })
                      }
                    >
                      Enable schedule
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </section>
      )}
    </div>
  )
}
