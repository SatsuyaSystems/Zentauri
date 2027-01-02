import { useEffect, useState } from 'react'
import { ArrowUpRight, Layers, Trash2 } from 'lucide-react'
import { formatDate, type Snapshot } from './model'
import type { Call } from './Resources'
import { StoreIcon } from './QuickAppsIcon'
import { resourceHash } from './resourceRoutes'
import { AppOptions } from './QuickAppsOptions'
import { quickApps, profiles, installedState, type Installation } from './quickInstall'
import './quick-apps.css'

type Props = {
  data: Snapshot
  call: Call
  context: string
  blocked?: string
  saved?: () => void
  select?: (target: Installation & { id: string }) => void
}
function Versions({ entry, call }: { entry: Installation; call: Call }) {
  const [history, show] = useState<Installation['history']>()
  const [error, warn] = useState('')
  async function load() {
    warn('')
    try {
      const items = await call<Installation[]>('storage.appList', { history: entry.name })
      show(items.find((item) => item.name === entry.name)?.history || [])
    } catch (e) {
      warn((e as Error).message)
    }
  }
  return (
    <details
      className="qa-versions"
      onToggle={(e) => {
        if (e.currentTarget.open && !history) void load()
      }}
    >
      <summary>Version history</summary>
      {error ? (
        <small>{error}</small>
      ) : history ? (
        <>
          {history.length ? (
            history.map((v) => (
              <div key={v.revision}>
                <code>{v.tag}</code> · {formatDate(v.time)}
              </div>
            ))
          ) : (
            <small>No applied app versions yet.</small>
          )}
          <small>Saved image tags can change. Review revisions under Manage stack before rollback.</small>
        </>
      ) : (
        <small>Loading versions…</small>
      )}
    </details>
  )
}
export function InstalledApps({ data, call, context, blocked, select, saved }: Props) {
  const [apps, list] = useState<Installation[]>([])
  const [issue, warn] = useState('')
  const projects = data.deployments.map((p) => p.name + ':' + p.revision).join(',')
  useEffect(() => {
    if (blocked || !projects) return
    let active = true
    warn('')
    list([])
    call<Installation[]>('storage.appList').then(
      (items) => {
        if (active) list(items)
      },
      (e) => {
        if (active) warn(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [projects, call, blocked])
  if (!projects || blocked) return null
  if (issue) return select ? <div className="notice">Installed apps unavailable. {issue}</div> : null
  if (!apps.length) return null
  return (
    <section className="panel qa-installed" aria-label="Installed apps">
      <h2>
        Installed apps <small>{apps.length}</small>
      </h2>
      {apps.map((entry) => {
        const { member, members, url, binding } = installedState(entry, data, context, location.hostname)
        const app = quickApps.find((item) => item.name === entry.app)
        const proxyTarget =
          context === 'default' &&
          app &&
          profiles[app.name].web &&
          binding &&
          !binding.external &&
          binding.host > 1023 &&
          member
            ? member.id + ':' + binding.host + ':' + binding.port
            : undefined
        const healthy = member && members.every((c) => c.state === 'running')
        const status = !member
          ? 'Check stack'
          : healthy
            ? 'running'
            : members.some((c) => c.state === 'running')
              ? 'partial'
              : member.state
        return (
          <div className="qa-installed-row" key={entry.name}>
            <div className="qa-title">
              <StoreIcon name={entry.app} image={entry.image} />
              <div>
                <h3>{entry.name}</h3>
                <code>{select ? entry.image : entry.app}</code>
                {binding && !url && (
                  <small>
                    TCP {binding.host} · {binding.external ? 'Docker host' : 'Host only'}
                  </small>
                )}
                {entry.shared && <small>Shared database · manage removal in Stacks</small>}
                {select && context === 'default' && (
                  <a href={'#/applications?app=' + encodeURIComponent('project:' + entry.name)}>
                    View application
                  </a>
                )}
                {select && <Versions key={projects} entry={entry} call={call} />}
              </div>
            </div>
            <span className={'pill ' + (healthy ? 'good' : '')}>
              {status}
              {members.length > 1 ? ' · ' + members.length + ' services' : ''}
            </span>
            <div className="qa-actions">
              {url && (
                <a className="action-link" target="_blank" rel="noopener noreferrer" href={url}>
                  Open app <ArrowUpRight />
                </a>
              )}
              <a className="action-link" href={resourceHash({ op: 'stack', name: entry.name })}>
                <Layers />
                Manage stack
              </a>
              {select && !entry.shared && member && members.every((c) => !c.protected) && (
                <button type="button" onClick={() => select({ ...entry, id: member.id })}>
                  <Trash2 />
                  Remove
                </button>
              )}
            </div>
            {select && saved && (
              <AppOptions call={call} entry={entry} data={data} target={proxyTarget} saved={saved} />
            )}
          </div>
        )
      })}
    </section>
  )
}
