import { useState, useRef, useEffect, type FormEvent } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  HardDrive,
  Layers,
  FolderOpen,
  Archive,
  Search,
  FileCode2,
  Rocket,
  Server,
  ScrollText,
  Settings2,
  Gamepad2,
  ShieldCheck,
} from 'lucide-react'
import type { Snapshot, Session } from './model'
import { originOf } from './model'
import type { Call } from './Resources'
import { resourceHash } from './resourceRoutes'
import { ServiceHealth, type Reviewed } from './StackReview'
import { CopyText } from './ui'
import { useStackNavigation } from './stackNavigation'
import {
  checkGame,
  modes,
  difficulties,
  defaults,
  defaultFolder,
  worldFolder,
  gameBinding,
  gameKeys,
  games,
  identify,
  newWorld,
  summary,
  type Draft,
  type Game,
} from './gameServers.ts'
import { GameFields } from './GameFields'
import { GameCatalog } from './GameCatalog'
import { GameManager } from './GameManager'
import { availableForEdit, guidedRequest, copySettings, type EditGame } from './gameEditor'
import { StoragePlaces } from './StoragePlaces'
import { gameTemplate, loadTemplate } from './gameTemplates'
import { redactGamePassword } from './gameServers.ts'
import { GameArt } from './GameArt'
import './game-servers.css'

export type GameProps = {
  context: string
  hash: string
  data: Snapshot
  call: Call
  connected: boolean
  session: Session
  refresh: () => Promise<void>
}

function Inventory({ data }: { data: Snapshot }) {
  const servers = data.containers.flatMap((c) => {
    const game = identify(c)
    return game ? [{ game, c }] : []
  })
  if (!servers.length) return null
  return (
    <section className="game-inventory panel">
      <header className="panel-head">
        <h2>
          <Server />
          Your servers
        </h2>
        <small>{servers.filter((r) => r.c.state === 'running').length} running</small>
      </header>
      {servers.map(({ c, game }) => {
        const port = gameBinding(c, game)
        const host = port?.addr
        const address =
          host && port && port.host && !['All interfaces', '0.0.0.0', '::'].includes(host)
            ? (host.includes(':') ? '[' + host + ']' : host) + ':' + port.host
            : ''
        return (
          <div key={c.id} className="game-item">
            <div>
              <a className="game-name" href={'#/game-servers/' + c.id}>
                {c.name}
              </a>
              <small>
                {games[game].title} · {originOf(data, c)}
              </small>
            </div>
            <div>
              <span className={'pill ' + (c.state === 'running' ? 'good' : '')}>{c.state}</span>
            </div>
            <div className="game-address">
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
            </div>
            <div className="game-links">
              <a className="action-link" href={resourceHash({ op: 'detail', container: c, tab: 'Logs' })}>
                <ScrollText />
                Logs
              </a>
              <a className="action-link" href={'#/game-servers/' + c.id + '/files'}>
                <FolderOpen />
                Files
              </a>
              <a className="action-link" href={'#/game-servers/' + c.id + '/backups'}>
                <Archive />
                Backups
              </a>
              <a className="action-link" href={'#/game-servers/' + c.id}>
                Manage
                <ArrowUpRight />
              </a>
            </div>
          </div>
        )
      })}
    </section>
  )
}

export default function GameServers(props: GameProps) {
  const { data, session, connected } = props
  const [, , id, view] = props.hash.split('?')[0].split('/')
  const choice = id === 'new' ? gameKeys.find((k) => k === view) : undefined
  const member = data.containers.find((c) => c.id === id)
  const game = member && identify(member)
  const [removal, setRemoval] = useState<{ id: string; name: string; error?: string; done?: boolean }>()
  async function remove(key: string, review: string, name: string) {
    if (!member || (removal && !removal.error && !removal.done)) return
    setRemoval({ id, name })
    try {
      await props.call('storage.gamePurge', { container: id, key, review, confirm: name, eraseData: true })
      setRemoval({ id, name, done: true })
      if (location.hash === '#/game-servers/' + id + '/remove') location.hash = '#/game-servers'
    } catch (e) {
      setRemoval({ id, name, error: (e as Error).message })
    }
    await props.refresh()
  }
  const [search, filter] = useState('')
  const visible = gameKeys.filter((k) =>
    [games[k].title, games[k].image, games[k].description]
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  const blocked = !connected
    ? 'Reconnect to Docker before creating a server.'
    : session.maintenance
      ? 'Maintenance mode is active.'
      : session.gitOnly || session.changeControl
        ? 'This host only allows Git deployments.'
        : data.deploymentBusy
          ? 'Another deployment is in progress.'
          : ''
  function select(game?: Game) {
    location.hash = '#/game-servers' + (game ? '/new/' + game : '')
  }
  return (
    <div className="games">
      {removal && (
        <div className={'gm-confirm ' + (removal.error ? 'error' : 'notice')} role="status">
          <span>
            {removal.error ||
              (removal.done
                ? 'Removed ' + removal.name + ' and its game data.'
                : 'Removing ' + removal.name + ' and its game data…')}
          </span>
          {(removal.error || removal.done) && <button onClick={() => setRemoval(undefined)}>Dismiss</button>}
        </div>
      )}
      {removal && removal.id === id && !removal.error ? null : choice ? (
        <Builder key={choice} {...props} blocked={blocked} game={choice} close={() => select()} />
      ) : member && game ? (
        <GameManager
          key={member.id}
          {...props}
          c={member}
          game={game}
          view={view}
          remove={remove}
          renderEdit={(edit) => (
            <Builder
              {...props}
              blocked={blocked}
              edit={view === 'clone-settings' ? undefined : edit}
              clone={view === 'clone-settings' ? edit : undefined}
              game={game}
              close={() => {
                location.hash = '#/game-servers/' + member.id
              }}
            />
          )}
        />
      ) : (
        <>
          {id && (
            <div className="notice">This server or preset is no longer available. Choose a server below.</div>
          )}
          <Inventory data={data} />
          <div className="games-intro">
            <div>
              <h2>Create a server</h2>
              <p>Choose a game to set up a new stack with its own persistent world.</p>
            </div>
            <label className="game-search">
              <Search />
              <input
                aria-label="Search games"
                type="search"
                placeholder="Search games…"
                value={search}
                onChange={(e) => filter(e.target.value)}
              />
            </label>
          </div>
          {!visible.length && <p>No games match your search.</p>}
          {blocked && <div className="notice">{blocked}</div>}
          <div className="game-choices">
            {visible.map((k) => (
              <button
                key={k}
                className={'panel game-choice ' + k}
                disabled={!!blocked}
                onClick={() => select(k)}
              >
                <span className="game-scene">
                  <GameArt game={k} />
                </span>
                <span className="game-caption">
                  <strong>{games[k].title}</strong>
                  <small>{games[k].description}</small>
                  <span>
                    {games[k].image}
                    <ArrowRight />
                  </span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function Builder({
  data,
  call,
  refresh,
  blocked,
  session,
  game,
  edit,
  clone,
  close,
}: GameProps & { blocked: string; game: Game; edit?: EditGame; clone?: EditGame; close: () => void }) {
  const [initial] = useState(() =>
    clone
      ? copySettings(clone.draft, data, session.restricted)
      : (edit?.draft ?? defaults(game, data, session.restricted)),
  )
  const [volume] = useState(() => edit?.volume ?? newWorld())
  const [draft, set] = useState(() => {
    const q = new URLSearchParams(location.hash.split('?')[1])
    const world = q.get('world')
    const mode = q.get('mode') || '',
      difficulty = q.get('difficulty') || '',
      players = q.get('players') || ''
    return edit && game === 'java' && world && /^[a-zA-Z0-9][\w-]{0,47}$/.test(world)
      ? {
          ...initial,
          world,
          mode: modes.includes(mode) ? mode : initial.mode,
          difficulty: difficulties.includes(difficulty) ? difficulty : initial.difficulty,
          players: /^[1-9][0-9]{0,3}$/.test(players) ? players : initial.players,
        }
      : initial
  })
  const checkpoint =
    !!edit &&
    game === 'java' &&
    (['world', 'addons', 'pack', 'packVersion', 'server', 'version'] as const).some(
      (k) => draft[k] !== initial[k],
    )
  const [progress, phase] = useState('')
  const [busy, work] = useState(false)
  const [review, show] = useState<{ args: ReturnType<typeof guidedRequest>; plan: Reviewed['plan'] }>()
  const [accepted, accept] = useState(false)
  const [checked, setChecked] = useState(false)
  const [finished, finish] = useState(false)
  const [error, warn] = useState('')
  const [pending, failed] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const nav = useStackNavigation(
    !finished && !(busy && review) && (busy || !!review || JSON.stringify(initial) !== JSON.stringify(draft)),
    busy,
    { message: 'Leaving this page discards your game server settings.' },
  )
  const g = games[game],
    java = game === 'java',
    bedrock = game === 'bedrock',
    minecraft = java || bedrock
  const { image, limit, subtitle, players, address } = summary(draft)
  const name = draft.name
  const bind = draft.storage === 'folder'
  const source = bind ? worldFolder(draft) : name + '_' + volume
  const custom = !edit && bind && source !== defaultFolder(name)
  const needsConfirmation = !!review && ((minecraft && !accepted) || (custom && !checked))
  const fields = (key: keyof Draft) => ({
    value: String(draft[key]),
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      change({ [key]: e.target.value }),
  })
  function change(patch: Partial<Draft>) {
    set({ ...draft, ...patch })
    warn('')
    failed(false)
  }
  const available = edit ? availableForEdit(data, edit.c) : data
  const issue = blocked || checkGame(draft, available, volume)
  const unchanged = edit && !edit.legacy && JSON.stringify(initial) === JSON.stringify(draft)
  function back() {
    show(undefined)
    warn('')
    accept(false)
    setChecked(false)
    window.scrollTo(0, 0)
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || issue || needsConfirmation) return
    work(true)
    warn('')
    try {
      if (!review) {
        const args = guidedRequest(draft, available, volume, edit)
        const plan = await call<Reviewed['plan']>('deploy.preview', { ...args, action: 'save' })
        if (
          !plan.review ||
          plan.conflict ||
          plan.orphans ||
          plan.jobs ||
          plan.services.length !== 1 ||
          (edit
            ? plan.previousUnavailable ||
              plan.services[0].service !== 'server' ||
              plan.services[0].current !== 1 ||
              plan.services[0].desired !== 1 ||
              !['May replace', 'Start / may replace'].includes(plan.services[0].action)
            : plan.services[0].action !== 'Create')
        )
          throw Error(
            edit
              ? 'The server changed. Reopen its settings to review the current stack.'
              : 'This project is no longer empty. Choose another server name.',
          )
        const mounts = plan.access?.[0]?.mounts || []
        if (bind ? mounts.length !== 1 || mounts[0] !== source + ' (writable)' : mounts.length)
          throw Error(
            'The Docker storage path differs from the selected folder. Check the path before continuing.',
          )
        show({ args, plan })
      } else {
        if (checkpoint && edit) {
          phase('Saving and verifying a game checkpoint…')
          await call('storage.gameCheckpoint', { container: edit.c.id, key: edit.storageKey })
          phase('Checkpoint verified. Applying settings…')
        }
        await call('deploy.save', { ...review.args, review: review.plan.review, removeOrphans: false })
        if (!mounted.current) return
        nav.leave()
        finish(true)
        if (edit) location.hash = '#/game-servers'
        await refresh()
      }
      window.scrollTo(0, 0)
    } catch (err) {
      if (!mounted.current) return
      warn((err as Error).message)
      if (review) {
        try {
          const state = await call<{ pending: boolean }>('deploy.readiness', { name })
          failed(state.pending)
        } catch {
          /* No stack was saved. */
        }
        await refresh()
      }
    } finally {
      work(false)
      phase('')
    }
  }
  const stack = resourceHash({ op: 'stack', name })
  const connection = (draft.external ? (bedrock ? draft.ip : 'Docker host IP') : address) + ':' + draft.port
  const member = data.containers.find((c) => c.stack === name && identify(c) === game)
  const all = (
    <button
      className="link"
      type="button"
      disabled={busy}
      onClick={() => (finished ? close() : nav.leave(close))}
    >
      <ArrowLeft />
      {edit ? 'Overview' : 'All servers'}
    </button>
  )
  if (finished)
    return (
      <div className="game-result">
        {all}
        <section className="panel pad">
          <h2>
            <CheckCircle2 />
            {name} deployed
          </h2>
          <p>Check the server logs before joining. The first launch can take several minutes.</p>
          <div className="game-address">
            <code>{connection}</code>
            {(!draft.external || bedrock) && <CopyText text={connection} />}
          </div>
          <small>
            Game data · <code>{source}</code>
          </small>
          <div className="game-links">
            {member && (
              <a className="action-link" href={'#/game-servers/' + member.id}>
                Manage server
                <ArrowRight />
              </a>
            )}
            {member && (
              <a
                className="action-link"
                href={resourceHash({ op: 'detail', container: member, tab: 'Logs' })}
              >
                <ScrollText />
                Server logs
              </a>
            )}
            <a className="action-link" href={stack}>
              <Layers />
              Manage stack
            </a>
          </div>
        </section>
        <ServiceHealth call={call} name={name} readOnly />
      </div>
    )
  return (
    <>
      {nav.confirmation}
      {review ? (
        <button type="button" className="link" disabled={busy} onClick={back}>
          <ArrowLeft />
          Edit settings
        </button>
      ) : edit ? null : (
        all
      )}
      <form className={'game-builder ' + (review ? 'game-review' : '')} onSubmit={submit}>
        {review ? (
          <section className="panel">
            <header className="panel-head">
              <h2>
                <ShieldCheck />
                Review {name}
              </h2>
            </header>
            <div className="game-body">
              <p>
                {edit
                  ? 'Applying these settings starts the server and may replace its container. Players will be disconnected. Back up your game data before changing versions or worlds.'
                  : 'Docker will create a new Compose stack with one server. Its world stays in a separate ' +
                    (bind ? 'host folder' : 'volume') +
                    ' when the container is replaced.'}
              </p>
              {checkpoint && (
                <div className="notice">
                  Zentauri will save and verify a game checkpoint before applying world, version or mod
                  changes. A failed backup cancels deployment. For an offline copy, stop the server first.
                </div>
              )}
              {progress && <div role="status">{progress}</div>}
              <div className="game-access">
                <h3>
                  <HardDrive />
                  Storage
                </h3>
                <code>
                  {source} → {g.path}
                </code>
                <h3>
                  <Server />
                  Published ports
                </h3>
                {review.plan.access?.[0]?.ports.map((p) => (
                  <code key={p}>{p}</code>
                ))}
              </div>
              <details>
                <summary>
                  <FileCode2 />
                  Compose file
                  <ChevronDown />
                </summary>
                <pre>{redactGamePassword(review.args.yaml.split('\n# zentauri-game-v1 ')[0])}</pre>
              </details>
            </div>
          </section>
        ) : (
          <section className="panel">
            <header className="panel-head">
              <h2>
                <Settings2 />
                Server settings
              </h2>
            </header>
            <fieldset disabled={busy} className="game-body">
              {edit?.legacy && (
                <div className="notice">
                  This server uses an earlier preset. Review the new defaults and Compose file before
                  updating.
                </div>
              )}
              <div className="game-fields">
                <label>
                  Server name
                  <input
                    {...fields('name')}
                    maxLength={63}
                    autoComplete="off"
                    disabled={!!edit}
                    spellCheck={false}
                  />
                </label>
                <label>
                  Network access
                  <select
                    value={draft.external ? 'network' : 'local'}
                    onChange={(e) => change({ external: e.target.value === 'network' })}
                  >
                    <option value="local">This computer only</option>
                    <option value="network">All IPv4 interfaces</option>
                  </select>
                </label>
              </div>
              {clone && (
                <div className="notice">
                  Copying settings from {clone.c.name}. The new project uses separate storage and generated
                  replacement passwords.
                </div>
              )}
              <details className="game-catalog">
                <summary>Settings templates</summary>
                <div className="gm-catalog-content">
                  <small>
                    Export gameplay rules, resource limits and mod selections. Names, host paths, ports,
                    player lists and passwords are excluded. Review downloaded templates and their mods before
                    deploying.
                  </small>
                  <div className="gm-actions">
                    <button
                      type="button"
                      onClick={() => {
                        const a = document.createElement('a')
                        a.href = URL.createObjectURL(
                          new Blob([gameTemplate(draft)], { type: 'application/json' }),
                        )
                        a.download = game + '.zentauri.json'
                        a.click()
                        setTimeout(() => URL.revokeObjectURL(a.href), 1000)
                      }}
                    >
                      Export template
                    </button>
                    {!edit && (
                      <label>
                        Import template
                        <input
                          type="file"
                          accept=".json"
                          onChange={async (e) => {
                            const f = e.target.files?.[0]
                            e.target.value = ''
                            if (!f) return
                            try {
                              if (f.size > 65536) throw Error('Templates are limited to 64 KiB.')
                              const imported = loadTemplate(await f.text(), game, data, session.restricted)
                              if (
                                window.confirm(
                                  'Replace this draft with the template and reset private settings?',
                                )
                              ) {
                                set(imported)
                                warn('')
                                accept(false)
                                setChecked(false)
                              }
                            } catch (error) {
                              warn((error as Error).message)
                            }
                          }}
                        />
                      </label>
                    )}
                  </div>
                </div>
              </details>
              <GameFields draft={draft} change={change} />
              {java && (
                <GameCatalog
                  key={draft.server + ':' + draft.version}
                  draft={draft}
                  change={change}
                  call={call}
                />
              )}
              <h3 className="game-section">
                <Server />
                Resource limits
              </h3>
              <div className="game-fields">
                <label>
                  {java ? 'Java heap' : 'Memory limit'} (GiB)
                  <input type="number" {...fields('memory')} min="1" max="1024" />
                </label>
                <label>
                  CPU limit (cores)
                  <input type="number" {...fields('cpus')} min="1" max={data.host.cpus || 1024} />
                </label>
              </div>
              {edit ? (
                <div className="game-access">
                  <h3>
                    <HardDrive />
                    Game data
                  </h3>
                  <code>
                    {source} → {g.path}
                  </code>
                  <small>Updating this stack keeps the same storage.</small>
                </div>
              ) : (
                <>
                  <div className="game-storage">
                    <label>
                      Game data
                      <select {...fields('storage')} disabled={session.restricted}>
                        {!session.restricted && <option value="folder">Host folder</option>}
                        <option value="volume">Docker volume</option>
                      </select>
                    </label>
                    {bind && (
                      <label>
                        Host path
                        <input
                          value={source}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(e) => change({ folder: e.target.value })}
                        />
                      </label>
                    )}
                  </div>
                  {bind && <StoragePlaces name={draft.name} onPick={(path) => change({ folder: path })} />}
                  {bind && ['cs2', 'vrising', 'sevendays'].includes(game) && (
                    <small>
                      A new default directory is assigned to UID 1000 on local Compose installations. For
                      custom paths or other hosts, prepare a dedicated empty directory writable by UID 1000
                      first.
                    </small>
                  )}
                  {bind ? (
                    <div className="game-folder-note">
                      <small>
                        Docker creates this folder on the host. Use a dedicated directory without symlinks.
                      </small>
                      {draft.folder !== null && (
                        <button type="button" className="link" onClick={() => change({ folder: null })}>
                          Use default path
                        </button>
                      )}
                    </div>
                  ) : (
                    <small>
                      {session.restricted && 'Host folders are disabled by Compose policy. '}Docker manages
                      the volume <code>{source}</code>.
                    </small>
                  )}
                </>
              )}
            </fieldset>
          </section>
        )}
        <aside className="panel game-plan">
          <div className={'game-banner ' + game}>
            <GameArt game={game} />
            <div>
              <h2>{g.title}</h2>
              <small>{subtitle}</small>
            </div>
          </div>
          <div className="game-body">
            <dl>
              <div>
                <dt>Image</dt>
                <dd>{image}</dd>
              </div>
              <div>
                <dt>Players</dt>
                <dd>{game === 'dst' ? 'Cluster settings' : players}</dd>
              </div>
              <div>
                <dt>Memory</dt>
                <dd>
                  {limit} GiB{java && ' incl. 1 GiB overhead'}
                </dd>
              </div>
              <div>
                <dt>CPU</dt>
                <dd>{draft.cpus} cores</dd>
              </div>
              <div>
                <dt>Connect</dt>
                <dd>{connection}</dd>
              </div>
            </dl>
            {draft.external ? (
              <div className="notice">
                Game ports are published on all IPv4 interfaces. Check your firewall before inviting players.
              </div>
            ) : (
              <small>Game ports are published on this computer only.</small>
            )}
            {review && custom && (
              <label className="check game-consent">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={checked}
                  onChange={(e) => setChecked(e.target.checked)}
                />
                <span>
                  I checked the host folder. The server may modify existing files and their ownership.
                </span>
              </label>
            )}
            {review && minecraft && (
              <label className="check game-consent">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={accepted}
                  onChange={(e) => accept(e.target.checked)}
                />
                <span>
                  I accept the{' '}
                  <a href="https://www.minecraft.net/en-us/eula" target="_blank" rel="noopener noreferrer">
                    Minecraft EULA
                  </a>{' '}
                  for this server.
                </span>
              </label>
            )}
            {(error || issue) && (
              <div role="alert" className="error">
                {error || issue}
              </div>
            )}
            {pending ? (
              <a href={stack} className="action-link">
                Open the saved stack to retry
                <ArrowUpRight />
              </a>
            ) : (
              <button
                type="submit"
                className="primary"
                disabled={!!issue || busy || needsConfirmation || unchanged}
              >
                {review ? <Rocket /> : <Gamepad2 />}
                {busy
                  ? review
                    ? 'Deploying server…'
                    : 'Checking Compose…'
                  : review
                    ? edit
                      ? 'Apply settings'
                      : 'Create server'
                    : 'Review server'}
              </button>
            )}
          </div>
        </aside>
      </form>
    </>
  )
}
