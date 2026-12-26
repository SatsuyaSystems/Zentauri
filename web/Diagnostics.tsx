import { RegistryPermissions } from './RegistryPermissions'
import { RegistryActions, RegistryIcon } from './RegistryActions'
import { imagesFromRegistry, registryCatalog } from './registryCatalog'
import { useState, useRef, useEffect, type ReactNode } from 'react'
import {
  Activity,
  ArrowUpRight,
  HardDrive,
  Archive,
  ArrowDown,
  ArrowUp,
  Box,
  Cable,
  Clock,
  Cpu,
  Database,
  Download,
  FileText,
  FolderOpen,
  Layers,
  MemoryStick,
  Network,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react'
import { bytes, formatDate, type Snapshot, type Container } from './model'
import { storageRoute } from './Storage'
import { AppIcon, CopyText, Empty, IconButton, Loading, SearchBox, Select } from './ui'
import { resourceHash, editable } from './resourceRoutes'
import { ResourcePage } from './ResourcePage'
import type { Call, Open } from './Resources'

import { reference } from './imageReferences'
function Data({ items }: { items: Record<string, ReactNode> }) {
  return (
    <dl>
      {Object.entries(items).map(([field, value]) => (
        <div key={field}>
          <dt>{field}</dt>
          <dd>{value === null || value === undefined || value === '' ? '—' : value}</dd>
        </div>
      ))}
    </dl>
  )
}
function Link({ kind, name }: { kind: string; name: string }) {
  return (
    <a className="container-stack" href={resourceHash({ op: 'resource.' + kind, name })}>
      {name}
    </a>
  )
}
type HealthCheck = { Start: string; End: string; ExitCode: number }
type Inspect = {
  State?: {
    Status: string
    ExitCode: number
    StartedAt: string
    FinishedAt: string
    Pid: number
    OOMKilled: boolean
    Health?: { Status: string; FailingStreak: number; Log: HealthCheck[] }
  }
  Config?: {
    User?: string
    Hostname: string
    Env?: string[]
    WorkingDir: string
    Tty: boolean
    OpenStdin: boolean
    StdinOnce: boolean
    Labels?: string[]
    StopSignal?: string
  }
  NetworkSettings?: {
    Networks?: Record<
      string,
      {
        IPAddress: string
        MacAddress: string
        Gateway: string
        GlobalIPv6Address: string
        DNSNames?: string[]
      }
    >
    Ports?: Record<string, { HostIp: string; HostPort: string }[] | null>
  }
  HostConfig?: {
    NetworkMode: string
    RestartPolicy?: { Name: string }
    Memory: number
    NanoCpus: number
    CpuQuota?: number
    CpuPeriod?: number
    PidsLimit: number
    Runtime: string
    Privileged: boolean
    ReadonlyRootfs: boolean
    LogConfig?: { Type: string }
    Devices?: { PathInContainer: string; CgroupPermissions: string }[]
    DeviceRequests?: { Driver: string; Count: number; DeviceIDs?: string[]; Capabilities: string[][] }[]
  }
  Mounts?: { Name?: string; Type: string; Destination: string; RW: boolean }[]
  RestartCount?: number
  Image?: string
}
function date(value?: string) {
  return value && !value.startsWith('0001') ? new Date(value).toLocaleString('en-GB') : '—'
}
function yes(b?: boolean) {
  return b === undefined ? 'Unknown' : b ? 'Yes' : 'No'
}
type FactsProps = { c: Container; data: Snapshot; advanced: boolean; call: Call; open: Open }
export function ContainerFacts({ c, data, call, open, advanced }: FactsProps) {
  const [info, set] = useState<Inspect>()
  const [error, warn] = useState('')
  const [epoch, reload] = useState(0)
  useEffect(() => {
    let active = true
    call<{ text: string }>('container.inspect', { id: c.id })
      .then((r) => {
        if (active) {
          set(JSON.parse(r.text))
          warn('')
        }
      })
      .catch((e) => {
        if (active) warn(e.message)
      })
    return () => {
      active = false
    }
  }, [c.id, c.state, call, epoch])
  if (error)
    return (
      <div role="alert" className="error">
        {error} <button onClick={() => reload((v) => v + 1)}>Retry</button>
      </div>
    )
  if (!info) return <Loading />
  const { State: s, Config: config, HostConfig: h, NetworkSettings: net } = info
  const mounts = info.Mounts || [],
    networks = Object.entries(net?.Networks || {}),
    ports = Object.entries(net?.Ports || {})
  const health = s?.Health
  const cores = h?.NanoCpus
    ? h.NanoCpus / 1e9
    : h?.CpuQuota && h.CpuQuota > 0
      ? h.CpuQuota / (h.CpuPeriod || 100000)
      : 0
  const edit = c.stack
    ? () => open({ op: 'stack', name: c.stack })
    : () => open({ op: 'workload.edit', container: c })
  const controls = advanced && !c.protected
  if (!s) return null
  return (
    <section className="runtime-section" aria-label="Runtime and connections">
      <div className="row spread">
        <h2>Runtime &amp; connections</h2>
        <IconButton label="Refresh container details" onClick={() => reload((v) => v + 1)}>
          <RefreshCw />
        </IconButton>
      </div>
      <div className="container-facts diagnostic-facts paired-runtime">
        <section className="panel">
          <h2>
            <Activity />
            State &amp; health
          </h2>
          <Data
            items={{
              Started: date(s.StartedAt),
              Finished: date(s.FinishedAt),
              'Process ID': s.Pid || '—',
              'Exit code': c.state === 'exited' ? s.ExitCode : '—',
              'Restart count': info.RestartCount,
              'Out of memory': yes(s.OOMKilled),
              'Health check': health?.Status || 'Not configured',
              'Failing streak': health?.FailingStreak,
              'Last failed check':
                health?.Log?.filter((ch) => ch.ExitCode !== 0)
                  .slice(-1)
                  .map((ch) => date(ch.End) + ' · exit ' + ch.ExitCode)
                  .join('') || '—',
            }}
          />
        </section>
        <section className="panel">
          <h2>
            <Cpu />
            Runtime &amp; limits
          </h2>
          <Data
            items={{
              Runtime: h?.Runtime,
              'Restart policy': h?.RestartPolicy?.Name,
              Logging: h?.LogConfig?.Type,
              'CPU limit': cores
                ? Number(cores.toPrecision(6)) + (cores === 1 ? ' core' : ' cores')
                : 'No quota',
              'Memory limit': h?.Memory ? bytes(h.Memory) : 'No limit',
              'PID limit': h?.PidsLimit && h.PidsLimit > 0 ? h.PidsLimit : 'No limit',
              'Read-only root': yes(h?.ReadonlyRootfs),
              Privileged: yes(h?.Privileged),
              'TTY / stdin': yes(config?.Tty) + ' / ' + yes(config?.OpenStdin),
            }}
          />
        </section>
        <div className="fact-column">
          <section className="panel">
            <h2>
              <Network />
              Networks
            </h2>
            {networks.map(([name, n]) => (
              <div key={name} className="diag-block">
                {data.networks.some((v) => v.name === name) ? <Link kind="networks" name={name} /> : name}
                <Data
                  items={{
                    IPv4: n.IPAddress,
                    IPv6: n.GlobalIPv6Address,
                    Gateway: n.Gateway,
                    'MAC address': n.MacAddress,
                    'DNS names': n.DNSNames?.join(', '),
                  }}
                />
              </div>
            ))}
            {!networks.length && <p>No current endpoints</p>}
            {controls && (
              <button onClick={() => open({ op: 'local.attach', container: c })}>
                <Cable />
                Manage connections
              </button>
            )}
          </section>
          <section className="panel">
            <h2>
              <Server />
              Port bindings
            </h2>
            {ports.length ? (
              <Data
                items={Object.fromEntries(
                  ports.map(([key, list]) => [
                    key,
                    list
                      ?.map(
                        (p) => (p.HostIp.includes(':') ? '[' + p.HostIp + ']' : p.HostIp) + ':' + p.HostPort,
                      )
                      .join(', ') || 'Exposed only',
                  ]),
                )}
              />
            ) : (
              <p>{c.ports || 'No published ports'}</p>
            )}
            <Data
              items={{
                Hostname: config?.Hostname,
                'Network mode': h?.NetworkMode,
                Devices:
                  h?.Devices?.map((d) => d.PathInContainer + ' (' + d.CgroupPermissions + ')').join(', ') ||
                  'None',
                'GPU / device requests':
                  h?.DeviceRequests?.map(
                    (d) =>
                      (d.Driver || 'Auto') +
                      ' · ' +
                      d.Capabilities?.flat().join(', ') +
                      ' · ' +
                      (d.DeviceIDs?.length
                        ? 'IDs ' + d.DeviceIDs.join(', ')
                        : d.Count === -1
                          ? 'All'
                          : d.Count),
                  ).join(', ') || 'None',
              }}
            />
          </section>
        </div>
        <div className="fact-column">
          <section className="panel">
            <h2>
              <Database />
              Mounts
            </h2>
            {mounts.map((m) => (
              <div key={m.Destination} className="diag-block">
                {m.Name && data.volumes.some((v) => v.name === m.Name) ? (
                  <Link kind="volumes" name={m.Name} />
                ) : (
                  m.Name || m.Type
                )}
                <Data
                  items={{
                    Target: <code>{m.Destination}</code>,
                    Access: m.RW ? 'Read / write' : 'Read only',
                  }}
                />
              </div>
            ))}
            {!mounts.length && <p>No mounts</p>}
            {controls && (c.stack || editable(c)) && (
              <button onClick={edit}>{c.stack ? 'Manage in stack' : 'Edit mounts · recreate'}</button>
            )}
          </section>
          <section className="panel">
            <h2>
              <ShieldCheck />
              Image &amp; configuration
            </h2>
            <Data
              items={{
                'Image ID': <code>{info.Image}</code>,
                'Image reference': c.imageRef || c.image,
                User: config?.User || 'Image default',
                'Working directory': config?.WorkingDir || '/',
              }}
            />
            <details className="diag-block">
              <summary>Environment · {config?.Env?.length || 0}</summary>
              {config?.Env?.map((e, i) => (
                <div key={i}>
                  <code>{e}</code>
                </div>
              ))}
            </details>
            <details className="diag-block">
              <summary>Labels · {config?.Labels?.length || 0}</summary>
              {config?.Labels?.map((label) => (
                <div key={label}>
                  <code>{label}</code>
                </div>
              ))}
            </details>
            <small>Values, process arguments and host bind paths are hidden to protect secrets.</small>
          </section>
        </div>
      </div>
    </section>
  )
}
type Measurement = {
  cpu: number
  memory: number
  limit: number
  rx: number
  tx: number
  read: number
  write: number
  pids: string
  time: number
  processes: string[][] | null
}
function Metric({
  title,
  values,
  format,
  icon,
}: {
  title: string
  values: number[]
  format: (v: number) => string
  icon: ReactNode
}) {
  const max = Math.max(...values, 1)
  const points = values
    .map((v, i) => [(100 * i) / Math.max(values.length - 1, 1), 30 - (28 * v) / max].join(','))
    .join(' ')
  return (
    <div className="panel metric-plot">
      <h2>
        {icon}
        {title}
      </h2>
      <strong>{values.length ? format(values.at(-1)!) : 'Sampling…'}</strong>
      {values.length > 1 ? (
        <svg
          viewBox="0 0 100 32"
          preserveAspectRatio="none"
          role="img"
          aria-label={title + ' · ' + values.length + ' samples'}
        >
          <polygon points={'0,32 ' + points + ' 100,32'} fill="currentColor" opacity=".12" />
          <polyline
            points={points}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ) : (
        <div className="metric-wait">Waiting for the next sample</div>
      )}
    </div>
  )
}
export function Statistics({ c, call, demo }: { c: Container; call: Call; demo: boolean }) {
  const [history, set] = useState<Measurement[]>([])
  const [error, warn] = useState(''),
    [rate, interval] = useState('3 seconds')
  const [epoch, again] = useState(0)
  useEffect(() => {
    let current = true,
      timer: number
    async function poll() {
      if (!current || c.state !== 'running') return
      try {
        if (document.hidden) return
        const sample = demo
          ? { ...c, pids: '—', processes: null, limit: 0, read: 0, write: 0, time: Date.now() }
          : await call<Measurement>('container.stats', { id: c.id })
        if (current) {
          set((v) => [...v.slice(-119), sample])
          warn('')
        }
      } catch (e) {
        if (current) warn((e as Error).message)
      } finally {
        if (current && rate !== 'Paused') timer = window.setTimeout(poll, parseInt(rate) * 1000)
      }
    }
    void poll()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [c.id, c.state, call, rate, epoch, demo])
  if (c.state !== 'running')
    return (
      <section className="panel">
        <Empty>
          Live statistics require a running container.{' '}
          <a className="action-link" href={resourceHash({ op: 'detail', container: c, tab: 'Logs' })}>
            View last logs
          </a>
        </Empty>
      </section>
    )
  const last = history.at(-1)
  function rateOf(k: 'rx' | 'tx' | 'read' | 'write') {
    return history
      .slice(1)
      .map((v, i) => (Math.max(0, v[k] - history[i][k]) * 1000) / Math.max(1, v.time - history[i].time))
  }
  const perSecond = (v: number) => bytes(v) + '/s'
  return (
    <>
      <div className="row spread">
        <div className="row">
          <Clock />
          <span>
            {history.length} samples ·{' '}
            {last ? new Date(last.time).toLocaleTimeString() : 'Waiting for Docker'}
          </span>
        </div>
        <div className="row">
          <Select
            value={rate}
            label="Refresh interval"
            change={interval}
            options={['2 seconds', '3 seconds', '5 seconds', '15 seconds', 'Paused']}
          />
          <IconButton label="Refresh statistics" onClick={() => again((v) => v + 1)}>
            <RefreshCw />
          </IconButton>
        </div>
      </div>
      {error && (
        <div className="error" role="alert">
          Live usage unavailable. {error} Previous samples remain visible.
        </div>
      )}
      {last ? (
        <>
          <div className="metrics-grid">
            <Metric
              title="CPU"
              icon={<Cpu />}
              values={history.map((s) => s.cpu)}
              format={(v) => v.toFixed(2) + '%'}
            />
            <Metric
              title={'Memory' + (last.limit ? ' / ' + bytes(last.limit) : '')}
              icon={<MemoryStick />}
              values={history.map((s) => s.memory)}
              format={bytes}
            />
            <Metric title="Network in" icon={<ArrowDown />} values={rateOf('rx')} format={perSecond} />
            <Metric title="Network out" icon={<ArrowUp />} values={rateOf('tx')} format={perSecond} />
            <Metric title="Disk read" icon={<Database />} values={rateOf('read')} format={perSecond} />
            <Metric title="Disk write" icon={<Database />} values={rateOf('write')} format={perSecond} />
          </div>
          <section className="panel">
            <div className="panel-head">
              <h2>Processes</h2>
              <small>{last.pids} tasks · up to 500 processes</small>
            </div>
            {last.processes ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {['PID', 'PPID', 'User', 'CPU %', 'RAM %', 'Elapsed', 'Command'].map((k) => (
                        <th key={k}>{k}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {last.processes.map((r, i) => (
                      <tr key={i}>
                        {[...r.slice(0, 6), r.slice(6).join(' ')].map((v, j) => (
                          <td key={j}>{v}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>Process list unavailable</Empty>
            )}
          </section>
        </>
      ) : (
        !error && <Loading />
      )}
    </>
  )
}

function Tree({
  value,
  field = 'Container',
  query,
  level = 0,
}: {
  value: unknown
  field?: string
  query: string
  level?: number
}) {
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
    return (
      <details open={!!query || level === 0}>
        <summary>
          {field} <small>{entries.length}</small>
        </summary>
        {entries
          .filter(
            ([k, v]) =>
              !query || k.toLowerCase().includes(query) || JSON.stringify(v).toLowerCase().includes(query),
          )
          .map(([k, v]) => (
            <Tree
              key={k}
              value={v}
              field={k}
              query={k.toLowerCase().includes(query) ? '' : query}
              level={level + 1}
            />
          ))}
      </details>
    )
  }
  return (
    <div>
      <span>{field} </span>
      <code>{JSON.stringify(value)}</code>
    </div>
  )
}
function localDate(seconds: number) {
  const d = new Date(seconds * 1000)
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}
export function DiagnosticOutput({
  c,
  tab,
  call,
  since,
  advanced,
}: {
  c: Container
  tab: string
  call: Call
  since?: number
  advanced?: boolean
}) {
  const logs = tab === 'Logs'
  const [reveal, ask] = useState(false),
    [full, disclose] = useState<string>(),
    [confirmed, enter] = useState(''),
    [pending, wait] = useState(false)
  const request = useRef(0)
  function hide() {
    request.current++
    disclose(undefined)
    enter('')
    ask(false)
    wait(false)
    search('')
  }
  useEffect(() => {
    if (!full && !pending) return
    const timeout = setTimeout(hide, 60000)
    function hidden() {
      if (document.hidden) hide()
    }
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      clearTimeout(timeout)
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', hide)
    }
  }, [full, pending])
  async function showAll() {
    if (!advanced || c.protected || confirmed !== c.name || pending) return
    const id = ++request.current
    wait(true)
    try {
      const response = await call<{ text: string }>('container.configuration', {
        id: c.id,
        confirm: confirmed,
      })
      if (id === request.current && !document.hidden) {
        disclose(JSON.stringify(JSON.parse(response.text), null, 2))
        warn('')
        search('')
      }
    } catch (e) {
      if (id === request.current) warn((e as Error).message)
    } finally {
      if (id === request.current) wait(false)
    }
  }
  const [tail, setTail] = useState('300 lines'),
    [stream, show] = useState('both'),
    [format, setFormat] = useState('Tree')
  const [from, start] = useState(since ? localDate(since) : ''),
    [to, end] = useState('')
  const [cleared, clearView] = useState<{ time: string; from: string; to: string }>()
  const [follow, watch] = useState(false),
    [timestamps, stamp] = useState(true),
    [wrap, soft] = useState(true),
    [numbers, number] = useState(false),
    [filter, limit] = useState(false)
  const [query, search] = useState(''),
    [index, move] = useState(0),
    [result, set] = useState<string>(),
    [error, warn] = useState('')
  const [revision, reload] = useState(0)
  const area = useRef<HTMLPreElement>(null),
    pinned = useRef(true)
  useEffect(() => {
    let current = true,
      timer: number
    async function read() {
      if (!current) return
      try {
        if (document.hidden && follow) return
        if (from && to && from >= to) throw new Error('End time must be after start time.')
        const response = await call<{ text: string }>(logs ? 'container.logs' : 'container.inspect', {
          id: c.id,
          ...(logs
            ? {
                tail: parseInt(tail),
                stream,
                since: cleared?.time ?? (from ? new Date(from).toISOString() : undefined),
                until: to ? new Date(to).toISOString() : undefined,
              }
            : {}),
        })
        if (current) {
          set(response.text)
          warn('')
        }
      } catch (e) {
        if (current) warn((e as Error).message)
      } finally {
        if (current && follow) timer = window.setTimeout(read, 3000)
      }
    }
    void read()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [c.id, logs, tail, follow, call, revision, from, to, stream, cleared])
  const q = query.toLowerCase()
  const output = (advanced && !c.protected ? full : undefined) ?? result
  const lines =
    output?.split('\n').map((raw, i) => ({
      i,
      text: logs && !timestamps ? raw.replace(/^\d{4}-\d{2}-\d{2}T\S+\s/, '') : raw,
    })) || []
  const matches = q ? lines.filter((row) => row.text.toLowerCase().includes(q)) : []
  const displayed = q && filter ? matches : lines,
    text = displayed.map((row) => row.text).join('\n')
  const selected = matches[index % matches.length]?.i
  useEffect(() => {
    const el = area.current
    if (!el) return
    const target = el.querySelector<HTMLElement>('mark')
    if (target) el.scrollTop = target.offsetTop - el.clientHeight / 3
    else if (follow && pinned.current) el.scrollTop = el.scrollHeight
  }, [follow, result, selected, query, filter])
  function download() {
    const url = URL.createObjectURL(new Blob([text + '\n'], { type: 'text/plain;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = c.name + (logs ? '-logs.txt' : '-inspect.json')
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  }
  const tree = !logs && format === 'Tree'
  let parsed: unknown
  if (tree && output) {
    try {
      parsed = JSON.parse(output)
    } catch {
      parsed = output
    }
  }
  return (
    <>
      {!logs && advanced && !c.protected && (
        <div className="inspection-warning">
          {!reveal ? (
            <button onClick={() => ask(true)}>
              <ShieldCheck />
              Reveal full configuration
            </button>
          ) : full ? (
            <div className="row spread">
              <strong>Unredacted · hides after 60 seconds or when you leave this tab</strong>
              <button onClick={hide}>Hide sensitive values</button>
            </div>
          ) : (
            <div className="col">
              <strong>
                This can reveal passwords, tokens, host paths and application data. Keep your screen private.
              </strong>
              <label>
                Type {c.name} to display all Docker fields for 60 seconds
                <input autoComplete="off" value={confirmed} onChange={(e) => enter(e.target.value)} />
              </label>
              <div className="row">
                <button onClick={hide}>Cancel</button>
                <button disabled={pending || confirmed !== c.name} onClick={showAll}>
                  Show all fields
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <div className="row output-tools">
        <SearchBox
          placeholder={'Search ' + tab.toLowerCase() + '…'}
          value={query}
          change={(v) => {
            move(0)
            search(v)
          }}
        />
        {!logs && (
          <Select label="Inspection view" options={['Tree', 'JSON']} value={format} change={setFormat} />
        )}
        {!tree && q && (
          <>
            <small>
              {matches.length ? (index % matches.length) + 1 + ' / ' + matches.length : 'No matching lines'}
            </small>
            <IconButton
              label="Previous match"
              disabled={!matches.length}
              onClick={() => move((index + matches.length - 1) % matches.length)}
            >
              <ArrowUp />
            </IconButton>
            <IconButton
              label="Next match"
              disabled={!matches.length}
              onClick={() => move((index + 1) % matches.length)}
            >
              <ArrowDown />
            </IconButton>
          </>
        )}
        {!full && (
          <div className="row">
            <IconButton label="Reload output" onClick={() => reload((v) => v + 1)}>
              <RefreshCw />
            </IconButton>
            <CopyText text={tree ? result || '' : text} />
            <IconButton label="Download output" disabled={!result} onClick={download}>
              <Download />
            </IconButton>
          </div>
        )}
      </div>
      {logs && (
        <>
          <div className="row log-filters">
            <label>
              From
              <input
                type="datetime-local"
                step="1"
                value={from}
                onChange={(e) => {
                  clearView(undefined)
                  start(e.target.value)
                }}
              />
            </label>
            <label>
              Until
              <input
                type="datetime-local"
                step="1"
                value={to}
                onChange={(e) => {
                  end(e.target.value)
                  watch(false)
                }}
              />
            </label>
            <Select
              label="Lines"
              value={tail}
              change={setTail}
              options={['100 lines', '300 lines', '1000 lines']}
            />
            <Select
              label="Output stream"
              value={stream}
              change={show}
              options={['both', 'stdout', 'stderr']}
            />
          </div>
          <div className="row log-options">
            <label>
              <input
                type="checkbox"
                checked={follow}
                disabled={!!to}
                onChange={(e) => {
                  pinned.current = true
                  watch(e.target.checked)
                }}
              />
              Follow
            </label>
            <label>
              <input type="checkbox" checked={timestamps} onChange={(e) => stamp(e.target.checked)} />
              Timestamps
            </label>
            <label>
              <input type="checkbox" checked={wrap} onChange={(e) => soft(e.target.checked)} />
              Wrap
            </label>
            <label>
              <input type="checkbox" checked={numbers} onChange={(e) => number(e.target.checked)} />
              Line numbers
            </label>
            <label>
              <input type="checkbox" checked={filter} onChange={(e) => limit(e.target.checked)} />
              Only matching lines
            </label>
            <button
              type="button"
              className="link"
              title="Hide older messages in this view. Docker keeps the original logs."
              onClick={() => {
                const time = new Date()
                clearView({ time: time.toISOString(), from: cleared?.from ?? from, to: cleared?.to ?? to })
                start(localDate(time.getTime() / 1000))
                end('')
                set('')
                move(0)
                pinned.current = true
              }}
            >
              Clear view
            </button>
            {cleared && (
              <button
                type="button"
                onClick={() => {
                  start(cleared.from)
                  end(cleared.to)
                  if (cleared.to) watch(false)
                  clearView(undefined)
                  set(undefined)
                  move(0)
                }}
              >
                Show history
              </button>
            )}
          </div>
        </>
      )}
      {error && (
        <div className="error" role="alert">
          {error} {follow && 'Retrying in 3 seconds.'}
        </div>
      )}
      {result === undefined ? (
        !error && <Loading />
      ) : !result ? (
        <Empty>No output for this selection</Empty>
      ) : tree ? (
        <div className="inspect-tree">
          <Tree query={q} value={parsed} />
        </div>
      ) : (
        <pre
          ref={area}
          className="log-output"
          style={{ whiteSpace: wrap ? 'pre-wrap' : 'pre' }}
          onScroll={(e) => {
            const el = e.currentTarget
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 20
          }}
        >
          {displayed.map((row) => (
            <span key={row.i} className="log-line">
              {logs && numbers && <i>{row.i + 1}</i>}
              {row.i === selected ? <mark>{row.text}</mark> : row.text}
              {'\n'}
            </span>
          ))}
        </pre>
      )}
      {!full && (
        <small>
          {logs
            ? 'Time range uses local time. TTY output is combined on stdout. Logs may contain secrets.'
            : 'Sensitive fields are omitted or redacted.'}
        </small>
      )}
    </>
  )
}

type DetailsProps = {
  permissions: boolean
  session?: { registries?: string }
  demo?: boolean
  op: string
  name: string
  data: Snapshot
  close: () => void
  open: Open
  call: Call
  admin: boolean
  advanced?: boolean
  global: boolean
  storageAccess?: boolean
  gitOnly?: boolean
}
export function InventoryDetails({
  op,
  name,
  data,
  session,
  call,
  permissions,
  global,
  demo,
  close,
  open,
  admin,
  advanced,
  storageAccess,
  gitOnly,
}: DetailsProps) {
  const kind = op.slice(9)
  const image = kind === 'images' ? data.images.find((i) => i.name === name) : undefined
  const volume = kind === 'volumes' ? data.volumes.find((v) => v.name === name) : undefined
  const network = kind === 'networks' ? data.networks.find((v) => v.name === name) : undefined
  const registry =
    kind === 'registries'
      ? registryCatalog(data.registries, session?.registries).find((r) => r.name === name)
      : undefined
  const localImages = registry ? imagesFromRegistry(data.images, name) : []
  const users = data.containers.filter((c) =>
    image
      ? c.imageId
        ? c.imageId === image.id
        : reference(c.image) === reference(name)
      : volume
        ? c.volumes?.includes(name)
        : network
          ? c.networks?.includes(name)
          : false,
  )
  const facts = image
    ? {
        'Image ID': <code>{image.id}</code>,
        Created: formatDate(image.created),
        Size: bytes(image.size),
        'Local references': data.images
          .filter((i) => i.id === image.id)
          .map((i) => (
            <div key={i.name}>
              <Link kind="images" name={i.name} />
            </div>
          )),
      }
    : volume
      ? {
          Driver: volume.driver,
          'Mount point': <code>{volume.mountpoint}</code>,
          Created: formatDate(volume.created),
          Protected: yes(!!volume.protected),
        }
      : network
        ? {
            'Network ID': <code>{network.id}</code>,
            Driver: network.driver,
            Scope: network.scope,
            'IP ranges':
              network.ipam?.map((ip, i) => (
                <div key={i}>
                  {ip.Subnet} · {ip.Gateway || 'No gateway'} {ip.IPRange}
                </div>
              )) || network.subnet,
          }
        : {
            Server: name,
            Authentication: registry?.configured
              ? demo
                ? 'Demo entry'
                : 'Docker CLI configuration'
              : 'No Docker CLI entry',
            Access: !registry?.allowed
              ? 'Blocked by server policy'
              : registry.provider
                ? 'Public images available without a login'
                : 'Shared server configuration',
            ...(registry?.provider && {
              'Example path': (
                <code>
                  {name}/{registry.provider.example}
                </code>
              ),
            }),
          }
  const usable = volume && storageAccess && !volume.protected && volume.driver === 'local'
  return (
    <ResourcePage
      title={name}
      onClose={close}
      icon={
        image ? (
          <AppIcon image={name} />
        ) : volume ? (
          <Database />
        ) : network ? (
          <Network />
        ) : registry ? (
          <RegistryIcon entry={registry} />
        ) : (
          <Server />
        )
      }
      subtitle={
        image
          ? 'Local image'
          : volume
            ? 'Volume'
            : network
              ? 'Network'
              : registry?.provider?.label || 'Registry'
      }
      actions={
        <>
          {image && global && !demo && (
            <button onClick={() => open({ op: 'local.explorer', name, imageId: image.id })}>
              <Layers />
              Explore image
            </button>
          )}
          {image && admin && !gitOnly && (
            <button
              className="primary"
              onClick={() => open({ op: 'container.create', image: name, imageId: image.id })}
            >
              <Play />
              Run
            </button>
          )}
          {image && image.id !== name && admin && (
            <button onClick={() => open({ op: 'image.pull', image: name })}>Pull</button>
          )}
          {usable && (
            <>
              <a className="action-link" href={storageRoute('files', name)}>
                <FolderOpen />
                Files
              </a>
              <a className="action-link" href={storageRoute('backups', name)}>
                <Archive />
                Backups
              </a>
            </>
          )}
          {network && global && !demo && (
            <>
              <button onClick={() => open({ op: 'local.map', name })}>
                <Network />
                Network map
              </button>
              {advanced && !['host', 'none'].includes(name) && (
                <button onClick={() => open({ op: 'local.attach', name })}>
                  <Cable />
                  Manage connections
                </button>
              )}
            </>
          )}
          {registry && global && <RegistryActions entry={registry} open={open} admin={admin} demo={demo} />}
        </>
      }
    >
      <div className="container-page">
        <div className="container-facts diagnostic-facts">
          <section className="panel">
            <h2>
              <FileText />
              Details
            </h2>
            <Data items={facts} />
          </section>
          {kind === 'registries' ? (
            <section className="panel">
              <h2>
                <Layers />
                Local images · {localImages.length}
              </h2>
              {!localImages.length && <p>No local images reference this registry.</p>}
              {localImages.map((i) => (
                <div className="diag-block" key={i.name}>
                  <Link kind="images" name={i.name} />
                </div>
              ))}
            </section>
          ) : (
            <section className="panel">
              <h2>
                <Box />
                Connected containers · {users.length}
              </h2>
              {!users.length && <p>No connections reported in this inventory.</p>}
              {users.map((c) => (
                <div className="diag-block" key={c.id}>
                  <a className="container-stack" href={resourceHash({ op: 'detail', container: c })}>
                    {c.name}
                  </a>{' '}
                  <small>
                    {c.state} · {c.id.slice(0, 12)}
                  </small>
                  {c.stack && (
                    <div>
                      <a href={resourceHash({ op: 'stack', name: c.stack })} className="container-stack">
                        {c.stack} / {c.service}
                      </a>
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}
        </div>
        {kind === 'registries' && permissions && <RegistryPermissions name={name} call={call} />}
      </div>
    </ResourcePage>
  )
}

const diskColumns = [
  ['Type', 'Resource'],
  ['TotalCount', 'Total'],
  ['Active', 'Active'],
  ['Size', 'Size'],
  ['Reclaimable', 'Reclaimable'],
] as const

export function HostPage({ data, call, demo }: { data: Snapshot; call: Call; demo: boolean }) {
  const h = data.host
  const [rows, set] = useState<Record<string, string>[]>(),
    [error, warn] = useState(''),
    [epoch, reload] = useState(0)
  useEffect(() => {
    let active = true
    if (!demo)
      call<Record<string, string>[]>('host.usage')
        .then((results) => {
          if (active) {
            set(results)
            warn('')
          }
        })
        .catch((e) => {
          if (active) warn(e.message)
        })
    return () => {
      active = false
    }
  }, [demo, call, epoch])
  return (
    <div className="container-page">
      <div
        className={
          'container-facts diagnostic-facts' +
          (Object.keys(h.plugins || {}).length === 3 ? ' paired-host' : '')
        }
      >
        <section className="panel">
          <div className="fact-heading">
            <h2>
              <Server />
              Host details
            </h2>
            {!demo && (
              <a className="action-link" href="#/host/gpus" title="GPU center and host hardware">
                GPU Center
                <ArrowUpRight />
              </a>
            )}
          </div>
          <Data
            items={{
              Hostname: h.name,
              'Operating system': h.os,
              Architecture: h.arch,
              Kernel: h.kernel,
              Processors: h.cpus,
              Memory: h.memory ? bytes(h.memory) : 'Unavailable',
              'NVIDIA runtime': (
                <span title="Direct GPU mappings can also be configured per container or Compose service. Check the device list in Overview.">
                  {h.nvidiaRuntime ? 'Registered' : 'Not reported'}
                </span>
              ),
            }}
          />
        </section>
        <section className="panel">
          <h2>
            <Box />
            Docker Engine
          </h2>
          <Data
            items={{
              Version: h.version,
              'Root directory': h.root,
              'Storage driver': h.driver,
              'Logging driver': h.logging,
              ...Object.fromEntries(
                Object.entries(h.plugins || {}).map(([k, v]) => [k + ' plugins', v?.join(', ')]),
              ),
            }}
          />
        </section>
      </div>
      <section className="panel disk-panel">
        <div className="panel-head">
          <h2>
            <HardDrive />
            Docker disk usage
          </h2>
          <div className="row">
            <a className="action-link" href="#/images">
              Manage images <ArrowUpRight />
            </a>
            <IconButton label="Refresh disk usage" onClick={() => reload((v) => v + 1)}>
              <RefreshCw />
            </IconButton>
          </div>
        </div>
        {error ? (
          <div className="error">{error}</div>
        ) : demo ? (
          <Empty>Connect Docker to read disk usage.</Empty>
        ) : !rows ? (
          <Loading />
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {diskColumns.map(([key, label]) => (
                    <th key={key} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.Type}>
                    {diskColumns.map(([key, label]) => (
                      <td key={key} data-label={label}>
                        {r[key]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
