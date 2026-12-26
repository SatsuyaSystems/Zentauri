import { useEffect, useState } from 'react'
import { Activity, Cpu, HardDrive, Microchip, Pause, Play, RefreshCw } from 'lucide-react'
import type { Call } from './Resources'
import { bytes, type Snapshot } from './model'
import { CopyText, Loading, SearchBox } from './ui'
import { ResourcePage } from './ResourcePage'
import type { Gpu, GpuResult } from './gpuOption'
import { usePreference } from './ListViews'
import './docker-v1.css'

type PCI = { address: string; id: string; vendor: string; class: string; driver?: string }
type Disk = {
  name: string
  size?: number
  model: string
  vendor: string
  readOnly: boolean
  rotational: boolean
  removable: boolean
  sector: string
}
type Hardware = { pci: PCI[]; disks: Disk[]; helper: string }
type Report = GpuResult & { session?: string }
type Metric = 'utilization' | 'used' | 'temperature' | 'power'
type Props = { data: Snapshot; call: Call; context: string; close: () => void; readOnly?: boolean }
function metric(n?: number, unit = '') {
  return n == null ? '—' : Number(n.toFixed(1)).toLocaleString() + unit
}
function Graph({
  gpu,
  history,
  keyName,
  label,
  unit,
  max,
}: {
  gpu: Gpu
  history: Gpu[]
  keyName: Metric
  label: string
  unit: string
  max?: number
}) {
  const last = gpu[keyName]
  const ceiling = max || Math.max(...history.map((g) => g[keyName] || 0), 1) * 1.1
  const points = history.map((g, i) => [
    100 * (1 - (history.length - 1 - i) / 39),
    g[keyName] == null ? undefined : Math.min(100, Math.max(0, 100 - (100 * (g[keyName] || 0)) / ceiling)),
  ])
  const paths = points
    .map(([x, y], i) => (y === undefined ? '' : (points[i - 1]?.[1] != null ? 'L' : 'M') + x + ' ' + y))
    .join(' ')
  return (
    <div className="dv-meter">
      <small>{label}</small>
      <div>
        <strong>{metric(last, unit)}</strong>
        {keyName === 'used' && gpu.total != null && <small> / {metric(gpu.total, ' MiB')}</small>}
      </div>
      {last != null ? (
        <svg preserveAspectRatio="none" viewBox="0 0 100 100" aria-label={label + ' history'} role="img">
          <path
            d="M0 25H100M0 50H100M0 75H100"
            stroke="var(--line)"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={paths}
            vectorEffect="non-scaling-stroke"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <circle cx="99" cy={points.at(-1)?.[1]} r="2" fill="currentColor" />
        </svg>
      ) : (
        <small>Metric unavailable</small>
      )}
    </div>
  )
}
function Board({ gpu, history }: { gpu: Gpu; history: Gpu[] }) {
  return (
    <section className="panel pad col">
      <div className="row tools">
        <Microchip />
        <h2>{gpu.name}</h2>
        <small>GPU {gpu.index}</small>
      </div>
      <div className="dv-charts">
        <Graph gpu={gpu} history={history} keyName="utilization" label="GPU utilization" unit="%" max={100} />
        <Graph gpu={gpu} history={history} keyName="used" label="Video memory" unit=" MiB" max={gpu.total} />
        <Graph gpu={gpu} history={history} keyName="temperature" label="Temperature" unit=" °C" max={110} />
        <Graph gpu={gpu} history={history} keyName="power" label="Power" unit=" W" max={gpu.limit} />
      </div>
      <div className="dv-facts">
        <span>
          PCI address <code>{gpu.pci}</code>
        </span>
        <span>
          Driver <code>{gpu.driver || '—'}</code>
        </span>
        <span>
          Compute capability <code>{gpu.compute || '—'}</code>
        </span>
        <span>
          Power limit <code>{metric(gpu.limit, ' W')}</code>
        </span>
      </div>
      <div className="row tools">
        <small>Device UUID</small>
        <code>{gpu.uuid}</code>
        <CopyText text={gpu.uuid} />
      </div>
    </section>
  )
}
const vendors: Record<string, string> = {
  '0x10de': 'NVIDIA',
  '0x8086': 'Intel',
  '0x1002': 'AMD',
  '0x1022': 'AMD',
  '0x144d': 'Samsung',
  '0x10ec': 'Realtek',
  '0x1af4': 'Virtio',
}
const categories: Record<string, string> = {
  '01': 'Storage',
  '02': 'Network',
  '03': 'Display',
  '04': 'Multimedia',
  '05': 'Memory',
  '06': 'Bridge',
  '07': 'Communication',
  '0c': 'Serial bus',
  '12': 'Accelerator',
}
function HardwareTables({ hardware }: { hardware: Hardware }) {
  const [query, filter] = useState('')
  const entries = hardware.pci
    .map((p) => [
      p.address,
      categories[p.class.slice(2, 4)] || p.class,
      vendors[p.vendor] || p.vendor,
      p.vendor + ':' + p.id,
      p.driver || '—',
    ])
    .filter((v) => v.join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <>
      <section className="panel pad col">
        <h2 className="row">
          <HardDrive /> Disks · {hardware.disks.length}
        </h2>
        <div className="dv-list">
          {hardware.disks.map((d) => (
            <div key={d.name} className="dv-meter">
              <strong>{[d.vendor, d.model].filter(Boolean).join(' ') || d.name}</strong>
              <code>/dev/{d.name}</code>
              <span>
                {d.size != null ? bytes(d.size) : '—'} · {d.rotational ? 'Rotational' : 'Non-rotational'}
              </span>
              <small>
                {d.sector || 'Unknown'} byte sectors · {d.readOnly ? 'Read only' : 'Writable'}{' '}
                {d.removable ? '· Removable' : ''}
              </small>
            </div>
          ))}
        </div>
        {!hardware.disks.length && <p>No disks visible through Linux sysfs.</p>}
      </section>
      <section className="panel pad col">
        <div className="row tools">
          <h2 className="row">
            <Cpu /> PCI devices · {hardware.pci.length}
          </h2>
          <SearchBox placeholder="Filter by address, vendor or driver…" value={query} change={filter} />
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {['Address', 'Class', 'Vendor', 'Vendor / device ID', 'Driver'].map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {entries.map((row) => (
                <tr key={row[0]}>
                  {row.map((v, i) => (
                    <td key={i}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!entries.length && <p>No matching PCI devices.</p>}
        <small>
          Only devices visible in this service’s Linux sysfs are listed. Virtual hardware can appear here.
        </small>
      </section>
    </>
  )
}

export function GpuCenter({ call, data, context, close, readOnly }: Props) {
  const [pinned, pin] = usePreference('gpu-tile:' + context, false)
  const [hardware, setHardware] = useState<Hardware>()
  const [report, setReport] = useState<Report>()
  const [series, append] = useState<Record<string, Gpu[]>>({})
  const [paused, pause] = useState(false)
  const [version, refresh] = useState(0)
  const [error, warn] = useState(''),
    [deviceErr, fail] = useState(''),
    [testErr, reject] = useState('')
  const [busy, wait] = useState(false),
    [mode, choose] = useState(data.host.nvidiaRuntime ? 'runtime' : 'direct')
  const [approved, approve] = useState(false)
  useEffect(() => {
    let live = true
    void call<Hardware>('local.hardware')
      .then((v) => {
        if (live) {
          setHardware(v)
          fail('')
        }
      })
      .catch((e) => {
        if (live) fail(e.message)
      })
    return () => {
      live = false
    }
  }, [call, version, context])
  useEffect(() => {
    let live = true,
      timer: number
    async function read() {
      try {
        const data = await call<Report>('local.gpus')
        if (!live) return
        warn('')
        setReport(data)
        append((all) =>
          Object.fromEntries(data.gpus.map((g) => [g.uuid, [...(all[g.uuid] || []).slice(-39), g]])),
        )
        if (!paused && (data.running || data.source === 'native')) timer = window.setTimeout(read, 3000)
      } catch (e) {
        if (live) {
          setReport(undefined)
          warn((e as Error).message)
        }
      }
    }
    void read()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [call, version, paused, context])
  async function test() {
    if (busy || readOnly || (!report?.running && !approved)) return
    wait(true)
    reject('')
    try {
      if (report?.running) await call('local.gpuStop', { session: report.session })
      else await call('local.gpuTest', { mode, confirm: 'TEST GPU' })
      approve(false)
      pause(false)
      append({})
      refresh((i) => i + 1)
    } catch (e) {
      reject((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <ResourcePage
      title="GPU Center"
      subtitle={context + ' · Local Linux hardware'}
      onClose={() => !busy && close()}
      wide
      icon={<Activity />}
      actions={
        <>
          <label className="check">
            <input type="checkbox" checked={pinned} onChange={(e) => pin(e.target.checked)} />
            Show on dashboard
          </label>
          <button disabled={busy} onClick={() => pause(!paused)}>
            {paused ? <Play /> : <Pause />}
            {paused ? 'Resume' : 'Pause'} samples
          </button>
          <button disabled={busy} onClick={() => refresh((i) => i + 1)}>
            <RefreshCw />
            Refresh
          </button>
        </>
      }
    >
      <div className="dv-page col">
        <div className="row tools">
          <strong>NVIDIA devices · {report?.gpus.length ?? '—'}</strong>
          <small>
            {data.host.nvidiaRuntime ? 'NVIDIA runtime registered' : 'No NVIDIA runtime reported'} ·{' '}
            {report?.running
              ? 'Isolated test · ' + report.source
              : report?.source === 'native'
                ? 'Native driver'
                : 'Driver inventory'}
          </small>
          <small>{paused ? 'Samples paused' : 'Up to 40 samples · 3 s interval'}</small>
        </div>
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : !report ? (
          <Loading />
        ) : (
          report.gpus.map((gpu) => <Board key={gpu.uuid} gpu={gpu} history={series[gpu.uuid] || []} />)
        )}
        {report?.status && <div className="notice">{report.status}</div>}
        {hardware && !readOnly && (
          <section className="panel pad col">
            <h2>Isolated device test</h2>
            <small>
              Run nvidia-smi in a temporary container without networking or elevated privileges. This checks
              device visibility and metrics. It does not execute a CUDA workload. The helper stops after two
              minutes, even if you leave.
            </small>
            {report?.running ? (
              <div className="row tools">
                <strong role="status">
                  {report.gpus.length ? 'GPU access verified' : 'Waiting for the driver'} · {report.seconds} s
                  remaining
                </strong>
                <button onClick={test} disabled={busy}>
                  Stop test
                </button>
              </div>
            ) : (
              <>
                <div className="row tools">
                  <label>
                    Access method
                    <select
                      value={mode}
                      disabled={busy}
                      onChange={(e) => {
                        choose(e.target.value)
                        approve(false)
                      }}
                    >
                      <option value="runtime">Docker GPU runtime · all devices</option>
                      <option value="direct">NVIDIA direct · GPU 0</option>
                    </select>
                  </label>
                </div>
                {mode === 'direct' && (
                  <small>
                    Shares three NVIDIA device nodes with read/write access and four read-only driver files on
                    a compatible Linux x86-64 host. No host directories are mounted.
                  </small>
                )}
                <small>Required local image · no automatic pull</small>
                <div className="row tools">
                  <code>{hardware.helper}</code>
                  <CopyText text={hardware.helper} />
                </div>
                <label className="check">
                  <input type="checkbox" checked={approved} onChange={(e) => approve(e.target.checked)} />
                  Allow this temporary container to access the selected GPU devices.
                </label>
                <div>
                  <button className="primary" onClick={test} disabled={busy || !approved}>
                    <Play />
                    Start device test
                  </button>
                </div>
              </>
            )}
            {testErr && (
              <div role="alert" className="error">
                {testErr}
              </div>
            )}
          </section>
        )}
        {deviceErr && deviceErr !== error && <div className="error">{deviceErr}</div>}
        {hardware && <HardwareTables hardware={hardware} />}
      </div>
    </ResourcePage>
  )
}

/** Live samples are requested only after the visitor opts in for this tab. */
export function GpuTile({
  call,
  open,
  context,
}: {
  call: Call
  open: import('./Resources').Open
  context: string
}) {
  const [pinned] = usePreference('gpu-tile:' + context, false)
  const [active, enable] = useState(false)
  const [result, show] = useState<GpuResult>()
  const [error, warn] = useState('')
  useEffect(() => {
    enable(false)
    show(undefined)
    warn('')
  }, [context])
  useEffect(() => {
    if (!active) return
    let live = true,
      timer: number
    async function read() {
      try {
        const data = await call<GpuResult>('local.gpus')
        if (!live) return
        show(data)
        warn('')
        if (data.running || data.source === 'native') timer = window.setTimeout(read, 5000)
      } catch (e) {
        if (live) warn((e as Error).message)
      }
    }
    void read()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [active, call, context])
  if (!pinned) return null
  return (
    <section className="panel pad dv-page col">
      <div className="row tools">
        <Microchip />
        <h2>GPU activity</h2>
        <button className="link" onClick={() => open({ op: 'local.gpus' })}>
          GPU Center
        </button>
      </div>
      {active ? (
        error ? (
          <small>{error}</small>
        ) : !result ? (
          <Loading />
        ) : (
          <>
            {result.gpus.map((g) => (
              <div key={g.uuid} className="col">
                <strong>{g.name}</strong>
                <small>
                  Load {metric(g.utilization, '%')} · {metric(g.used, ' MiB')} ·{' '}
                  {metric(g.temperature, ' °C')}
                </small>
                {g.utilization != null && <progress value={g.utilization} max={100} />}
              </div>
            ))}
            {result.status && <small>{result.status}</small>}
          </>
        )
      ) : (
        <small>Show live readings while the dashboard is open.</small>
      )}
      <div>
        <button
          onClick={() => {
            enable(!active)
            show(undefined)
            warn('')
          }}
        >
          {active ? 'Pause metrics' : 'Show live metrics'}
        </button>
      </div>
    </section>
  )
}
