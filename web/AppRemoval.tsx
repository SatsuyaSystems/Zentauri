import { useState } from 'react'
import { ArrowLeft, ListChecks, LoaderCircle, ShieldAlert, Square, Trash2 } from 'lucide-react'
import type { Call } from './Resources'
import type { Snapshot } from './model'
import { StoreIcon } from './QuickAppsIcon'
import { installedState, type Installation } from './quickInstall'

type Target = Installation & { id: string }
type Plan = Installation & {
  review: string
  network: string
  container: string
  containers?: string[]
  schedules: number
  revisions: number
  defaultFolder: boolean
  stores: { source: string; target: string; bind: boolean }[]
}
type Props = { data: Snapshot; call: Call; blocked: string }

export function AppRemoval({
  target,
  data,
  call,
  refresh,
  blocked,
  close,
}: Props & {
  target: Target
  refresh: () => Promise<void>
  close: (removed?: string) => void
}) {
  const { name, id } = target
  const { member, members } = installedState(target, data, '', '')
  const stopped = member && members.every((c) => ['created', 'exited'].includes(c.state))
  const [plan, show] = useState<Plan>()
  const [erase, agree] = useState(false)
  const [confirm, type] = useState('')
  const [stage, work] = useState('')
  const [issue, warn] = useState('')
  const args = { name, container: id }
  async function review() {
    work(stopped ? 'Checking storage…' : 'Stopping app…')
    warn('')
    try {
      if (!stopped) {
        for (const c of [member, ...members.filter((m) => m.id !== id)]) {
          if (c && !['created', 'exited'].includes(c.state)) await call('container.stop', { id: c.id })
        }
        await refresh()
        work('Checking storage…')
      }
      show(await call<Plan>('storage.appPurgePreview', args))
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work('')
    }
  }
  async function remove() {
    if (stage || !plan || !erase || confirm !== name) return
    work('Removing ' + name + ' and its data…')
    warn('')
    try {
      await call('storage.appPurge', { ...args, review: plan.review, confirm, eraseData: erase })
      await refresh().catch(() => {})
      close(name)
    } catch (e) {
      warn((e as Error).message)
      show(undefined)
      type('')
      agree(false)
      await refresh().catch(() => {})
    } finally {
      work('')
    }
  }
  const problem =
    blocked ||
    (!member || member.id !== id || members.some((c) => c.protected)
      ? 'This container has changed. Reopen the installation from the App Store.'
      : '')
  return (
    <div className="quick-apps">
      <button className="link" disabled={!!stage} onClick={() => close()}>
        <ArrowLeft />
        All apps
      </button>
      <div className="qa-title">
        <StoreIcon name={target.app} image={target.image} />
        <div>
          <h2>Remove {name}</h2>
          <code>{target.image}</code>
        </div>
      </div>
      {issue && (
        <div role="alert" className="error">
          {issue}
        </div>
      )}
      {stage ? (
        <section role="status" className="panel qa-progress">
          <LoaderCircle className="spin" />
          {stage}
        </section>
      ) : problem ? (
        <div className="notice">{problem}</div>
      ) : !plan || !stopped ? (
        <section className="panel qa-card">
          <h3>
            <ListChecks />
            Review removal
          </h3>
          <p>
            {stopped
              ? 'Check the storage, network and configuration that belong to this installation.'
              : 'Reviewing removal stops all app services and disconnects their clients. If you cancel, the app stays stopped.'}{' '}
            You can check the list before deleting anything.
          </p>
          <div className="qa-actions">
            <a className="action-link" href="#/backups">
              Open backups
            </a>
            <button type="button" onClick={review}>
              {stopped ? <ListChecks /> : <Square />}
              {stopped ? 'Review removal' : 'Stop and review'}
            </button>
          </div>
        </section>
      ) : (
        <div className="qa-purge">
          <section className="panel qa-card">
            <h3>
              <ListChecks />
              What will be deleted
            </h3>
            <dl>
              <div>
                <dt>Containers</dt>
                <dd>{plan.containers?.join(', ') || plan.container}</dd>
              </div>
              <div>
                <dt>Stack</dt>
                <dd>
                  {name} · {plan.revisions} saved {plan.revisions === 1 ? 'revision' : 'revisions'}
                </dd>
              </div>
              {plan.stores.map((s) => (
                <div key={s.source}>
                  <dt>{s.bind ? 'Folder' : 'Volume'}</dt>
                  <dd>
                    <code>{s.source}</code>
                    <small>Mounted at {s.target}</small>
                  </dd>
                </div>
              ))}
              <div>
                <dt>Network</dt>
                <dd>{plan.network}</dd>
              </div>
              {plan.schedules > 0 && (
                <div>
                  <dt>Volume schedules</dt>
                  <dd>{plan.schedules}</dd>
                </div>
              )}
            </dl>
            <p>
              {plan.defaultFolder
                ? 'The empty app directory will also be removed.'
                : plan.stores[0]?.bind
                  ? 'The custom parent folder and its other contents will stay in place.'
                  : ''}{' '}
              Docker images, independent backups, recovery points and audit history are kept.
            </p>
          </section>
          <section className="panel qa-card">
            <h3>
              <ShieldAlert />
              Permanent removal
            </h3>
            <p>
              This deletes all files in the listed storage, including database contents, along with saved
              Compose files and generated credentials. This cannot be undone.
            </p>
            <label className="qa-erase">
              <input type="checkbox" checked={erase} onChange={(e) => agree(e.target.checked)} />
              This storage belongs only to this app. Delete all its data.
            </label>
            <label>
              <span>
                Type <strong>{name}</strong> to confirm
              </span>
              <input
                value={confirm}
                onChange={(e) => type(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <div className="qa-actions">
              <button onClick={() => close()}>Cancel</button>
              <button className="danger" disabled={!erase || confirm !== name} onClick={remove}>
                <Trash2 />
                Permanently remove
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}
