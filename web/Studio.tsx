import { tr } from './locale'
import { useState, useEffect } from 'react'
import {
  ArrowUpRight,
  Activity,
  Stethoscope,
  Terminal,
  GitFork,
  Network,
  Layers3,
  ShieldCheck,
  HardDrive,
  FolderOpen,
  Bell,
  Clock3,
  ListChecks,
  ChevronRight,
} from 'lucide-react'
import type { Call, Open } from './Resources'
import { formatDate, ago, bytes, type Container, type Snapshot } from './model'

import { ScannerStatus } from './ImageExplorer'
import { GpuTile } from './GpuCenter'
import { resourceHash, editable } from './resourceRoutes'
import { versions } from './VersionBadge'
import { diagnostics, portBindings } from './insights'
import { clearTasks, useTaskClock, useTasks } from './tasks'
import { ProjectFiles } from './FileTools'
import './studio.css'
type Base = { call: Call; context: string; open: Open }
type Props = Base & {
  hash: string
  data: Snapshot
  scope: string
  read: number
  ack: (value: number) => void
  advanced: boolean
  refresh: () => void
}
const detail = (c: Container, tab = 'Overview') => resourceHash({ op: 'detail', container: c, tab })
const tabs = [
  ['doctor', 'Docker Doctor', Stethoscope],
  ['ports', 'Port Manager', Network],
  ['map', 'Dependency Map', GitFork],
  ['security', 'Security Scanner', ShieldCheck],
  ['updates', 'Auto updates', Clock3],
  ['tasks', 'Task Manager', ListChecks],
  ['notifications', 'Notifications', Bell],
  ['files', 'Project files', FolderOpen],
] as const
type Rule = {
  id: string
  name: string
  image: string
  hours: number
  next: number
  last: number
  status: string
  backup: boolean
}
type Status = {
  rules: Rule[]
  archives: { time: number }[]
  hostFiles: boolean
  encrypted: boolean
  schedule: { failed: boolean; hours: number }
}
function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [result, set] = useState<T>()
  const [error, warn] = useState('')
  useEffect(() => {
    let active = true
    set(undefined)
    warn('')
    fn().then(
      (v) => {
        if (active) set(v)
      },
      (e) => {
        if (active) warn(e.message)
      },
    )
    return () => {
      active = false
    }
  }, deps)
  return { result, error }
}
export function LabelRule({ label, setLabel }: { label: string; setLabel: (s: string) => void }) {
  return (
    <form
      className="panel ztool"
      onSubmit={(e) => {
        e.preventDefault()
        setLabel(String(new FormData(e.currentTarget).get('rule') || '').trim())
      }}
    >
      <h2>Hide containers by Docker label</h2>
      <p>
        Personal list preference for this browser and environment. Access and background checks stay
        unchanged.
      </p>
      <div className="zflex">
        <input
          name="rule"
          key={label}
          aria-label="Label filter"
          maxLength={256}
          placeholder="com.example.helper=true"
          defaultValue={label}
        />
        <button>Apply filter</button>
        <button type="reset" onClick={() => setLabel('')}>
          Clear
        </button>
      </div>
    </form>
  )
}
export function OverviewTools({ data, call, open, context }: Base & { data: Snapshot }) {
  const health = diagnostics(data.containers)
  const updates = [...versions(data).values()].filter((v) => ['info', 'warn'].includes(v.kind)).length
  const { result } = useLoad(() => call<Status>('studio.status'), [call])
  const cpu = [...data.containers]
    .filter((c) => c.state === 'running' && c.metricsAvailable !== false)
    .sort((a, b) => b.cpu - a.cpu)[0]
  const cards = [
    [
      Stethoscope,
      'Docker Doctor',
      health.filter((d) => d.alert).length + ' ' + tr('issues'),
      '#/operations/doctor',
    ],
    [
      Activity,
      'Highest CPU',
      cpu ? cpu.name + ' · ' + cpu.cpu.toFixed(1) + '%' : tr('No samples'),
      cpu ? detail(cpu, 'Stats') : '#/containers',
    ],
    [Layers3, 'Image changes', updates + ' ' + tr('containers'), '#/update-center'],
    [
      HardDrive,
      'Local backup',
      result?.schedule.failed
        ? tr('Backup failed')
        : result?.archives.length
          ? ago(result.archives[0].time)
          : result
            ? tr('No snapshots')
            : '—',
      '#/backups',
    ],
  ] as const
  return (
    <>
      <div className="ztiles">
        {cards.map(([Icon, title, value, url]) => (
          <a key={title} className="panel" href={url}>
            <Icon />
            <span>
              <small>{tr(title)}</small>
              <strong>{value}</strong>
            </span>
            <ArrowUpRight />
          </a>
        ))}
      </div>
      <GpuTile {...{ call, open, context }} />
    </>
  )
}
export function Studio(p: Props) {
  const [id, title, Icon] = tabs.find((t) => t[0] === p.hash.split('?')[0].split('/')[2]) || tabs[0]
  const { data, scope, call } = p
  return (
    <div className="zstudio">
      <nav className="ztabs" aria-label="Operations">
        {tabs.map(([key, label, Item]) => (
          <a key={key} href={'#/operations/' + key} aria-current={id === key ? 'page' : undefined}>
            <Item />
            {tr(label)}
          </a>
        ))}
      </nav>
      <section className="ztool panel">
        <h2>
          <Icon />
          {tr(title)}
        </h2>
        {id === 'doctor' ? (
          <Doctor data={data} call={call} />
        ) : id === 'ports' ? (
          <Ports data={data} />
        ) : id === 'map' ? (
          <Connections data={data} />
        ) : id === 'security' ? (
          <ScannerStatus {...p} />
        ) : id === 'updates' ? (
          <Automation {...p} />
        ) : id === 'tasks' ? (
          <Tasks scope={scope} />
        ) : id === 'notifications' ? (
          <Notifications {...p} />
        ) : (
          <ProjectFiles call={call} />
        )}
      </section>
    </div>
  )
}
function Doctor({ data, call }: { data: Snapshot; call: Call }) {
  const items = diagnostics(data.containers)
  const ports = portBindings(data.containers).filter((p) => p.active && p.external)
  const checks = [...versions(data)].filter(([, v]) => v.text === 'Check failed')
  const { result, error } = useLoad(() => call<Record<string, string>[]>('host.usage'), [call])
  const [advice, set] = useState(true)
  return (
    <>
      <p>
        Based on the latest Docker snapshot. Exit codes and restart counters describe this container’s
        lifetime.
      </p>
      <div className="zflex">
        <a href="#/operations/ports">{ports.length} non-loopback bindings</a>
        <a href="#/update-center">{checks.length} failed image checks</a>
        <button onClick={() => set(!advice)}>{advice ? 'Hide guidance' : 'Show guidance'}</button>
      </div>
      {data.warnings?.map((w) => (
        <p className="error" key={w}>
          {w}
        </p>
      ))}
      {items
        .filter((d) => d.alert || advice)
        .map((d) => (
          <a className="zline" key={d.c.id + d.issue} href={detail(d.c, d.tab)}>
            <b className={d.alert ? 'zbad' : ''}>{d.issue}</b>
            <span>
              {d.c.name}
              <small>{d.note}</small>
            </span>
            <ChevronRight />
          </a>
        ))}
      {!data.warnings?.length && !items.some((d) => d.alert) && (
        <p>No current health or exit failures detected.</p>
      )}
      <h3>Docker storage</h3>
      {!error && !result && <small>Reading Docker disk usage…</small>}
      {error ||
        result?.map((r) => (
          <a href="#/host" className="zline" key={r.Type}>
            <b>{r.Type}</b>
            <span>
              {r.Size} · {r.Reclaimable} reclaimable
            </span>
            <ChevronRight />
          </a>
        ))}
    </>
  )
}
function Ports({ data }: { data: Snapshot }) {
  const [q, set] = useState(''),
    [proto, protocol] = useState('any')
  const entries = portBindings(data.containers).filter((p) => proto === 'any' || p.protocol === proto)
  const number = /^\d+$/.test(q) ? Number(q) : undefined
  const rows = entries.filter((p) =>
    number !== undefined
      ? p.host === number
      : [p.addr, p.c.name, p.port, p.host, p.protocol].join(' ').toLowerCase().includes(q.toLowerCase()),
  )
  return (
    <>
      <p>
        Search Docker bindings by container or IP. Enter a number to check an exact host port. Host processes
        and host networking are outside this inventory.
      </p>
      <div className="zflex">
        <input
          aria-label="Find host port"
          placeholder="8080 or container name"
          value={q}
          onChange={(e) => set(e.target.value.trimStart())}
        />
        <select aria-label="Protocol" value={proto} onChange={(e) => protocol(e.target.value)}>
          {['any', 'tcp', 'udp', 'sctp'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      {number !== undefined && (
        <strong>
          {number < 1 || number > 65535
            ? 'Use a port between 1 and 65535'
            : rows.some((r) => r.active)
              ? 'In use by Docker'
              : rows.length
                ? 'Configured on an inactive container'
                : 'No matching Docker publication'}
        </strong>
      )}
      {rows.map(({ host, port, addr, c, protocol, active }, i) => (
        <a key={i} href={detail(c)} className="zline">
          <b>
            {host || 'Dynamic'} / {protocol}
          </b>
          <span>
            {addr} → {c.name} / {port}
            <small>{active ? 'Published' : 'Configured'}</small>
          </span>
          <ChevronRight />
        </a>
      ))}
      {!rows.length && <p>No matching bindings in the current snapshot.</p>}
    </>
  )
}
function Connections({ data }: { data: Snapshot }) {
  const [id, select] = useState('')
  const c = data.containers.find((c) => c.id === id) || data.containers[0]
  if (!c) return <p>No containers available.</p>
  const peers = data.containers.filter(
    (p) =>
      p.id !== c.id &&
      ((p.stack && p.stack === c.stack) ||
        p.networks?.some((n) => c.networks?.includes(n)) ||
        p.volumes?.some((v) => c.volumes?.includes(v))),
  )
  return (
    <>
      <p>
        Explore shared storage and network membership. These connections describe Docker configuration, not
        startup order.
      </p>
      <select aria-label="Focus container" value={c.id} onChange={(e) => select(e.target.value)}>
        {data.containers.map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
          </option>
        ))}
      </select>
      <div className="zmap">
        <div>
          <small>Networks</small>
          {c.networks?.map((name) => (
            <a key={name} href={resourceHash({ op: 'resource.networks', name })}>
              {name}
            </a>
          )) || 'Unknown'}
        </div>
        <div>
          <a href={detail(c)}>{c.name}</a>
          {c.stack && <a href={resourceHash({ op: 'stack', name: c.stack })}>Stack · {c.stack}</a>}
        </div>
        <div>
          <small>Volumes</small>
          {c.volumes?.map((name) => (
            <a key={name} href={resourceHash({ op: 'resource.volumes', name })}>
              {name}
            </a>
          )) || 'Unknown'}
          {!c.volumes?.length && ' —'}
        </div>
      </div>
      <h3>Connected containers · {peers.length}</h3>
      {peers.map((p) => (
        <button key={p.id} className="zline" onClick={() => select(p.id)}>
          <b>{p.name}</b>
          <span>
            {[
              p.stack && p.stack === c.stack ? p.stack : '',
              ...(p.networks || []).filter((n) => c.networks?.includes(n)),
              ...(p.volumes || []).filter((v) => c.volumes?.includes(v)),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
          <GitFork />
        </button>
      ))}
    </>
  )
}
function Automation(p: Props) {
  const [rev, bump] = useState(0),
    [busy, lock] = useState(false),
    [error, set] = useState('')
  const { result, error: load } = useLoad(() => p.call<Status>('studio.status'), [p.call, rev])
  const [picked, choose] = useState('')
  const eligible = p.data.containers.filter(
    (c) =>
      editable(c) &&
      c.imageRef &&
      !c.imageRef.includes('@') &&
      !c.imageRef.startsWith('sha256:') &&
      !result?.rules.some((r) => r.id === c.id),
  )
  const c = eligible.find((c) => c.id === picked) || eligible[0]
  const enabled = p.context === 'default' && p.advanced
  async function run(op: string, args: Record<string, unknown>) {
    lock(true)
    set('')
    try {
      await p.call(op, args)
      p.refresh()
    } catch (e) {
      set((e as Error).message)
    } finally {
      lock(false)
      bump((n) => n + 1)
    }
  }
  return (
    <>
      <p>
        Opt in one standalone container at a time. A changed image can replace the running container. Checks
        skip stopped containers. Manage Compose services in <a href="#/stacks">Stacks</a>.
      </p>
      {(load || error) && <p className="error">{error || load}</p>}
      {result?.rules.map((r) => (
        <div className="zline" key={r.id}>
          <b>
            {r.name}
            <small>{r.image}</small>
          </b>
          <span>
            {r.status}
            <small>
              Every {r.hours}h · Next {formatDate(r.next)} ·{' '}
              {r.backup ? 'With volume snapshots' : 'Without volume snapshots'}
            </small>
          </span>
          <div className="zflex">
            <button disabled={busy || !enabled} onClick={() => run('studio.checkNow', { id: r.id })}>
              Check &amp; apply
            </button>
            <button
              disabled={busy || !enabled}
              onClick={() => run('studio.automate', { id: r.id, hours: 0 })}
            >
              Disable
            </button>
          </div>
        </div>
      ))}
      {!enabled ? (
        <p>Requires unrestricted editing on the default environment.</p>
      ) : !c ? (
        <p>No additional eligible standalone containers.</p>
      ) : (
        <form
          className="zstack"
          key={c.id}
          onSubmit={(e) => {
            e.preventDefault()
            const f = new FormData(e.currentTarget)
            run('studio.automate', {
              id: c.id,
              image: c.imageRef,
              confirm: f.get('confirm'),
              hours: Number(f.get('hours')),
              backup: f.has('backup'),
            })
          }}
        >
          <h3>New update rule</h3>
          <div className="zflex">
            <label>
              Container
              <select value={c.id} onChange={(e) => choose(e.target.value)}>
                {eligible.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.imageRef}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Interval in hours
              <input name="hours" defaultValue="24" type="number" min="1" max="720" required />
            </label>
          </div>
          <label>
            <input type="checkbox" name="backup" defaultChecked /> Back up Docker volumes before replacing.
            Bind mounts are excluded.
          </label>
          <small>
            New images inherit the current permissions, devices and mounts. Only automate trusted tags. Live
            backups may require application-specific recovery. Replacing a container discards writable layer
            changes. Rollback cannot undo database migrations.
          </small>
          <label>
            Type {c.name} to authorize recurring updates
            <input required autoComplete="off" name="confirm" />
          </label>
          <button className="primary" disabled={!result || busy}>
            Enable updates
          </button>
        </form>
      )}
      <a href="#/containers/recovery">Container recovery points →</a>
    </>
  )
}
function Notifications({ read, ack, data }: Props) {
  const [only, filter] = useState(false)

  const rows = data.events.filter(
    (e) => !only || !e.success || e.exitCode || e.op.includes('unhealthy') || e.op.includes('oom'),
  )
  return (
    <>
      <div className="zflex">
        <button onClick={() => filter(!only)}>{only ? 'All events' : 'Failures & alerts'}</button>
        <button onClick={() => ack(Math.floor(Date.now() / 1000))}>Mark all read</button>
      </div>
      {data.warnings?.map((w) => (
        <p className="error" key={w}>
          {w}
        </p>
      ))}
      {rows.map((event, i) => {
        const c = data.containers.find((c) => c.id === event.resourceId)
        return (
          <a key={i} href={c ? detail(c, 'Logs') : '#/activity'} className="zline">
            <b className={!event.success ? 'zbad' : ''}>
              {event.time > read ? '● ' : ''}
              {event.op}
            </b>
            <span>
              {event.target}
              <small>
                {event.user} · {formatDate(event.time)}{' '}
                {event.exitCode != null ? ' · Exit ' + event.exitCode : ''}
              </small>
            </span>
            <ChevronRight />
          </a>
        )
      })}
      {!rows.length && <p>No matching recent events.</p>}
      <a href="#/audit-log">Open audit log →</a>
    </>
  )
}
export function TaskIndicator({ scope }: { scope: string }) {
  const active = useTasks(scope).filter((t) => !t.end && !t.deployment)
  return active.length ? (
    <a className="ztask" href="#/operations/tasks">
      <Activity />
      {active.length} active · {active[0].op} · {active[0].status}
    </a>
  ) : null
}
function Tasks({ scope }: { scope: string }) {
  const rows = useTasks(scope)
  const time = useTaskClock(rows.some((r) => !r.end))
  return (
    <>
      <p>
        Operations submitted in this tab, including transfers. The server audit log retains recorded actions
        after reload.
      </p>
      <div className="zflex">
        <button onClick={() => clearTasks(scope)}>Clear completed</button>
        <a href="#/audit-log">Audit log</a>
      </div>
      {rows.map((r) => (
        <div key={r.id} className="zline">
          <b>
            {r.deployment?.stack || r.op}
            {r.deployment?.stack && <small>{r.op}</small>}
          </b>
          <span>
            {r.status}
            <small>{new Date(r.start).toLocaleString()}</small>
          </span>
          {(Math.max(0, (r.end ?? time) - r.start) / 1000).toFixed(1)} s
        </div>
      ))}
      {!rows.length && <p>No tasks yet.</p>}
    </>
  )
}
export function CommandPreview({ c }: { c: Container }) {
  const [cmd, set] = useState('inspect')
  if (!/^[a-f0-9]{64}$/.test(c.id)) return null
  const commands = [
    'inspect',
    'logs --tail 200',
    'stats --no-stream',
    'top',
    ...(!c.protected ? ['start', 'stop', 'restart', 'pause', 'unpause'] : []),
  ]
  return (
    <details className="command-preview">
      <summary>
        <Terminal />
        Command preview
      </summary>
      <div className="col">
        <p className="muted">
          Docker CLI equivalent for the selected action in the current context. Preview only.
        </p>
        <select aria-label="Docker action" value={cmd} onChange={(e) => set(e.target.value)}>
          {commands.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <pre>
          docker {cmd} {c.id}
        </pre>
      </div>
    </details>
  )
}
type Point = {
  time: number
  cpu: number | null
  memory: number | null
  rx: number | null
  tx: number | null
  restarts: number | null
  running: boolean
  unhealthy: boolean
}
type Chart = {
  points: Point[]
  events: { time: number; op: string }[]
  bucket: number
  start: number
  end: number
}
export function HistoryPanel({ c, call }: { c: Container; call: Call }) {
  const [days, range] = useState(1),
    [rev, reload] = useState(0)
  const { result, error } = useLoad(
    () => call<Chart>('studio.history', { id: c.id, days }),
    [c.id, days, rev, call],
  )
  const points = result?.points || []
  const [hover, pick] = useState<number>()
  const current = points[hover ?? -1] || points.at(-1)
  function draw(key: 'cpu' | 'memory') {
    const peak = Math.max(1, ...points.map((p) => p[key] ?? 0))
    const format = (n: number) => (key === 'cpu' ? n.toFixed(1) + '%' : bytes(n))
    return (
      <div>
        <small>
          {key === 'cpu' ? 'CPU' : 'Memory'} · peak {points.some((p) => p[key] != null) ? format(peak) : '—'}
        </small>
        <svg
          role="img"
          aria-label={key + ' history'}
          viewBox="0 0 480 80"
          preserveAspectRatio="none"
          className="zplot"
        >
          {result &&
            points.map((p, i) => {
              const x = ((p.time - result.start) / (result.end - result.start)) * 476
              const h = p[key] === null ? 0 : Math.max(1, (p[key] * 74) / peak)
              return (
                <g key={p.time} onMouseEnter={() => pick(i)}>
                  <rect x={x} y={0} width={4} height={80} fill="transparent" />
                  <rect
                    x={x}
                    y={78 - h}
                    width={days === 0 ? 5 : 1.75}
                    height={h}
                    fill={
                      p.unhealthy
                        ? '#fb8697'
                        : p === current
                          ? '#f0e2ff'
                          : key === 'cpu'
                            ? '#ad85ff'
                            : '#55ccc3'
                    }
                  />
                </g>
              )
            })}
        </svg>
      </div>
    )
  }
  return (
    <section className="panel ztool">
      <div className="zflex">
        <h2>Recorded history</h2>
        <select
          aria-label="History window"
          value={days}
          onChange={(e) => {
            range(Number(e.target.value))
            pick(undefined)
          }}
        >
          {['1 hour', '24 hours', '7 days', '30 days'].map((s, i) => (
            <option key={s} value={[0, 1, 7, 30][i]}>
              {s}
            </option>
          ))}
        </select>
        <button onClick={() => reload((v) => v + 1)}>Refresh history</button>
      </div>
      {error ? (
        <p className="error">{error}</p>
      ) : !result ? (
        'Loading…'
      ) : !current ? (
        <p>
          No samples yet for this Docker ID. Monitoring runs in the background on configured environments.
        </p>
      ) : (
        <>
          <div className="zplots">
            {draw('cpu')}
            {draw('memory')}
          </div>
          <small>
            Peaks per {result.bucket}s · {formatDate(current.time)} ·{' '}
            {current.running ? 'Running' : 'Stop recorded'} · Restarts {current.restarts ?? '—'} · RX{' '}
            {current.rx == null ? '—' : bytes(current.rx)} · TX {current.tx == null ? '—' : bytes(current.tx)}
          </small>
        </>
      )}
      {!!result?.events.length && (
        <details>
          <summary>Recent Docker events · {result.events.length}</summary>
          {result.events.map((e, i) => (
            <a
              key={i}
              className="zline"
              href={resourceHash({ op: 'detail', container: c, tab: 'Logs', since: e.time - 60 })}
            >
              {formatDate(e.time)}
              <span>{e.op}</span>Logs
            </a>
          ))}
        </details>
      )}
    </section>
  )
}
