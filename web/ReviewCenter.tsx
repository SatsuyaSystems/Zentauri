import { useEffect, useState } from 'react'
import type { Snapshot } from './model'
import { bytes } from './model'
import type { Call } from './Resources'
import { Download, Folder, FileCode, ChevronUp, RefreshCw } from 'lucide-react'
import { Locations } from './StoragePlaces'
import { tr } from './locale'
import { portBindings } from './insights'
type Props = { data: Snapshot; call: Call; hash: string }
function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}
type Report = {
  risk: string
  state: string
  exit: number
  restarts: number
  oom: boolean
  exposure: string
  checks: { level: string; title: string; action: string }[]
  dependencies: { name: string; status: string }[]
  history: [number, number, number][]
  events: [number, string][]
}
export function Doctor({ data, call, hash }: Props) {
  const [id, pick] = useState(new URLSearchParams(hash.split('?')[1]).get('id') || ''),
    [report, set] = useState<Report>(),
    [issue, say] = useState(''),
    [n, refresh] = useState(0)
  const c = data.containers.find((row) => row.id === id)
  useEffect(() => {
    let active = true
    set(undefined)
    say('')
    if (id)
      call<Report>('tools.doctor', { id })
        .then((r) => active && set(r))
        .catch((e) => active && say(e.message))
    return () => {
      active = false
    }
  }, [id, call, n])
  const publicPorts = portBindings(data.containers).filter(
    (p) => p.active && ['0.0.0.0', '::', 'All interfaces'].includes(p.addr),
  )
  return (
    <div className="col">
      <section className="panel pad col">
        <div className="row tools">
          <select aria-label="Inspect container" value={id} onChange={(e) => pick(e.target.value)}>
            <option value="">Choose a container</option>
            {data.containers.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
          <button title="Refresh" onClick={() => refresh(n + 1)}>
            <RefreshCw />
          </button>
        </div>
        {!id && (
          <p className="muted">
            Review connectivity, recent crashes, resource trends, privileges and dependency health.
          </p>
        )}
        {issue && <p role="alert">{issue}</p>}
        {c && report ? (
          <>
            <div className="w4-grid">
              {Object.entries({
                'Security review': report.risk,
                Connectivity: report.exposure,
                Status: report.state,
                Restarts: report.restarts,
                'Last exit': report.exit,
                'Out of memory': report.oom ? 'Yes' : 'No',
              }).map(([k, v]) => (
                <div key={k}>
                  <small>{tr(k)}</small>
                  <h3>{tr(String(v))}</h3>
                </div>
              ))}
            </div>
            {report.checks.map((row, i) => (
              <div className="w4-key" key={i}>
                <strong>{tr(row.title)}</strong>
                <span>{tr(row.action)}</span>
              </div>
            ))}
            {report.dependencies.map((d, i) => (
              <div className="w4-key" key={i}>
                <b>{d.name}</b>
                <span>{d.status}</span>
              </div>
            ))}
            <details>
              <summary>Recent events and resource history</summary>
              {report.events.map(([at, type], i) => (
                <div className="w4-key" key={i}>
                  <small>{new Date(at * 1000).toLocaleString()}</small>
                  {type}
                </div>
              ))}
              {report.history
                .slice(-12)
                .reverse()
                .map(([at, cpu, ram]) => (
                  <div className="w4-key" key={at}>
                    <small>{new Date(at * 1000).toLocaleString()}</small>CPU {cpu?.toFixed(1)}% · {bytes(ram)}
                  </div>
                ))}
            </details>
            <div className="row tools">
              <a href={'#/containers/view/' + id + '/logs'}>View logs</a>
              <a href={'#/workbench?view=ports'}>Check ports</a>
              <button
                onClick={() =>
                  download(
                    'zentauri-support.json',
                    JSON.stringify(
                      {
                        format: 1,
                        state: report.state,
                        exit: report.exit,
                        restarts: report.restarts,
                        oom: report.oom,
                        exposure: report.exposure,
                        risk: report.risk,
                        counts: { issues: report.checks.length, dependencies: report.dependencies.length },
                        findings: report.checks.map((r) => r.level),
                        trend: report.history.map(([, cpu, ram]) => [cpu, ram]),
                      },
                      null,
                      2,
                    ),
                  )
                }
              >
                <Download />
                Anonymous support report
              </button>
            </div>
            <small>
              Contains state, counts and resource samples. Excludes names, timestamps, addresses,
              configuration and raw logs.
            </small>
          </>
        ) : id && !issue ? (
          <p>Checking…</p>
        ) : null}
      </section>
      <section className="panel pad col">
        <h2>All-interface bindings</h2>
        <small>
          These ports may be reachable outside your PC. Firewall rules and external reachability are not
          tested.
        </small>
        {publicPorts.map((p, i) => (
          <div className="w4-key" key={i}>
            <button onClick={() => pick(p.c.id)}>{p.c.name}</button>
            <code>
              {p.addr} · {p.host}/{p.protocol}
            </code>
          </div>
        ))}
        {!publicPorts.length && <p>No wildcard bindings detected.</p>}
      </section>
    </div>
  )
}
type Item = {
  key?: string
  name: string
  size: number
  folder: boolean
  path: string
  unused: boolean
  partial: boolean
  at: number
  kind: string
}
type Info = { roots?: string[]; items?: Item[]; text?: string; proof?: string }
export function Files({ call }: Props) {
  const [path, to] = useState(''),
    [action, mode] = useState('overview'),
    [r, result] = useState<Info>({}),
    [text, edit] = useState(''),
    [name, type] = useState(''),
    [error, say] = useState(''),
    [busy, wait] = useState(false),
    [approve, ask] = useState(false),
    [growth, alert] = useState<string[]>([])
  const items = r.items || [],
    max = Math.max(...items.map((i) => i.size), 1),
    parent = path.split('/').slice(0, -1).join('/')
  const api = (args: Record<string, unknown>) => call<Info>('tools.files', args)
  async function load(action = 'overview', target = '') {
    if (busy) return
    wait(true)
    say('')
    ask(false)
    try {
      const response = await api({ action, path: target })
      if (action === 'overview')
        try {
          const previous = JSON.parse(localStorage.getItem('zentauri:sizes') || '{}')
          const values = Object.fromEntries(
            (response.items || []).filter((i) => !i.partial).map((i) => [i.path, i.size]),
          )
          alert(
            Object.keys(values).filter(
              (k) =>
                previous[k] != null &&
                values[k] > previous[k] * 1.3 &&
                values[k] - previous[k] > 64 * 1024 * 1024,
            ),
          )
          localStorage.setItem('zentauri:sizes', JSON.stringify(values))
        } catch {}
      result(response)
      mode(action)
      to(target)
      edit(response.text || '')
      type('')
    } catch (e) {
      say((e as Error).message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void load()
  }, [call])
  async function change(op: string, item?: Item) {
    const dest = item?.path || (op === 'mkdir' || op === 'new' ? path + '/' + name : path)
    wait(true)
    say('')
    try {
      const proof =
        op === 'restore' && item?.kind === 'version'
          ? (await api({ action: 'read', path: dest })).proof
          : r.proof
      await api({ action: op, path: dest, text: op === 'save' ? text : undefined, proof, key: item?.key })
      await load('list', dest.split('/').slice(0, -1).join('/'))
    } catch (e) {
      say((e as Error).message)
    } finally {
      wait(false)
    }
  }
  const [restore, choose] = useState('')
  return (
    <div className="col">
      <Locations />
      <section className="panel pad col">
        <div className="row tools">
          <button disabled={busy} onClick={() => load()}>
            Storage map
          </button>
          <button disabled={busy} onClick={() => load('history')}>
            Versions &amp; trash
          </button>
          {action !== 'history' && path && (
            <button disabled={busy} onClick={() => (parent ? load('list', parent) : load())}>
              <ChevronUp />
              Up
            </button>
          )}
          {path && <code className="wrap">{path}</code>}
        </div>
        {busy && <p>Loading…</p>}
        {error && <div className="error">{error}</div>}
        {action === 'overview' && (
          <>
            <div className="row tools">
              {r.roots?.map((folder) => (
                <button key={folder} onClick={() => load('list', folder)}>
                  <Folder />
                  {folder}
                </button>
              ))}
            </div>
            <small>
              Managed folders under /srv/zentauri and the optional library mount. Unused means no direct
              Docker bind was found. Verify host usage before removing files.
            </small>
            {growth.map((k) => (
              <div key={k} className="notice">
                {k} · Rapid growth since the last scan in this browser
              </div>
            ))}
            <div className="w4-map">
              {items.map((row) => (
                <button
                  key={row.path}
                  style={{ flexGrow: Math.sqrt(row.size / max) * 10 }}
                  onClick={() => load('list', row.path)}
                >
                  <b>{row.path}</b>
                  <small>
                    {row.partial ? '≥ ' : ''}
                    {bytes(row.size)} {row.unused ? ' · Unused?' : ''}
                  </small>
                </button>
              ))}
            </div>
            {!items.length && <p>No managed data folders found.</p>}
          </>
        )}
        {action === 'history' && (
          <>
            <small>
              Versions and deleted files are kept for 30 days. Restoring a version saves a copy of the current
              file first.
            </small>
            {items.map((i) => (
              <div className="w4-key" key={i.key}>
                <span>
                  {new Date(i.at * 1000).toLocaleString()} · {i.kind}
                </span>
                <div>
                  {i.path}{' '}
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (restore === i.key) {
                        choose('')
                        void change('restore', i)
                      } else choose(i.key!)
                    }}
                  >
                    {restore === i.key ? 'Confirm restore' : 'Restore'}
                  </button>
                </div>
              </div>
            ))}
          </>
        )}
        {action === 'list' && (
          <>
            {parent && (
              <form
                className="row tools"
                onSubmit={(e) => {
                  e.preventDefault()
                  void change('new')
                }}
              >
                <input required value={name} onChange={(e) => type(e.target.value)} placeholder="New name" />
                <button disabled={!name || busy || name.includes('/')}>New file</button>
                <button
                  type="button"
                  disabled={!name || busy || name.includes('/')}
                  onClick={() => change('mkdir')}
                >
                  New folder
                </button>
              </form>
            )}
            {items.map((i) => (
              <div className="w4-key" key={i.name}>
                <small>{i.folder ? 'Folder' : bytes(i.size)}</small>
                <div>
                  <button
                    disabled={busy}
                    onClick={() => load(i.folder ? 'list' : 'read', path + '/' + i.name)}
                  >
                    {i.folder ? <Folder /> : <FileCode />}
                    {i.name}
                  </button>
                </div>
              </div>
            ))}
          </>
        )}
        {action === 'read' && (
          <>
            <small>
              UTF-8 text · up to 384 KiB. Stop writers before editing. A private copy is saved before every
              change.
            </small>
            <textarea
              className="tool-code"
              rows={20}
              autoComplete="off"
              spellCheck={false}
              value={text}
              onChange={(e) => edit(e.target.value)}
            />
            <div className="row tools">
              <button className="primary" disabled={text === r.text || busy} onClick={() => change('save')}>
                Save version
              </button>
              <button onClick={() => download(path.split('/').pop()!, text)}>Download</button>
              <button disabled={busy} onClick={() => (approve ? change('trash') : ask(true))}>
                {approve ? 'Confirm removal' : 'Move to trash'}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
