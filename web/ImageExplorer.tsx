import { useEffect, useState } from 'react'
import { Layers, ShieldCheck } from 'lucide-react'
import type { Call, Open, DialogState } from './Resources'
import { bytes, type Snapshot } from './model'
import { ResourcePage } from './ResourcePage'
import { Loading, CopyText, SearchBox } from './ui'
import { useStackNavigation } from './stackNavigation'
import './docker-v1.css'

type Availability = { installed: boolean; database: boolean; updated?: string; ready: boolean }
type Finding = { id: string; severity: string; package: string; installed: string; fixed: string }
type Report = {
  id: string
  counts: Record<string, number>
  total: number
  findings: Finding[]
  targets: number
  updated: string
}
type Command = { executable: string; arguments: number }
type Step = { size?: number; step: string; created: string }
type Detail = {
  id: string
  size: number
  os: string
  architecture: string
  variant?: string
  created: string
  layers?: string[]
  entrypoint?: Command
  command?: Command
  user?: string
  ports: string[]
  volumes: string[]
  labels: string[]
  environment: string[]
  history: Step[]
  historyAvailable: boolean
}
type Props = {
  call: Call
  data: Snapshot
  context: string
  dialog: DialogState
  close: () => void
  readOnly?: boolean
}
function useScanner(call: Call, context: string) {
  const [state, set] = useState<Availability>(),
    [error, warn] = useState('')
  useEffect(() => {
    let live = true
    set(undefined)
    warn('')
    void call<Availability>('local.scannerStatus')
      .then((v) => {
        if (live) set(v)
      })
      .catch((e) => {
        if (live) warn(e.message)
      })
    return () => {
      live = false
    }
  }, [call, context])
  const status =
    error ||
    (!state
      ? 'Checking local scanner…'
      : !state.installed
        ? 'Trivy is not installed'
        : !state.database
          ? 'Offline database unavailable'
          : state.ready
            ? 'Available for offline scans'
            : 'Offline scan unavailable on this platform')
  return { state, status }
}
export function ScannerStatus({ call, open, context }: { call: Call; open: Open; context: string }) {
  const { status, state } = useScanner(call, context)
  return (
    <>
      <strong>{status}</strong>
      <small>
        {state?.updated ? 'Database · ' + state.updated : 'Optional local scanner · no automatic uploads'}
      </small>
      <div>
        <button onClick={() => open({ op: 'local.explorer' })}>Image Explorer</button>
      </div>
    </>
  )
}
function Scanner({
  call,
  context,
  id,
  readOnly,
}: {
  call: Call
  context: string
  id: string
  readOnly?: boolean
}) {
  const { state, status } = useScanner(call, context)
  const [busy, wait] = useState(false),
    [error, warn] = useState('')
  const [result, show] = useState<Report>()
  const [severity, choose] = useState('All'),
    [query, filter] = useState('')
  const navigation = useStackNavigation(busy, busy, {
    title: 'Image scan in progress',
    message: 'Wait for the local scanner to finish before leaving this page.',
  })
  const findings = result?.findings.filter(
    (v) =>
      (severity === 'All' || severity === v.severity) &&
      (v.id + ' ' + v.package).toLowerCase().includes(query.trim().toLowerCase()),
  )
  async function scan() {
    if (readOnly || busy || !state?.ready) return
    wait(true)
    warn('')
    show(undefined)
    try {
      const report = await call<Report>('local.scanImage', { imageId: id, confirm: id })
      if (report.id !== id) throw new Error('Scan result belongs to a different image.')
      show(report)
      choose('All')
      filter('')
    } catch (e) {
      warn((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="panel pad col">
      {navigation.confirmation}
      <h2 className="row">
        <ShieldCheck />
        Local vulnerability scan
      </h2>
      <strong>{status}</strong>
      {state?.updated && <small>Database updated · {state.updated}</small>}
      {state?.ready ? (
        <>
          <small>
            Scan a temporary Docker save archive on this server with Trivy. Package checks use the installed
            offline database. Allow free disk space for the archive and extracted files. No image upload or
            automatic database updates.
          </small>
          {!readOnly ? (
            <div>
              <button disabled={busy} onClick={scan}>
                {busy ? 'Exporting and scanning…' : 'Scan selected image'}
              </button>
            </div>
          ) : (
            <small>Scanning requires advanced Docker access.</small>
          )}
        </>
      ) : (
        state && (
          <small>
            Install a compatible local Trivy executable and offline database on the Zentauri server. See
            docs/docker-v1.md for setup.
          </small>
        )
      )}
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {result && (
        <>
          <strong role="status">
            {result.total} findings · {result.targets} package reports
          </strong>
          <small>
            No findings does not establish that the image is safe. Results depend on database age, platform
            and supported packages.
          </small>
          {result.total > 0 && (
            <>
              <div className="row tools">
                <select aria-label="Severity" value={severity} onChange={(e) => choose(e.target.value)}>
                  <option value="All">All severities</option>
                  {Object.entries(result.counts).map(([name, n]) => (
                    <option key={name} value={name}>
                      {name} · {n}
                    </option>
                  ))}
                </select>
                <SearchBox placeholder="Vulnerability ID or package…" value={query} change={filter} />
              </div>
              {result.total > result.findings.length && (
                <small>Filtering the first {result.findings.length} findings in severity order.</small>
              )}
              <div className="table-wrap dv-history">
                <table>
                  <thead>
                    <tr>
                      {['Severity', 'Vulnerability', 'Package', 'Installed', 'Fix available'].map((k) => (
                        <th key={k}>{k}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {findings?.map((row, i) => (
                      <tr key={i}>
                        <td>{row.severity}</td>
                        <td>{row.id}</td>
                        <td>{row.package}</td>
                        <td>{row.installed}</td>
                        <td>{row.fixed || 'Unknown'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}
const displayCommand = (value?: Command) =>
  !value ? '—' : value.executable + (value.arguments ? ' · ' + value.arguments + ' hidden arguments' : '')
function fields(v: Detail) {
  return {
    Platform: [v.os, v.architecture, v.variant].filter(Boolean).join('/'),
    Created: v.created,
    Size: bytes(v.size),
    'Default user': v.user || 'Image default',
    Entrypoint: displayCommand(v.entrypoint),
    'Default command': displayCommand(v.command),
    'Exposed ports': v.ports.join(', '),
    'Volume targets': v.volumes.join(', '),
    'Environment keys': v.environment.join(', '),
    'Label keys': v.labels.join(', '),
  }
}
function useImage(call: Call, id: string) {
  const [data, set] = useState<Detail>()
  const [error, warn] = useState('')
  useEffect(() => {
    let live = true
    set(undefined)
    warn('')
    if (id)
      void call<Detail>('local.explore', { imageId: id })
        .then((v) => {
          if (live) set(v)
        })
        .catch((e) => {
          if (live) warn(e.message)
        })
    return () => {
      live = false
    }
  }, [id, call])
  return { info: data?.id === id ? data : undefined, error }
}
function Compare({ left, right }: { left: Detail; right?: Detail }) {
  const a = fields(left),
    b = right && fields(right)
  const layers = left.layers || [],
    other = right?.layers || []
  const [only, toggle] = useState(false)
  const [tab, select] = useState('Metadata')
  const common = layers.filter((id) => other.includes(id)).length
  const entries = Object.entries(a).filter(([k, v]) => !b || !only || b[k as keyof typeof b] !== v)
  return (
    <section className="panel pad col">
      <div className="row tools">
        {['Metadata', 'Filesystem layers', 'Build history'].map((v) => (
          <button
            key={v}
            className={v === tab ? 'primary' : ''}
            aria-pressed={tab === v}
            onClick={() => select(v)}
          >
            {v}
          </button>
        ))}
      </div>
      {tab === 'Metadata' ? (
        <>
          <small>
            Only executable names, argument counts and keys are shown. Hidden values may differ even when
            these summaries match.
          </small>
          {right && (
            <label className="check">
              <input type="checkbox" checked={only} onChange={(e) => toggle(e.target.checked)} />
              Show changed fields only
            </label>
          )}
          <div className="dv-diff">
            {entries.map(([key, value]) => {
              const second = b?.[key as keyof typeof a]
              return (
                <div key={key} className={b && value !== second ? 'dv-changed' : ''}>
                  <small>{key}</small>
                  <div style={{ gridTemplateColumns: b ? 'repeat(2,minmax(0,1fr))' : 'minmax(0,1fr)' }}>
                    <code>{value || '—'}</code>
                    {b && <code>{second || '—'}</code>}
                  </div>
                </div>
              )
            })}
            {!entries.length && <p>No differences in the displayed fields.</p>}
          </div>
        </>
      ) : tab === 'Filesystem layers' ? (
        <>
          <small>
            Uncompressed layer digests, base first. Build history lists sizes separately because metadata
            steps need no filesystem layer.
          </small>
          {right && (
            <strong>
              {common} shared · {layers.length - common} only in A · {other.length - common} only in B ·{' '}
              {right.size > left.size ? '+' : '−'}
              {bytes(Math.abs(right.size - left.size))}
            </strong>
          )}
          <div className="dv-list">
            {[layers, ...(right ? [other] : [])].map((group, i) => (
              <div className="col" key={i}>
                <strong>
                  {i ? 'B' : 'A'} · {group.length} layers
                </strong>
                {group.map((id, j) => (
                  <div key={j} className="dv-meter">
                    <small>
                      {j + 1}
                      {right && ((i ? layers : other).includes(id) ? ' · Shared' : ' · Unique')}
                    </small>
                    <code>{id}</code>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      ) : (
        <>
          <small>
            Newest first. Raw build commands are suppressed because they can contain credentials. Metadata
            steps can be empty.
          </small>
          <div className="dv-list">
            {[left, ...(right ? [right] : [])].map((detail, i) => (
              <div className="col" key={i}>
                <strong>
                  {i ? 'B' : 'A'} · {detail.history.length} steps
                </strong>
                {!detail.historyAvailable && <small>History unavailable on this engine.</small>}
                <div className="table-wrap dv-history">
                  <table>
                    <thead>
                      <tr>
                        <th>Step</th>
                        <th>Size</th>
                        <th>Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.history.map((s, k) => (
                        <tr key={k}>
                          <td>{s.step}</td>
                          <td>{s.size == null ? '—' : bytes(s.size)}</td>
                          <td>{s.created}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
export function ImageExplorer({ call, data, dialog, context, close, readOnly }: Props) {
  const [left, choose] = useState(
    dialog.imageId ||
      data.images.find((i) => i.name === dialog.name)?.id ||
      (dialog.name ? '' : data.images[0]?.id) ||
      '',
  )
  const [right, compare] = useState('')
  const a = useImage(call, left),
    b = useImage(call, right)
  const images = Array.from(new Map(data.images.map((i) => [i.id, i])).values())
  function select(id: string, change: (v: string) => void, second: boolean) {
    return (
      <div className="col">
        <label>
          {second ? 'B · Compare against' : 'A · Local image'}
          <select value={id} onChange={(e) => change(e.target.value)}>
            <option value="">{second ? 'No comparison' : 'Select image'}</option>
            {id && !images.some((i) => i.id === id) && (
              <option value={id}>Unavailable · {id.slice(7, 19)}</option>
            )}
            {images.map((i) => (
              <option key={i.id} value={i.id} disabled={second && left === i.id}>
                {data.images
                  .filter((v) => v.id === i.id)
                  .map((v) => v.name)
                  .join(' · ')}
              </option>
            ))}
          </select>
        </label>
        {id && (
          <div className="row tools">
            <code>{id}</code>
            <CopyText text={id} />
          </div>
        )}
      </div>
    )
  }
  return (
    <ResourcePage
      title="Image Explorer"
      icon={<Layers />}
      subtitle="Local metadata, layer history and offline scanning"
      wide
      onClose={close}
    >
      <div className="dv-page col">
        <section className="panel pad dv-list">
          {select(
            left,
            (v) => {
              choose(v)
              if (v === right) compare('')
            },
            false,
          )}
          {select(right, compare, true)}
        </section>
        {!images.length && <p>No local images to inspect.</p>}
        {(a.error || b.error) && (
          <div className="error" role="alert">
            {a.error || b.error}
          </div>
        )}
        {left && !a.error && !a.info && <Loading />}
        {right && !b.error && !b.info && <small>Loading comparison…</small>}
        {a.info && (
          <>
            <Compare left={a.info} right={b.info} />
            <Scanner key={left} id={left} call={call} context={context} readOnly={readOnly} />
          </>
        )}
      </div>
    </ResourcePage>
  )
}
