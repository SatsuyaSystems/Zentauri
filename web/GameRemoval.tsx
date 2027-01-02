import { useState } from 'react'
import { ListChecks, Trash2, ShieldAlert } from 'lucide-react'
import { bytes } from './model'
import type { Call } from './Resources'
import type { GameStatus } from './gameEditor'

type RemovalPlan = {
  review: string
  server: GameStatus
  stack: string
  managed: boolean
  revisions: number
  networks: string[]
  volumeSchedule: boolean
}

export function GameRemoval({
  call,
  base,
  blocked,
  remove,
}: {
  call: Call
  base: string
  blocked: string
  remove: (review: string, name: string) => void
}) {
  const [plan, setPlan] = useState<RemovalPlan>()
  const [busy, setBusy] = useState(false)
  const [issue, warn] = useState('')
  const [confirmation, type] = useState('')
  const [erase, agree] = useState(false)
  async function review() {
    setBusy(true)
    warn('')
    try {
      setPlan(await call<RemovalPlan>('storage.purgePreview'))
    } catch (e) {
      warn((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (!plan || blocked)
    return (
      <section className="game-body panel">
        <h3>
          <Trash2 />
          Remove game server
        </h3>
        <p>
          {blocked ||
            'Check which files, backups and Docker resources belong to this server. Reviewing the list leaves your data intact.'}
        </p>
        {issue && (
          <div role="alert" className="error">
            {issue}
          </div>
        )}
        {!blocked && (
          <div className="gm-actions">
            <button onClick={review} disabled={busy}>
              <ListChecks />
              {busy ? 'Checking storage…' : 'Review removal'}
            </button>
          </div>
        )}
      </section>
    )
  const { server, networks, revisions, stack, managed } = plan
  return (
    <div className="gm-overview gm-purge">
      <section className="game-body panel">
        <h3>
          <ListChecks />
          What will be deleted
        </h3>
        <dl>
          <div>
            <dt>Container</dt>
            <dd>{server.name}</dd>
          </div>
          <div>
            <dt>{server.kind === 'bind' ? 'Entire folder' : 'Docker volume'}</dt>
            <dd>
              <code>{server.source}</code>
            </dd>
          </div>
          {managed && (
            <div>
              <dt>Stack</dt>
              <dd>
                {stack} · {revisions} saved {revisions === 1 ? 'revision' : 'revisions'}
              </dd>
            </div>
          )}
          {networks.length > 0 && (
            <div>
              <dt>Network</dt>
              <dd>{networks.join(', ')}</dd>
            </div>
          )}
          <div>
            <dt>Game backups</dt>
            <dd>
              {server.archives.length} · {bytes(server.archives.reduce((sum, a) => sum + a.size, 0))}
            </dd>
          </div>
          {(server.schedule || plan.volumeSchedule || server.maintenance || !!server.commands?.length) && (
            <div>
              <dt>Schedules</dt>
              <dd>
                {[
                  server.schedule && 'Game backups',
                  plan.volumeSchedule && 'Volume backups',
                  server.maintenance && 'Game maintenance',
                  !!server.commands?.length && 'Scheduled commands',
                ]
                  .filter(Boolean)
                  .join(', ')}
              </dd>
            </div>
          )}
        </dl>
        <p>
          Docker images, independent volume archives, recovery points and audit history stay in place.{' '}
          {stack && !managed && 'The external Compose files for ' + stack + ' stay on the host.'}
        </p>
      </section>
      <section className="game-body panel">
        <h3>
          <ShieldAlert />
          Permanent removal
        </h3>
        <p>
          This erases every world, player save, mod and configuration file in the listed storage. You cannot
          undo this action.{' '}
          <a className="action-link gm-download" href={base + '/backups'}>
            Download a backup first
          </a>
          .
        </p>
        <label className="gm-erase">
          <input type="checkbox" checked={erase} onChange={(e) => agree(e.target.checked)} />
          This storage belongs only to this server. Delete all its files and game backups.
        </label>
        <label>
          <span>
            Type <strong>{server.name}</strong> to confirm
          </span>
          <input
            autoComplete="off"
            spellCheck={false}
            value={confirmation}
            onChange={(e) => type(e.target.value)}
          />
        </label>
        <div className="gm-actions">
          <button
            onClick={() => {
              setPlan(undefined)
              agree(false)
              type('')
            }}
          >
            Cancel
          </button>
          <button
            className="danger"
            disabled={!erase || confirmation !== server.name}
            onClick={() => remove(plan.review, confirmation)}
          >
            <Trash2 />
            Permanently remove
          </button>
        </div>
      </section>
    </div>
  )
}
