import { tr } from './locale'
import { ResourcePage, ResourceParent } from './ResourcePage'
import { useStackNavigation } from './stackNavigation'
import { useEffect, useState, type FormEvent } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Folders,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserRound,
  UsersRound,
} from 'lucide-react'
import {
  actions,
  formatDate,
  type Args,
  type Directory,
  type EnvironmentGroup,
  type Grants,
  type Log,
  type Role,
  type Team,
  type User,
} from './model'
import { IconButton, Modal, SearchBox } from './ui'
import { roleNames, priorities, type ResolvedDirectory } from './permissions'
import './audit.css'

type Props = {
  hash?: string
  audit: boolean
  contexts: string[]
  call: <T = unknown>(op: string, args?: Args) => Promise<T>
  refresh: () => void
  me: string
  demo: boolean
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong. Please try again.'
const wrap = { flexWrap: 'wrap' } as const

function mergeGrants(sources: Grants[]): Grants {
  const result: Grants = Object.create(null)
  for (const grants of sources) {
    for (const [context, role] of Object.entries(grants)) {
      if (!result[context] || priorities[role] > priorities[result[context]]) result[context] = role
    }
  }
  return result
}

function inheritedGrants(directory: Directory, entry: User | Team) {
  const team = 'members' in entry
  const memberships = team ? [entry] : directory.teams.filter((t) => t.members.includes(entry.name))
  const sources = team ? [] : memberships.map((t) => t.grants)
  for (const group of directory.groups ?? []) {
    const roles: Role[] = []
    if (!team && Object.hasOwn(group.users, entry.name)) roles.push(group.users[entry.name])
    for (const member of memberships) {
      if (Object.hasOwn(group.teams, member.name)) roles.push(group.teams[member.name])
    }
    for (const role of roles)
      sources.push(Object.fromEntries(group.contexts.map((context) => [context, role])))
  }
  return mergeGrants(sources)
}

export function AccessPage(props: Props) {
  const key = JSON.stringify([props.me, props.demo, props.audit])
  return props.audit ? <Audit key={key} {...props} /> : <Accounts key={key} {...props} />
}

function useList<T>(call: Props['call'], op: string) {
  const [data, setData] = useState<T>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    call<T>(op)
      .then((result) => {
        if (current) setData(result)
      })
      .catch((error) => {
        if (current) setError(message(error))
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
    // Both endpoints are global. Dashboard polling may recreate the call function.
  }, [op, version])
  const reload = () => {
    // Hide stale counts immediately, before the effect requests a fresh history.
    setLoading(true)
    setVersion((v) => v + 1)
  }
  const button = (
    <IconButton label="Refresh" disabled={loading} onClick={reload}>
      <RefreshCw size={16} className={loading ? 'spin' : ''} />
    </IconButton>
  )
  return { data, loading, error, reload, button }
}

type Change = { team: boolean; entry?: User | Team; remove?: boolean }
type GroupChange = { group: true; entry?: EnvironmentGroup; remove?: boolean }
const tabs = ['Users', 'Teams', 'Groups'] as const

const directoryPage = '#/users-teams'
function Accounts({ contexts, call, me, demo, refresh, hash = directoryPage }: Props) {
  const { data, loading, error, reload, button } = useList<ResolvedDirectory>(call, 'user.list')
  useEffect(() => {
    window.addEventListener('zentauri-scopes', reload)
    return () => window.removeEventListener('zentauri-scopes', reload)
  }, [reload])
  const [tab, setTab] = useState<(typeof tabs)[number]>('Users')
  const team = tab === 'Teams'
  const group = tab === 'Groups'
  const [query, setQuery] = useState('')
  const [dialog, setDialog] = useState<Change | GroupChange>()
  const [success, setSuccess] = useState('')
  const entries = group ? [] : ((team ? data?.teams : data?.users) ?? [])
  const term = query.trim().toLowerCase()
  const rows = entries.filter((row) => row.name.toLowerCase().includes(term))
  const groups = group
    ? (data?.groups ?? []).filter((g) =>
        [
          g.name,
          g.description,
          ...g.tags,
          ...g.contexts,
          ...Object.keys(g.users),
          ...Object.keys(g.teams),
        ].some((label) => label.toLowerCase().includes(term)),
      )
    : []
  const route = hash.startsWith(directoryPage + '/') ? hash.slice(directoryPage.length + 1) : ''
  function close() {
    setDialog(undefined)
    if (route) location.hash = directoryPage
  }
  function open(change: Change | GroupChange) {
    setSuccess('')
    if (change.remove) {
      setDialog(change)
      return
    }
    const kind = 'group' in change ? 'group' : change.team ? 'team' : 'user'
    location.hash =
      directoryPage + '/' + kind + (change.entry ? '/edit/' + encodeURIComponent(change.entry.name) : '/new')
  }
  function saved(text: string) {
    close()
    setSuccess(text)
    setQuery('')
    reload()
    window.dispatchEvent(new Event('zentauri-directory'))
    refresh()
  }
  if (route) {
    const [kind, action, encoded, extra] = route.split('/')
    const invalid = (
      <section className="panel pad col">
        <p>{error || (loading ? 'Loading directory…' : 'This entry is unavailable.')}</p>
        <div>
          <button onClick={close}>Back to users and teams</button>
        </div>
      </section>
    )
    if (
      !data ||
      extra !== undefined ||
      (action !== 'new' && action !== 'edit') ||
      (action === 'new') !== (encoded === undefined)
    )
      return invalid
    const props = { contexts, directory: data, call, onClose: close, onSave: saved }
    if (kind === 'group') {
      const entry = data.groups?.find((g) => encodeURIComponent(g.name) === encoded)
      if (encoded !== undefined && !entry) return invalid
      return <GroupEditor key={route} group entry={entry} {...props} />
    }
    if (kind !== 'user' && kind !== 'team') return invalid
    const entry = (kind === 'team' ? data.teams : data.users).find(
      (v) => encodeURIComponent(v.name) === encoded,
    )
    if (
      encoded !== undefined &&
      (!entry || ('provider' in entry && entry.provider) || (demo && kind === 'user' && entry.name === me))
    )
      return invalid
    return <Editor key={route} team={kind === 'team'} entry={entry} {...props} me={me} demo={demo} />
  }
  return (
    <div className="col">
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {success && (
        <div role="status" className="notice">
          {success}
        </div>
      )}
      <section className="panel">
        <div className="panel-head" style={wrap}>
          <div className="tabs">
            {tabs.map((name) => (
              <button
                key={name}
                className={tab === name ? 'active' : ''}
                aria-pressed={tab === name}
                onClick={() => {
                  setTab(name)
                  setQuery('')
                  setSuccess('')
                }}
              >
                {tr(name)}{' '}
                {name === 'Groups'
                  ? data?.groups?.length
                  : name === 'Teams'
                    ? data?.teams.length
                    : data?.users.length}
              </button>
            ))}
          </div>
          <div className="row" style={wrap}>
            <SearchBox
              placeholder={tr('Search ' + tab.toLowerCase() + '…')}
              value={query}
              change={setQuery}
            />
            {button}
            <button
              className="primary"
              onClick={() => open(group ? { group: true } : { team })}
              disabled={!data || loading || !!error}
            >
              <Plus size={16} /> {tr(group ? 'Add group' : team ? 'Add team' : 'Add user')}
            </button>
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{group ? 'Environment group' : 'Name'}</th>
                <th>{group ? 'Environments' : team ? 'Members' : 'Teams'}</th>
                <th>{group ? 'Granted roles' : 'Effective access'}</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((entry) => (
                <tr key={entry.name}>
                  <td style={{ maxWidth: 330, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                    <div className="row">
                      <Folders size={17} />
                      <strong>{entry.name}</strong>
                    </div>
                    {entry.description && (
                      <div className="muted" style={{ marginTop: 6 }}>
                        {entry.description}
                      </div>
                    )}
                    {!!entry.tags.length && (
                      <div className="row" style={{ ...wrap, marginTop: 8 }}>
                        {entry.tags.map((tag) => (
                          <span className="pill" key={tag}>
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td>
                    <div className="row" style={wrap}>
                      {entry.contexts.map((context) => (
                        <span key={context} className="pill">
                          {context}
                        </span>
                      ))}
                      {!entry.contexts.length && <span className="muted">No environments</span>}
                    </div>
                  </td>
                  <td>
                    <div className="row" style={wrap}>
                      {Object.entries(entry.teams).map(([name, role]) => (
                        <span key={'team-' + name} className="pill">
                          <UsersRound size={13} />
                          {name} · {tr(roleNames[role])}
                        </span>
                      ))}
                      {Object.entries(entry.users).map(([name, role]) => (
                        <span key={'user-' + name} className="pill">
                          <UserRound size={13} />
                          {name} · {tr(roleNames[role])}
                        </span>
                      ))}
                      {!Object.keys(entry.users).length && !Object.keys(entry.teams).length && (
                        <span className="muted">No grants</span>
                      )}
                    </div>
                  </td>
                  <td>
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      <IconButton
                        label={tr('Edit') + ' ' + entry.name}
                        disabled={loading || !!error}
                        onClick={() => open({ group: true, entry })}
                      >
                        <Pencil size={16} />
                      </IconButton>
                      <IconButton
                        label={tr('Remove') + ' ' + entry.name}
                        disabled={loading || !!error}
                        onClick={() => open({ group: true, entry, remove: true })}
                      >
                        <Trash2 size={16} />
                      </IconButton>
                    </div>
                  </td>
                </tr>
              ))}
              {data &&
                rows.map((entry) => {
                  const memberships = data.teams.filter((t) => t.members.includes(entry.name))
                  const related = 'members' in entry ? entry.members : memberships.map((t) => t.name)
                  const resolved = team ? undefined : data.effective?.find((u) => u.name === entry.name)
                  const grants = resolved?.grants ?? mergeGrants([entry.grants, inheritedGrants(data, entry)])
                  const provider = 'provider' in entry ? entry.provider : undefined
                  const admin = 'admin' in entry && entry.admin
                  const self = !team && entry.name === me
                  const locked = self && demo
                  const last = admin && data.users.filter((user) => user.admin).length === 1
                  return (
                    <tr key={entry.name}>
                      <td>
                        <div className="row">
                          {team ? <UsersRound size={17} /> : <UserRound size={17} />}
                          <strong>{entry.name}</strong>
                          {self && <span className="pill">You</span>}
                          {provider && <span className="pill">{provider}</span>}
                        </div>
                      </td>
                      <td>
                        <div className="row" style={wrap}>
                          {related.length ? (
                            related.map((name) => (
                              <span className="pill" key={name}>
                                {name}
                              </span>
                            ))
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="row" style={wrap}>
                          {admin ? (
                            <span className="pill good">
                              <ShieldCheck size={14} /> Global admin
                            </span>
                          ) : Object.keys(grants).length ? (
                            Object.entries(grants).map(([context, role]) => (
                              <span key={context} className="pill">
                                {context} · {tr(roleNames[role])}
                                {resolved?.resources?.[context]?.limited && ' · Shared only'}
                                {resolved?.limits?.[context] &&
                                  ' · ' + resolved.limits[context].length + ' IDs only'}
                              </span>
                            ))
                          ) : (
                            <span className="muted">No access</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          <button
                            className="icon-btn"
                            disabled={locked || !!provider || loading || !!error}
                            onClick={() => open({ team, entry })}
                            title={
                              provider
                                ? 'Managed by ' + provider
                                : locked
                                  ? 'The demo profile is read-only'
                                  : 'Edit'
                            }
                            aria-label={tr('Edit') + ' ' + entry.name}
                          >
                            <Pencil size={16} />
                          </button>
                          <button
                            className="icon-btn"
                            disabled={locked || last || loading || !!error}
                            onClick={() => open({ team, entry, remove: true })}
                            title={last ? 'Keep at least one global administrator' : 'Remove'}
                            aria-label={tr('Remove') + ' ' + entry.name}
                          >
                            <Trash2 size={16} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              {!rows.length && !groups.length && (
                <tr>
                  <td colSpan={4} className="muted">
                    {loading
                      ? 'Loading…'
                      : error
                        ? 'Directory unavailable.'
                        : query
                          ? 'No matches for your search.'
                          : group
                            ? 'Add an environment group to apply roles across multiple Docker contexts.'
                            : 'No teams yet. Add a team to share environment roles.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {dialog &&
        data &&
        ('group' in dialog ? (
          <GroupEditor
            {...dialog}
            contexts={contexts}
            directory={data}
            call={call}
            onClose={() => setDialog(undefined)}
            onSave={saved}
          />
        ) : (
          <Editor
            {...dialog}
            contexts={contexts}
            directory={data}
            call={call}
            me={me}
            demo={demo}
            onClose={() => setDialog(undefined)}
            onSave={saved}
          />
        ))}
    </div>
  )
}

type EditorProps = Change &
  Pick<Props, 'call' | 'me' | 'contexts' | 'demo'> & {
    directory: Directory
    onClose: () => void
    onSave: (text: string) => void
  }

type GroupEditorProps = GroupChange &
  Pick<EditorProps, 'directory' | 'contexts' | 'call' | 'onSave' | 'onClose'>

function GroupEditor({ entry, remove, directory, contexts, call, onSave, onClose }: GroupEditorProps) {
  const [busy, setBusy] = useState(false)
  const [dirty, mark] = useState(false)
  const navigation = useStackNavigation(!remove && (dirty || busy), busy, {
    message: 'Leaving this page discards your unsaved access changes.',
  })
  const Frame = remove ? Modal : ResourcePage
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(entry?.contexts ?? [])
  const [grants, setGrants] = useState({ users: entry?.users ?? {}, teams: entry?.teams ?? {} })
  const [search, setSearch] = useState('')
  const title = tr((remove ? 'Remove' : entry ? 'Edit' : 'Add') + ' environment group')
  const environments = [...new Set([...contexts, ...(entry?.contexts ?? [])])]
  const principals = [
    ...directory.teams.map((t) => ({ name: t.name, type: 'teams' as const })),
    ...directory.users.filter((u) => !u.provider).map((u) => ({ name: u.name, type: 'users' as const })),
  ]
  const matches = principals.filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const name = entry?.name ?? String(form.get('name') ?? '').trim()
    const tags = [
      ...new Set(
        String(form.get('tags') ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ]
    if (!entry && !/^[a-z0-9][a-z0-9.+@_ -]*$/i.test(name))
      return setError(
        'Use letters, digits, spaces, dot, underscore, +, @ or hyphen. Start with a letter or digit.',
      )
    if (!entry && directory.groups?.some((group) => group.name.toLowerCase() === name.toLowerCase()))
      return setError('This group name is already in use.')
    if (tags.length > 32 || tags.some((tag) => [...tag].length > 40))
      return setError('Use up to 32 tags with at most 40 characters each.')
    setBusy(true)
    setError('')
    try {
      if (remove) await call('group.remove', { name })
      else
        await call('group.save', {
          name,
          description: String(form.get('description') ?? '').trim(),
          tags,
          contexts: selected,
          ...grants,
          createOnly: !entry,
        })
      navigation.leave()
      onSave(name + ' ' + tr(remove ? 'was removed.' : entry ? 'was updated.' : 'was added.'))
    } catch (error) {
      setError(message(error))
      setBusy(false)
    }
  }

  return (
    <ResourceParent.Provider value={tr('Users & teams')}>
      <Frame
        title={title}
        onClose={() => {
          if (!busy) onClose()
        }}
        wide={!remove}
      >
        <form className={!remove ? 'panel pad col' : undefined} onChange={() => mark(true)} onSubmit={submit}>
          {remove ? (
            <div>
              <p>
                Remove <strong>{entry?.name}</strong>?
              </p>
              <p className="muted">
                This revokes the roles granted by this group. Docker contexts and workloads stay in place.
              </p>
            </div>
          ) : (
            <>
              <div className="form-grid">
                <label>
                  Group name
                  <input
                    required
                    name="name"
                    readOnly={!!entry}
                    defaultValue={entry?.name}
                    placeholder="Production fleet"
                    maxLength={64}
                  />
                </label>
                <label>
                  Tags
                  <input name="tags" defaultValue={entry?.tags.join(', ')} placeholder="production, europe" />
                </label>
                <label className="wide">
                  Description
                  <input
                    name="description"
                    defaultValue={entry?.description}
                    placeholder="Customer-facing workloads"
                    maxLength={500}
                  />
                </label>
              </div>
              <strong>Environments · {selected.length} selected</strong>
              <div className="form-grid" style={{ maxHeight: 145, overflow: 'auto' }}>
                {environments.map((context) => (
                  <label className="check" key={context}>
                    <input
                      type="checkbox"
                      checked={selected.includes(context)}
                      onChange={(event) =>
                        setSelected(
                          event.target.checked
                            ? [...selected, context]
                            : selected.filter((c) => c !== context),
                        )
                      }
                    />
                    <span style={{ overflowWrap: 'anywhere' }}>
                      {context}
                      {!contexts.includes(context) && <small className="muted"> · Unavailable</small>}
                    </span>
                  </label>
                ))}
                {!environments.length && (
                  <span className="muted wide">Discover Docker contexts to add environments.</span>
                )}
              </div>
              <div className="row" style={{ ...wrap, justifyContent: 'space-between' }}>
                <strong>Team and user roles</strong>
                {principals.length > 6 && (
                  <SearchBox value={search} change={setSearch} placeholder="Find a team or user…" />
                )}
              </div>
              <div className="form-grid" style={{ maxHeight: 210, overflow: 'auto' }}>
                {matches.map(({ type, name }) => (
                  <label key={type + name}>
                    <span className="row" style={{ overflowWrap: 'anywhere' }}>
                      {type === 'teams' ? <UsersRound size={15} /> : <UserRound size={15} />} {name}
                    </span>
                    <select
                      aria-label={(type === 'teams' ? 'Team ' : 'User ') + name + ' role'}
                      value={Object.hasOwn(grants[type], name) ? grants[type][name] : ''}
                      onChange={(event) => {
                        const next = { ...grants[type] }
                        if (event.target.value) next[name] = event.target.value as Role
                        else delete next[name]
                        setGrants({ ...grants, [type]: next })
                      }}
                    >
                      <option value="">No group role</option>
                      {Object.entries(roleNames).map(([role, label]) => (
                        <option key={role} value={role}>
                          {tr(label)}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
                {!matches.length && <span className="muted wide">No matching teams or users.</span>}
              </div>
              <small className="muted">
                Roles apply to every selected environment. The highest applicable role wins. Assign external
                accounts through their teams.
              </small>
            </>
          )}
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
          <div className="modal-actions">
            <button type="button" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className={remove ? 'danger' : 'primary'} disabled={busy}>
              {busy ? 'Working…' : remove ? 'Remove group' : entry ? 'Save changes' : 'Add group'}
            </button>
          </div>
        </form>
        {navigation.confirmation}
      </Frame>
    </ResourceParent.Provider>
  )
}

function Editor({ team, entry, remove, contexts, directory, call, me, demo, onSave, onClose }: EditorProps) {
  const [busy, setBusy] = useState(false)
  const [dirty, mark] = useState(false)
  const navigation = useStackNavigation(!remove && (dirty || busy), busy, {
    message: 'Leaving this page discards your unsaved access changes.',
  })
  const Frame = remove ? Modal : ResourcePage
  const [error, setError] = useState('')
  const [name, setName] = useState(entry?.name ?? '')
  const [grants, setGrants] = useState<Grants>(entry?.grants ?? {})
  const [admin, setAdmin] = useState(!!entry && 'admin' in entry && entry.admin)
  const [members, setMembers] = useState(entry && 'members' in entry ? entry.members : [])
  const inherited = entry ? inheritedGrants(directory, entry) : {}
  const environments = [...new Set([...contexts, ...Object.keys(grants), ...Object.keys(inherited)])]
  const last =
    !!entry && 'admin' in entry && entry.admin && directory.users.filter((user) => user.admin).length === 1
  const noun = team ? 'team' : 'user'
  const title = tr((remove ? 'Remove ' : entry ? 'Edit ' : 'Add ') + noun)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const id = name.trim()
    const taken = (team ? directory.teams : directory.users).some(
      (row) => row.name.toLowerCase() === id.toLowerCase(),
    )
    if (!entry && taken) return setError('That name is already in use.')
    if (!entry && !(team ? /^[a-z0-9][a-z0-9.+@_ -]*$/i : /^[a-z0-9][a-z0-9.+@_-]*$/i).test(id)) {
      return setError(
        'Start with a letter or digit. Use letters, digits, dot, underscore, +, @ or hyphen. Only team names may include spaces.',
      )
    }
    const password = String(new FormData(event.currentTarget).get('password') ?? '')
    if (password && [...password].length < 12) return setError('Use at least 12 characters.')
    setBusy(true)
    setError('')
    try {
      const args = remove
        ? { name: id }
        : team
          ? { name: id, members, grants }
          : { name: id, admin, grants, password }
      await call(noun + (remove ? '.remove' : '.save'), args)
      navigation.leave()
      onSave(id + ' ' + tr(remove ? 'was removed.' : entry ? 'was updated.' : 'was added.'))
    } catch (error) {
      setError(message(error))
      setBusy(false)
    }
  }

  return (
    <ResourceParent.Provider value={tr('Users & teams')}>
      <Frame
        title={title}
        onClose={() => {
          if (!busy) onClose()
        }}
      >
        <form className={!remove ? 'panel pad col' : undefined} onChange={() => mark(true)} onSubmit={submit}>
          {remove ? (
            <div>
              <p>
                Remove <strong>{name}</strong>?
              </p>
              <p className="muted">
                {entry && 'provider' in entry && entry.provider
                  ? 'This ends all active sessions. Remove access at the identity provider too, or the account can be provisioned again.'
                  : team
                    ? 'Members will lose the roles granted by this team. Their own roles and other teams stay unchanged.'
                    : 'This revokes all active sessions and removes the account from every team.'}
              </p>
            </div>
          ) : (
            <>
              <label>
                {team ? 'Team name' : 'Username'}
                <input
                  required
                  autoFocus={!entry}
                  autoComplete="off"
                  maxLength={64}
                  readOnly={!!entry}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={team ? 'Platform' : 'alex'}
                />
              </label>
              {team ? (
                <div className="col">
                  <strong>Members · {members.length}</strong>
                  <div className="form-grid" style={{ maxHeight: 175, overflow: 'auto' }}>
                    {directory.users.map((user) => (
                      <label key={user.name} className="check">
                        <input
                          type="checkbox"
                          disabled={!!user.provider}
                          title={user.provider ? 'Membership is synchronized by ' + user.provider : undefined}
                          checked={members.includes(user.name)}
                          onChange={(e) =>
                            setMembers(
                              e.target.checked
                                ? [...members, user.name]
                                : members.filter((n) => n !== user.name),
                            )
                          }
                        />
                        <span style={{ overflowWrap: 'anywhere' }}>
                          {user.name}
                          {user.provider && <small className="muted"> · {user.provider}</small>}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {demo ? (
                    <span className="muted">Demo accounts are temporary and cannot sign in.</span>
                  ) : (
                    <label>
                      {entry ? 'Reset password' : 'Password'}
                      <input
                        name="password"
                        type="password"
                        autoComplete="new-password"
                        minLength={12}
                        maxLength={1024}
                        required={!entry}
                        placeholder={
                          entry ? 'Leave blank to keep the current password' : 'At least 12 characters'
                        }
                      />
                      {entry && (
                        <small className="muted">
                          Changing the password ends all sessions for this account.
                        </small>
                      )}
                    </label>
                  )}
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={admin}
                      disabled={last}
                      onChange={(e) => setAdmin(e.target.checked)}
                    />{' '}
                    Global administrator
                  </label>
                  {admin && (
                    <div className="notice">
                      Full access to every environment, users, teams and audit history.
                      {last && ' At least one global administrator is required.'}
                    </div>
                  )}
                  {!admin && entry?.name === me && (
                    <div className="notice">Saving will remove your global administrator access.</div>
                  )}
                </>
              )}
              {!admin && (
                <div className="col">
                  <strong>Environment roles</strong>
                  <div className="form-grid">
                    {environments.map((context) => (
                      <label key={context} style={{ overflowWrap: 'anywhere' }}>
                        {context}
                        <select
                          value={Object.hasOwn(grants, context) ? grants[context] : ''}
                          onChange={(e) => {
                            const next = { ...grants }
                            if (e.target.value) setGrants({ ...next, [context]: e.target.value as Role })
                            else {
                              delete next[context]
                              setGrants(next)
                            }
                          }}
                        >
                          <option value="">
                            {Object.hasOwn(inherited, context) ? 'Inherit role' : 'No access'}
                          </option>
                          {Object.entries(roleNames).map(([value, label]) => (
                            <option key={value} value={value}>
                              {tr(label)}
                            </option>
                          ))}
                        </select>
                        {Object.hasOwn(inherited, context) && (
                          <small className="muted">Inherited · {tr(roleNames[inherited[context]])}</small>
                        )}
                      </label>
                    ))}
                  </div>
                  <small className="muted">
                    {environments.length
                      ? 'Viewer sees inventory. Helpdesk can also read logs, stats and redacted inspection data. Operator adds lifecycle actions. Admin adds creation and removal. Interactive access requires a global administrator.'
                      : 'No environments are available.'}
                  </small>
                  <small className="muted">
                    The highest direct, team or group role wins. Container ID restrictions then cap access at
                    Operator.
                  </small>
                </div>
              )}
            </>
          )}
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
          <div className="modal-actions">
            <button type="button" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className={remove ? 'danger' : 'primary'} disabled={busy}>
              {busy ? 'Working…' : remove || !entry ? title : 'Save changes'}
            </button>
          </div>
        </form>
        {navigation.confirmation}
      </Frame>
    </ResourceParent.Provider>
  )
}

const actionName = (op: string) =>
  op === 'audit.clear' ? 'Clear audit log' : Object.hasOwn(actions, op) ? actions[op] : op

function exportEvents(events: Log[]) {
  // Treat resource names as plain text in spreadsheet readers.
  const cell = (value: string) => {
    const safe = /^\s*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  const lines = [
    ['Time (UTC)', 'User', 'Operation', 'Target', 'Environment', 'Result', 'IP address'],
    ...events.map((e) => [
      new Date(e.time * 1000).toISOString(),
      e.user,
      e.op,
      e.target,
      e.context,
      e.success ? 'Success' : 'Failed',
      e.ip,
    ]),
  ].map((row) => row.map(cell).join(','))
  const url = URL.createObjectURL(
    new Blob(['\ufeff', lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }),
  )
  const link = document.createElement('a')
  link.download = 'zentauri-audit-' + new Date().toISOString().slice(0, 10) + '.csv'
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

type AuditHistory = { events: Log[]; revision: string; asOf: number; canClear: boolean }

function AuditCleanup({
  history,
  busy,
  onCancel,
  onClear,
}: {
  history: AuditHistory
  busy: boolean
  onCancel: () => void
  onClear: (args: Args) => void
}) {
  const [days, setDays] = useState(30)
  const [confirm, setConfirm] = useState('')
  const count = history.events.filter((e) => !days || e.time < history.asOf - 86400 * days).length
  const ready = count > 0 && !busy && (days > 0 || confirm === 'CLEAR')
  return (
    <section className="audit-cleanup" id="audit-cleanup" aria-labelledby="audit-heading">
      <div>
        <h2 id="audit-heading">Clear audit log</h2>
        <p className="muted">
          This permanently removes entries across all users and environments, regardless of table filters.
          Matching Zentauri events disappear from Activity. Docker logs, backups and forwarded events stay
          intact.
        </p>
      </div>
      <div className="audit-fields">
        <label>
          Entries to remove
          <select
            disabled={busy}
            value={days}
            onChange={(e) => {
              setDays(Number(e.target.value))
              setConfirm('')
            }}
          >
            {[7, 30, 90].map((n) => (
              <option key={n} value={n}>
                Older than {n} days
              </option>
            ))}
            <option value={0}>All existing entries</option>
          </select>
        </label>
        {!days && (
          <label>
            Type CLEAR to confirm
            <input
              autoComplete="off"
              disabled={busy}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </label>
        )}
        <div className="audit-count" role="status">
          <strong>
            {count} {count === 1 ? 'entry' : 'entries'} selected
          </strong>
          <small>{count ? 'The log will record this cleanup.' : 'No entries match this age.'}</small>
        </div>
      </div>
      <div className="row" style={wrap}>
        <button disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button
          className="danger"
          disabled={!ready}
          onClick={() => onClear({ days, confirm, revision: history.revision, expectedCount: count })}
        >
          <Trash2 /> {busy ? 'Clearing…' : 'Clear entries'}
        </button>
      </div>
    </section>
  )
}

function Audit({ contexts, call, demo, refresh }: Props) {
  const { data, loading, error, button, reload } = useList<AuditHistory>(call, 'audit.list')
  const [cleanup, setCleanup] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; failed?: boolean }>()
  async function clear(args: Args) {
    if (busy || loading || error || !data?.canClear || demo) return
    setBusy(true)
    try {
      const { removed } = await call<{ removed: number }>('audit.clear', args)
      setNotice({ text: removed === 1 ? 'Removed 1 audit entry.' : `Removed ${removed} audit entries.` })
      setPage(0)
      refresh()
    } catch (e) {
      setNotice({ text: message(e), failed: true })
    } finally {
      setBusy(false)
      setCleanup(false)
      reload()
    }
  }
  const [query, setQuery] = useState('')
  const [result, setResult] = useState('')
  const [context, setContext] = useState('')
  const [days, setDays] = useState('')
  const [page, setPage] = useState(0)
  const all = data?.events ?? []
  const environments = [...new Set([...contexts, ...all.map((e) => e.context).filter(Boolean)])]
  const since = days ? Date.now() / 1000 - 86400 * Number(days) : 0
  const term = query.trim().toLowerCase()
  const rows = all.filter(
    (e) =>
      (!result || (result === 'success') === e.success) &&
      (!context || context === e.context) &&
      e.time >= since &&
      [e.user, e.target, e.ip, e.context, e.op, actionName(e.op)].some((value) =>
        value.toLowerCase().includes(term),
      ),
  )
  const size = 25
  const offset = Math.min(page, Math.max(Math.ceil(rows.length / size) - 1, 0)) * size
  return (
    <div className="col">
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className={notice.failed ? 'error' : 'notice'} role={notice.failed ? 'alert' : 'status'}>
          {notice.text}
        </div>
      )}
      <section className="panel audit-history">
        <div className="panel-head" style={wrap}>
          <div className="row" style={wrap}>
            <SearchBox
              placeholder="Search activity…"
              value={query}
              change={(value) => {
                setQuery(value)
                setPage(0)
              }}
            />
            <select
              aria-label="Environment"
              value={context}
              style={{ width: 'auto', maxWidth: 210 }}
              onChange={(e) => {
                setContext(e.target.value)
                setPage(0)
              }}
            >
              <option value="">All environments</option>
              {environments.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
            <select
              aria-label="Result"
              style={{ width: 'auto' }}
              value={result}
              onChange={(e) => {
                setResult(e.target.value)
                setPage(0)
              }}
            >
              <option value="">All results</option>
              <option value="success">Success</option>
              <option value="failed">Failed</option>
            </select>
            <select
              aria-label="Time range"
              style={{ width: 'auto' }}
              value={days}
              onChange={(e) => {
                setDays(e.target.value)
                setPage(0)
              }}
            >
              <option value="">All time</option>
              <option value="1">Last 24 hours</option>
              <option value="7">Last 7 days</option>
              <option value="30">Last 30 days</option>
            </select>
          </div>
          <div className="row audit-actions">
            {!busy && button}
            <button disabled={!rows.length || loading} onClick={() => exportEvents(rows)}>
              <Download size={16} /> Export CSV
            </button>
            {!demo && data?.canClear && (
              <button
                disabled={busy || loading || !all.length || !!error}
                aria-expanded={cleanup}
                aria-controls="audit-cleanup"
                onClick={() => {
                  setNotice(undefined)
                  setCleanup(!cleanup)
                  if (!cleanup) reload()
                }}
              >
                <Trash2 /> Clear logs
              </button>
            )}
          </div>
        </div>
        {cleanup && !demo && !loading && !error && data?.canClear && (
          <AuditCleanup
            key={data.revision}
            history={data}
            busy={busy}
            onCancel={() => setCleanup(false)}
            onClear={clear}
          />
        )}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>User</th>
                <th>Action</th>
                <th>Target</th>
                <th>Environment</th>
                <th>IP address</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(offset, offset + size).map((e, i) => (
                <tr key={i}>
                  <td className="muted">{formatDate(e.time)}</td>
                  <td>{e.user || '—'}</td>
                  <td title={e.op}>{actionName(e.op)}</td>
                  <td>{e.target || '—'}</td>
                  <td>{e.context || '—'}</td>
                  <td className="muted">{e.ip || '—'}</td>
                  <td>
                    <span className={e.success ? 'pill good' : 'pill bad'}>
                      {e.success ? 'Success' : 'Failed'}
                    </span>
                  </td>
                </tr>
              ))}
              {!rows.length && (
                <tr>
                  <td colSpan={7} className="muted">
                    {loading
                      ? 'Loading…'
                      : error
                        ? 'Audit log unavailable.'
                        : all.length
                          ? 'No events match these filters.'
                          : 'No activity recorded yet.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', padding: '14px 20px' }}>
          <span className="muted">
            {rows.length
              ? offset + 1 + '–' + Math.min(offset + size, rows.length) + ' of ' + rows.length
              : '0'}{' '}
            events
          </span>
          {rows.length > size && (
            <div className="row">
              <IconButton disabled={!offset} label="Previous page" onClick={() => setPage(offset / size - 1)}>
                <ChevronLeft size={16} />
              </IconButton>
              <IconButton
                disabled={offset + size >= rows.length}
                label="Next page"
                onClick={() => setPage(offset / size + 1)}
              >
                <ChevronRight size={16} />
              </IconButton>
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
