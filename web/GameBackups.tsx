import { useState } from 'react'
import {
  Archive,
  CalendarClock,
  Clock,
  Download,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { bytes, formatDate } from './model'
import { CopyText } from './ui'
import { useStackNavigation } from './stackNavigation'
import { receive } from './FileTools'
import type { Call } from './Resources'
import type { GameArchive, GameStatus } from './gameEditor'

type Props = { call: Call; status: GameStatus; readOnly: boolean; reload: () => Promise<void> }

export function GameBackups({ call, status, readOnly, reload }: Props) {
  const { schedule, name } = status
  const archives = [...status.archives].sort((a, b) => b.time - a.time)
  const [hours, setHours] = useState(String(schedule?.hours || 24))
  const [keep, setKeep] = useState(String(schedule?.keep || 7))
  const [busy, work] = useState('')
  const [issue, warn] = useState('')
  const [note, report] = useState('')
  const [target, select] = useState<{ id: string; action: 'restore' | 'forget' }>()
  const [confirm, type] = useState('')
  const [verified, mark] = useState('')
  const guard = useStackNavigation(!!busy, !!busy, {
    title: 'Backup in progress',
    message: 'Wait for the current operation to finish before leaving this page.',
    action: 'Please wait',
  })
  async function run(label: string, fn: () => Promise<unknown>, success: string, refresh = true) {
    if (busy) return
    work(label)
    report('')
    warn('')
    try {
      await fn()
      if (refresh) await reload()
      select(undefined)
      type('')
      report(success)
    } catch (e) {
      if ((e as Error).name !== 'AbortError') warn((e as Error).message)
    } finally {
      work('')
    }
  }
  function download(a: GameArchive) {
    const file = { name: name + '-' + a.id + '.tar.gz', size: a.size, revision: a.sha256 }
    const chunks: Call = (_op, args) => call('storage.download', { id: a.id, offset: args?.offset })
    void run(
      'Downloading…',
      () => receive(chunks, undefined, '', file, (p) => work('Downloading ' + p)),
      'Backup downloaded.',
      false,
    )
  }
  function prompt(id: string, action: 'restore' | 'forget') {
    type('')
    warn('')
    report('')
    select({ id, action })
  }
  const restore = target?.action === 'restore'
  return (
    <section className="game-backups" aria-label="Game backups">
      {guard.confirmation}
      <div className="gm-overview">
        <div className="panel game-body">
          <h3>
            <Archive />
            Back up now
          </h3>
          <p>
            Save the entire game directory, including worlds, mods and configuration, as a compressed archive
            on the Zentauri host.
          </p>
          {status.running ? (
            <div className="notice">
              For a consistent world, stop the server first. A live backup may miss unsaved changes or fail if
              files change during capture.
            </div>
          ) : (
            <small>Server stopped. Keep it stopped until the backup finishes.</small>
          )}
          <div className="gm-actions">
            <button
              className="primary"
              disabled={!!busy}
              onClick={() =>
                void run('Creating backup…', () => call('storage.backup'), 'Game data backed up.')
              }
            >
              <Archive />
              Create backup
            </button>
          </div>
        </div>
        <form
          className="panel game-body"
          onSubmit={(e) => {
            e.preventDefault()
            void run(
              'Saving schedule…',
              () => call('storage.schedule', { hours: Number(hours), keep: Number(keep) }),
              'Automatic backups enabled.',
            )
          }}
        >
          <h3>
            <CalendarClock />
            Automatic backups{' '}
            <span className={'pill ' + (schedule ? 'good' : '')}>{schedule ? 'On' : 'Off'}</span>
          </h3>
          <div className="game-fields">
            <label>
              Interval (hours)
              <input
                type="number"
                min="1"
                max="168"
                value={hours}
                onChange={(e) => setHours(e.target.value)}
                required
              />
            </label>
            <label>
              Scheduled copies to keep
              <input
                type="number"
                min="1"
                max="30"
                value={keep}
                onChange={(e) => setKeep(e.target.value)}
                required
              />
            </label>
          </div>
          <small>
            {schedule
              ? 'Every ' +
                schedule.hours +
                ' h · Keep ' +
                schedule.keep +
                ' · Next run ' +
                formatDate(schedule.next)
              : 'Schedules leave the server running. Manual and pre-restore backups are kept until you delete them.'}
          </small>
          {schedule?.error && <div className="error">{schedule.error}</div>}
          <div className="gm-actions">
            <button disabled={!!busy} type="submit">
              {schedule ? 'Save schedule' : 'Enable schedule'}
            </button>
            {schedule && (
              <button
                type="button"
                disabled={!!busy}
                onClick={() =>
                  void run(
                    'Disabling schedule…',
                    () => call('storage.schedule', { hours: 0 }),
                    'Schedule disabled. Existing backups were kept.',
                  )
                }
              >
                Disable schedule
              </button>
            )}
          </div>
        </form>
      </div>
      {issue && (
        <div className="error" role="alert">
          {issue}
        </div>
      )}
      {(busy || note) && (
        <div className="notice" role="status">
          {busy || note}
        </div>
      )}
      <section className="panel">
        <header className="panel-head">
          <h2>
            <Clock />
            Backup history
          </h2>
          <div className="gm-actions">
            <small>
              {archives.length} total · {bytes(archives.reduce((n, a) => n + a.size, 0))}
            </small>
            <button
              title="Refresh backups"
              aria-label="Refresh backups"
              disabled={!!busy}
              onClick={() => void reload()}
            >
              <RefreshCw />
            </button>
          </div>
        </header>
        {!archives.length && (
          <div className="game-body">
            <p>No backups yet. Create one before installing mods or changing the game version.</p>
          </div>
        )}
        {readOnly && !!archives.length && (
          <div className="gm-tip">
            {status.running
              ? 'Stop the server to restore a backup.'
              : 'Restoring requires a stopped server and writable storage.'}
          </div>
        )}
        {archives.map((a) => (
          <div key={a.id} className="gm-archive">
            <div className="gm-summary">
              <div>
                <strong>{formatDate(a.time)}</strong>
                <small>
                  {a.scheduled ? 'Scheduled' : 'Manual'} · {bytes(a.size)}
                  {verified === a.id ? ' · Verified' : ''}
                </small>
              </div>
              <div className="gm-actions">
                <button
                  disabled={!!busy}
                  onClick={() =>
                    void run(
                      'Checking archive…',
                      async () => {
                        const result = await call<GameArchive>('storage.verify', { id: a.id })
                        if (result.sha256 !== a.sha256 || result.size !== a.size)
                          throw Error('The saved checksum or size does not match.')
                        mark(a.id)
                      },
                      'Backup size and SHA-256 verified.',
                      false,
                    )
                  }
                >
                  <ShieldCheck />
                  Verify
                </button>
                <button disabled={!!busy} onClick={() => download(a)}>
                  <Download />
                  Download
                </button>
                <button disabled={!!busy || readOnly} onClick={() => prompt(a.id, 'restore')}>
                  <RotateCcw />
                  Restore
                </button>
                <button disabled={!!busy} onClick={() => prompt(a.id, 'forget')}>
                  <Trash2 />
                  Delete
                </button>
              </div>
            </div>
            <div className="gm-checksum">
              SHA-256 <code>{a.sha256}</code>
              <CopyText text={a.sha256} />
            </div>
            {target?.id === a.id && (
              <form
                className="gm-danger"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (confirm !== name || (restore && readOnly)) return
                  void run(
                    restore ? 'Saving current files and restoring…' : 'Deleting backup…',
                    () => call('storage.' + target.action, { id: a.id, confirm }),
                    restore
                      ? 'Restored game data. The previous files were backed up. Start the server when ready.'
                      : 'Backup deleted.',
                  )
                }}
              >
                <p>
                  {restore
                    ? 'Replace all current game files with this backup? A separate backup of your current files will be kept. The server stays stopped.'
                    : 'Delete this backup permanently? The current game files will stay in place.'}
                </p>
                <label>
                  Type {name} to confirm
                  <input
                    autoComplete="off"
                    spellCheck={false}
                    value={confirm}
                    onChange={(e) => type(e.target.value)}
                  />
                </label>
                <div className="gm-actions">
                  <button type="button" disabled={!!busy} onClick={() => select(undefined)}>
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="danger"
                    disabled={!!busy || confirm !== name || (restore && readOnly)}
                  >
                    {restore ? 'Restore backup' : 'Delete backup'}
                  </button>
                </div>
              </form>
            )}
          </div>
        ))}
      </section>
      <small>
        Keep a downloaded copy on another disk. A game backup contains the files in {status.target}. Stack
        settings are versioned separately.
      </small>
    </section>
  )
}
