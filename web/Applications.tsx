import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowUpRight, Boxes, Database, Folder, ScrollText } from 'lucide-react'
import type { Call } from './Resources'
import { MembershipButton, type Membership } from './Projects'
import { AppRemoval } from './AppRemoval'
import { installedState, type Installation } from './quickInstall'
import { resourceHash } from './resourceRoutes'
import { ContainerIcon, read } from './Desktop'
import { launcherLinks, webAddress } from './desktop'
import { appPage, applicationGroups, databaseImage } from './applications'
import { bytes, type Snapshot } from './model'

type Usage = {
  rows: {
    id: string
    writable: number | null
    mounts: { kind: string; source: string; target: string; size: number | null; writable: boolean }[]
  }[]
}
type Proxy = { routes?: { label: string; target: string }[]; port: number }
type Dependencies = { id: string; dependencies: { name: string; ids: string[] }[] }[]
type Props = {
  data: Snapshot
  scope: string
  hash: string
  call: Call
  membership: Membership
  refresh: () => Promise<void>
}
export function Applications({ data, scope, hash, call, membership, refresh }: Props) {
  const groups = applicationGroups(data),
    key = new URLSearchParams(hash.split('?')[1]).get('app')
  const group = groups.find((g) => g.key === key)
  const [filter, search] = useState(''),
    [usage, report] = useState<Usage>(),
    [proxy, routes] = useState<Proxy>(),
    [installed, record] = useState<Installation[]>([]),
    [deps, link] = useState<Dependencies>([]),
    [scan, measure] = useState(false),
    [error, say] = useState(''),
    [purge, review] = useState(false)
  const ids = group?.members.map((m) => m.id).join(',')
  useEffect(() => {
    if (!ids) return
    let valid = true
    const load = async () => {
      try {
        const v = await call<Usage>(scan ? 'inspector.measure' : 'inspector.overview', { inventory: false })
        if (valid) report(v)
      } catch (e) {
        if (valid) say((e as Error).message)
      }
    }
    void load()
    call<Installation[]>('storage.appList')
      .then((v) => valid && record(v))
      .catch(() => {})
    call<Proxy>('sites.status')
      .then((v) => valid && routes(v))
      .catch(() => {})
    call<Dependencies>('tools.dependencies')
      .then((v) => valid && link(v))
      .catch(() => {})
    return () => {
      valid = false
    }
  }, [ids, call, scan])
  if (!key)
    return (
      <div className="col v5-panel">
        <div className="v5-row">
          <input
            type="search"
            aria-label="Find an application"
            placeholder="Search apps and services…"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <div className="v5-grid">
          {groups
            .filter((g) =>
              [g.name, ...g.members.map((c) => c.image + ' ' + c.name)]
                .join(' ')
                .toLowerCase()
                .includes(filter.toLowerCase()),
            )
            .map((g) => {
              const c = g.members.find((c) => !databaseImage(c.image)) || g.members[0]
              return (
                <a className="panel pad col v5-app" href={appPage(g.key)} key={g.key}>
                  <div className="v5-row">
                    <ContainerIcon {...{ c, scope }} />
                    <strong>{g.name}</strong>
                    <ArrowUpRight />
                  </div>
                  <span>
                    {g.members.filter((c) => c.state === 'running').length} / {g.members.length} running ·{' '}
                    {g.managed ? 'Managed' : g.tracked ? 'Tracked' : 'External'}
                  </span>
                  <small>{g.members.map((c) => c.service || c.image).join(' · ')}</small>
                </a>
              )
            })}
        </div>
      </div>
    )
  const back = (
    <a href="#/applications">
      <ArrowLeft /> All applications
    </a>
  )
  if (!group)
    return (
      <div className="col">
        {back}
        <p>The application is no longer in this inventory.</p>
      </div>
    )
  const { name, members, stack } = group
  const app = stack ? installed.find((a) => a.name === name) : undefined
  const main = app && installedState(app, data, 'default', location.hostname).member
  const links = new Set(
    members
      .flatMap((c) => [webAddress(read(scope, c).url || ''), ...launcherLinks(c, location.hostname, true)])
      .filter(Boolean),
  )
  const domains = proxy?.routes?.filter((r) => members.some((c) => r.target.split(':')[0] === c.id)) || []
  const idsOnly = members.map((c) => c.id)
  const shared = (src: string) =>
    usage?.rows.filter((r) => !idsOnly.includes(r.id) && r.mounts.some((m) => m.source === src)).length
  if (purge && main && app && !app.shared)
    return (
      <AppRemoval
        data={data}
        call={call}
        target={{ ...app, id: main.id }}
        refresh={refresh}
        blocked=""
        close={(removed) => {
          if (removed) location.hash = '#/applications'
          review(false)
        }}
      />
    )
  return (
    <div className="col v5-panel">
      {back}
      <section className="panel pad col">
        <div className="v5-row">
          <Boxes />
          <h2>{name}</h2>
          <span className="pill">{group.managed ? 'Managed' : group.tracked ? 'Tracked' : 'External'}</span>
        </div>
        <p className="muted">
          {stack
            ? 'Grouped by the Docker Compose project label. One-off tasks are excluded.'
            : 'Standalone container. Shared networks alone do not establish ownership.'}
        </p>
        <div className="v5-row">
          {stack && <a href={resourceHash({ op: 'stack', name })}>Manage stack</a>}
          {Array.from(links).map((url) => (
            <a target="_blank" rel="noreferrer" key={url} href={url}>
              {url}
              <ArrowUpRight />
            </a>
          ))}
          {domains.map((d) => (
            <a
              target="_blank"
              rel="noreferrer"
              key={d.label}
              href={'https://' + d.label + (d.label.includes('.') ? '' : '.home.arpa') + ':' + proxy?.port}
            >
              {d.label}
              {!d.label.includes('.') && '.home.arpa'}
            </a>
          ))}
          {stack && <a href={'#/stacks/view/' + encodeURIComponent(name)}>View stack</a>}
          {!group.managed && !members.some((c) => c.protected) && (
            <MembershipButton
              data={data}
              membership={membership}
              {...(stack ? { name } : { container: members[0] })}
            />
          )}
        </div>
        {!group.managed && !members.some((c) => c.protected) && (
          <small>
            Tracking saves the current Docker identities without restarting services or taking over their
            Compose files.
          </small>
        )}
      </section>
      <div className="v5-grid">
        <section className="panel pad col">
          <h2>
            <Database /> Services and connections
          </h2>
          {members.map((c) => (
            <div key={c.id} className="v5-item col">
              <div className="v5-row">
                <ContainerIcon c={c} scope={scope} />
                <a className="fill" href={resourceHash({ op: 'detail', container: c })}>
                  {c.name}
                </a>
                <span>{c.state}</span>
              </div>
              <small>
                {databaseImage(c.image) ? 'Database or cache · ' : ''}
                {c.image}
              </small>
              <span>{c.ports || 'No published ports'}</span>
              <small>Networks · {c.networks?.join(', ') || '—'}</small>
              {deps
                .find((d) => d.id === c.id)
                ?.dependencies.map((d) => (
                  <small key={d.name}>
                    Depends on {d.name} · {d.ids.length ? 'detected' : 'missing'}
                  </small>
                ))}
            </div>
          ))}
          {app?.shared && <div className="notice">Uses a shared database outside this application.</div>}
        </section>
        <section className="panel pad col">
          <h2>
            <Folder /> Persistent storage
          </h2>
          <button disabled={scan} onClick={() => measure(true)}>
            Measure host folders
          </button>
          {error && <p role="alert">{error}</p>}
          {usage?.rows
            .filter((r) => idsOnly.includes(r.id))
            .map((r) => (
              <div className="v5-item col" key={r.id}>
                <strong>{members.find((m) => m.id === r.id)?.name}</strong>
                <small>Writable layer · {r.writable == null ? 'Unknown' : bytes(r.writable)}</small>
                {r.mounts.map((m) => (
                  <div key={m.target}>
                    <code>{m.source || m.kind}</code> → {m.target}
                    <p>
                      {m.size == null ? 'Not measured' : bytes(m.size)} ·{' '}
                      {m.writable ? 'Read/write' : 'Read only'}
                      {m.source && shared(m.source) ? ' · Shared with another container' : ''}
                    </p>
                  </div>
                ))}
              </div>
            ))}
          <a href="#/files">Open Files</a>
        </section>
      </div>
      <section className="panel pad col">
        <h2>
          <ScrollText /> Service logs
        </h2>
        {members.length > 8 && <small>Follow up to eight sources at once.</small>}
        <div className="v5-row">
          {members.map(
            (c, i) =>
              i % 8 === 0 && (
                <a key={c.id} href={resourceHash({ op: 'local.logs', ids: idsOnly.slice(i, i + 8) })}>
                  Live logs ·{' '}
                  {members
                    .slice(i, i + 8)
                    .map((m) => m.service || m.name)
                    .join(', ')}
                </a>
              ),
          )}
        </div>
      </section>
      <section className="panel pad col">
        <h2>Maintenance</h2>
        <div className="v5-row">
          <a href="#/backups">Backups</a>
          <a href={'#/recovery?app=' + encodeURIComponent(name)}>Recovery</a>
          <a href={'#/update-center?stack=' + encodeURIComponent(stack ? name : '')}>Update Center</a>
          <a href="#/settings">Shared secrets</a>
          <a href="#/app-proxy">Proxy routes</a>
          {main && app && !app.shared && <button onClick={() => review(true)}>Review uninstall</button>}
        </div>
        <details>
          <summary>Review removal impact</summary>
          <div className="col v5-item">
            <strong>
              {members.length} service{members.length === 1 ? '' : 's'} ·{' '}
              {members.map((m) => m.name).join(', ')}
            </strong>
            {app?.shared && (
              <p className="notice">
                Keep the separately managed database. Removing this project does not delete its database
                account or data.
              </p>
            )}
            {usage ? (
              usage.rows
                .filter((r) => idsOnly.includes(r.id))
                .flatMap((r) =>
                  r.mounts.map((m) => (
                    <div key={r.id + m.target}>
                      <code>{m.source || m.target}</code> ·{' '}
                      {m.source && shared(m.source) ? 'Shared · keep' : 'Check ownership before deletion'}
                    </div>
                  )),
                )
            ) : (
              <small>Storage inventory unavailable. Review mounts manually.</small>
            )}
            <small>
              Only the dedicated uninstall preview validates ownership for deletion. This summary does not
              remove anything.
            </small>
          </div>
        </details>
        <small>
          Independent backups stay in place. Shared databases and external data need separate review. Complete
          removal is available for verified App Store installations with dedicated storage.
        </small>
      </section>
    </div>
  )
}
