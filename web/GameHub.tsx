import { useState } from 'react'
import { BarChart3, CalendarClock, Copy } from 'lucide-react'
import type { Call } from './Resources'
import { formatDate, type Container } from './model'
import type { GameStatus } from './gameEditor'
import { identify, type Game } from './gameServers.ts'
import { useStackNavigation } from './stackNavigation'

type Player = {
  name: string
  uuid: string
  ticks: number
  kills: number
  deaths: number
  jumps: number
  sessions: number
}
type Stats = { players: Player[]; skipped: number; limited: boolean }
export function GamePlayers({ call }: { call: Call }) {
  const [world, type] = useState('world')
  const [busy, work] = useState(false)
  const [stats, show] = useState<Stats>()
  const [error, warn] = useState('')
  const [query, filter] = useState('')
  async function load() {
    work(true)
    warn('')
    show(undefined)
    try {
      show(await call<Stats>('storage.players', { world }))
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  return (
    <section className="game-body panel gm-tools">
      <div className="gm-confirm">
        <h3>
          <BarChart3 />
          World statistics
        </h3>
        <form
          className="gm-send"
          onSubmit={(e) => {
            e.preventDefault()
            void load()
          }}
        >
          <input
            aria-label="World folder for statistics"
            value={world}
            onChange={(e) => {
              show(undefined)
              type(e.target.value)
            }}
            disabled={busy}
            placeholder="World folder"
            maxLength={48}
            required
          />
          <button disabled={busy}>{busy ? 'Reading…' : 'Load statistics'}</button>
        </form>
      </div>
      <small>
        Enter the folder containing the world’s stats directory. Saved game ticks include idle time. Names
        come from the server’s own user cache.
      </small>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {stats && (
        <>
          <div className="gm-confirm">
            <strong>
              {stats.players.length} players ·{' '}
              {Math.floor(stats.players.reduce((n, r) => n + r.ticks, 0) / 72000)} hours played
            </strong>
            <input
              value={query}
              onChange={(e) => filter(e.target.value)}
              aria-label="Find player"
              placeholder="Find player…"
            />
          </div>
          {(stats.skipped > 0 || stats.limited) && (
            <small>
              {stats.skipped} files skipped. {stats.limited && 'Showing up to 500 records.'}
            </small>
          )}
          <div className="gm-statistics">
            <table>
              <thead>
                <tr>
                  {['Player', 'Play time', 'Mobs killed', 'Deaths', 'Jumps', 'Logouts'].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {stats.players
                  .filter((r) => r.name.toLowerCase().includes(query.toLowerCase()))
                  .map((p) => (
                    <tr key={p.uuid}>
                      <td title={p.uuid}>{p.name}</td>
                      <td>
                        {Math.floor(p.ticks / 72000)}h {Math.floor(p.ticks / 1200) % 60}m
                      </td>
                      <td>{p.kills}</td>
                      <td>{p.deaths}</td>
                      <td>{p.jumps}</td>
                      <td>{p.sessions}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}

type Shared = { status: GameStatus; call: Call; enabled: boolean; reload: () => Promise<void> }
export function GameTasks({ status, call, enabled, reload }: Shared) {
  const [minutes, interval] = useState('30')
  const [text, type] = useState('')
  const [announcement, toggle] = useState(true)
  const [busy, work] = useState(false)
  const [error, warn] = useState('')
  async function save(remove?: string) {
    work(true)
    warn('')
    try {
      await call('storage.commands', remove ? { remove } : { text, announcement, minutes: Number(minutes) })
      if (!remove) type('')
      await reload()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  const disabled = !enabled || busy
  return (
    <section className="panel game-body gm-tools">
      <h3>
        <CalendarClock />
        Scheduled messages & commands
      </h3>
      <p>
        Run a recurring RCON command or broadcast a message. The first run follows the selected interval.
        Stopped servers skip the run. Commands are stored in the controller configuration and run with server
        privileges. Keep secrets out of them.
      </p>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <form
        className="gm-catalog-content"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <div className="gm-fields">
          <label>
            Task type
            <select
              disabled={disabled}
              value={announcement ? 'notice' : 'command'}
              onChange={(e) => {
                toggle(e.target.value === 'notice')
                type('')
              }}
            >
              <option value="notice">Broadcast announcement</option>
              <option value="command">Run command</option>
            </select>
          </label>
          <label>
            Every (minutes)
            <input
              required
              type="number"
              min={5}
              max={10080}
              value={minutes}
              onChange={(e) => interval(e.target.value)}
              disabled={disabled}
            />
          </label>
        </div>
        <label>
          {announcement ? 'Announcement' : 'RCON command'}
          <input
            value={text}
            autoComplete="off"
            disabled={disabled}
            maxLength={500}
            required
            onChange={(e) => type(e.target.value)}
            placeholder={announcement ? 'Remember to claim your build area.' : 'save-all flush'}
          />
        </label>
        <div className="gm-actions">
          <button className="primary" disabled={disabled || !text.trim()}>
            Schedule task
          </button>
          <button type="button" disabled={busy} onClick={() => void reload()}>
            Refresh
          </button>
        </div>
      </form>
      {status.commands?.map((job) => (
        <div key={job.id} className="gm-confirm gm-catalog-item">
          <div>
            <strong>
              {job.announcement ? 'Announcement' : 'Command'} · {job.text}
            </strong>
            <small>
              Every {job.minutes} min · Next {formatDate(job.next)}{' '}
              {job.last ? ' · Last attempt ' + formatDate(job.last) : ''}
            </small>
            {job.error && <small className="error">{job.error}</small>}
          </div>
          <button disabled={disabled} onClick={() => void save(job.id)}>
            Remove task
          </button>
        </div>
      ))}
    </section>
  )
}

type CloneProps = Shared & {
  game: Game
  servers: Container[]
  source: Container
  raw: Call
  base: string
  guided: boolean
}
export function GameClone({
  status,
  call,
  enabled,
  reload,
  game,
  servers,
  source,
  raw,
  base,
  guided,
}: CloneProps) {
  const [id, choose] = useState('')
  const [target, select] = useState<GameStatus>()
  const [confirm, type] = useState('')
  const [error, warn] = useState('')
  const [busy, work] = useState('')
  const [done, report] = useState('')
  const candidates = servers.filter(
    (s) =>
      s.id !== source.id && identify(s) === game && !s.protected && ['created', 'exited'].includes(s.state),
  )
  const guard = useStackNavigation(!!busy, !!busy, {
    title: 'Preparing a copy',
    message: 'Wait for the current operation to finish.',
  })
  async function review(destination: string) {
    warn('')
    report('')
    type('')
    choose(destination)
    select(undefined)
    if (!destination) return
    work('Checking the destination…')
    try {
      const next = await raw<GameStatus>('storage.gameStatus', { container: destination })
      if (!next.writable || next.running || next.key === status.key)
        throw Error('Use a stopped server with its own writable game data folder.')
      select(next)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work('')
    }
  }
  async function clone() {
    if (!target || target.name !== confirm) return
    warn('')
    work('Creating verified backups and copying the game data…')
    try {
      await call('storage.clone', { destination: { container: id, key: target.key, confirm } })
      report('Game data copied. Review the destination configuration and credentials before starting it.')
      type('')
      choose('')
      select(undefined)
      await reload()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work('')
    }
  }
  return (
    <>
      {guard.confirmation}
      <div className="gm-overview gm-tools">
        <section className="game-body panel">
          <h3>
            <Copy />
            Duplicate settings
          </h3>
          <p>
            Create a server with its own storage and available ports. Review the generated name, credentials
            and settings. The new server starts on loopback. Existing game files stay on the original server.
          </p>
          {guided ? (
            <a className="action-link" href={base + '/clone-settings'}>
              Review a copy of these settings
            </a>
          ) : (
            <a className="action-link" href={'#/game-servers/new/' + game}>
              Create from the standard preset
            </a>
          )}
          <small>
            Guided copies require a matching Zentauri preset. Use the original Compose file for custom or
            external configurations.
          </small>
        </section>
        <section className="game-body panel">
          <h3>
            <Copy />
            Copy all game data
          </h3>
          <p>
            Stop both servers. Select a destination of the same game and a compatible version. Zentauri saves
            verified backups of both data folders before replacing the destination. The source stays
            unchanged.
          </p>
          <small>
            Source · {status.name} · {status.source}
          </small>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          {(busy || done) && (
            <div className="notice" role="status">
              {busy || done}
            </div>
          )}
          {!enabled ? (
            <div className="notice">Stop the source server and ensure storage is writable.</div>
          ) : !candidates.length ? (
            <small>No other stopped server of this game is available.</small>
          ) : (
            <label>
              Destination server
              <select disabled={!!busy} value={id} onChange={(e) => void review(e.target.value)}>
                <option value="">Select a stopped server</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {target && (
            <>
              <div className="notice">
                Replace all data in {target.source}, including configuration and secrets. Stack settings and
                schedules remain separate.
              </div>
              <label>
                Type {target.name} to confirm
                <input
                  value={confirm}
                  autoComplete="off"
                  onChange={(e) => type(e.target.value)}
                  disabled={!!busy}
                />
              </label>
              <button
                className="danger"
                disabled={!!busy || !enabled || target.name !== confirm}
                onClick={() => void clone()}
              >
                Back up and replace destination
              </button>
            </>
          )}
        </section>
      </div>
    </>
  )
}
