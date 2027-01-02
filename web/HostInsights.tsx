import { tr } from './locale'
import { useEffect, useState } from 'react'
import { Boxes, ChartLine, Database, HardDrive, Network, RefreshCw, Stethoscope } from 'lucide-react'
import type { Call } from './Resources'
import { bytes } from './model'
import { resourceHash } from './resourceRoutes'
import './insights.css'

type Mount = { kind: string; source: string; target: string; size: number | null; writable: boolean }
type Row = {
  id: string
  name: string
  status: string
  state: string
  stack: string
  image: string
  writable: number | null
  ports: string[]
  networks: Record<string, string>
  mounts: Mount[]
}
type Net = { name: string; subnets: string[]; driver: string; internal: boolean }
type Report = {
  at: number
  rows: Row[]
  networks: Net[]
  layers: number | null
  cache: number
  unused: number
  volumes: number
  unknownVolumes: number
  scheduled: boolean
}
type Metric = 'cpu' | 'memory' | 'rx' | 'tx'
type Stats = Record<Metric, number | null>
type History = {
  current: Stats
  previous: Stats
  end: number
  span: number
  disk: { time: number; bytes: number }[]
  points: (Stats & { time: number })[]
}
type Diagnosis = {
  logs: boolean
  restarts: number
  state: string
  memory: number
  checks: { title: string; level: string; action: string }[]
}
const fmt = (n: number | null | undefined) => (n == null || n < 0 ? tr('Unavailable') : bytes(n))
const tabs = [
  ['storage', 'Storage explorer', HardDrive],
  ['networks', 'Network map', Network],
  ['diagnose', 'Diagnostics', Stethoscope],
  ['history', 'History', ChartLine],
] as const
const link = (tab: string, id = '') => '#/insights?tab=' + tab + (id ? '&id=' + encodeURIComponent(id) : '')
const details = (r: Row) => '#/containers/view/' + r.id
const knownSize = (r: Row) => (r.writable || 0) + r.mounts.reduce((sum, m) => sum + (m.size || 0), 0)
function Storage({ report, scan, busy }: { report: Report; scan: () => void; busy: boolean }) {
  const [query, filter] = useState('')
  const sources = new Map<string, number | null>()
  for (const r of report.rows) for (const m of r.mounts) if (m.kind === 'bind') sources.set(m.source, m.size)
  const measured = Array.from(sources.values()).filter((v): v is number => v != null)
  const cards = [
    [Boxes, 'Image layers', fmt(report.layers), 'Shared across containers'],
    [
      Database,
      'Docker volumes',
      fmt(report.volumes),
      report.unknownVolumes ? report.unknownVolumes + ' ' + tr('unreported') : 'Including unused volumes',
    ],
    [
      HardDrive,
      'Bind mounts',
      measured.length ? fmt(measured.reduce((a, b) => a + b, 0)) : '—',
      measured.length + ' ' + tr('of') + ' ' + sources.size + ' ' + tr('sources measured'),
    ],
    [ChartLine, 'Build cache', fmt(report.cache), fmt(report.unused) + ' ' + tr('unused, unshared')],
  ] as const
  const rows = report.rows
    .filter((r) =>
      [r.name, r.image, r.stack, ...r.mounts.map((m) => m.source)]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => knownSize(b) - knownSize(a))
  const max = Math.max(1, ...rows.map(knownSize))
  return (
    <>
      <div className="ins-cards">
        {cards.map(([Icon, title, n, note]) => (
          <section className="panel pad" key={title}>
            <span>
              <Icon />
              {tr(title)}
            </span>
            <strong>{n}</strong>
            <small>{tr(note)}</small>
          </section>
        ))}
      </div>
      <section className="panel pad ins-col">
        <div className="ins-head">
          <h3>Container storage</h3>
          <input
            type="search"
            aria-label="Filter container storage"
            value={query}
            onChange={(e) => filter(e.target.value)}
            placeholder="Filter by name, image or path"
          />
          <button disabled={busy || !sources.size} onClick={scan}>
            Measure bind mounts
          </button>
          <a href="#/images/cleanup">Smart cleanup</a>
        </div>
        <small>
          Bars show the writable layer and known mounts. Shared mounts appear on each user. Bind totals count
          identical paths once. Nested paths can overlap. A read-only scan skips restricted or inaccessible
          sources.
        </small>
        <div className="ins-legend">
          <span>Writable layer</span>
          <span>Volumes</span>
          <span>Bind mounts</span>
        </div>
        {rows.map((r) => (
          <details key={r.id} className="ins-row">
            <summary>
              <span>{r.name}</span>
              <span className="ins-meter">
                {[
                  r.writable,
                  ...['volume', 'bind'].map((k) =>
                    r.mounts.filter((m) => m.kind === k).reduce((a, m) => a + (m.size || 0), 0),
                  ),
                ].map((n, i) => (
                  <i key={i} style={{ width: (100 * (n || 0)) / max + '%' }} />
                ))}
              </span>
              <b>
                {fmt(knownSize(r))}
                {r.mounts.some((m) => m.size == null) || r.writable == null ? ' + ?' : ''}
              </b>
            </summary>
            <div className="ins-kv">
              <a href={details(r)}>Writable layer · {r.image}</a>
              <b>{fmt(r.writable)}</b>
              {r.mounts.map((m) => (
                <div key={m.target} className="ins-mount">
                  <span>
                    <small>
                      {m.kind} · {m.writable ? 'RW' : 'RO'}{' '}
                    </small>
                    {m.source} → {m.target}
                  </span>
                  <b>{fmt(m.size)}</b>
                </div>
              ))}
            </div>
            <div className="ins-head">
              <a href={link('history', r.id)}>Compare usage</a>
              <a href={link('diagnose', r.id)}>Diagnose</a>
              <a href={resourceHash({ op: 'workload.compose', ids: [r.id] })}>Generate Compose</a>
            </div>
          </details>
        ))}
        {!rows.length && <small>No matching containers.</small>}
      </section>
      <div className="panel pad ins-head">
        <div>
          <h3>Storage sampling</h3>
          <small>
            Record writable layers every six hours for 30 days. Host folders are only scanned on request.
          </small>
        </div>
        <small>{report.scheduled ? 'Enabled' : 'Off'}</small>
      </div>
    </>
  )
}

function MapView({ report }: { report: Report }) {
  const [name, choose] = useState('')
  const [q, filter] = useState('')
  const matches = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase())
  const nets = report.networks.filter(
    (n) =>
      matches(n.name) ||
      report.rows.some(
        (r) =>
          Object.hasOwn(r.networks, n.name) &&
          matches(r.name + ' ' + r.networks[n.name] + ' ' + r.ports.join(' ')),
      ),
  )
  const net =
    nets.find((n) => n.name === name) ||
    nets.find((n) => report.rows.some((r) => Object.hasOwn(r.networks, n.name))) ||
    nets[0]
  const members = net ? report.rows.filter((r) => Object.hasOwn(r.networks, net.name)) : []
  return (
    <section className="panel pad ins-col">
      <div className="ins-head">
        <h3>Network map</h3>
        <input
          type="search"
          aria-label="Search connections"
          value={q}
          placeholder="Find network, address or service"
          onChange={(e) => filter(e.target.value)}
        />
        <a href="#/networks/map">Manage connections</a>
      </div>
      <div className="ins-map">
        <div className="ins-nets">
          {nets.map((n) => (
            <button key={n.name} aria-pressed={net === n} onClick={() => choose(n.name)}>
              <Network />
              <span>
                {n.name}
                <small>
                  {n.driver}
                  {n.internal ? ' · internal' : ''} {n.subnets.join(', ')}
                </small>
              </span>
              <b>{report.rows.filter((r) => Object.hasOwn(r.networks, n.name)).length}</b>
            </button>
          ))}
        </div>
        <div className="ins-nodes">
          {members.map((r) => (
            <article key={r.id}>
              <div className="ins-head">
                <a href={details(r)}>{r.name}</a>
                <small>{r.state}</small>
                <code>{r.networks[net.name] || 'No assigned IP'}</code>
              </div>
              {r.ports.map((port) => (
                <small key={port}>{port}</small>
              ))}
              {Object.keys(r.networks)
                .filter((other) => other !== net.name)
                .map((other) => (
                  <button
                    key={other}
                    onClick={() => {
                      filter('')
                      choose(other)
                    }}
                  >
                    ↗ {other}
                  </button>
                ))}
            </article>
          ))}
          {!members.length && (
            <small>{net ? 'No containers on this network.' : 'No matching connections.'}</small>
          )}
        </div>
      </div>
    </section>
  )
}

const metrics: [Metric, string][] = [
  ['cpu', 'Mean CPU'],
  ['memory', 'Peak memory'],
  ['rx', 'Received'],
  ['tx', 'Sent'],
]
const metricFormat = (key: Metric, n: number | null) =>
  n == null ? '—' : key === 'cpu' ? n.toFixed(1) + '%' : fmt(n)
function Trend({ label, values }: { label: string; values: { time: number; value: number | null }[] }) {
  const set = values.filter((p) => p.value != null) as { time: number; value: number }[]
  if (!set.length)
    return (
      <article>
        <h4>{tr(label)}</h4>
        <small>No samples yet</small>
      </article>
    )
  const start = set[0].time,
    range = Math.max(1, set[set.length - 1].time - start),
    peak = Math.max(...set.map((p) => p.value), 1)
  const points = set
    .map((p) => 4 + (392 * (p.time - start)) / range + ',' + (73 - (65 * p.value) / peak))
    .join(' ')
  return (
    <article>
      <h4>{tr(label)}</h4>
      <svg viewBox="0 0 400 80" role="img" aria-label={tr(label) + ' ' + tr('over time')}>
        <polyline points={points} fill="none" stroke="var(--primary)" strokeWidth="2.5" />
        {set.map((p) => (
          <circle
            key={p.time}
            r="2"
            fill="var(--primary)"
            cx={4 + (392 * (p.time - start)) / range}
            cy={73 - (65 * p.value) / peak}
          >
            <title>
              {new Date(p.time * 1000).toLocaleString()} ·{' '}
              {label === 'CPU' ? p.value.toFixed(1) + '%' : fmt(p.value)}
            </title>
          </circle>
        ))}
      </svg>
      <small>
        {new Date(start * 1000).toLocaleString()} →{' '}
        {new Date(set[set.length - 1].time * 1000).toLocaleString()}
      </small>
    </article>
  )
}
function Compare({ data: d }: { data: History }) {
  const disk = (end: number) => d.disk.filter((x) => x.time > end - d.span && x.time <= end).at(-1)?.bytes
  const window = (end: number) => new Date(end * 1000).toLocaleString()
  return (
    <>
      <div className="ins-compare">
        <small>Window ending</small>
        <small>{window(d.end - d.span)}</small>
        <small>{window(d.end)}</small>
        {metrics.map(([k, label]) => (
          <div className="ins-mount" key={k}>
            <span>{tr(label)}</span>
            <span>{metricFormat(k, d.previous[k])}</span>
            <b>{metricFormat(k, d.current[k])}</b>
          </div>
        ))}
        <span>Last writable size</span>
        <span>{fmt(disk(d.end - d.span))}</span>
        <b>{fmt(disk(d.end))}</b>
      </div>
      <small>
        Previous and current window for this container ID. Network totals use observed increases and skip
        counter resets. Monitoring gaps can lower totals.
      </small>
      <div className="ins-charts">
        {metrics.map(([k, label]) => (
          <Trend
            key={k}
            label={k === 'cpu' ? 'CPU' : k === 'memory' ? 'Memory' : label + ' · counter'}
            values={d.points
              .filter((p) => p.time > d.end - d.span)
              .map((p) => ({ time: p.time, value: p[k] }))}
          />
        ))}
        <Trend
          label="Writable layer · both windows"
          values={d.disk.map((p) => ({ time: p.time, value: p.bytes }))}
        />
      </div>
    </>
  )
}

function Check({ row, call, history }: { row: Row; call: Call; history: boolean }) {
  const [days, range] = useState(1)
  const [diagnosis, show] = useState<Diagnosis>()
  const [data, record] = useState<History>()
  const [error, warn] = useState('')
  const [run, repeat] = useState(0)
  useEffect(() => {
    let live = true
    warn('')
    record(undefined)
    show(undefined)
    const result = history
      ? call<History>('inspector.history', { id: row.id, days }).then((d) => live && record(d))
      : call<Diagnosis>('inspector.diagnose', { id: row.id }).then((d) => live && show(d))
    result.catch((e) => live && warn(e.message))
    return () => {
      live = false
    }
  }, [row.id, call, history, days, run])
  return (
    <>
      <div className="ins-head">
        <a href={details(row)}>{row.name}</a>
        <small>{row.status}</small>
        {history && (
          <select aria-label="Time window" value={days} onChange={(e) => range(+e.target.value)}>
            <option value={0}>1 hour</option>
            <option value={1}>24 hours</option>
            <option value={7}>7 days</option>
            <option value={14}>14 days</option>
          </select>
        )}
        <a href={link(history ? 'diagnose' : 'history', row.id)}>{history ? 'Diagnose' : 'Compare usage'}</a>
        <a href={resourceHash({ op: 'local.logs', ids: [row.id] })}>Logs</a>
        <button onClick={() => repeat(run + 1)}>Refresh</button>
      </div>
      {error ? (
        <div className="notice" role="alert">
          {error}
        </div>
      ) : !data && !diagnosis ? (
        <small>Reading observations…</small>
      ) : null}
      {data && <Compare data={data} />}
      {diagnosis && (
        <>
          <small>
            {diagnosis.restarts} restarts ·{' '}
            {diagnosis.memory ? fmt(diagnosis.memory) + ' limit' : 'No memory limit'} ·{' '}
            {diagnosis.logs ? 'Checked up to 200 recent log lines locally' : 'Logs unavailable'} · Log matches
            are hints. No changes were made.
          </small>
          {!diagnosis.checks.length && <p>No known warning matched the available evidence.</p>}
          {diagnosis.checks.map((c) => (
            <article className={'ins-issue ' + c.level} key={c.title}>
              <strong>{c.title}</strong>
              <p>{c.action}</p>
            </article>
          ))}
        </>
      )}
    </>
  )
}

export default function Insights({ call, hash }: { call: Call; hash: string }) {
  const params = new URLSearchParams(hash.split('?')[1])
  const tab = tabs.find(([id]) => id === params.get('tab'))?.[0] || 'storage'
  return <Inventory key={tab === 'storage' ? 'storage' : 'inventory'} call={call} tab={tab} params={params} />
}
function Inventory({
  call,
  tab,
  params,
}: {
  call: Call
  tab: (typeof tabs)[number][0]
  params: URLSearchParams
}) {
  const inventory = tab !== 'storage'
  const [report, set] = useState<Report>()
  const [busy, start] = useState('')
  const [error, warn] = useState('')
  const [refresh, load] = useState({ scan: false })
  useEffect(() => {
    let live = true
    warn('')
    start(
      refresh.scan
        ? 'Measuring host folders…'
        : inventory
          ? 'Reading containers…'
          : 'Reading Docker storage…',
    )
    call<Report>(refresh.scan ? 'inspector.measure' : 'inspector.overview', { inventory })
      .then((r) => live && set(r))
      .catch((e) => live && warn(e.message))
      .finally(() => live && start(''))
    return () => {
      live = false
    }
  }, [call, refresh, inventory])
  const selected =
    report?.rows.find((r) => r.id === params.get('id')) || (!params.has('id') ? report?.rows[0] : undefined)
  return (
    <div className="insights ins-col">
      <div className="ins-head">
        <nav aria-label="Insights views">
          {tabs.map(([id, label, Icon]) => (
            <a key={id} href={link(id, selected?.id)} aria-current={tab === id ? 'page' : undefined}>
              <Icon />
              {tr(label)}
            </a>
          ))}
        </nav>
        <button disabled={!!busy} onClick={() => load({ scan: false })}>
          <RefreshCw />
          Refresh inventory
        </button>
      </div>
      {error && (
        <div role="alert" className="notice">
          {error}
        </div>
      )}
      {busy && <small role="status">{busy}</small>}
      {report &&
        (tab === 'storage' ? (
          <>
            <Storage report={report} scan={() => load({ scan: true })} busy={!!busy} />
            <div className="ins-head">
              <small>Inventory · {new Date(report.at * 1000).toLocaleString()}</small>
              <button
                disabled={!!busy}
                onClick={async () => {
                  start('Saving preference…')
                  warn('')
                  try {
                    await call('inspector.schedule', { enabled: !report.scheduled })
                    set({ ...report, scheduled: !report.scheduled })
                  } catch (e) {
                    warn((e as Error).message)
                  } finally {
                    start('')
                  }
                }}
              >
                {report.scheduled ? 'Disable' : 'Enable'} six-hour sampling
              </button>
            </div>
          </>
        ) : tab === 'networks' ? (
          <MapView report={report} />
        ) : (
          <section className="panel pad ins-col">
            <label>
              Container
              <select
                value={selected?.id || ''}
                onChange={(e) => (location.hash = link(tab, e.target.value))}
              >
                {!selected && <option value="">Select a container</option>}
                {report.rows.map((r) => (
                  <option value={r.id} key={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            {selected ? (
              <Check key={tab + selected.id} row={selected} call={call} history={tab === 'history'} />
            ) : (
              <small>Container unavailable. Check the inventory or choose another ID.</small>
            )}
          </section>
        ))}
    </div>
  )
}
