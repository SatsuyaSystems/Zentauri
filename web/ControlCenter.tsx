import { useEffect, useState } from 'react'
import { Activity, Cable, Clock, Server, ShieldCheck } from 'lucide-react'
import type { Snapshot } from './model'
import type { Call } from './Resources'
import { portBindings } from './insights'
import { applicationGroups } from './applications'

type Props = { data: Snapshot; call: Call }
type Reserve = { port: number; proto: string; label: string }
type Change = { id: string; name: string; action: string; state: string; after: number; cpu: number }
type Plan = { mode: string; changes: Change[]; proof: string }
type Status = { reserved: Reserve[]; active: Plan }
type Target = { id: string; name: string; network: string; ip: string; port: number }
type Observation = { networks: string[]; targets: Target[]; sockets: [string, number, string, number][] }
const message = (e: unknown) => (e as Error).message
function useStatus(call: Call) {
  const [state, set] = useState<Status>(),
    [error, warn] = useState(''),
    [busy, wait] = useState(false)
  const load = () =>
    call<Status>('control.status', {})
      .then(set)
      .catch((e) => warn(message(e)))
  useEffect(() => {
    void load()
  }, [call])
  const run = async (fn: () => Promise<void>) => {
    if (busy) return
    wait(true)
    warn('')
    try {
      await fn()
    } catch (e) {
      warn(message(e))
    } finally {
      await load()
      wait(false)
    }
  }
  return { state, run, busy, error }
}
export function NetworkCenter({ data, call }: Props) {
  const { state, run, busy, error } = useStatus(call)
  const [port, number] = useState('8080'),
    [proto, protocol] = useState('tcp'),
    [label, describe] = useState('')
  const [id, select] = useState(''),
    [result, show] = useState<Observation>(),
    [note, say] = useState(''),
    [search, filter] = useState('')
  const matches = portBindings(data.containers).filter((r) =>
    [r.c.name, r.host, r.protocol, r.addr].join(' ').toLowerCase().includes(search.toLowerCase()),
  )
  const reserve = (r: Reserve, release = false) =>
    run(async () => {
      await call(release ? 'control.release' : 'control.reserve', r)
      describe('')
    })
  return (
    <div className="col v5-panel">
      <div className="v5-row">
        <strong>Inspect network paths</strong>
        <a href="#/docs/network-center">Network guide</a>
        <a className="button" href="#/app-proxy">
          Local DNS &amp; HTTPS routes →
        </a>
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <div className="v5-grid">
        <section className="panel pad col">
          <h2>
            <Activity />
            Connection snapshot
          </h2>
          <label>
            Source container
            <select
              value={id}
              disabled={busy}
              onChange={(e) => {
                select(e.target.value)
                show(undefined)
                say('')
              }}
            >
              <option value="">Select a running container</option>
              {data.containers
                .filter((c) => c.state === 'running' && !c.protected)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
          <button
            disabled={!id || busy}
            onClick={() =>
              run(async () => {
                say('')
                show(await call<Observation>('control.network', { id }))
              })
            }
          >
            Observe connections
          </button>
          <small>
            One snapshot from the selected network namespace. A shared network does not prove connectivity.
          </small>
          {result && (
            <>
              <h3>Network membership</h3>
              <div className="v5-row">
                {result.networks.map((n) => (
                  <span className="pill" key={n}>
                    {n}
                  </span>
                ))}
              </div>
              <h3>Established TCP · {result.sockets.length}</h3>
              {result.sockets.map(([ip, p, other, q], i) => (
                <div className="v5-row v5-item" key={i}>
                  <code>
                    {ip}:{p}
                  </code>{' '}
                  ↔{' '}
                  <code>
                    {other}:{q}
                  </code>
                </div>
              ))}
              <h3>Test a shared network</h3>
              {!result.targets.length && <small>No eligible TCP listeners advertised by peers.</small>}
              {result.targets.map((t) => (
                <div key={t.id + t.network + t.port} className="v5-row v5-item">
                  <strong>
                    {t.name} · {t.network}
                    <br />
                    <small>
                      {t.ip}:{t.port}
                    </small>
                  </strong>
                  <button
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        say('Connecting…')
                        const r = await call<{ ok: boolean; ms: number }>('control.probe', { id, target: t })
                        say(
                          t.name +
                            ':' +
                            t.port +
                            ' · ' +
                            (r.ok ? 'Connected' : 'Failed') +
                            ' · ' +
                            r.ms +
                            ' ms',
                        )
                      })
                    }
                  >
                    Test TCP
                  </button>
                </div>
              ))}
              <p role="status">{note}</p>
            </>
          )}
        </section>
        <section className="panel pad col">
          <h2>
            <Clock />
            Port reservations
          </h2>
          <form
            className="col"
            onSubmit={(e) => {
              e.preventDefault()
              void reserve({ label, port: Number(port), proto })
            }}
          >
            <label>
              Planned service
              <input
                required
                maxLength={60}
                value={label}
                onChange={(e) => describe(e.target.value)}
                placeholder="Media server"
              />
            </label>
            <div className="v5-row">
              <label className="fill">
                Host port
                <input
                  required
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(e) => number(e.target.value)}
                />
              </label>
              <label>
                Protocol
                <select value={proto} onChange={(e) => protocol(e.target.value)}>
                  <option>tcp</option>
                  <option>udp</option>
                </select>
              </label>
            </div>
            <button disabled={busy || !label.trim()} className="primary">
              Reserve port
            </button>
          </form>
          <small>
            App Store checks these reservations. Other Docker clients can still bind the port. Release it
            before installing.
          </small>
          {state?.reserved.map((r) => (
            <div key={r.proto + r.port} className="v5-row v5-item">
              <strong>{r.label}</strong>
              <code>
                {r.port}/{r.proto}
              </code>
              <button disabled={busy} onClick={() => reserve(r, true)}>
                Release
              </button>
            </div>
          ))}
        </section>
      </div>
      <section className="panel pad col">
        <div className="v5-row">
          <strong className="v5-row">
            <Cable /> Published ports · {matches.length}
          </strong>
          <input
            type="search"
            aria-label="Filter published ports"
            placeholder="Search service or port…"
            value={search}
            onChange={(e) => filter(e.target.value)}
          />
        </div>
        <small>Potential exposure only. Firewall rules, routing and service readiness are unverified.</small>
        {matches.map((r, i) => (
          <div className="v5-row v5-item" key={i}>
            <strong>{r.c.name}</strong>
            <code>
              {r.addr}:{r.host || 'auto'} → {r.port}/{r.protocol}
            </code>
            <span className="pill">
              {!r.active
                ? 'Inactive'
                : !r.external
                  ? 'Host only'
                  : ['0.0.0.0', '::', 'All interfaces'].includes(r.addr)
                    ? 'All interfaces · LAN possible'
                    : 'Specific interface'}
            </span>
          </div>
        ))}
      </section>
    </div>
  )
}
type Sensors = {
  at?: number
  readings?: { label: string; value: string }[]
  gpu?: { id: string; memory: number; watts?: number }[]
}
const modes: Record<string, string> = {
  Gaming: 'Pause the selected processes. Memory stays allocated and clients may time out.',
  'Power Saving':
    'Stop selected idle services after a short CPU and TCP check. UDP clients and in-flight writes can be missed. Choose only services safe to stop.',
  Budget: 'Divide a total CPU ceiling equally between the selected containers until you return to Normal.',
  Maintenance:
    'Suspend scheduled deployments, game maintenance and automated repairs. Docker restart policies and already running jobs are unaffected.',
  Night:
    'Run due backups, scheduled maintenance and previously approved updates. Existing schedules and approvals still apply.',
  Normal:
    'Restore the recorded state. Changed or unavailable services are skipped and their saved entries retired.',
}
function Daemon({ data }: { data: Snapshot }) {
  const [input, edit] = useState('{}')
  let error = ''
  try {
    const o = JSON.parse(input)
    if (!o || Array.isArray(o) || typeof o !== 'object') throw Error('Expected a JSON object.')
    if ('live-restore' in o && typeof o['live-restore'] !== 'boolean')
      throw Error('live-restore must be a boolean.')
    if ('hosts' in o || 'insecure-registries' in o)
      throw Error('Review listener and registry security directly on the host.')
  } catch (e) {
    error = message(e)
  }
  return (
    <details className="panel pad">
      <summary>Docker daemon configuration</summary>
      <div className="col v5-item">
        <label>
          Candidate daemon.json
          <textarea rows={6} value={input} onChange={(e) => edit(e.target.value)} />
        </label>
        {error ? (
          <div className="error">{error}</div>
        ) : (
          <>
            <small>
              JSON checks passed. Validate against your installed Docker version before applying on the host.
            </small>
            <a
              download="candidate.json"
              href={'data:application/json;charset=utf-8,' + encodeURIComponent(input)}
            >
              Download candidate
            </a>
          </>
        )}
        <code>dockerd --validate --config-file candidate.json</code>
        <p>
          A restart may interrupt Zentauri and {data.containers.filter((c) => c.state === 'running').length}{' '}
          running containers, their network connections and active writes. Back up the current configuration
          first.
        </p>
      </div>
    </details>
  )
}
export function HostManager({ data, call, refresh }: Props & { refresh: () => void }) {
  const { state, error, busy, run } = useStatus(call)
  const [sensors, sense] = useState<Sensors>(),
    [mode, choose] = useState('Gaming'),
    [ids, select] = useState<string[]>([]),
    [cores, limit] = useState('')
  const [plan, preview] = useState<Plan>(),
    [confirm, sign] = useState(''),
    [done, say] = useState('')
  const active = state?.active.mode || 'Normal',
    next = active === 'Normal' ? mode : 'Normal'
  const args = { mode: next, ids, cores: Number(cores) }
  const reset = () => {
    preview(undefined)
    sign('')
    say('')
  }
  useEffect(() => {
    void call<Sensors>('control.sensors', {})
      .then(sense)
      .catch(() => sense({}))
  }, [call])
  return (
    <div className="col v5-panel">
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {done && (
        <p role="status" className="notice">
          {done}
        </p>
      )}
      <div className="v5-grid">
        <section className="panel pad col">
          <div className="v5-row">
            <strong>Operating profile</strong>
            <a href="#/homelab">Automate profiles</a>
            <span className="pill">{active}</span>
          </div>
          <label>
            Switch to
            <select
              disabled={busy || active !== 'Normal'}
              value={next}
              onChange={(e) => {
                choose(e.target.value)
                reset()
              }}
            >
              {Object.keys(modes)
                .filter((m) => (active === 'Normal' ? m !== 'Normal' : m === 'Normal'))
                .map((m) => (
                  <option key={m}>{m}</option>
                ))}
            </select>
          </label>
          <p>{modes[next]}</p>
          {['Gaming', 'Budget', 'Power Saving'].includes(next) && (
            <>
              {next === 'Budget' && (
                <label>
                  Group CPU budget (cores)
                  <input
                    type="number"
                    step=".01"
                    min=".01"
                    value={cores}
                    placeholder="No limit set"
                    onChange={(e) => {
                      limit(e.target.value)
                      reset()
                    }}
                  />
                </label>
              )}
              <strong>Services · {ids.length} of 8 selected</strong>
              {applicationGroups(data).map((group) => {
                const members = group.members.filter((c) => !c.protected && c.state === 'running')
                return members.length ? (
                  <div key={group.key} className="v5-item col">
                    {group.stack && <small>{group.name}</small>}
                    {members.map((c) => (
                      <label key={c.id}>
                        <input
                          disabled={busy}
                          type="checkbox"
                          checked={ids.includes(c.id)}
                          onChange={(e) => {
                            select(e.target.checked ? [...ids, c.id] : ids.filter((i) => i !== c.id))
                            reset()
                          }}
                        />
                        {c.name}
                      </label>
                    ))}
                  </div>
                ) : null
              })}
            </>
          )}
          <button
            disabled={!state || busy}
            onClick={() =>
              run(async () => {
                reset()
                preview(await call<Plan>('control.preview', args))
              })
            }
          >
            Preview changes
          </button>
          {plan && plan.mode === next && (
            <>
              <h3>Review · {next}</h3>
              {plan.changes.length === 0 && <small>Only the controller profile will change.</small>}
              {plan.changes.map((c) => (
                <div className="v5-row v5-item" key={c.id}>
                  <strong>
                    {c.name} · {c.state}
                  </strong>
                  {c.action === 'budget'
                    ? (c.cpu / 1e9 || 'Unlimited') + ' → ' + (c.after / 1e9 || 'Unlimited') + ' cores'
                    : c.action}
                </div>
              ))}
              <label>
                Type {next} to confirm
                <input value={confirm} onChange={(e) => sign(e.target.value)} />
              </label>
              <button
                className="primary"
                disabled={busy || confirm !== next}
                onClick={() =>
                  run(async () => {
                    await call('control.apply', { ...args, proof: plan.proof, confirm })
                    reset()
                    select([])
                    refresh()
                    say('Applied ' + next + '.')
                  })
                }
              >
                Apply profile
              </button>
            </>
          )}
        </section>
        <section className="panel pad col">
          <h2>
            <Server />
            Hardware readings
          </h2>
          {!sensors?.at ? (
            <p>
              Optional host snapshot unavailable. Run scripts/host_metrics.py on your Docker host to enable
              readings.
            </p>
          ) : (
            <>
              <small>
                Measured {new Date(sensors.at * 1000).toLocaleString()}
                {Date.now() / 1000 - sensors.at > 300 ? ' · Stale snapshot' : ''}
              </small>
              {sensors.readings?.map((r, i) => (
                <div className="v5-row v5-item" key={i}>
                  <strong>{r.label}</strong>
                  {r.value}
                </div>
              ))}
              {sensors.gpu?.map((r) => (
                <div className="v5-row v5-item" key={r.id}>
                  <strong>{data.containers.find((c) => c.id === r.id)?.name || r.id.slice(0, 12)}</strong>
                  {r.memory} MiB · {r.watts == null ? 'Power unknown' : r.watts + ' W'}
                </div>
              ))}
            </>
          )}
          <small>Missing sensors and per-container power measurements are unknown.</small>
          <button onClick={() => run(async () => sense(await call<Sensors>('control.sensors', {})))}>
            Refresh snapshot
          </button>
          <div className="v5-row">
            <a href="#/recovery">
              <ShieldCheck /> Recovery and backups
            </a>
            <a href="#/docs/host-manager">Host setup guide</a>
          </div>
        </section>
      </div>
      <Daemon data={data} />
    </div>
  )
}
