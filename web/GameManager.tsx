import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Archive,
  ArrowLeft,
  ArrowUpRight,
  Box,
  Clock,
  FolderOpen,
  HardDrive,
  Layers,
  LayoutGrid,
  Play,
  RefreshCw,
  RotateCw,
  ScrollText,
  Settings2,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react'
import { bytes, formatDate, originOf, type Args, type Container } from './model'
import { canAct, resourceHash } from './resourceRoutes'
import { CopyText, Loading } from './ui'
import { deferStackNavigation } from './stackNavigation'
import { GameArt } from './GameArt'
import { gameBinding, games, type Game } from './gameServers'
import { GameRemoval } from './GameRemoval'
import { GameFiles } from './GameFiles'
import { GameBackups } from './GameBackups'
import type { GameProps } from './GameServers'
import type { Call } from './Resources'
import { readSettings, type GameStatus, type EditGame, type GameProject } from './gameEditor'

type Props = GameProps & {
  c: Container
  game: Game
  view?: string
  remove: (key: string, review: string, name: string) => void
  renderEdit: (edit: EditGame) => ReactNode
}
const tabs = [
  ['overview', 'Overview', LayoutGrid],
  ['settings', 'Settings', Settings2],
  ['files', 'Files', FolderOpen],
  ['backups', 'Backups', Archive],
  ['remove', 'Remove', Trash2],
] as const

export function GameManager(props: Props) {
  const { c, game, data, call, refresh, session, connected } = props
  const base = '#/game-servers/' + c.id
  const tab = tabs.find(([id]) => id === props.view)?.[0] || 'overview'
  const [status, setStatus] = useState<GameStatus>()
  const [error, warn] = useState('')
  const [busy, work] = useState('')
  const [issue, report] = useState('')
  const [confirm, ask] = useState('')
  const seq = useRef(0)
  const [epoch, reset] = useState(0)
  const reload = useCallback(async () => {
    const request = ++seq.current
    warn('')
    try {
      const next = await call<GameStatus>('storage.gameStatus', { container: c.id })
      if (request === seq.current) setStatus(next)
    } catch (e) {
      if (request === seq.current) {
        setStatus(undefined)
        warn((e as Error).message)
      }
    }
  }, [call, c.id])
  useEffect(() => {
    void reload()
    ask('')
    return () => {
      seq.current++
    }
  }, [reload, c.state, tab])
  const key = status?.key
  const bound: Call = useCallback(
    <T,>(op: string, args: Args = {}) => {
      const { name: _name, ...params } = args
      const suffix = op.slice('storage.'.length)
      return call<T>('storage.game' + suffix[0].toUpperCase() + suffix.slice(1), {
        ...params,
        container: c.id,
        key,
      })
    },
    [call, c.id, key],
  )
  async function perform(verb: string) {
    if (busy) return
    report('')
    ask('')
    work(verb)
    try {
      await call('container.' + verb, { id: c.id })
    } catch (e) {
      report((e as Error).message)
    } finally {
      await refresh()
      await reload()
      work('')
    }
  }
  function control(verb: string, label: string, icon: ReactNode) {
    const run = () => (verb === 'stop' || verb === 'restart' ? ask(verb) : void perform(verb))
    return (
      canAct(c.state, verb) && (
        <button
          disabled={!!busy}
          onClick={() => {
            if (
              !deferStackNavigation(() => {
                reset((i) => i + 1)
                run()
              })
            )
              run()
          }}
        >
          {icon}
          {busy === verb ? 'Working…' : label}
        </button>
      )
    )
  }
  const running = status?.running || !['created', 'exited'].includes(c.state)
  const readOnly = !!busy || running || !status?.writable
  const port = gameBinding(c, game)
  const host = port?.addr
  const address =
    host && port?.host && !['All interfaces', '0.0.0.0', '::'].includes(host)
      ? (host.includes(':') ? '[' + host + ']' : host) + ':' + port.host
      : ''
  const latest = status?.archives.reduce<number>((t, a) => Math.max(t, a.time), 0)
  const detail = (tab = 'Overview') => resourceHash({ op: 'detail', container: c, tab })
  return (
    <>
      <a href="#/game-servers" className="action-link gm-back">
        <ArrowLeft />
        All servers
      </a>
      <div className="gm-summary">
        <div className={'gm-title ' + game}>
          <GameArt game={game} />
          <div>
            <h2>{c.name}</h2>
            <small>
              {games[game].title} · {originOf(data, c)}
            </small>
          </div>
          <span className={'pill ' + (c.state === 'running' ? 'good' : '')}>{c.state}</span>
        </div>
        {!c.protected && connected && !session.maintenance && (
          <div className="gm-actions">
            {control('start', 'Start server', <Play />)}
            {control('unpause', 'Resume server', <Play />)}
            {control('restart', 'Restart', <RotateCw />)}
            {control('stop', 'Stop server', <Square />)}
          </div>
        )}
      </div>
      {issue && (
        <div className="error" role="alert">
          {issue}
        </div>
      )}
      {confirm && (
        <div className="gm-confirm notice">
          <span>
            {confirm === 'stop' ? 'Stop' : 'Restart'} {c.name}? Connected players will be disconnected.
          </span>
          <div className="gm-actions">
            <button onClick={() => ask('')}>Cancel</button>
            <button className="danger" onClick={() => void perform(confirm)}>
              Confirm {confirm}
            </button>
          </div>
        </div>
      )}
      <nav className="gm-tabs" aria-label="Manage game server">
        {tabs.map(([id, label, Icon]) => (
          <a key={id} href={base + '/' + id} aria-current={tab === id ? 'page' : undefined}>
            <Icon />
            {label}
          </a>
        ))}
      </nav>
      {error && (
        <div className="gm-confirm notice">
          <span>Game storage unavailable. {error}</span>
          <button onClick={() => void reload()}>
            <RefreshCw />
            Retry
          </button>
        </div>
      )}
      {tab === 'overview' ? (
        <>
          <div className="gm-overview">
            <section className="panel game-body">
              <h3>
                <Box />
                Server
              </h3>
              <dl>
                <div>
                  <dt>Connect</dt>
                  <dd className="game-address">
                    {address ? (
                      <>
                        <code>{address}</code>
                        <CopyText text={address} />
                      </>
                    ) : port?.host ? (
                      'Host port ' + port.host + '/' + port.protocol
                    ) : (
                      'No game port detected'
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Image</dt>
                  <dd>{c.imageRef || c.image}</dd>
                </div>
                <div>
                  <dt>Status</dt>
                  <dd>{c.status}</dd>
                </div>
                {c.state === 'running' && c.metricsAvailable !== false && (
                  <div>
                    <dt>Resource use</dt>
                    <dd>
                      {c.cpu.toFixed(1)}% CPU · {bytes(c.memory)} memory
                    </dd>
                  </div>
                )}
              </dl>
              <div className="game-links">
                <a className="action-link" href={detail('Logs')}>
                  <ScrollText />
                  Logs
                </a>
                {session.attach && (
                  <a className="action-link" href={detail('Attach')}>
                    <Terminal />
                    Attach
                  </a>
                )}
                <a className="action-link" href={detail()}>
                  Container
                  <ArrowUpRight />
                </a>
                {c.stack && (
                  <a className="action-link" href={resourceHash({ op: 'stack', name: c.stack })}>
                    <Layers />
                    Stack
                  </a>
                )}
              </div>
            </section>
            <section className="panel game-body">
              <h3>
                <HardDrive />
                Game data
              </h3>
              {status ? (
                <>
                  <dl>
                    <div>
                      <dt>{status.kind === 'volume' ? 'Volume' : 'Host folder'}</dt>
                      <dd>
                        <code>{status.source}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Mount point</dt>
                      <dd>
                        <code>{status.target}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>Latest backup</dt>
                      <dd>{latest ? formatDate(latest) : 'No backups yet'}</dd>
                    </div>
                    <div>
                      <dt>Next backup</dt>
                      <dd>{status.schedule ? formatDate(status.schedule.next) : 'Not scheduled'}</dd>
                    </div>
                  </dl>
                  {status.schedule?.error && <span className="error">{status.schedule.error}</span>}
                  <div className="game-links">
                    <a className="action-link" href={base + '/files'}>
                      <FolderOpen />
                      Browse files
                    </a>
                    <a className="action-link" href={base + '/backups'}>
                      <Clock />
                      Manage backups
                    </a>
                  </div>
                </>
              ) : !error ? (
                <Loading />
              ) : (
                <small>Check the persistent mount at {games[game].path} on this container.</small>
              )}
            </section>
          </div>
        </>
      ) : tab === 'remove' ? (
        <GameRemoval
          key={[status?.key, c.state, busy].join(':')}
          base={base}
          call={bound}
          blocked={
            !connected || session.maintenance || session.gitOnly || session.changeControl || c.protected
              ? 'Removal is unavailable for this server or environment.'
              : busy || running
                ? 'Stop the server above before reviewing removal.'
                : !status?.writable
                  ? 'A verified, writable game data mount is required.'
                  : ''
          }
          remove={(review, name) => status && props.remove(status.key, review, name)}
        />
      ) : tab === 'settings' ? (
        <Settings key={epoch} {...props} status={status} error={error} />
      ) : status ? (
        <>
          <div className="gm-mount">
            <HardDrive />
            <code>
              {status.source} → {status.target}
            </code>
            {tab === 'files' && (
              <small>
                {running
                  ? 'Stop the server to edit files. Browsing and downloads are available.'
                  : status.writable
                    ? 'Read and write'
                    : 'Read-only mount'}
              </small>
            )}
          </div>
          {tab === 'files' ? (
            <GameFiles key={status.key + ':' + epoch} call={bound} readOnly={readOnly} />
          ) : (
            <GameBackups key={status.key} status={status} call={bound} reload={reload} readOnly={readOnly} />
          )}
        </>
      ) : (
        !error && <Loading />
      )}
    </>
  )
}

function Settings({
  data,
  c,
  game,
  call,
  status,
  error,
  renderEdit,
}: Props & { status?: GameStatus; error: string }) {
  const saved = data.deployments.find((p) => p.name === c.stack)
  const guided = saved?.source === 'editor' && !saved.imported
  const [item, setItem] = useState<GameProject>()
  const [problem, warn] = useState('')
  useEffect(() => {
    if (!guided) return
    let active = true
    call<GameProject>('deploy.details', { name: c.stack }).then(
      (p) => {
        if (active) setItem(p)
      },
      (e) => {
        if (active) warn(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [call, guided, c.stack])
  if (guided && ((!item && !problem) || (!status && !error))) return <Loading />
  const edit = item && status && readSettings(item, game, data, c, status)
  if (edit) return renderEdit(edit)
  return (
    <section className="panel game-body">
      <h3>
        <Settings2 />
        Server settings
      </h3>
      {problem && <div className="error">{problem}</div>}
      <p>
        {saved
          ? 'This stack has custom settings or uses a different preset revision. Use the stack editor to preserve the original configuration.'
          : 'This server was started outside the game setup. Manage its configuration in the original project or inspect its container settings.'}
      </p>
      <div className="game-links">
        {saved ? (
          <a className="action-link" href={resourceHash({ op: 'deploy.save', name: c.stack })}>
            <Layers />
            Open stack editor
          </a>
        ) : (
          <a className="action-link" href={resourceHash({ op: 'detail', container: c })}>
            <Box />
            Container settings
          </a>
        )}
        {status && (
          <a className="action-link" href={'#/game-servers/' + c.id + '/files'}>
            <FolderOpen />
            Open files
          </a>
        )}
      </div>
    </section>
  )
}
