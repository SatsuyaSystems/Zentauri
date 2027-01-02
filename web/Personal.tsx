import { tr } from './locale'
import { useEffect, useState } from 'react'
import { KeyRound, Bell, ShieldCheck, RefreshCw, UsersRound } from 'lucide-react'
import type { Call } from './Resources'
import { CopyText } from './ui'
import { formatDate, type Snapshot, type Container, type Session } from './model'
import { roleNames, rights, sources, type ResolvedDirectory } from './permissions'
import './personal.css'

function useSettings<T>(call: Call, op: string) {
  const [rows, set] = useState<T[]>(),
    [notice, say] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  useEffect(() => {
    let stale = false
    call<T[]>(op)
      .then((res) => {
        if (!stale) set(res)
      })
      .catch((e) => {
        if (!stale) fail(e.message)
      })
    return () => {
      stale = true
    }
  }, [call, op])
  async function change(work: () => Promise<unknown>, message: string) {
    wait(true)
    fail('')
    say('')
    try {
      await work()
      set(await call<T[]>(op))
      say(message)
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return {
    rows,
    change,
    busy: busy || !rows,
    status: error ? (
      <div className="error">{error}</div>
    ) : notice ? (
      <small role="status">{notice}</small>
    ) : null,
  }
}
type Token = { id: string; label: string; expires: number }
export function Tokens({ call }: { call: Call }) {
  const { rows, change, status, busy } = useSettings<Token>(call, 'token.list')
  const [key, reveal] = useState('')
  return (
    <section className="panel pad col">
      <h2 className="row">
        <KeyRound /> Personal API tokens
      </h2>
      <small>
        Tokens inherit your permissions. Use the Authorization header with Bearer authentication and
        X-Zentauri set to 1. Resetting your password revokes all tokens.
      </small>
      {rows?.map((t) => (
        <div key={t.id} className="row tool-item">
          <span>
            {t.label}
            <br />
            <small>Expires {formatDate(t.expires)}</small>
          </span>
          <button
            disabled={busy}
            onClick={() =>
              change(async () => {
                await call('token.revoke', { id: t.id })
                reveal('')
              }, 'Token revoked')
            }
          >
            Revoke
          </button>
        </div>
      ))}
      {key ? (
        <div className="col">
          <small>Copy this token now. It cannot be shown again.</small>
          <div className="row">
            <input aria-label="New API token" value={key} readOnly />
            <CopyText text={key} />
            <button onClick={() => reveal('')}>Hide</button>
          </div>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const form = new FormData(e.currentTarget)
            change(async () => {
              const out = await call<{ token: string }>('token.issue', {
                name: form.get('name'),
                days: Number(form.get('days')),
              })
              reveal(out.token)
            }, 'Token created')
          }}
        >
          <div className="tool-grid">
            <label>
              Token label
              <input name="name" required maxLength={72} placeholder="Local automation" />
            </label>
            <label>
              Lifetime
              <select name="days">
                {[1, 7, 30, 90].map((d) => (
                  <option value={d} key={d}>
                    {d} days
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div>
            <button disabled={busy}>Create token</button>
          </div>
        </form>
      )}
      {status}
    </section>
  )
}
type Scope = { name: string; ids: string[] | null }
type ScopeProps = { call: Call; data: Snapshot; context: string; session?: Session }
export function Scopes(props: ScopeProps) {
  const [revision, reload] = useState(0)
  useEffect(() => {
    const update = () => reload((r) => r + 1)
    window.addEventListener('zentauri-directory', update)
    return () => window.removeEventListener('zentauri-directory', update)
  }, [])
  return <ScopeEditor key={revision} {...props} />
}
function ScopeEditor({ call, data, context, session }: ScopeProps) {
  const { rows, change, status, busy } = useSettings<Scope>(call, 'scope.list')
  const [name, choose] = useState(''),
    [ids, select] = useState<string[]>([])
  const current = rows?.find((r) => r.name === name)
  const [target, pick] = useState('')
  const container = data.containers.find((c) => c.id === target)
  const [revision, reload] = useState(0)
  const missing = ids.filter((id) => !data.containers.some((c) => c.id === id))
  function changed() {
    window.dispatchEvent(new Event('zentauri-scopes'))
    reload((n) => n + 1)
  }
  return (
    <section className="panel pad col">
      <h2 className="row">
        <ShieldCheck />
        Container access · {context}
      </h2>
      <small>
        Limit a user’s existing environment role to selected containers. This also applies to team permissions
        and API tokens. Restricted users can have at most operator access. New or replaced containers require
        a new grant.
      </small>
      <label>
        Check access to a container
        <select value={container?.id || ''} onChange={(e) => pick(e.target.value)}>
          <option value="">Choose a container</option>
          {data.containers.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {c.id.slice(0, 12)}
            </option>
          ))}
        </select>
      </label>
      {container && (
        <div className="panel container-options">
          <WhoCanAccess key={container.id + revision} {...{ call, context, session, container }} expanded />
        </div>
      )}
      <label>
        User
        <select
          value={name}
          onChange={(e) => {
            choose(e.target.value)
            select(rows?.find((r) => r.name === e.target.value)?.ids || [])
          }}
        >
          <option value="">Choose a user</option>
          {rows?.map((r) => (
            <option key={r.name} value={r.name}>
              {r.name} · {r.ids ? r.ids.length + ' IDs' : 'Full environment'}
            </option>
          ))}
        </select>
      </label>
      {rows && !rows.length && <small>Assign an environment role to a non-administrator first.</small>}
      {current && (
        <>
          <div className="tool-list">
            {data.containers.map((c) => (
              <label className="row tool-item" key={c.id}>
                <input
                  type="checkbox"
                  checked={ids.includes(c.id)}
                  onChange={(e) => select(e.target.checked ? [...ids, c.id] : ids.filter((s) => s !== c.id))}
                />
                <span>{c.name}</span>
                <small>
                  {c.stack && c.stack + ' · '}
                  {c.id.slice(0, 12)}
                </small>
              </label>
            ))}
          </div>
          {!!missing.length && (
            <div className="notice">
              {missing.length} selected IDs are missing from the current inventory. A reused name never
              transfers access. Select any replacement explicitly.
              <p>{missing.map((id) => id.slice(0, 12)).join(', ')}</p>
              <button type="button" onClick={() => select(ids.filter((id) => !missing.includes(id)))}>
                Deselect missing IDs
              </button>
            </div>
          )}
          <div className="row tools">
            <button
              disabled={busy}
              onClick={() =>
                change(async () => {
                  await call('scope.save', { name, ids })
                  changed()
                }, 'Container access saved')
              }
            >
              Restrict to {ids.length} containers
            </button>
            {current.ids && (
              <button
                disabled={busy}
                onClick={() => {
                  if (window.confirm('Restore full environment role for ' + name + '?'))
                    change(async () => {
                      await call('scope.clear', { name })
                      changed()
                      select([])
                    }, 'Restriction removed')
                }}
              >
                Remove restriction
              </button>
            )}
          </div>
        </>
      )}
      {status}
    </section>
  )
}
const fields = {
  discord: ['webhook'],
  gotify: ['endpoint', 'token'],
  ntfy: ['endpoint', 'topic', 'token'],
  telegram: ['token', 'chat'],
  email: ['host', 'port', 'user', 'password', 'sender', 'recipient'],
}
const labels: Record<string, string> = {
  endpoint: 'Server URL (HTTPS)',
  topic: 'Private topic',
  webhook: 'Discord webhook URL',
  token: 'Telegram bot token',
  chat: 'Chat ID',
  host: 'SMTP server',
  port: 'Port',
  user: 'SMTP username (optional)',
  password: 'SMTP password',
  sender: 'From address',
  recipient: 'Recipient address',
}
export function Channels({ call }: { call: Call }) {
  const { rows, change, busy, status } = useSettings<string>(call, 'notify.status')
  const [kind, pick] = useState<keyof typeof fields>('discord')
  const configured = rows?.includes(kind)
  return (
    <section className="panel pad col">
      <h2 className="row">
        <Bell /> Alert delivery
      </h2>
      <small>
        Receive environment alerts, recoveries and available image updates. Configuration is stored privately
        on this server. Each test sends one message.
      </small>
      <div className="tabs">
        {(Object.keys(fields) as (keyof typeof fields)[]).map((k) => (
          <button key={k} className={k === kind ? 'active' : ''} onClick={() => pick(k)}>
            {k === 'discord'
              ? 'Discord'
              : k === 'telegram'
                ? 'Telegram'
                : k === 'gotify'
                  ? 'Gotify'
                  : k === 'ntfy'
                    ? 'ntfy'
                    : 'Email'}{' '}
            {rows?.includes(k) ? '· On' : ''}
          </button>
        ))}
      </div>
      <form
        key={kind}
        onSubmit={(e) => {
          e.preventDefault()
          const form = e.currentTarget
          const args = Object.fromEntries(new FormData(form))
          change(async () => {
            await call('notify.save', { name: kind, ...args })
            form.reset()
          }, 'Channel saved')
        }}
      >
        <div className="tool-grid">
          {fields[kind].map((k) => (
            <label key={k}>
              {k === 'token' && kind !== 'telegram'
                ? kind === 'ntfy'
                  ? 'Access token (optional)'
                  : 'Application token'
                : tr(labels[k])}
              {k === 'port' ? (
                <select name="port">
                  <option value="587">587 · STARTTLS</option>
                  <option value="465">465 · TLS</option>
                  <option value="2525">2525 · STARTTLS</option>
                  <option value="25">25 · STARTTLS</option>
                </select>
              ) : (
                <input
                  name={k}
                  type={
                    ['token', 'webhook', 'password'].includes(k)
                      ? 'password'
                      : ['sender', 'recipient'].includes(k)
                        ? 'email'
                        : 'text'
                  }
                  autoComplete="off"
                  required={!['user', 'password'].includes(k) && !(kind === 'ntfy' && k === 'token')}
                />
              )}
            </label>
          ))}
        </div>
        <div className="row tools">
          <button disabled={busy}>{configured ? 'Replace settings' : 'Connect channel'}</button>
          {configured && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => change(() => call('notify.test', { name: kind }), 'Test sent')}
              >
                Send test
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  change(() => call('notify.disconnect', { name: kind }), 'Channel disconnected')
                }
              >
                Disconnect
              </button>
            </>
          )}
        </div>
      </form>
      {status}
    </section>
  )
}

export function WhoCanAccess({
  context,
  container,
  call,
  session,
  expanded = false,
}: {
  context: string
  container: Container
  call: Call
  session?: Session
  expanded?: boolean
}) {
  const [open, setOpen] = useState(expanded)
  const [revision, reload] = useState(0)
  const [directory, show] = useState<ResolvedDirectory>()
  const [error, warn] = useState('')
  useEffect(() => {
    let live = true
    show(undefined)
    warn('')
    if (open)
      void call<ResolvedDirectory>('user.list')
        .then((result) => {
          if (live) show(result)
        })
        .catch(() => {
          if (live) warn('Unable to verify access. Refresh your session and try again.')
        })
    return () => {
      live = false
    }
  }, [call, open, revision, context, container.id])
  const entries = (directory?.effective || []).flatMap((user) => {
    const access = rights(user, context, session, container)
    if (!access.read || !access.role || !directory) return []
    const actions = ['Overview']
    if (access.diagnose) actions.push('Logs', 'Inspect', 'Stats')
    if (access.lifecycle) actions.push('Lifecycle')
    if (access.remove) actions.push('Remove when stopped')
    if (access.exportCompose) actions.push('Export Compose')
    if (access.edit) actions.push('Edit')
    if (access.commit) actions.push('Create image')
    if (access.exec) actions.push('Console')
    if (access.attach) actions.push('Attach')
    return [
      {
        user,
        role: tr(user.admin ? 'Global admin' : roleNames[access.role]),
        limited: !!access.limits || !!user.resources?.[context]?.limited,
        sources: sources(directory, user, context),
        actions,
      },
    ]
  })
  return (
    <details className="access-check" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <UsersRound />
        Who can access this?
      </summary>
      {open && (
        <div className="col">
          <div className="row spread">
            <small>
              {context} · {container.name} · {container.id.slice(0, 12)}
            </small>
            <button onClick={() => reload((n) => n + 1)}>
              <RefreshCw />
              Refresh
            </button>
          </div>
          {error ? (
            <div className="error" role="alert">
              {error}
            </div>
          ) : !directory ? (
            <small role="status">Resolving permissions…</small>
          ) : !directory.effective ? (
            <small>Effective grants are unavailable on this server.</small>
          ) : (
            <div className="access-entries">
              {entries.map(({ user, role, limited, sources, actions }) => (
                <div key={user.name}>
                  <span>
                    <strong>{user.name}</strong> · {role}
                    {limited && ' · ' + tr('Selected IDs')}
                    {!user.admin && <small>{sources.join(' · ')}</small>}
                  </span>
                  <span>{actions.map(tr).join(' · ')}</span>
                </div>
              ))}
              {!entries.length && <small>No matching accounts.</small>}
            </div>
          )}
          <small>
            Roles reflect direct, team and group grants after ID restrictions. API tokens inherit these
            permissions except interactive sessions, which require a browser login. Attach starts read only.
            Input depends on the running process.
          </small>
          <a className="link" href="#/users-teams">
            Manage user access
          </a>
        </div>
      )}
    </details>
  )
}

export function PolicySummary({
  session,
  context,
  demo,
}: {
  session: Session
  context: string
  demo: boolean
}) {
  const user = session.user
  if (!user || !context) return null
  const access = rights(user, context, session)
  const policies = [
    session.maintenance && 'Maintenance pauses changes, interactive sessions and automatic jobs.',
    session.gitOnly &&
      'New deployments require Git. Direct container creation and interactive access are disabled.',
    session.changeControl && 'Git deployments require an approved commit and change window.',
    session.limits && 'Creation requires CPU and memory limits.',
    session.editing === false && 'Advanced edits and Docker tools are disabled by an administrator.',
    session.registries && 'Only approved image registries are allowed.',
    session.restricted && 'Compose restrictions apply. Host networking and volume tools are disabled.',
  ].filter(Boolean)
  const restrictions = !!(
    session.editing === false ||
    session.gitOnly ||
    session.changeControl ||
    session.limits ||
    session.registries ||
    session.restricted
  )
  const blocked = session.maintenance
    ? 'Maintenance mode'
    : restrictions
      ? 'Deployment policy'
      : 'Global admin required'
  const scope = user.resources?.[context]?.limited
    ? 'Shared resources only'
    : access.limits
      ? access.limits.length + ' assigned IDs only'
      : 'All permitted containers'
  const rows: [string, boolean, string, string][] = [
    ['Overview', access.read, scope, 'No assigned containers'],
    ['Logs, Inspect and Stats', access.diagnose, 'Read-only diagnostics', 'Helpdesk or higher required'],
    [
      'Start, stop, restart and pause',
      access.lifecycle,
      'Unprotected containers',
      session.maintenance ? 'Maintenance mode' : 'Operator or higher required',
    ],
    [
      'Create containers',
      access.create,
      'Subject to image and resource policy',
      session.maintenance ? 'Maintenance mode' : session.gitOnly ? 'Git only' : 'Environment admin required',
    ],
    [
      'Remove containers',
      access.remove,
      'Stopped, unprotected containers',
      session.maintenance ? 'Maintenance mode' : 'Environment admin required',
    ],
    ['Export Compose', access.exportCompose, 'Redacted draft', 'Global admin required'],
    ['Edit and duplicate', access.edit, 'Eligible standalone containers', blocked],
    ['Create image from a container', access.commit, 'Running or stopped, outside Swarm', blocked],
    [
      'Exec console',
      access.exec,
      'Running, unprotected containers · Browser only',
      user.admin ? 'Access policy' : blocked,
    ],
    [
      'Attach',
      access.attach,
      'Running, unprotected containers · Browser only',
      user.admin ? 'Access policy' : blocked,
    ],
    ['Volume restore', access.storage, 'Restore into a new volume', blocked],
  ]
  return (
    <section className="panel pad col policy-summary">
      <h2>
        <ShieldCheck />
        Permissions and policies
      </h2>
      <div className="row tools">
        <strong>
          {user.name} · {context}
        </strong>
        <span className="pill">
          {user.admin ? 'Global admin' : access.role ? tr(roleNames[access.role]) : 'No role'}
        </span>
        {access.limits && <span className="pill">{tr(scope)}</span>}
      </div>
      {demo ? (
        <small>Demo actions stay in this browser. Live Docker operations require a connected server.</small>
      ) : (
        <>
          {policies.length > 0 && (
            <div className="notice">{policies.map((policy) => policy && tr(policy)).join('\n')}</div>
          )}
          <div className="permission-matrix">
            {rows.map(([action, allowed, yes, no]) => (
              <div key={action}>
                <span>{tr(action)}</span>
                <span className={'pill ' + (allowed ? 'good' : '')}>{allowed ? 'Allowed' : 'Blocked'}</span>
                <small>{tr(allowed ? yes : !access.read ? 'No assigned containers' : no)}</small>
              </div>
            ))}
          </div>
          <small>
            Each request also checks the current container, ID restrictions and server policy. Logs can
            contain secrets even when inspection data is redacted.
          </small>
        </>
      )}
    </section>
  )
}
