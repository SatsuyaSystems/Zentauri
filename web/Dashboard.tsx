import { tr } from './locale'
import { resourceHash } from './resourceRoutes'
import { Fragment, lazy, Suspense, useId, useState, type ReactNode } from 'react'
import { usePreference } from './ListViews'
import './widgets.css'
import type { Call } from './Resources'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  GripVertical,
  PanelsTopLeft,
  RotateCcw,
  Box,
  Check,
  ChevronDown,
  Download,
  Layers,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import {
  actions,
  ago,
  bytes,
  formatDate,
  now,
  stackNames,
  usage,
  type Log,
  type Sample,
  type Snapshot,
} from './model'
import { Art } from './Art'
import { Drop, Empty, SearchBox, Select, ViewAll } from './ui'

const spans = { 'Last 15 minutes': 15, 'Last hour': 60, 'Last 6 hours': 360, 'Last 24 hours': 1440 }
const clock = (time: number, precise = false) =>
  new Date(time * 1000).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: precise ? '2-digit' : undefined,
  })
function Chart({ data, history }: { data: Snapshot; history: Sample[] }) {
  const [range, setRange] = useState<keyof typeof spans>('Last hour')
  const [hover, setHover] = useState<number>()
  const [hide, setHide] = useState('')
  const end = history.at(-1)?.time || now()
  // Fit early live readings to the available time, then grow to the selected window.
  const available = Math.max(60, end - (history[0]?.time ?? end))
  const seconds = Math.min(spans[range] * 60, available)
  const start = end - seconds
  const samples = history.filter((s) => s.time >= start)
  const curr = usage(data)
  const series = [
    { label: 'CPU', key: 'cpu', color: '#a375ff', value: curr.cpu.toFixed(1) + '%' },
    { label: 'Memory', key: 'ram', color: '#43d8cd', value: bytes((curr.ram / 100) * data.host.memory) },
  ] as const
  const x = (t: number) => ((t - start) / seconds) * 1000
  const y = (n: number) => 200 - Math.min(100, n) * 2
  // A break in polling is missing data, not a gradual change in load.
  const segments: Sample[][] = []
  for (const point of samples) {
    const current = segments.at(-1)
    if (!current || point.time - current.at(-1)!.time > 180) segments.push([point])
    else current.push(point)
  }
  function path(key: 'cpu' | 'ram', points: Sample[]) {
    let d = ''
    points.forEach((v, i) => {
      const prev = points[i - 1]
      const a = x(v.time),
        b = y(v[key])
      if (!prev) d = 'M' + a + ' ' + b
      else {
        const mid = (a - x(prev.time)) * 0.39
        d += ' C' + (x(prev.time) + mid) + ' ' + y(prev[key]) + ' ' + (a - mid) + ' ' + b + ' ' + a + ' ' + b
      }
    })
    return d
  }
  const sample =
    hover === undefined
      ? undefined
      : samples.reduce<Sample | undefined>(
          (best, s) => (!best || Math.abs(x(s.time) - hover) < Math.abs(x(best.time) - hover) ? s : best),
          undefined,
        )
  return (
    <section className="panel usage">
      <div className="panel-head">
        <h2>Resource usage</h2>
        <Drop
          label="Time range"
          className="range"
          trigger={
            <>
              {range}
              <ChevronDown />
            </>
          }
        >
          {(Object.keys(spans) as (keyof typeof spans)[]).map((k) => (
            <button key={k} onClick={() => setRange(k)}>
              {k}
              {k === range && <Check />}
            </button>
          ))}
        </Drop>
      </div>
      <div className="legend">
        {series.map((s) => (
          <button
            key={s.key}
            aria-pressed={hide !== s.key}
            title={'Toggle ' + s.label + ' usage'}
            onClick={() => setHide(hide === s.key ? '' : s.key)}
          >
            <i style={{ background: s.color }} />
            {tr(s.label)} <strong>{s.value}</strong>
            {s.key === 'ram' && <span>/ {bytes(data.host.memory)}</span>}
          </button>
        ))}
      </div>
      <div
        className="chart"
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect()
          setHover(((e.clientX - r.left) * 1000) / r.width)
        }}
        onPointerLeave={() => setHover(undefined)}
      >
        {[100, 75, 50, 25, 0].map((n) => (
          <div key={n} className="gridline" style={{ top: 100 - n + '%' }}>
            <span>{n}%</span>
          </div>
        ))}
        <svg
          viewBox="0 0 1000 200"
          preserveAspectRatio="none"
          role="img"
          aria-label="CPU and memory utilization of all containers as a percentage of host capacity"
        >
          {series
            .slice()
            .reverse()
            .filter((s) => hide !== s.key)
            .map((s) => {
              return (
                <g key={s.key}>
                  <defs>
                    <linearGradient id={s.key} x1="0" y1="0" x2="0" y2="1">
                      <stop stopColor={s.color} stopOpacity=".27" />
                      <stop offset="1" stopColor={s.color} stopOpacity=".006" />
                    </linearGradient>
                  </defs>
                  {segments.map((points) => {
                    const line = path(s.key, points)
                    const first = x(points[0].time)
                    const last = x(points.at(-1)!.time)
                    if (points.length === 1)
                      return <circle key={first} cx={first} cy={y(points[0][s.key])} r="2" fill={s.color} />
                    return (
                      <g key={first}>
                        <path d={line + ' L' + last + ' 200 H' + first + 'Z'} fill={'url(#' + s.key + ')'} />
                        <path
                          d={line}
                          fill="none"
                          stroke={s.color}
                          strokeWidth="2.1"
                          strokeLinejoin="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </g>
                    )
                  })}
                </g>
              )
            })}
        </svg>
        {samples.length > 1 &&
          series
            .filter((s) => hide !== s.key)
            .map((s) => (
              <i
                className="endpoint"
                key={s.key}
                style={{ top: y(samples.at(-1)![s.key]) / 2 + '%', background: s.color }}
              />
            ))}
        {Array.from({ length: 7 }, (_, i) => (
          <span className="tick" key={i} style={{ left: (i / 6) * 100 + '%' }}>
            {i === 6 ? 'Now' : clock(start + (seconds * i) / 6, seconds < 360)}
          </span>
        ))}
        {samples.length < 2 && <div className="waiting">Waiting for more samples…</div>}
        {sample && (
          <div className="marker" style={{ left: x(sample.time) / 10 + '%' }}>
            {series
              .filter((s) => hide !== s.key)
              .map((s) => (
                <i key={s.key} style={{ top: y(sample[s.key]) / 2 + '%', background: s.color }} />
              ))}
            <div className={'tip ' + (x(sample.time) > 570 ? 'flip' : '')}>
              <small>{clock(sample.time, seconds < 360)}</small>
              {series.map((s) => (
                <div key={s.key}>
                  {tr(s.label)} <b style={{ color: s.color }}>{sample[s.key].toFixed(1)}%</b>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}

function eventStyle({ success, op }: Log) {
  if (!success || op === 'container.oom') return { icon: X, tone: 'bad' }
  const [entity, verb] = op.split('.')
  if (entity === 'deploy') return { icon: Layers, tone: 'purple' }
  if (verb === 'start' || verb === 'unpause') return { icon: Play, tone: 'good' }
  if (verb === 'stop' || verb === 'pause') return { icon: verb === 'stop' ? Square : Pause, tone: 'warn' }
  if (verb === 'pull') return { icon: Download, tone: 'info' }
  if (verb === 'restart') return { icon: RefreshCw, tone: 'purple' }
  if (verb === 'remove') return { icon: Trash2, tone: 'bad' }
  if (verb === 'create') return { icon: Plus, tone: 'good' }
  return { icon: entity === 'container' ? Box : Activity, tone: 'info' }
}

export function Events({
  data,
  all,
  readable,
  clear,
}: {
  data: Snapshot
  all?: () => void
  readable?: boolean
  clear?: () => Promise<void>
}) {
  const [confirm, ask] = useState(false)
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  async function clearAll() {
    if (!clear || busy) return
    wait(true)
    fail('')
    try {
      await clear()
      search('')
      set('All events')
      ask(false)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  const [query, search] = useState('')
  const [filter, set] = useState('All events')
  const events = all
    ? data.events.slice(0, 5)
    : data.events.filter(
        (e) =>
          [actions[e.op], e.op, e.target, e.user].join(' ').toLowerCase().includes(query.toLowerCase()) &&
          (filter === 'All events' ||
            (filter === 'Failed' && !e.success) ||
            (filter === 'Successful' && e.success) ||
            (filter === 'Out of memory' && e.op === 'container.oom') ||
            (filter === 'Health checks' &&
              ['container.healthy', 'container.starting', 'container.unhealthy'].includes(e.op)) ||
            (filter === 'Unexpected exits' && e.op === 'container.die' && !e.success && !e.planned) ||
            (filter === 'Stopped' && (e.op === 'container.stop' || !!e.planned))),
      )
  return (
    <section className={'panel activity ' + (all ? 'recent' : '')}>
      <div className="panel-head">
        {all ? (
          <>
            <h2>Recent activity</h2>
            <ViewAll click={all} />
          </>
        ) : (
          <>
            <SearchBox placeholder="Search events…" value={query} change={search} />
            <div className="row tools">
              <Select
                label="Event status"
                value={filter}
                change={set}
                options={[
                  'All events',
                  'Successful',
                  'Failed',
                  'Out of memory',
                  'Health checks',
                  'Unexpected exits',
                  'Stopped',
                ]}
              />
              {clear && !confirm && (
                <button type="button" disabled={!data.events.length} onClick={() => ask(true)}>
                  <Trash2 /> Clear activity
                </button>
              )}
            </div>
          </>
        )}
      </div>
      {!all && (
        <small className="activity-period">
          Up to 200 recent actions, including up to 100 Docker events from the past 24 hours.
        </small>
      )}
      {clear && confirm && (
        <div className="notice col" role="group" aria-label="Clear all activity">
          <strong>Clear activity for this environment?</strong>
          <span>
            This clears all events from Activity and Recent activity for everyone, including filtered events.
            Audit records and Docker logs are preserved.
          </span>
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
          <div className="row tools">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                ask(false)
                fail('')
              }}
            >
              Cancel
            </button>
            <button type="button" className="danger" disabled={busy} onClick={() => void clearAll()}>
              {busy ? 'Clearing…' : 'Clear all activity'}
            </button>
          </div>
        </div>
      )}
      <div className="event-list">
        {!events.length && <Empty>No activity to show</Empty>}
        {events.map((event, i) => {
          const { icon: Icon, tone } = eventStyle(event)
          const c = event.op.startsWith('container.')
            ? data.containers.find((c) =>
                event.resourceId ? c.id === event.resourceId : c.id === event.target,
              )
            : undefined
          const label = c?.name || event.target
          const title =
            event.op === 'container.oom'
              ? 'Out of memory'
              : event.op === 'container.die'
                ? 'Container exited' +
                  (event.exitCode != null ? ' · ' + event.exitCode : '') +
                  (event.planned ? ' · stopped' : '')
                : event.op === 'container.unhealthy'
                  ? 'Health check failed'
                  : event.op === 'container.healthy'
                    ? 'Health check passed'
                    : event.success
                      ? actions[event.op] || event.op
                      : event.op + ' failed'
          return (
            <div key={i} className="event">
              <span className={'event-icon ' + tone}>
                <Icon />
              </span>
              <div>
                <strong>{title}</strong>
                <span title={label}>
                  {c ? (
                    <a className="container-stack" href={resourceHash({ op: 'detail', container: c })}>
                      {label}
                    </a>
                  ) : (
                    label || '—'
                  )}
                  {c && readable && (
                    <a
                      className="action-link"
                      href={resourceHash({ op: 'detail', container: c, tab: 'Logs', since: event.time - 60 })}
                    >
                      Logs
                    </a>
                  )}
                  {!all && event.user ? ' · ' + event.user : ''}
                </span>
              </div>
              <time title={formatDate(event.time)}>{ago(event.time)}</time>
            </div>
          )
        })}
      </div>
    </section>
  )
}
const widgetTitles = {
  totals: 'Resource totals',
  apps: 'Installed apps',
  activity: 'Usage and activity',
  tools: 'Host tools',
  containers: 'Containers',
}
type Widget = keyof typeof widgetTitles
type Layout = { order: Widget[]; hidden: Widget[] }
const widgets = Object.keys(widgetTitles) as Widget[]
const initialLayout: Layout = { order: widgets, hidden: [] }

// A previous release, unavailable feature or a malformed preference must never
// drop a new widget or re-enable a hidden one when the environment reconnects.
function readLayout(raw: Layout): Layout {
  const valid = (source: unknown): Widget[] =>
    Array.isArray(source) ? Array.from(new Set(source.filter((key) => widgets.includes(key)))) : []
  const order = valid(raw?.order)
  return { order: [...order, ...widgets.filter((key) => !order.includes(key))], hidden: valid(raw?.hidden) }
}

function WidgetLayout({ scope, items }: { scope: string; items: Record<Widget, ReactNode> }) {
  const [saved, persist] = usePreference(scope + ':dashboard:widgets', initialLayout)
  const { order, hidden } = readLayout(saved)
  const [edit, customize] = useState(false)
  const [dragging, drag] = useState<Widget>()
  const [destination, hover] = useState<Widget>()
  const id = useId()
  const available = order.filter((key) => items[key] != null && items[key] !== false)
  const shown = available.filter((key) => !hidden.includes(key))
  function move(from: Widget, to: Widget) {
    if (from === to || !available.includes(from) || !available.includes(to)) return
    const next = available.filter((key) => key !== from)
    next.splice(available.indexOf(to), 0, from)
    let i = 0
    persist({ order: order.map((key) => (available.includes(key) ? next[i++] : key)), hidden })
  }
  function clearDrag() {
    drag(undefined)
    hover(undefined)
  }
  return (
    <>
      <div className="dashboard-widget-bar">
        <button
          type="button"
          className={edit ? 'primary' : 'action-link'}
          aria-expanded={edit}
          aria-controls={id}
          onClick={() => {
            customize(!edit)
            clearDrag()
          }}
        >
          {edit ? (
            <>
              <Check />
              Done
            </>
          ) : (
            <>
              <PanelsTopLeft />
              Customize dashboard
            </>
          )}
        </button>
      </div>
      {edit && (
        <section className="panel dashboard-widget-editor" id={id} aria-label="Dashboard widgets">
          <header>
            <div>
              <h2>Dashboard widgets</h2>
              <p>Drag the rows or use the arrows. Changes are saved in this browser.</p>
            </div>
            <button
              type="button"
              onClick={() => {
                clearDrag()
                persist(initialLayout)
              }}
            >
              <RotateCcw />
              Reset layout
            </button>
          </header>
          <ol>
            {available.map((key, i) => {
              const visible = !hidden.includes(key)
              const title = tr(widgetTitles[key])
              return (
                <li
                  key={key}
                  draggable
                  data-dragging={dragging === key}
                  data-target={
                    dragging && dragging !== key && destination === key
                      ? available.indexOf(dragging) < i
                        ? 'after'
                        : 'before'
                      : undefined
                  }
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('application/x-zentauri-widget', key)
                    drag(key)
                  }}
                  onDragOver={(event) => {
                    if (!dragging) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    if (destination !== key) hover(key)
                  }}
                  onDragEnd={clearDrag}
                  onDrop={(event) => {
                    if (!dragging) return
                    event.preventDefault()
                    move(dragging, key)
                    clearDrag()
                  }}
                >
                  <div role="group" aria-label={title} className="dashboard-widget-row">
                    <span className="dashboard-widget-handle" title="Drag to reorder">
                      <GripVertical />
                    </span>
                    <span className="dashboard-widget-title" data-hidden={!visible}>
                      {title}
                    </span>
                    <button
                      type="button"
                      aria-label="Move up"
                      title="Move up"
                      disabled={i === 0}
                      onClick={() => move(key, available[i - 1])}
                    >
                      <ArrowUp />
                    </button>
                    <button
                      type="button"
                      aria-label="Move down"
                      title="Move down"
                      disabled={i === available.length - 1}
                      onClick={() => move(key, available[i + 1])}
                    >
                      <ArrowDown />
                    </button>
                    <button
                      type="button"
                      className="dashboard-widget-visibility"
                      aria-label={visible ? 'Hide' : 'Show'}
                      title={visible ? 'Hide' : 'Show'}
                      onClick={() =>
                        persist({
                          order,
                          hidden: visible ? [...hidden, key] : hidden.filter((id) => id !== key),
                        })
                      }
                    >
                      {visible ? <Eye /> : <EyeOff />}
                      <span>{visible ? 'Hide' : 'Show'}</span>
                    </button>
                  </div>
                </li>
              )
            })}
          </ol>
        </section>
      )}
      {!shown.length && (
        <p className="notice" role="status">
          All widgets are hidden.
        </p>
      )}
      {shown.map((key) => (
        <Fragment key={key}>{items[key]}</Fragment>
      ))}
    </>
  )
}
const InstalledApps = lazy(() => import('./QuickAppsInstalled').then((m) => ({ default: m.InstalledApps })))
export function Dashboard({
  data,
  history,
  go,
  call,
  context,
  scope,
  tools,
  containers,
}: {
  scope?: string
  tools?: ReactNode
  containers?: ReactNode
  call?: Call
  context?: string
  data: Snapshot
  history: Sample[]
  go: (page: string) => void
}) {
  const running = data.containers.filter((c) => c.state === 'running').length
  const stacks = stackNames(data)
  const active = stacks.filter((name) =>
    data.containers.some((c) => c.stack === name && c.state === 'running'),
  ).length
  const images = data.images
  const size = Array.from(new Map(images.map((i) => [i.id, i.size])).values()).reduce((a, b) => a + b, 0)
  const cards = [
    {
      title: 'Containers',
      n: data.containers.length,
      detail: (
        <>
          <span className="online">
            <i />
            {running} running
          </span>
          <span>
            <i />
            {data.containers.length - running}{' '}
            {data.containers.some((c) => c.state === 'paused') ? 'inactive' : 'stopped'}
          </span>
        </>
      ),
    },
    {
      title: 'Stacks',
      n: stacks.length,
      detail: (
        <span className="online">
          <i />
          {active} active
        </span>
      ),
    },
    { title: 'Images', n: images.length, detail: bytes(size, 2) + ' total' },
    {
      title: 'Volumes',
      n: data.volumes.length,
      detail: data.volumes.filter((v) => v.driver === 'local').length + ' local',
    },
  ]
  const key = scope || context || 'demo'
  return (
    <WidgetLayout
      key={key}
      scope={key}
      items={{
        totals: (
          <div className="summaries">
            {cards.map(({ title, n, detail }, i) => (
              <button className="panel summary" key={title} onClick={() => go(title)}>
                <Art index={i} />
                <div className="metric-name">{tr(title)}</div>
                <strong>{n}</strong>
                <div className="metric-detail">{detail}</div>
              </button>
            ))}
          </div>
        ),
        apps:
          call && context && data.deployments.length > 0 ? (
            <Suspense fallback={null}>
              <div className="quick-apps qa-dashboard">
                <InstalledApps key={context} call={call} data={data} context={context} />
              </div>
            </Suspense>
          ) : null,
        activity: (
          <div className="monitor">
            <Chart data={data} history={history} />
            <Events data={data} all={() => go('Activity')} />
          </div>
        ),
        tools,
        containers,
      }}
    />
  )
}
