import { tr } from './locale'
import { useState, useEffect, type ReactNode } from 'react'
import {
  ArrowRight,
  Cable,
  ChartNoAxesCombined,
  FileTerminal,
  FolderSync,
  HeartPulse,
  Logs,
  Network,
  Workflow,
} from 'lucide-react'
import type { Snapshot, Container } from './model'
import { bytes, ago } from './model'
import type { Call, Open } from './Resources'
import { usePreference } from './ListViews'
import { runImport } from './runImport'
import { resourceHash } from './resourceRoutes'

type Props = { data: Snapshot; call: Call; open: Open; scope: string; hash: string; refresh: () => void }
const tabs = [
  ['import', 'Docker run', FileTerminal],
  ['migration', 'Move storage', FolderSync],
  ['ports', 'Ports', Cable],
  ['links', 'Dependencies', Network],
  ['rules', 'Uptime & rules', Workflow],
  ['crash', 'Crash report', HeartPulse],
  ['forecast', 'Capacity', ChartNoAxesCombined],
  ['logs', 'Log explorer', Logs],
] as const
const reason = (e: unknown) => (e instanceof Error ? e.message : 'Operation failed.')
const path = (key: string) => '#/workbench?view=' + key
const detail = (id: string) => '#/containers/view/' + id
function Result({ text }: { text: string }) {
  return text ? (
    <div className="notice" role="status">
      {text}
    </div>
  ) : null
}
function Run({ open }: Pick<Props, 'open'>) {
  const [raw, set] = useState('')
  let draft: ReturnType<typeof runImport> | undefined,
    issue = ''
  try {
    if (raw.trim()) draft = runImport(raw)
  } catch (e) {
    issue = reason(e)
  }
  const yaml = draft?.yaml
  return (
    <div className="tool-columns">
      <section className="panel pad col">
        <h3>Import a command</h3>
        <small>
          Paste a single command. Parsing stays in this tab. The command never runs and is not saved to your
          browser.
        </small>
        <label>
          Docker run
          <textarea
            className="tool-code"
            rows={10}
            value={raw}
            onChange={(e) => set(e.target.value)}
            placeholder="docker run -d --name web -p 127.0.0.1:8080:80 nginx:stable-alpine"
            spellCheck={false}
          />
        </label>
        <div className="row tools">
          <button
            onClick={() =>
              set(
                'docker run -d --name web -p 127.0.0.1:8080:80 --restart unless-stopped nginx:stable-alpine',
              )
            }
          >
            Use example
          </button>
          <button disabled={!raw} onClick={() => set('')}>
            Clear
          </button>
        </div>
        <Result text={issue} />
        <small>
          Remove credentials before sharing. Explicit environment values are copied literally. Review ports,
          host permissions and external volumes before deployment.
        </small>
      </section>
      <section className="panel pad col">
        <h3>Compose preview</h3>
        {draft?.warnings.map((v, i) => (
          <div className="notice" key={i}>
            {v}
          </div>
        ))}
        <pre className="tool-code">{yaml || 'The generated Compose document will appear here.'}</pre>
        <button
          className="primary"
          disabled={!draft}
          onClick={() =>
            draft && open({ op: 'deploy.save', appDraft: { name: draft.name, yaml: draft.yaml, env: '' } })
          }
        >
          Open in stack editor <ArrowRight />
        </button>
      </section>
    </div>
  )
}
type MountSource = { name: string; proof: string; spec: { mounts: string } }
function Choose({
  items,
  value,
  change,
}: {
  items: Container[]
  value: string
  change: (id: string) => void
}) {
  return (
    <label>
      Container
      <select value={value} onChange={(e) => change(e.target.value)}>
        <option value="">Select a container</option>
        {items.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} · {c.state}
          </option>
        ))}
      </select>
    </label>
  )
}
function Move({ call, data, refresh }: Props) {
  const [id, pick] = useState(''),
    [source, set] = useState<MountSource>(),
    [target, to] = useState(''),
    [kind, mode] = useState('bind'),
    [destination, place] = useState(''),
    [confirm, type] = useState(''),
    [message, say] = useState(''),
    [busy, wait] = useState(false)
  const items = data.containers.filter(
    (c) => !c.stack && !c.protected && !c.swarmService && ['exited', 'created'].includes(c.state),
  )
  const rows =
    source?.spec.mounts
      .split('\n')
      .map((l) => l.split(':'))
      .filter((s) => s.length === 3) || []
  useEffect(() => {
    let active = true
    set(undefined)
    to('')
    type('')
    place('')
    if (id) {
      say('Checking mounts…')
      call<MountSource>('workload.inspect', { id })
        .then((r) => {
          if (active) {
            set(r)
            say(r.spec.mounts ? '' : 'No eligible mounts.')
          }
        })
        .catch((e) => active && say(reason(e)))
    }
    return () => {
      active = false
    }
  }, [id, call])
  async function apply() {
    if (!source) return
    wait(true)
    say('Copying and verifying data. Leave the source stopped.')
    try {
      const r = await call<{ copy: { files: number; bytes: number } }>('tools.migrate', {
        id,
        proof: source.proof,
        target,
        kind,
        destination,
        confirm,
      })
      say(
        'Verified ' +
          r.copy.files +
          ' files · ' +
          bytes(r.copy.bytes) +
          '. Mount switched. Original data retained.',
      )
      pick('')
      refresh()
    } catch (e) {
      say(reason(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="tool-columns">
      <section className="panel pad col">
        <h3>Source</h3>
        <small>
          Stop a standalone container first. Stop every writer and make a backup before moving data.
        </small>
        <fieldset disabled={busy} className="col">
          <Choose value={id} change={pick} items={items} />
          {rows.length > 0 && (
            <label>
              Mount
              <select
                value={target}
                onChange={(e) => {
                  to(e.target.value)
                  type('')
                }}
              >
                <option value="">Choose mount</option>
                {rows.map(([src, dst]) => (
                  <option key={dst} value={dst}>
                    {src} → {dst}
                  </option>
                ))}
              </select>
            </label>
          )}
        </fieldset>
        <Result text={message} />
      </section>
      <section className="panel pad col">
        <h3>Destination</h3>
        <fieldset disabled={busy || !target} className="col">
          <label>
            Storage type
            <select
              value={kind}
              onChange={(e) => {
                mode(e.target.value)
                place('')
                type('')
              }}
            >
              <option value="bind">Existing empty host folder</option>
              <option value="volume">New Docker volume</option>
            </select>
          </label>
          <label>
            {kind === 'bind' ? 'Absolute host path' : 'Volume name'}
            <input
              value={destination}
              placeholder={kind === 'bind' ? '/srv/zentauri/migrations/my-app' : 'my-app-data'}
              onChange={(e) => {
                place(e.target.value)
                type('')
              }}
            />
          </label>
          <small>
            Only plain files and folders are supported. The source remains available. A failed transfer can
            leave a partial destination. Success recreates the container with its new mount and leaves it
            stopped.
          </small>
          {source && (
            <label>
              Type {source.name} to switch the mount
              <input autoComplete="off" value={confirm} onChange={(e) => type(e.target.value)} />
            </label>
          )}
          <button
            disabled={!source || !target || !destination || confirm !== source.name}
            className="primary"
            onClick={apply}
          >
            Copy, verify and switch
          </button>
        </fieldset>
      </section>
    </div>
  )
}
type Port = {
  ip: string
  port: number
  proto: string
  owner: string
  id?: string
  pid?: number
  target?: number
}
type Node = {
  name: string
  id: string
  stack: string
  dependencies: { name: string; kind: string; ids: string[] }[]
}
type Capacity = {
  free: number
  total: number
  daily: number | null
  days: number | null
  samples: [number, number][]
}
type Report = {
  checks: { title: string; action: string }[]
  state: string
  restarts: number
  oom: boolean
  exit: number
  ended: string
  events: [number, string][]
}
function Observations({ call, data, tab }: { call: Call; data: Snapshot; tab: string }) {
  const [query, filter] = useState(''),
    [id, pick] = useState(''),
    [seq, reload] = useState(0),
    [msg, say] = useState(''),
    [result, set] = useState<unknown>()
  const op = tab === 'links' ? 'dependencies' : tab
  useEffect(() => {
    let active = true
    set(undefined)
    say('')
    if (op === 'crash' && !id) return
    say('Reading Docker…')
    call('tools.' + op, { id })
      .then((value) => {
        if (active) {
          set(value)
          say('')
        }
      })
      .catch((e) => active && say(reason(e)))
    return () => {
      active = false
    }
  }, [op, id, seq, call])
  function content(): ReactNode {
    if (!result) return null
    const match = (s: string) => s.toLowerCase().includes(query.trim().toLowerCase())
    if (op === 'ports') {
      const ports = (result as Port[]).filter((p) =>
        match([p.port, p.ip, p.proto, p.owner, p.pid, p.target].join(' ')),
      )
      return (
        <>
          <small>
            {ports.length} bindings · Includes host listeners and published Docker ports. A process name is
            shown only when the host permits access.
          </small>
          {/^\d+$/.test(query) && (
            <Result
              text={
                (result as Port[]).some((p) => String(p.port) === query)
                  ? 'This port is in use. Review the protocol and bind address.'
                  : 'No listener observed on that port. This does not reserve it.'
              }
            />
          )}
          <div>
            {ports.map((p, i) => (
              <div className="tool-line" key={i}>
                <strong>
                  {p.port}/{p.proto}
                </strong>
                <code>{p.ip}</code>
                {p.id ? (
                  <a href={detail(p.id)}>
                    {p.owner} → {p.target}
                  </a>
                ) : (
                  <span>
                    {p.owner || 'Host process'} {p.pid ? '· PID ' + p.pid : ''}
                  </span>
                )}
              </div>
            ))}
          </div>
        </>
      )
    }
    if (op === 'dependencies') {
      const all = result as Node[]
      return (
        <>
          <small>
            Compose dependencies and shared network namespaces. Applications may have additional runtime
            dependencies.
          </small>
          {all
            .filter((n) =>
              match(n.name + ' ' + (n.stack || '') + ' ' + n.dependencies.map((d) => d.name).join(' ')),
            )
            .map((n) => (
              <div key={n.id} className="tool-line">
                <a href={detail(n.id)}>{n.name}</a>
                <span>{n.stack || 'Standalone'}</span>
                <div>
                  {!n.dependencies.length && <small>No declared dependencies</small>}
                  {n.dependencies.map((d, i) => (
                    <div key={i}>
                      →{' '}
                      {d.ids.length
                        ? d.ids.map((id) => (
                            <a href={detail(id)} key={id}>
                              {all.find((x) => x.id === id)?.name}{' '}
                            </a>
                          ))
                        : d.name + ' (missing)'}
                      <small> · {d.kind}</small>
                    </div>
                  ))}
                </div>
              </div>
            ))}
        </>
      )
    }
    if (op === 'forecast') {
      const c = result as Capacity
      return (
        <>
          <h3>Controller data filesystem</h3>
          <strong className="tool-kpi">{bytes(c.free)} free</strong>
          <progress value={c.total - c.free} max={c.total} />
          <span>
            {bytes(c.total)} total · {c.samples.length} hourly samples
          </span>
          <Result
            text={
              c.daily == null
                ? 'Forecasts need at least 24 hours of history.'
                : c.days == null
                  ? 'No sustained growth observed.'
                  : 'At ' + bytes(c.daily) + ' growth per day, space may run out in ' + c.days + ' days.'
            }
          />
          <small>
            Linear estimate for the filesystem containing /data, based on the last 30 days. Other drives can
            fill separately. A storage change or cleanup affects the trend.
          </small>
        </>
      )
    }
    const r = result as Report
    return (
      <>
        <div className="row tools">
          <b>{r.state}</b>
          <span>Exit {r.exit}</span>
          <span>{r.restarts} restarts</span>
          <span>{r.oom ? 'OOM kill recorded' : 'No confirmed OOM kill'}</span>
          <a href={resourceHash({ op: 'local.logs', ids: [id] })}>Live logs</a>
        </div>
        {r.ended && !r.ended.startsWith('0001') && (
          <small>Last finish · {new Date(r.ended).toLocaleString()}</small>
        )}
        {r.checks.map((c, i) => (
          <div className="notice" key={i}>
            <b>{c.title}</b>
            <p>{c.action}</p>
          </div>
        ))}
        {!r.checks.length && <small>No known failure matched. Review application logs.</small>}
        <h3>Recorded events</h3>
        {r.events.length ? (
          r.events.map(([at, event], i) => (
            <div className="tool-line" key={i}>
              <span>{new Date(at * 1000).toLocaleString()}</span>
              <strong>{event}</strong>
            </div>
          ))
        ) : (
          <small>No monitored events for this container ID.</small>
        )}
      </>
    )
  }
  return (
    <section className="panel pad col">
      <div className="row tools">
        {op === 'crash' ? (
          <Choose items={data.containers} value={id} change={pick} />
        ) : op !== 'forecast' ? (
          <input
            type="search"
            aria-label="Filter results"
            value={query}
            placeholder={op === 'ports' ? 'Search ports, addresses or processes' : 'Search services'}
            onChange={(e) => filter(e.target.value)}
          />
        ) : null}
        <button onClick={() => reload(seq + 1)}>Refresh</button>
      </div>
      <Result text={msg} />
      {content()}
    </section>
  )
}
type Rule = {
  key: string
  name: string
  id: string
  trigger: string
  action: string
  state: string
  next: number
  result?: string
  last?: number
  up?: boolean
  points: { at: number; ok: boolean; ms?: number }[]
}
const triggers: Record<string, string> = {
  http: 'HTTP request fails',
  tcp: 'TCP connection fails',
  ping: 'Ping fails',
  health: 'Stopped or unhealthy',
  restart: 'Restarts in 10 minutes',
  disk: 'Free disk space below',
  weekly: 'Weekly schedule',
  idle: 'Game server empty',
}
const actions: Record<string, string> = {
  notify: 'Notify only',
  restart: 'Restart container',
  update: 'Back up volumes and update',
  rollback: 'Roll back container',
  stop: 'Stop container',
  cleanup: 'Clean build cache',
  checkpoint: 'Game checkpoint',
  backupStop: 'Game checkpoint and stop',
}
function Rules({ call, data }: Props) {
  const [items, set] = useState<Rule[]>([]),
    [trigger, select] = useState('http'),
    [id, pick] = useState(''),
    [action, choose] = useState('notify'),
    [confirm, type] = useState(''),
    [msg, say] = useState(''),
    [busy, wait] = useState(false)
  const selected = data.containers.find((c) => c.id === id),
    name = trigger === 'disk' ? 'storage' : selected?.name
  const probe = trigger === 'http' || trigger === 'tcp'
  const options =
    trigger === 'disk'
      ? ['notify', 'cleanup']
      : trigger === 'idle'
        ? ['notify', 'checkpoint', 'backupStop']
        : ['notify', 'restart', 'update', 'rollback', 'stop', 'checkpoint']
  const [version, refresh] = useState(0)
  useEffect(() => {
    let active = true
    const load = () =>
      call<Rule[]>('tools.status')
        .then((r) => active && set(r))
        .catch((e) => active && say(reason(e)))
    void load()
    const t = setInterval(load, 30000)
    return () => {
      active = false
      clearInterval(t)
    }
  }, [version, call])
  async function run(op: string, args: Record<string, unknown>) {
    wait(true)
    say('')
    try {
      if (op === 'check') {
        const r = await call<{ message: string; ms?: number }>('tools.check', args)
        say(r.message + (r.ms != null ? ' · ' + r.ms + ' ms' : ''))
      } else {
        set(await call<Rule[]>('tools.' + op, args))
        type('')
        say(op === 'save' ? 'Automation enabled.' : 'Automation removed.')
      }
    } catch (e) {
      say(reason(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="tool-columns">
      <form
        className="panel pad col"
        onSubmit={(e) => {
          e.preventDefault()
          const form = new FormData(e.currentTarget)
          const args: Record<string, unknown> = {
            id,
            name,
            trigger,
            action,
            confirm,
            notify: form.has('notify'),
          }
          for (const [k, v] of form) if (k !== 'notify') args[k] = k === 'path' ? v : Number(v)
          void run(
            (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'save' ? 'save' : 'check',
            args,
          )
        }}
      >
        <h3>When</h3>
        <label>
          Condition
          <select
            value={trigger}
            onChange={(e) => {
              select(e.target.value)
              choose('notify')
              type('')
              say('')
            }}
          >
            {Object.entries(triggers).map(([v, s]) => (
              <option value={v} key={v}>
                {tr(s)}
              </option>
            ))}
          </select>
        </label>
        {trigger !== 'disk' && (
          <Choose
            items={data.containers.filter((c) => !c.protected)}
            change={(v) => {
              pick(v)
              type('')
            }}
            value={id}
          />
        )}
        <div className="tool-pair" key={trigger}>
          {probe && (
            <label>
              Internal TCP port
              <input type="number" required name="port" min="1" max="65535" defaultValue="80" />
            </label>
          )}
          {trigger === 'http' && (
            <label>
              HTTP path
              <input name="path" defaultValue="/" required />
            </label>
          )}
          {trigger === 'weekly' ? (
            <>
              <label>
                Weekday
                <select name="weekday">
                  {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(
                    (s, i) => (
                      <option value={i} key={s}>
                        {tr(s)}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <label>
                Hour (UTC)
                <input type="number" name="hour" min="0" max="23" required defaultValue="3" />
              </label>
            </>
          ) : (
            <>
              <label>
                {trigger === 'disk'
                  ? 'Free space (%)'
                  : trigger === 'restart'
                    ? 'Restart count'
                    : trigger === 'idle'
                      ? 'Idle minutes'
                      : 'Consecutive failures'}
                <input
                  required
                  type="number"
                  name="limit"
                  min="1"
                  max={trigger === 'disk' ? 99 : trigger === 'idle' ? 1440 : 180}
                  defaultValue={trigger === 'disk' ? 15 : trigger === 'idle' ? 30 : 3}
                />
              </label>
              {!['idle', 'restart'].includes(trigger) && (
                <label>
                  Check every (minutes)
                  <input required type="number" name="period" min="1" max="60" defaultValue="1" />
                </label>
              )}
            </>
          )}
        </div>
        {probe && (
          <small>
            Checks loopback inside the selected container. HTTP uses GET and accepts 2xx or 3xx. Use a
            read-only health path.
          </small>
        )}
        <h3>Then</h3>
        <label>
          Action
          <select
            value={action}
            onChange={(e) => {
              choose(e.target.value)
              type('')
            }}
          >
            {options.map((v) => (
              <option key={v} value={v}>
                {tr(actions[v])}
              </option>
            ))}
          </select>
        </label>
        {action === 'cleanup' && (
          <small>Prune unused build cache older than seven days with a 10 GB retention target.</small>
        )}
        {['rollback', 'update'].includes(action) && (
          <small>
            Standalone containers only. Bind mounts need a separate backup. Data is never rolled back
            automatically.
          </small>
        )}
        {action !== 'notify' && (
          <label className="check">
            <input type="checkbox" name="notify" /> Also send a notification
          </label>
        )}
        <small>
          Configure channels in <a href="#/settings">Settings</a>. A rule runs once per incident and resets
          after recovery. Test condition performs no action.
        </small>
        <label>
          Type {name || 'the container name'} to enable
          <input value={confirm} autoComplete="off" onChange={(e) => type(e.target.value)} />
        </label>
        <Result text={msg} />
        <div className="row tools">
          <button value="check" disabled={busy || !name}>
            Test condition
          </button>
          <button className="primary" value="save" disabled={busy || !name || confirm !== name}>
            Enable rule
          </button>
        </div>
      </form>
      <section className="panel pad col">
        <div className="row tools">
          <h3>Enabled rules · {items.length}</h3>
          <button onClick={() => refresh(version + 1)}>Refresh</button>
        </div>
        {!items.length && (
          <small>No rules yet. Add an uptime check and select Notify only to start monitoring.</small>
        )}
        {items.map((r) => (
          <article key={r.key} className="tool-rule">
            <b>{r.name}</b>
            <p>
              {tr(triggers[r.trigger])} → {tr(actions[r.action])}
            </p>
            <small>
              {r.state} · {r.last ? ago(r.last) : 'Not checked yet'} {r.result && '· ' + r.result}
            </small>
            {r.points.length > 0 && (
              <>
                <div className="tool-samples">
                  {r.points.slice(-60).map((p, i) => (
                    <i
                      key={i}
                      className={p.ok ? 'ok' : ''}
                      title={
                        new Date(p.at * 1000).toLocaleString() + (p.ms != null ? ' · ' + p.ms + ' ms' : '')
                      }
                    />
                  ))}
                </div>
                <small>
                  {((100 * r.points.filter((p) => p.ok).length) / r.points.length).toFixed(1)}% passing ·{' '}
                  {r.points.length} checks
                </small>
              </>
            )}
            <div>
              <button disabled={busy} onClick={() => run('remove', { key: r.key })}>
                Disable and remove
              </button>
            </div>
          </article>
        ))}
      </section>
    </div>
  )
}
function ExploreLogs({ data, call, scope }: Props) {
  const [pinned, pin] = usePreference<string[]>(scope + ':log-queries', [])
  const [ids, set] = useState<string[]>([]),
    [query, filter] = useState(''),
    [text, show] = useState<string[]>([]),
    [busy, wait] = useState(false),
    [error, say] = useState('')
  async function load() {
    wait(true)
    say('')
    try {
      const logs = await Promise.all(
        ids.map(async (id) => {
          const c = data.containers.find((x) => x.id === id)
          if (!c) return []
          const r = await call<{ text: string }>('container.logs', { id, tail: 300 })
          return r.text
            .split('\n')
            .filter(Boolean)
            .map((l) => l.replace(/^(\S+) /, (_, at) => at + ' [' + c.name + '] '))
        }),
      )
      show(logs.flat().sort())
    } catch (e) {
      say(reason(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="tool-columns tool-logs">
      <section className="panel pad col">
        <h3>Sources · {ids.length}/8</h3>
        {data.containers.map((c) => (
          <label key={c.id} className="check">
            <input
              type="checkbox"
              checked={ids.includes(c.id)}
              disabled={busy || (!ids.includes(c.id) && ids.length === 8)}
              onChange={(e) => {
                show([])
                set(e.target.checked ? [...ids, c.id] : ids.filter((s) => s !== c.id))
              }}
            />
            {c.name}
          </label>
        ))}
        <button onClick={load} disabled={!ids.length || busy}>
          Load last 300 lines each
        </button>
        {!!ids.length && <a href={resourceHash({ op: 'local.logs', ids })}>Follow live logs</a>}
      </section>
      <section className="panel pad col">
        <div className="row tools">
          <input
            type="search"
            placeholder="Search all sources"
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
          <button
            disabled={!query.trim() || pinned.includes(query)}
            onClick={() => pin([query, ...pinned].slice(0, 20))}
          >
            Save filter
          </button>
        </div>
        <small>Filters are saved in this browser. Avoid saving secrets. Log contents stay in memory.</small>
        <div className="row tools">
          {pinned.map((q) => (
            <span key={q}>
              <button onClick={() => filter(q)}>{q}</button>
              <button aria-label={'Remove ' + q} onClick={() => pin(pinned.filter((x) => x !== q))}>
                ×
              </button>
            </span>
          ))}
        </div>
        <Result text={error} />
        <pre className="tool-code">
          {text.filter((l) => l.toLowerCase().includes(query.toLowerCase())).join('\n') ||
            'No matching lines.'}
        </pre>
      </section>
    </div>
  )
}
export default function Workbench(p: Props) {
  const key = new URLSearchParams(p.hash.split('?')[1]).get('view')
  const tab = tabs.find(([s]) => s === key)?.[0] || 'import'
  return (
    <div className="workbench col">
      <nav>
        {tabs.map(([s, label, Icon]) => (
          <a href={path(s)} key={s} aria-current={tab === s ? 'page' : undefined}>
            <Icon />
            {tr(label)}
          </a>
        ))}
      </nav>
      {tab === 'import' ? (
        <Run open={p.open} />
      ) : tab === 'migration' ? (
        <Move {...p} />
      ) : tab === 'rules' ? (
        <Rules {...p} />
      ) : tab === 'logs' ? (
        <ExploreLogs {...p} />
      ) : (
        <Observations key={tab} call={p.call} data={p.data} tab={tab} />
      )}
    </div>
  )
}
