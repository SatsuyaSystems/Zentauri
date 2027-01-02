import { useState } from 'react'
import { CalendarClock, ShieldCheck } from 'lucide-react'
import type { Call } from './Resources'
import type { GameStatus } from './gameEditor'
import { formatDate } from './model'

type Props = { status: GameStatus; call: Call; enabled: boolean; java: boolean; reload: () => Promise<void> }

export function GameMaintenance({ status, call, enabled, java, reload }: Props) {
  const job = status.maintenance
  const [active, enable] = useState(!!status.alerts)
  const [joins, setJoins] = useState(!!status.alerts?.joins)
  async function saveAlerts() {
    if (!enabled || busy) return
    work('Saving alerts…')
    warn('')
    report('')
    try {
      await call('storage.alerts', { enabled: active, joins: active && java && joins })
      await reload()
      report('Game alerts saved.')
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work('')
    }
  }
  const [schedule, toggle] = useState(!!job?.hours)
  const [hours, interval] = useState(String(job?.hours || 24))
  const [notice, announce] = useState(String(job?.notice ?? 5))
  const [beforeDeploy, protect] = useState(!!job?.beforeDeploy)
  const [backup, snapshot] = useState(job?.backup ?? true)
  const [busy, work] = useState('')
  const [issue, warn] = useState('')
  const [message, report] = useState('')
  async function save(manual: boolean) {
    if (busy || !enabled) return
    warn('')
    report('')
    work(manual ? 'Capturing and verifying game data…' : 'Saving schedule…')
    try {
      if (manual) await call('storage.checkpoint')
      else
        await call('storage.maintenance', {
          hours: schedule ? Number(hours) : 0,
          notice: schedule && java ? Number(notice) : 0,
          beforeDeploy,
          backup,
        })
      report(
        manual
          ? 'Verified checkpoint saved. Open Backups to download or restore it.'
          : 'Maintenance preferences saved.',
      )
      await reload()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work('')
    }
  }
  return (
    <>
      {!enabled && <div className="notice">Maintenance requires unrestricted administrator access.</div>}
      {issue && (
        <div role="alert" className="error">
          {issue}
        </div>
      )}
      {(busy || message) && (
        <div role="status" className="notice">
          {busy || message}
        </div>
      )}
      <form
        className="gm-overview gm-tools"
        onSubmit={(e) => {
          e.preventDefault()
          void save(false)
        }}
      >
        <section className="panel game-body">
          <h3>
            <CalendarClock />
            Scheduled restarts
          </h3>
          <label className="check">
            <input
              type="checkbox"
              checked={schedule}
              disabled={!enabled || !!busy}
              onChange={(e) => toggle(e.target.checked)}
            />
            Restart a running server automatically
          </label>
          {schedule && (
            <>
              <div className="gm-fields">
                <label>
                  Interval (hours)
                  <input
                    type="number"
                    value={hours}
                    onChange={(e) => interval(e.target.value)}
                    min={1}
                    max={168}
                    disabled={!enabled || !!busy}
                    required
                  />
                </label>
                {java && (
                  <label>
                    Player notice (minutes)
                    <input
                      type="number"
                      value={notice}
                      onChange={(e) => announce(e.target.value)}
                      min={0}
                      max={30}
                      disabled={!enabled || !!busy}
                      required
                    />
                  </label>
                )}
              </div>
              {java && (
                <small>
                  Countdown reminders are sent about once a minute. Use 0 for no notice. If RCON fails, the
                  restart is skipped.
                </small>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={backup}
                  disabled={!enabled || !!busy}
                  onChange={(e) => snapshot(e.target.checked)}
                />
                Back up and verify before each scheduled restart
              </label>
            </>
          )}
          <p>
            Saving resets the interval. Timing follows the controller’s scheduler. Stopped servers stay
            stopped. A failed backup cancels that restart.
          </p>
          {!!job?.hours && (
            <dl>
              <div>
                <dt>Next restart</dt>
                <dd>{formatDate(job.next)}</dd>
              </div>
              {job.announced && (
                <div>
                  <dt>Players</dt>
                  <dd>Notice sent</dd>
                </div>
              )}
              {job.last && (
                <div>
                  <dt>Last attempt</dt>
                  <dd>{formatDate(job.last)}</dd>
                </div>
              )}
            </dl>
          )}
          {job?.error && <div className="error">{job.error}</div>}
        </section>
        <section className="panel game-body">
          <h3>
            <ShieldCheck />
            Update protection
          </h3>
          <label className="check">
            <input
              type="checkbox"
              checked={beforeDeploy}
              disabled={!enabled || !!busy}
              onChange={(e) => protect(e.target.checked)}
            />
            Back up before Zentauri applies this stack
          </label>
          <p>
            Applies to managed Compose deployments, including image polls and rollbacks. A failed checkpoint
            blocks deployment. Direct Docker operations and downloads performed inside the game container are
            outside this setting.
          </p>
          <small>
            Automatic checkpoints share the most recent {status.schedule?.keep ?? 5} scheduled backups. Manual
            checkpoints are kept until removed.{' '}
            {java && 'Running Java servers require RCON for a world save. '}Stop the server for a consistent
            offline copy.
          </small>
          <div className="gm-actions">
            <button type="submit" className="primary" disabled={!enabled || !!busy}>
              Save maintenance
            </button>
            <button type="button" disabled={!enabled || !!busy} onClick={() => void save(true)}>
              Create checkpoint now
            </button>
          </div>
        </section>
      </form>
      <section className="panel game-body">
        <h3>Discord notifications</h3>
        <p>
          Connect Discord in Settings first. This shares the server name and scheduled restart and backup
          results with your configured channel.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={active}
            disabled={!enabled || !!busy}
            onChange={(e) => enable(e.target.checked)}
          />
          Send maintenance results to Discord
        </label>
        {active && java && (
          <label className="check">
            <input
              type="checkbox"
              checked={joins}
              disabled={!enabled || !!busy}
              onChange={(e) => setJoins(e.target.checked)}
            />
            Include new player names from periodic RCON checks
          </label>
        )}
        <div className="gm-actions">
          <button disabled={!enabled || !!busy} onClick={() => void saveAlerts()}>
            Save game alerts
          </button>
        </div>
      </section>
    </>
  )
}
