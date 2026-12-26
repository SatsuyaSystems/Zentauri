import { useEffect, useState, type FormEvent } from 'react'
import { KeyRound, ShieldCheck, Users } from 'lucide-react'
import {
  api,
  type Session,
  type Snapshot,
  type ResourceTarget as Target,
  type ResourceGrant as Grant,
  type Directory,
  type ResourceLevel as Level,
} from './model'
import type { Call } from './Resources'
import './account.css'
export { canManage, canManageStack } from './permissions'

type Props = { session: Session; call: Call; demo: boolean }
type DataProps = Props & { data: Snapshot; context: string }
type Share = { target: Target; version: string; users: Record<string, Level>; teams: Record<string, Level> }
type Space = { shares: Share[]; limited: string[] }
type Profile = {
  id: string
  provider: string
  host: string
  label: string
  shared: boolean
  username?: string
  own: boolean
}
type Profiles = { profiles: Profile[]; enabled: boolean }
type Mapping = { subject: string; username: string; team: string }
type OAuth = { issuer: string; client: string; origin: string; members: Mapping[]; version: string }
type Status = {
  local: boolean
  minutes: number
  browser: boolean
  secure: boolean
  vault: boolean
  oauth?: OAuth
  teams: string[]
  exec: boolean
  attach: boolean
  editing: boolean
}
function fields(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>
}
function useFeedback() {
  const [error, warn] = useState(''),
    [notice, say] = useState(''),
    [busy, wait] = useState(false)
  async function run(task: () => Promise<void>, message = '') {
    if (busy) return
    wait(true)
    warn('')
    say('')
    try {
      await task()
      say(message)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return {
    busy,
    run,
    status: (
      <>
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="notice">
            {notice}
          </div>
        )}
      </>
    ),
  }
}
export function OAuthButton() {
  const [enabled, set] = useState(false)
  const { run, busy, status } = useFeedback()
  useEffect(() => {
    void api<{ enabled: boolean }>('oauth/status')
      .then((v) => set(v.enabled))
      .catch(() => {})
  }, [])
  return enabled ? (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          run(async () => {
            const v = await api<{ url: string }>('oauth/start', {})
            location.assign(v.url)
          })
        }
      >
        Sign in with OpenID Connect
      </button>
      {status}
    </>
  ) : null
}
export function RegistrySelector({
  call,
  value,
  onChange,
}: {
  call: Call
  value?: string
  onChange?: (value: string) => void
}) {
  const [rows, set] = useState<Profile[]>(),
    [error, warn] = useState('')
  useEffect(() => {
    let active = true
    set(undefined)
    warn('')
    void call<Profiles>('registry.profiles')
      .then((v) => {
        if (active) set(v.profiles)
      })
      .catch((e) => {
        if (active) warn(e.message)
      })
    return () => {
      active = false
    }
  }, [call])
  const allowed = rows?.filter((r) => !onChange || r.shared)
  if (error) return <small className="error">{error}</small>
  if (!allowed?.length && !value) return null
  const stale = value && rows && !allowed?.some((p) => p.id === value)
  return (
    <label>
      Registry account
      <select name="registryAccount" value={value} onChange={(e) => onChange?.(e.target.value)}>
        <option value="">Docker default credentials</option>
        {stale && <option value={value}>Unavailable · select a different account</option>}
        {allowed?.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label} · {p.host} · {p.shared ? 'Shared' : 'Personal'}
          </option>
        ))}
      </select>
      <small>
        {onChange
          ? 'Only shared credentials can be used by background deployments.'
          : 'Use this account only for the local pull. The image registry must match.'}
      </small>
    </label>
  )
}
const providers = [
  ['hub', 'Docker Hub', 'docker.io'],
  ['ghcr', 'GitHub Container Registry', 'ghcr.io'],
  ['gitlab', 'GitLab.com', 'registry.gitlab.com'],
  ['azure', 'Azure Container Registry', ''],
  ['ecr', 'Amazon ECR', ''],
  ['harbor', 'Harbor', ''],
  ['generic', 'Custom registry', ''],
]
function Registries({ call, session }: Props) {
  const [data, set] = useState<Profiles>(),
    [edit, select] = useState<Profile>(),
    [kind, pick] = useState('hub')
  const { run, busy, status } = useFeedback()
  useEffect(() => {
    let live = true
    void run(async () => {
      const result = await call<Profiles>('registry.profiles')
      if (live) set(result)
    })
    return () => {
      live = false
    }
  }, [call])
  const fixed = providers.find((v) => v[0] === kind)?.[2]
  const disabled = busy || !!session.maintenance
  return (
    <details className="security-group">
      <summary>Registry accounts · {data?.profiles.length ?? '…'}</summary>
      <small>
        Personal credentials are private. Shared accounts are available to authorized administrators and
        deployments. Removing a shared account can interrupt future updates.
      </small>
      {data?.profiles.map((r) => (
        <div key={r.id} className="tools row spread">
          <div>
            <strong>{r.label}</strong> · {r.shared ? 'Shared' : 'Personal'}
            <small>
              {r.username && r.username + ' · '}
              {r.host}
            </small>
          </div>
          {r.own && (
            <div className="row">
              <button
                disabled={disabled || !data.enabled}
                type="button"
                onClick={() => {
                  select(r)
                  pick(r.provider)
                }}
              >
                Rotate secret
              </button>
              <button
                disabled={disabled}
                type="button"
                onClick={() => {
                  if (window.confirm('Remove ' + r.label + ' from ' + r.host + '?'))
                    void run(async () => {
                      set(await call<Profiles>('registry.profileRemove', { id: r.id, confirm: r.label }))
                      select(undefined)
                      pick('hub')
                    }, 'Registry account removed.')
                }}
              >
                Remove
              </button>
            </div>
          )}
        </div>
      ))}
      {data && !data.enabled && <small>Configure ZENTAURI_KEY_FILE to encrypt credentials at rest.</small>}
      {data?.enabled && !session.maintenance && (
        <form
          key={edit?.id || 'new'}
          className="col"
          onSubmit={(e) => {
            const values = fields(e),
              form = e.currentTarget
            void run(async () => {
              set(
                await call<Profiles>('registry.profileSave', {
                  ...values,
                  id: edit?.id,
                  provider: kind,
                  shared: edit ? edit.shared : !!values.shared,
                  host: edit?.host || fixed || values.host,
                  username: edit?.username || (kind === 'ecr' ? 'AWS' : values.username),
                }),
              )
              select(undefined)
              pick('hub')
              form.reset()
            }, 'Registry account saved.')
          }}
        >
          <div className="security-grid">
            <label>
              Label
              <input
                name="name"
                required
                maxLength={72}
                defaultValue={edit?.label}
                placeholder="Production pulls"
              />
            </label>
            <label>
              Provider
              <select value={kind} disabled={!!edit} onChange={(e) => pick(e.target.value)}>
                {providers.map(([id, n]) => (
                  <option key={id} value={id}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Registry host
              <input
                key={kind}
                name="host"
                required
                readOnly={!!edit || !!fixed}
                defaultValue={edit?.host || fixed}
                placeholder={kind === 'azure' ? 'example.azurecr.io' : 'registry.example.com'}
              />
            </label>
            <label>
              Username
              <input
                key={'user' + kind}
                name="username"
                required
                autoComplete="off"
                readOnly={!!edit || kind === 'ecr'}
                defaultValue={edit?.username || (kind === 'ecr' ? 'AWS' : '')}
              />
            </label>
            <label>
              Password or access token
              <input type="password" autoComplete="new-password" name="password" required />
            </label>
            {session.user?.admin && !edit && (
              <label className="check">
                <input type="checkbox" name="shared" />
                Share with authorized administrators
              </label>
            )}
          </div>
          {kind === 'ecr' && (
            <small>Supply a current ECR authorization password and rotate it before it expires.</small>
          )}
          <div className="row">
            <button className="primary" disabled={busy}>
              {edit ? 'Save new secret' : 'Add registry account'}
            </button>
            {edit && (
              <button
                type="button"
                onClick={() => {
                  select(undefined)
                  pick('hub')
                }}
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      )}
      {status}
    </details>
  )
}
export function AccountSecurity(props: Props) {
  const { call, demo, session } = props
  const [data, set] = useState<Status>(),
    [members, change] = useState<Mapping[]>([])
  const { run, busy, status } = useFeedback()
  useEffect(() => {
    let live = true
    if (!demo)
      void run(async () => {
        const v = await call<Status>('account.status')
        if (live) {
          set(v)
          change(v.oauth?.members || [])
        }
      })
    return () => {
      live = false
    }
  }, [call, demo])
  if (demo) return null
  const admin = session.user?.admin
  const oauth = data?.oauth
  const disabled = busy || !!session.maintenance
  const next = async (op: string, args: Record<string, unknown>) => {
    const v = await call<Status>(op, args)
    set(v)
    change(v.oauth?.members || [])
    window.dispatchEvent(new Event('access-changed'))
  }
  return (
    <section className="panel pad col security">
      <h2 className="row">
        <ShieldCheck />
        Account security
      </h2>
      {data && (
        <>
          <small>
            {session.user?.name} · {data.local ? 'Local account' : 'External identity'} · Browser sessions
            expire after {data.minutes} minutes.
          </small>
          {data.local && data.browser && !session.maintenance && (
            <details className="security-group">
              <summary>Change password</summary>
              <form
                className="col"
                onSubmit={(e) => {
                  const { password, current, repeat } = fields(e)
                  void run(async () => {
                    if (password !== repeat) throw Error('Passwords do not match.')
                    await call('account.password', { current, password })
                    window.dispatchEvent(new Event('session-ended'))
                  })
                }}
              >
                <div className="security-grid">
                  <label>
                    Current password
                    <input name="current" type="password" required autoComplete="current-password" />
                  </label>
                  <label>
                    New password
                    <input
                      name="password"
                      type="password"
                      required
                      minLength={12}
                      maxLength={1024}
                      autoComplete="new-password"
                    />
                  </label>
                  <label>
                    Confirm password
                    <input type="password" name="repeat" required autoComplete="new-password" />
                  </label>
                </div>
                <small>
                  Use at least 12 characters. Changing your password ends all your sessions and revokes your
                  API tokens.
                </small>
                <div>
                  <button disabled={busy}>
                    <KeyRound />
                    Change password and sign out
                  </button>
                </div>
              </form>
            </details>
          )}
          {admin && (
            <details className="security-group">
              <summary>Session and Docker access policies</summary>
              <form
                className="col"
                onSubmit={(e) => {
                  const f = fields(e)
                  void run(
                    () =>
                      next('account.settings', {
                        minutes: Number(f.minutes),
                        exec: !!f.exec,
                        attach: !!f.attach,
                        editing: !!f.editing,
                      }),
                    'Security settings saved.',
                  )
                }}
              >
                <label>
                  Session duration in minutes
                  <input
                    name="minutes"
                    type="number"
                    min={5}
                    max={10080}
                    defaultValue={data.minutes}
                    required
                  />
                </label>
                <small>
                  Choose between 5 minutes and 7 days. Shorter limits apply to current sessions. Existing
                  sessions are never extended.
                </small>
                {(
                  [
                    ['exec', 'Exec console'],
                    ['attach', 'Attach to the main process'],
                    ['editing', 'Advanced workload edits and Docker tools'],
                  ] as const
                ).map(([field, label]) => (
                  <label key={field} className="check">
                    <input type="checkbox" name={field} defaultChecked={data[field]} />
                    {label}
                  </label>
                ))}
                <small>
                  These switches can further restrict global administrators. Server restrictions and
                  maintenance mode still apply. Read-only diagnostics remain available.
                </small>
                <div>
                  <button disabled={disabled}>Save access policies</button>
                </div>
              </form>
            </details>
          )}
          {admin && (
            <details className="security-group">
              <summary>OpenID Connect · {oauth ? 'Configured' : 'Disabled'}</summary>
              <small>
                Use an OAuth 2.0 provider with OpenID Connect discovery, PKCE and a confidential client. Map
                exact subject IDs to local teams. Local sign-in stays available.
              </small>
              {(!data.secure || !data.vault) && (
                <small>
                  Configure HTTPS, ZENTAURI_SECURE_COOKIE and an installation key to enable this method.
                </small>
              )}
              {data.secure && data.vault && (
                <form
                  key={oauth?.version || 'new'}
                  className="col"
                  onSubmit={(e) => {
                    const f = fields(e)
                    void run(
                      () => next('account.oauth', { ...f, members, version: oauth?.version || '' }),
                      'OpenID Connect saved. Existing OpenID sessions have ended.',
                    )
                  }}
                >
                  <div className="security-grid">
                    <label>
                      Issuer URL
                      <input
                        type="url"
                        name="issuer"
                        placeholder="https://login.example.com"
                        defaultValue={oauth?.issuer}
                        required
                      />
                    </label>
                    <label>
                      Client ID
                      <input name="client" defaultValue={oauth?.client} required autoComplete="off" />
                    </label>
                    <label>
                      Client secret
                      <input
                        name="secret"
                        type="password"
                        autoComplete="new-password"
                        required
                        placeholder={oauth ? 'Re-enter to save changes' : ''}
                      />
                    </label>
                  </div>
                  <input type="hidden" name="origin" value={location.origin} />
                  <small>
                    Register the exact callback URL <code>{location.origin}/api/oauth/callback</code>.
                  </small>
                  {members.map((m, i) => (
                    <div className="security-grid" key={i}>
                      {(['subject', 'username', 'team'] as const).map((k) => {
                        const edit = (value: string) =>
                          change(members.map((r, j) => (i === j ? { ...r, [k]: value } : r)))
                        return (
                          <label key={k}>
                            {k === 'subject'
                              ? 'Provider subject (sub)'
                              : k === 'username'
                                ? 'Local username'
                                : 'Assigned team'}
                            {k === 'team' ? (
                              <select required value={m.team} onChange={(e) => edit(e.target.value)}>
                                <option value="">Select team</option>
                                {data.teams.map((t) => (
                                  <option key={t}>{t}</option>
                                ))}
                              </select>
                            ) : (
                              <input required value={m[k]} onChange={(e) => edit(e.target.value)} />
                            )}
                          </label>
                        )
                      })}
                      <button type="button" onClick={() => change(members.filter((_, j) => i !== j))}>
                        Remove mapping
                      </button>
                    </div>
                  ))}
                  <div className="row tools">
                    <button
                      type="button"
                      onClick={() => change([...members, { username: '', subject: '', team: '' }])}
                      disabled={!data.teams.length}
                    >
                      Add mapping
                    </button>
                    <button disabled={disabled || !members.length} className="primary">
                      Save OpenID Connect
                    </button>
                  </div>
                  {!data.teams.length && <small>Create a team in Users &amp; teams first.</small>}
                </form>
              )}
              {oauth && (
                <button
                  disabled={disabled}
                  onClick={() => {
                    if (window.confirm('Disable OpenID Connect and end its sessions?'))
                      void run(
                        () => next('account.oauth', { disable: true, version: oauth.version }),
                        'OpenID Connect disabled.',
                      )
                  }}
                >
                  Disable OpenID Connect
                </button>
              )}
            </details>
          )}
          {(admin || Object.values(session.user?.grants || {}).includes('admin')) && (
            <Registries {...props} />
          )}
        </>
      )}
      {status}
    </section>
  )
}
function inventory(data: Snapshot) {
  const out: Target[] = []
  const safe = (c: Snapshot['containers'][number]) => !c.protected && !c.oneOff && !c.swarmService
  for (const name of new Set(data.containers.map((c) => c.stack).filter(Boolean))) {
    const members = data.containers.filter((c) => c.stack === name)
    if (members.every(safe))
      out.push({ kind: 'stack', name, ids: members.map((c) => c.id).sort(), created: 0 })
  }
  for (const c of data.containers.filter(safe))
    out.push({ kind: 'container', name: c.name, ids: [c.id], created: 0 })
  for (const n of data.networks)
    if (n.driver === 'bridge' && !['bridge', 'host', 'none'].includes(n.name))
      out.push({ kind: 'network', name: n.name, ids: [n.id], created: 0 })
  for (const v of data.volumes)
    if (v.driver === 'local' && v.created && !v.protected)
      out.push({ kind: 'volume', name: v.name, ids: [], created: v.created })
  return out
}
function key(t: Target) {
  return t.kind + '/' + t.name
}
function same(a: Target, b: Target) {
  return key(a) === key(b) && a.created === b.created && a.ids.join() === b.ids.join()
}
export function ResourceAccess(props: DataProps) {
  const [revision, reload] = useState(0)
  useEffect(() => {
    const update = () => reload((r) => r + 1)
    window.addEventListener('zentauri-directory', update)
    return () => window.removeEventListener('zentauri-directory', update)
  }, [])
  return <ResourceEditor key={props.context + revision} {...props} />
}
function ResourceEditor({ data, call, context }: DataProps) {
  const [directory, list] = useState<Directory>(),
    [space, set] = useState<Space>(),
    [selected, select] = useState<Target>(),
    [user, pick] = useState('')
  const { busy, run, status } = useFeedback()
  useEffect(() => {
    let active = true
    void run(async () => {
      const [d, s] = await Promise.all([call<Directory>('user.list'), call<Space>('resource.list')])
      if (active) {
        list(d)
        set(s)
      }
    })
    return () => {
      active = false
    }
  }, [call])
  const targets = inventory(data),
    prior = space?.shares.find((s) => selected && key(s.target) === key(selected))
  const users = directory?.users.filter((u) => !u.admin).map((u) => u.name) || []
  const teams = directory?.teams.map((t) => t.name) || []
  const limited = space?.limited.includes(user)
  async function save(op: string, args: Record<string, unknown>) {
    set(await call<Space>('resource.' + op, args))
    select(undefined)
    window.dispatchEvent(new Event('access-changed'))
  }
  return (
    <section className="panel pad col security">
      <h2 className="row">
        <Users />
        Resource access · {context}
      </h2>
      <small>
        Share an exact Docker resource with a user or team. Accounts without an environment role see only
        their grants. Existing roles continue to apply unless you restrict the account. Legacy container
        limits take precedence.
      </small>
      {space && (
        <>
          <details className="security-group">
            <summary>Restrict existing roles · {space.limited.length} restricted</summary>
            <div className="row tools">
              <select aria-label="Account to restrict" value={user} onChange={(e) => pick(e.target.value)}>
                <option value="">Select user</option>
                {users.map((u) => (
                  <option key={u} value={u}>
                    {u}
                    {space.limited.includes(u) ? ' · Shared resources only' : ''}
                  </option>
                ))}
              </select>
              <button
                disabled={!user || busy}
                onClick={() => {
                  if (
                    window.confirm(
                      limited
                        ? 'Restore all environment permissions for ' + user + '?'
                        : 'Limit ' +
                            user +
                            ' to shared resources? Without grants they will see an empty inventory.',
                    )
                  )
                    void run(() => save('limit', { name: user, limited: !limited }), 'Account scope saved.')
                }}
              >
                {limited ? 'Restore environment roles' : 'Limit to shared resources'}
              </button>
            </div>
          </details>
          <details className="security-group">
            <summary>Current grants · {space.shares.length}</summary>
            {space.shares.length === 0 && <small>No resources shared yet.</small>}
            {space.shares.map((s) => {
              const t = targets.find((t) => key(t) === key(s.target)),
                valid = !!t && same(t, s.target)
              return (
                <div key={s.version} className="row tools spread">
                  <div>
                    <strong>{s.target.name}</strong> · {s.target.kind}
                    {!valid && ' · Identity changed or missing'}
                    <small>
                      {[
                        ...Object.entries(s.users).map(([n, l]) => n + ' · ' + l),
                        ...Object.entries(s.teams).map(([n, l]) => 'Team ' + n + ' · ' + l),
                      ].join(', ') || 'No principals'}
                    </small>
                  </div>
                  <div className="row">
                    <button disabled={busy || !t} onClick={() => select(t)}>
                      {valid ? 'Edit' : 'Review replacement'}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm('Remove all direct grants on ' + s.target.name + '?'))
                          void run(
                            () =>
                              save('remove', { target: s.target, version: s.version, name: s.target.name }),
                            'Resource grants removed.',
                          )
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              )
            })}
          </details>
          <label>
            Share a resource
            <select
              value={selected ? key(selected) : ''}
              onChange={(e) => select(targets.find((t) => key(t) === e.target.value))}
            >
              <option value="">Choose a stack, container, volume or network</option>
              {targets.map((t) => (
                <option key={key(t)} value={key(t)}>
                  {t.kind} · {t.name}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <form
              key={key(selected) + (prior?.version || '')}
              className="col"
              onSubmit={(e) => {
                const f = fields(e)
                const grants = (people: string[], prefix: string) =>
                  Object.fromEntries(people.flatMap((n) => (f[prefix + n] ? [[n, f[prefix + n]]] : [])))
                if (
                  prior &&
                  !same(prior.target, selected) &&
                  !window.confirm('Replace existing grants with this new Docker identity?')
                )
                  return
                void run(
                  () =>
                    save('save', {
                      target: selected,
                      name: selected.name,
                      version: prior?.version || '',
                      users: grants(users, 'u.'),
                      teams: grants(teams, 't.'),
                    }),
                  'Resource grants saved.',
                )
              }}
            >
              <small>
                {selected.ids.map((id) => id.slice(0, 12)).join(' · ') ||
                  new Date(selected.created * 1000).toLocaleString()}
                . View includes diagnostics and logs. Operate adds lifecycle controls. Owners can also{' '}
                {
                  {
                    stack: 'redeploy an eligible editor stack and change service limits',
                    container: 'update standalone limits and restart policy',
                    network: 'connect their own running standalone containers',
                    volume: 'create an archive on the server',
                  }[selected.kind]
                }
                . Only global administrators can assign access.
              </small>
              {prior && !same(prior.target, selected) && (
                <div className="notice">
                  Docker identity changed. Saving will reassign access to this replacement.
                </div>
              )}
              <div className="security-grid security-principals">
                {(['users', 'teams'] as const).map((type) =>
                  (type === 'users' ? users : teams).map((n) => (
                    <label key={type + n}>
                      {type === 'users' ? 'User' : 'Team'} · {n}
                      <select name={type[0] + '.' + n} defaultValue={prior?.[type]?.[n] || ''}>
                        <option value="">No direct grant</option>
                        <option value="view">View</option>
                        {['container', 'stack'].includes(selected.kind) && (
                          <option value="operate">Operate</option>
                        )}
                        <option value="owner">Owner</option>
                      </select>
                    </label>
                  )),
                )}
              </div>
              {!users.length && !teams.length && <small>Create a user or team first.</small>}
              <div className="row">
                <button disabled={busy || !targets.some((t) => same(t, selected))} className="primary">
                  Save resource grants
                </button>
                <button type="button" onClick={() => select(undefined)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </>
      )}
      {status}
    </section>
  )
}
export function MyResources({ data, context, session, call }: DataProps) {
  const grants = session.user?.resources?.[context]?.grants || []
  if (!grants.length) return null
  const targets = inventory(data)
  const eligible = data.containers.filter(
    (c) =>
      !c.stack &&
      c.state === 'running' &&
      grants.some((g) => g.level === 'owner' && g.target.kind === 'container' && g.target.ids.includes(c.id)),
  )
  return (
    <section className="panel pad col security">
      <h2>Shared with me</h2>
      {grants.map((g) => (
        <ResourceActions
          key={g.version}
          {...{ g, call, eligible, session, data }}
          current={targets.some((t) => same(g.target, t))}
        />
      ))}
    </section>
  )
}
function ResourceActions({
  g,
  call,
  eligible,
  session,
  data,
  current,
}: {
  g: Grant
  call: Call
  eligible: Snapshot['containers']
  session: Session
  data: Snapshot
  current: boolean
}) {
  const { run, busy, status } = useFeedback()
  const { name, kind } = g.target
  const stack = kind === 'stack',
    network = kind === 'network',
    volume = kind === 'volume'
  const denied = !!(
    session.gitOnly ||
    session.maintenance ||
    (!stack &&
      (session.restricted || (!volume && (session.limits || session.registries || session.changeControl))))
  )
  const services = [
    ...new Set(
      data.containers
        .filter((c) => c.stack === name)
        .map((c) => c.service)
        .filter(Boolean),
    ),
  ]
  return (
    <details className="security-group">
      <summary>
        {name} · {kind} · {g.level}
      </summary>
      {!current ? (
        <small>The resource changed. Ask an administrator to review access.</small>
      ) : g.level !== 'owner' ? (
        <small>Open the corresponding inventory to view this resource.</small>
      ) : denied ? (
        <small>Server policy currently prevents changes.</small>
      ) : (
        <form
          className="col"
          onSubmit={(e) => {
            const { service, cpus, memory, restart, confirm, mode, id } = fields(e)
            const action = stack ? 'sync' : network ? mode : volume ? 'backup' : 'update'
            const overrides =
              cpus || memory || restart
                ? {
                    service: service || undefined,
                    cpus: cpus || undefined,
                    memory: memory ? (stack ? memory + 'm' : memory) : undefined,
                    restart: restart || undefined,
                  }
                : null
            void run(async () => {
              if (overrides && stack && !service) throw Error('Choose a service to update.')
              if (!overrides && !stack && !network && !volume) throw Error('Specify at least one setting.')
              if (confirm !== name) throw Error('Enter the resource name exactly.')
              await call('shared.' + action, { name, version: g.version, confirm, id, overrides })
              window.dispatchEvent(new Event('access-changed'))
            }, 'Change applied. Refresh the inventory to see the result.')
          }}
        >
          <small>
            {stack
              ? 'Redeploy the stored editor project. You can optionally update one service. Imported, Git and advanced projects require an administrator.'
              : network
                ? 'Only your own running standalone containers are eligible. Disconnecting a container can interrupt traffic.'
                : volume
                  ? 'Create a private server-side backup. An administrator controls download and restore.'
                  : 'Apply selected settings to the running Docker configuration. Leave fields blank to keep current values.'}
          </small>
          <div className="security-grid">
            {stack && (
              <label>
                Service
                <select name="service">
                  <option value="">Redeploy unchanged</option>
                  {services.map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
            )}
            {network && (
              <>
                <label>
                  Action
                  <select name="mode">
                    <option value="connect">Connect</option>
                    <option value="disconnect">Disconnect</option>
                  </select>
                </label>
                <label>
                  Container
                  <select name="id" required>
                    <option value="">Select container</option>
                    {eligible.map((c) => (
                      <option value={c.id} key={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            {!network && !volume && (
              <>
                <label>
                  CPUs
                  <input type="number" step="0.01" min="0.01" max="64" name="cpus" />
                </label>
                <label>
                  Memory (MiB)
                  <input type="number" min="16" max="65536" name="memory" />
                </label>
                <label>
                  Restart policy
                  <select name="restart">
                    <option value="">Keep current</option>
                    {['no', 'always', 'on-failure', 'unless-stopped'].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <label>
              Type {name} to confirm
              <input name="confirm" required autoComplete="off" />
            </label>
          </div>
          <div>
            <button disabled={busy}>
              {stack
                ? 'Redeploy stack'
                : network
                  ? 'Apply network change'
                  : volume
                    ? 'Create backup'
                    : 'Apply changes'}
            </button>
          </div>
        </form>
      )}
      {status}
    </details>
  )
}
