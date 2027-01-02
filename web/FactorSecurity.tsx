import { useState, useEffect } from 'react'
import { ShieldCheck, History, AlertTriangle } from 'lucide-react'
import { api, type Args, type Snapshot, type User, type Grants } from './model'
import type { Call } from './Resources'
import './account5.css'
const device = <T,>(method: string, args: Args = {}) =>
  api<T>('auth', { method: 'device.' + method, ...args })
const date = (v: number) => new Date(v * 1000).toLocaleString()
type Status = {
  available: boolean
  enabled: boolean
  remaining: number
  global: boolean
  temporary?: number
  history: { at: number; new: boolean; notice: boolean; device: string }[]
}
type Enrollment = { qr: string; secret: string; recovery: string[] }
type Report = {
  user: string
  teams: string[]
  groups: string[]
  direct: Grants
  effective: User & { temporaryAdminUntil?: number }
}

export function NewDeviceNotice() {
  const [info, set] = useState<Status>(),
    [issue, say] = useState('')
  useEffect(() => {
    let active = true
    device<Status>('factorStatus')
      .then((v) => active && set(v))
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])
  const item = info?.history.find((x) => x.notice)
  if (!item && !info?.temporary) return null
  return (
    <aside className="note account-alert" role="status">
      {item && (
        <>
          <AlertTriangle />
          <div>
            New browser sign-in · {item.device} · {date(item.at)}
            <p>Review active sessions in Settings if this was unexpected.</p>
          </div>
          <button
            onClick={() =>
              device<Status>('dismiss')
                .then(set)
                .catch((e) => say(e.message))
            }
          >
            Dismiss
          </button>
        </>
      )}
      {info?.temporary && <span>Temporary admin on default until {date(info.temporary)}</span>}
      {issue && <span>{issue}</span>}
    </aside>
  )
}

export function AccountSecurity({
  data,
  call,
  local,
  passwordUser,
}: {
  data: Snapshot
  call: Call
  local: boolean
  passwordUser: boolean
}) {
  const [status, set] = useState<Status>(),
    [pending, show] = useState<Enrollment>(),
    [problem, say] = useState(''),
    [busy, lock] = useState(false),
    [password, prove] = useState(''),
    [code, enter] = useState(''),
    [masked, hide] = useState(false),
    [saved, ack] = useState(false)
  useEffect(() => {
    device<Status>('factorStatus')
      .then(set)
      .catch((e) => say(e.message))
  }, [])
  function clear() {
    show(undefined)
    enter('')
    ack(false)
    prove('')
  }
  useEffect(() => {
    if (!pending) return
    const t = setTimeout(clear, 600000)
    const conceal = () => {
      hide(true)
      enter('')
      prove('')
    }
    document.addEventListener('visibilitychange', conceal)
    window.addEventListener('pagehide', clear)
    return () => {
      clearTimeout(t)
      document.removeEventListener('visibilitychange', conceal)
      window.removeEventListener('pagehide', clear)
    }
  }, [pending])
  async function edit() {
    if (busy || !status) return
    lock(true)
    say('')
    try {
      if (status.enabled || pending) {
        await device(status.enabled ? 'factorDisable' : 'factorEnable', { password, code, saved })
        clear()
        set(await device('factorStatus'))
      } else {
        show(await device('factorBegin', { password }))
        hide(document.hidden)
      }
    } catch (e) {
      say((e as Error).message)
      enter('')
    } finally {
      lock(false)
    }
  }
  return (
    <>
      <section className="panel pad col access-five">
        <h2>
          <ShieldCheck />
          Two-factor authentication
        </h2>
        {status && (
          <>
            <p className="muted">
              {status.enabled
                ? 'Enabled for password sign-in · ' + status.remaining + ' recovery codes left.'
                : 'Require a code in addition to your local password.'}{' '}
              Passkeys and identity providers have their own sign-in policies.
            </p>
            {passwordUser && (status.enabled || status.available) ? (
              <>
                <label>
                  Account password
                  <input
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => prove(e.target.value)}
                  />
                </label>
                {pending && masked && (
                  <button onClick={() => hide(false)}>Show setup key and recovery codes</button>
                )}
                {pending && !masked && (
                  <>
                    <p>
                      Scan the QR code or enter this key into your authenticator. Setup expires in ten
                      minutes.
                    </p>
                    {pending.qr && (
                      <img
                        className="access-qr"
                        alt="Authenticator setup"
                        src={'data:image/png;base64,' + pending.qr}
                      />
                    )}
                    <code>{pending.secret}</code>
                    <h3>Single-use recovery codes</h3>
                    <p>Store these codes offline. They are shown only during setup.</p>
                    <div className="access-codes">
                      {pending.recovery.map((c, i) => (
                        <code key={i}>{c}</code>
                      ))}
                    </div>
                    <label className="access-check">
                      <input type="checkbox" checked={saved} onChange={(e) => ack(e.target.checked)} />I saved
                      the recovery codes
                    </label>
                  </>
                )}
                {(status.enabled || pending) && (
                  <label>
                    {pending ? 'Six-digit authenticator code' : 'Authenticator or recovery code'}
                    <input
                      value={code}
                      type="password"
                      autoComplete="one-time-code"
                      onChange={(e) => enter(e.target.value)}
                      maxLength={24}
                    />
                  </label>
                )}
                <div className="row tools">
                  <button
                    className={status.enabled ? 'danger' : 'primary'}
                    disabled={
                      busy ||
                      !password ||
                      (!!pending && (!saved || code.length !== 6)) ||
                      (status.enabled && !code)
                    }
                    onClick={edit}
                  >
                    {status.enabled
                      ? 'Disable two-factor authentication'
                      : pending
                        ? 'Verify and enable'
                        : 'Set up authenticator'}
                  </button>
                  {pending && (
                    <button disabled={busy} onClick={clear}>
                      Cancel setup
                    </button>
                  )}
                </div>
                {(status.enabled || pending) && (
                  <small>
                    Enabling or disabling this factor signs out your other sessions. Each code works once.
                  </small>
                )}
              </>
            ) : (
              <p>Use a local account with the controller vault enabled.</p>
            )}
            <details>
              <summary>
                <History /> Sign-in history · {status.history.length}
              </summary>
              {status.history.map((s, i) => (
                <div className="w4-key" key={i}>
                  <strong>
                    {s.device}
                    {s.new ? ' · New browser' : ''}
                  </strong>
                  <time>{date(s.at)}</time>
                </div>
              ))}
              {!status.history.length && <p>No recent sign-ins recorded.</p>}
            </details>
          </>
        )}
        {problem && (
          <p role="alert" className="error">
            {problem}
          </p>
        )}
      </section>
      {status?.global && <AccessReport passwordUser={passwordUser} />}
      {local && <RiskReview call={call} data={data} />}
    </>
  )
}

function AccessReport({ passwordUser }: { passwordUser: boolean }) {
  const [rows, set] = useState<Report[]>([]),
    [user, pick] = useState(''),
    [issue, say] = useState(''),
    [password, prove] = useState(''),
    [minutes, duration] = useState(30),
    [busy, lock] = useState(false)
  const row = rows.find((r) => r.user === user),
    effective = row?.effective,
    until = effective?.temporaryAdminUntil
  async function run(change = false) {
    lock(true)
    say('')
    try {
      if (change) await device(until ? 'endElevation' : 'elevate', { password, user, minutes })
      set(await device('accessReport'))
    } catch (e) {
      say((e as Error).message)
    } finally {
      prove('')
      lock(false)
    }
  }
  return (
    <section className="panel pad col access-five">
      <h2>Effective permissions</h2>
      <p className="muted">
        Preview current browser permissions including inherited roles and resource restrictions.
      </p>
      <div className="row tools">
        <button onClick={() => run()} disabled={busy}>
          {rows.length ? 'Refresh access' : 'Review user access'}
        </button>
        {!!rows.length && (
          <select
            aria-label="Preview user"
            value={user}
            disabled={busy}
            onChange={(e) => {
              pick(e.target.value)
              prove('')
              say('')
            }}
          >
            <option value="">Choose a user</option>
            {rows.map((r) => (
              <option key={r.user}>{r.user}</option>
            ))}
          </select>
        )}
      </div>
      {effective && row && (
        <>
          <div className="w4-key">
            <b>Teams</b>
            <span>{row.teams.join(', ') || 'None'}</span>
          </div>
          <div className="w4-key">
            <b>Environment groups</b>
            <span>{row.groups.join(', ') || 'None'}</span>
          </div>
          {effective.admin ? (
            <strong>Global administrator</strong>
          ) : (
            <>
              {!Object.keys(effective.grants).length && <p>No environment grants</p>}
              {Object.entries(effective.grants).map(([context, role]) => {
                const cap = effective.limits?.[context],
                  resources = effective.resources?.[context]
                return (
                  <div key={context} className="col">
                    <div className="w4-key">
                      <b>
                        {context} · {role}
                      </b>
                      <span>
                        Direct role · {row.direct[context] || 'none'}
                        {resources?.limited ? ' · Shared items only' : ''}
                      </span>
                    </div>
                    {cap && <p>Restricted to these IDs · {cap.join(', ') || 'none'}</p>}
                    {resources?.grants.map((g) => (
                      <div className="w4-key" key={g.version}>
                        <span>
                          {g.target.kind} · {g.target.name}
                        </span>
                        <b>{g.level}</b>
                      </div>
                    ))}
                  </div>
                )
              })}
              {until && <strong>Temporary admin until {date(until)}</strong>}
              {passwordUser &&
                (until ||
                  (effective.grants.default !== 'admin' &&
                    !effective.limits?.default &&
                    !effective.resources?.default?.limited)) && (
                  <>
                    <p className="muted">
                      Temporary administrator on default gives this user control over local Docker. It applies
                      to browser sessions only and expires automatically.
                    </p>
                    <div className="row tools">
                      {!until && (
                        <label>
                          Duration in minutes
                          <input
                            type="number"
                            min="5"
                            max="240"
                            value={minutes}
                            onChange={(e) => duration(Number(e.target.value))}
                          />
                        </label>
                      )}
                      <label>
                        Administrator password
                        <input
                          type="password"
                          autoComplete="current-password"
                          value={password}
                          onChange={(e) => prove(e.target.value)}
                        />
                      </label>
                      <button disabled={busy || !password} onClick={() => run(true)}>
                        {until ? 'Revoke temporary access' : 'Grant temporary admin'}
                      </button>
                    </div>
                  </>
                )}
            </>
          )}
        </>
      )}
      {issue && (
        <p role="alert" className="error">
          {issue}
        </p>
      )}
    </section>
  )
}

type Finding = { risk: string; checks: { level: string; title: string; action: string }[] }
function RiskReview({ data, call }: { data: Snapshot; call: Call }) {
  const [target, pick] = useState(''),
    [results, set] = useState<Record<string, Finding>>({}),
    [error, say] = useState(''),
    [busy, lock] = useState(false)
  const stacks = Array.from(new Set(data.containers.map((c) => c.stack).filter(Boolean))).sort()
  const rows = data.containers.filter((c) => target === 'stack:' + c.stack || target === c.id)
  async function run() {
    set({})
    say('')
    lock(true)
    try {
      for (const row of rows) {
        const result = await call<Finding>('tools.doctor', { id: row.id })
        set((v) => ({ ...v, [row.id]: result }))
      }
    } catch (e) {
      say((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <section className="panel pad col access-five">
      <h2>Container and stack risks</h2>
      <p className="muted">
        Review sensitive mounts, privileges, network exposure and availability on default.
      </p>
      <div className="row tools">
        <select
          aria-label="Risk review target"
          disabled={busy}
          value={target}
          onChange={(e) => {
            set({})
            pick(e.target.value)
          }}
        >
          <option value="">Choose a service or stack</option>
          {stacks.map((s) => (
            <option key={s} value={'stack:' + s}>
              Stack · {s}
            </option>
          ))}
          {data.containers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <button disabled={busy || !rows.length} onClick={run}>
          {busy ? 'Reviewing…' : 'Run risk review'}
        </button>
      </div>
      {rows.map(
        (c) =>
          results[c.id] && (
            <details key={c.id} open>
              <summary>
                {c.name} · {results[c.id].risk}
              </summary>
              {results[c.id].checks.map((v, i) => (
                <div className="w4-key" key={i}>
                  <strong>{v.title}</strong>
                  <span>{v.action}</span>
                </div>
              ))}
            </details>
          ),
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  )
}

type Preview = {
  proof: string
  rows: { name: string; id: string; stack: string; keys: string[]; eligible: boolean; health: boolean }[]
}
export function RotateSecret({ secrets }: { secrets: string[] }) {
  const [preview, set] = useState<Preview>(),
    [ids, choose] = useState<string[]>([]),
    [label, pick] = useState(''),
    [password, prove] = useState(''),
    [confirm, check] = useState(''),
    [newValue, change] = useState(''),
    [issue, say] = useState(''),
    [busy, lock] = useState(false),
    [updated, done] = useState(0)
  function reset() {
    set(undefined)
    choose([])
    prove('')
    change('')
    check('')
    done(0)
    say('')
  }
  async function submit() {
    lock(true)
    say('')
    done(0)
    try {
      if (preview) {
        const result = await api<{ updated: number }>('portal', {
          method: 'rotate',
          label,
          password,
          confirm,
          newValue,
          ids,
          proof: preview.proof,
        })
        reset()
        done(result.updated)
      } else {
        set(await api('portal', { method: 'references', label, password }))
      }
    } catch (e) {
      reset()
      say((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <div className="col access-five">
      <h3>Secret consumers and rotation</h3>
      <p className="muted">
        Find exact matches in container environment variables on default. Files, embedded values and external
        credentials need manual review.
      </p>
      <div className="row tools">
        <label>
          Shared secret
          <select
            value={label}
            disabled={busy}
            onChange={(e) => {
              reset()
              pick(e.target.value)
            }}
          >
            <option value="">Choose a secret</option>
            {secrets.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Re-enter your password
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => prove(e.target.value)}
          />
        </label>
        {!preview && (
          <button disabled={busy || !label || !password} onClick={submit}>
            Find consumers
          </button>
        )}
      </div>
      {preview && (
        <>
          {!preview.rows.length && <p>No exact matches.</p>}
          {preview.rows.map((r) => (
            <label key={r.id} className="access-check">
              <input
                type="checkbox"
                disabled={busy || !r.eligible}
                checked={ids.includes(r.id)}
                onChange={() => choose(ids.includes(r.id) ? ids.filter((i) => i !== r.id) : [...ids, r.id])}
              />
              {r.stack && r.stack + ' / '}
              {r.name} · {r.keys.join(', ')} ·{' '}
              {!r.eligible ? 'Manual update' : r.health ? 'Health check' : 'Startup check'}
            </label>
          ))}
          {!!ids.length && (
            <>
              <p>
                Prepare the new credential at its source first. Each selected container is recreated in order.
                Zentauri checks startup and Docker health, then updates the shared secret. Previous containers
                keep the old value until you remove them.
              </p>
              {ids.length < preview.rows.length && (
                <p className="note">
                  Unselected services keep their existing credentials. Update Compose sources separately.
                </p>
              )}
              <label>
                Replacement value
                <input
                  type="password"
                  autoComplete="new-password"
                  value={newValue}
                  onChange={(e) => change(e.target.value)}
                />
              </label>
              <label>
                Type {label} to confirm
                <input value={confirm} onChange={(e) => check(e.target.value)} autoComplete="off" />
              </label>
            </>
          )}
          <div className="row tools">
            <button disabled={busy} onClick={reset}>
              Cancel review
            </button>
            <button
              disabled={busy || !ids.length || ids.length > 8 || !newValue || !password || confirm !== label}
              onClick={submit}
            >
              {busy ? 'Rotating…' : 'Rotate selected services'}
            </button>
          </div>
        </>
      )}
      {updated > 0 && <p role="status">Secret saved · {updated} updated</p>}
      {issue && (
        <p role="alert" className="error">
          {issue}
        </p>
      )}
    </div>
  )
}
