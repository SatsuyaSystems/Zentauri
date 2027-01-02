import { useEffect, useState } from 'react'
import { Users } from 'lucide-react'
import type { Container, Directory, ResourceTarget, ResourceLevel } from './model'
import type { Call } from './Resources'

type Share = {
  target: ResourceTarget
  version: string
  expires?: number
  users: Record<string, ResourceLevel>
  teams: Record<string, ResourceLevel>
}
type Space = { shares: Share[] }
type Props = { c: Container; context: string; call: Call; enabled: boolean }

export function GameShare({ c, context, call, enabled }: Props) {
  const [accounts, list] = useState<string[]>([])
  const [user, choose] = useState('')
  const [space, set] = useState<Space>()
  const [error, warn] = useState('')
  const [busy, work] = useState(false)
  const [hours, duration] = useState(24)
  const [message, report] = useState('')
  useEffect(() => {
    let live = true
    void Promise.all([call<Directory>('user.list'), call<Space>('resource.list')])
      .then(([directory, value]) => {
        if (!live) return
        list(directory.users.filter((u) => !u.admin).map((u) => u.name))
        set(value)
      })
      .catch((e) => {
        if (live) warn(e.message)
      })
    return () => {
      live = false
    }
  }, [call, context, c.id])
  const prior = space?.shares.find((s) => s.target.kind === 'container' && s.target.name === c.name)
  const replaced = prior && prior.target.ids[0] !== c.id
  const expired = !!prior?.expires && prior.expires * 1000 <= Date.now()
  const allowed = !expired && enabled && !busy && !!space && !replaced && !c.oneOff && !c.swarmService
  async function save(name: string, remove = false) {
    if (!allowed || !accounts.includes(name)) return
    const users = { ...prior?.users }
    if (remove) delete users[name]
    else users[name] = 'operate'
    const teams = prior?.teams || {}
    const target = { name: c.name, ids: [c.id], kind: 'container', created: 0 }
    const expires = prior ? prior.expires || 0 : hours ? Math.floor(Date.now() / 1000) + 3600 * hours : 0
    const op = Object.keys(users).length || Object.keys(teams).length ? 'resource.save' : 'resource.remove'
    warn('')
    work(true)
    report('')
    try {
      set(
        await call<Space>(op, { target, name: c.name, version: prior?.version || '', users, teams, expires }),
      )
      choose('')
      report(remove ? 'Direct game access removed.' : 'Game access granted.')
      window.dispatchEvent(new Event('access-changed'))
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  return (
    <section className="panel game-body">
      <h3>
        <Users />
        Share this server
      </h3>
      <code>
        {context} · {c.name} · {c.id.slice(0, 12)}
      </code>
      <p>
        Operate allows start, stop, restart and other lifecycle actions, logs and diagnostics on this
        container. Existing roles and team grants still apply. For access to this server alone, choose a user
        with no other permissions.
      </p>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="notice" role="status">
          {message}
        </div>
      )}
      {replaced ? (
        <div className="notice">
          A grant exists for an older container with this name. Review it in Users &amp; teams first.
        </div>
      ) : (
        space && (
          <>
            {expired && (
              <div className="notice">
                Access expired. Review all recipients in Users &amp; teams before renewing this grant.
              </div>
            )}
            {Object.entries(prior?.users || {}).map(([name, level]) => (
              <div className="gm-confirm" key={name}>
                <span>
                  {name} · {level}
                </span>
                {level === 'operate' && (
                  <button disabled={!allowed} onClick={() => void save(name, true)}>
                    Revoke direct access
                  </button>
                )}
              </div>
            ))}
            <div className="gm-fields">
              <label>
                Account
                <select disabled={!allowed} value={user} onChange={(e) => choose(e.target.value)}>
                  <option value="">Select user</option>
                  {accounts
                    .filter((name) => !Object.hasOwn(prior?.users || {}, name))
                    .map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                </select>
              </label>
              {prior ? (
                <p>
                  Existing expiry ·{' '}
                  {prior.expires ? new Date(prior.expires * 1000).toLocaleString() : 'No expiry'}
                </p>
              ) : (
                <label>
                  Access duration
                  <select value={hours} onChange={(e) => duration(Number(e.target.value))}>
                    <option value="1">1 hour</option>
                    <option value="24">24 hours</option>
                    <option value="168">7 days</option>
                    <option value="0">No expiry</option>
                  </select>
                </label>
              )}
            </div>
            <small>
              Container replacement requires a fresh grant. Manage teams, existing roles and expiry in Users
              &amp; teams.
            </small>
            <div className="gm-actions">
              <button className="primary" disabled={!allowed || !user} onClick={() => void save(user)}>
                Grant operator access
              </button>
            </div>
          </>
        )
      )}
    </section>
  )
}
