import { useEffect, useRef, useState } from 'react'
import { Clock, Gamepad2, HardDrive, MonitorPlay, Radio, Save, Users } from 'lucide-react'
import type { Snapshot, Container } from './model'
import type { Call } from './Resources'
import type { EditorDraft } from './quickInstall'
import type { GameStatus } from './gameEditor'
import { portBindings } from './insights'
import { identify } from './gameServers'

type Props = { data: Snapshot; call: Call; hash: string; editStack: (draft: EditorDraft) => void }
type Rule = {
  revision: string
  id: string
  name: string
  title: string
  protocol: string
  bind: string
  listen: number
  backend: number
  idle: number
  from: number
  until: number
  dependencies: string[]
}
type Stats = {
  state: string
  active: number
  checked?: number
  saved?: number
  offAt?: number
  wakes?: number
  memory?: number
}
type Status = { rules: Rule[]; stats: Record<string, Stats>; maintenance: boolean }
const local = '127.0.0.1'
const java = (c: Container) => identify(c) === 'java'
const message = (e: unknown) => (e as Error).message

export function Runtime6({ data, call, hash, editStack }: Props) {
  const selected = new URLSearchParams(hash.split('?')[1]).get('java') || ''
  const page = selected ? 'java' : hash.split('/')[2] || 'wake'
  return (
    <div className="col v5-panel">
      <nav className="gm-tabs" aria-label="Game lab">
        {(
          [
            ['wake', 'Start on demand', Radio],
            ['java', 'Minecraft Java', Gamepad2],
            ['steam', 'SteamCMD', HardDrive],
          ] as const
        ).map(([id, label, Icon]) => (
          <a key={id} href={'#/game-lab/' + id} aria-current={page === id ? 'page' : undefined}>
            <Icon />
            {label}
          </a>
        ))}
      </nav>
      {page === 'steam' ? (
        <Steam editStack={editStack} data={data} />
      ) : page === 'java' ? (
        <Java data={data} call={call} selected={selected} />
      ) : (
        <Wake data={data} call={call} />
      )}
    </div>
  )
}

function Wake({ data, call }: Pick<Props, 'data' | 'call'>) {
  const [status, set] = useState<Status>(),
    [problem, report] = useState(''),
    [error, warn] = useState(''),
    [busy, wait] = useState(false),
    [reload, refresh] = useState(0)
  const [id, choose] = useState(''),
    [port, backend] = useState(0),
    [listen, front] = useState(8081),
    [protocol, mode] = useState('http'),
    [title, titleSet] = useState(''),
    [bind, address] = useState(local),
    [allowLan, ack] = useState(false),
    [idle, sleep] = useState(0),
    [from, start] = useState(0),
    [until, end] = useState(0),
    [confirm, sign] = useState(''),
    [deps, order] = useState<string[]>([]),
    [remove, ask] = useState('')
  const targets = data.containers.filter((c) => !c.protected && !c.swarmService)
  const target = targets.find((c) => c.id === id)
  const ports = portBindings(targets).filter(
    (p) =>
      p.protocol === 'tcp' &&
      p.host >= 1024 &&
      !['2375', '2376', '25575'].includes(p.port) &&
      [local, '0.0.0.0', 'All interfaces'].includes(p.addr),
  )
  useEffect(() => {
    let active = true,
      timeout: number
    const load = async () => {
      try {
        const result = await call<Status>('runtime6.status')
        if (active) {
          set(result)
          report('')
        }
      } catch (e) {
        if (active) report(message(e))
      } finally {
        if (active) timeout = window.setTimeout(load, 5000)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(timeout)
    }
  }, [call, reload])
  function pick(value: string) {
    const c = targets.find((t) => t.id === value)
    choose(value)
    backend(ports.find((p) => p.c.id === value)?.host || 0)
    mode(c && java(c) ? 'java' : 'http')
    front(c && java(c) ? 25566 : 8081)
    titleSet(c?.name || '')
    sign('')
    order([])
    warn('')
  }
  async function save(revision?: string) {
    if (busy) return
    wait(true)
    warn('')
    try {
      if (revision) {
        await call('runtime6.remove', { revision })
        ask('')
      } else {
        await call('runtime6.save', {
          id,
          protocol,
          title,
          listen,
          backend: port,
          bind,
          allowLan,
          idle,
          from,
          until,
          dependencies: deps,
          confirm,
        })
        pick('')
        address(local)
        ack(false)
        sleep(0)
      }
      refresh((i) => i + 1)
    } catch (e) {
      warn(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <>
      {problem && (
        <div role="alert" className="error">
          {problem}
        </div>
      )}
      {status?.maintenance && (
        <div className="notice">Maintenance mode pauses automatic starts and stops.</div>
      )}
      {status?.rules.length ? (
        <section className="panel pad col">
          <h2>
            <Radio /> Wake listeners
          </h2>
          {status.rules.map((r) => {
            const s = status.stats[r.revision],
              elapsed = (s?.saved || 0) + (s?.offAt ? Math.max(0, Date.now() / 1000 - s.offAt) : 0)
            return (
              <div key={r.revision} className="v5-item col">
                <div className="v5-row">
                  <strong>{r.title}</strong>
                  <span className="pill">
                    {s?.checked && Date.now() / 1000 - s.checked > 45
                      ? 'Status stale'
                      : s?.state || 'Starting listener'}
                  </span>
                  <button disabled={busy} onClick={() => ask(remove === r.revision ? '' : r.revision)}>
                    {remove === r.revision ? 'Cancel' : 'Remove listener'}
                  </button>
                </div>
                <code>
                  {r.protocol === 'java' ? 'Minecraft Java · ' : 'http://'}
                  {r.bind}:{r.listen} → {r.name}:{r.backend}
                </code>
                <small>
                  {r.from === r.until ? 'Any hour' : r.from + ':00–' + r.until + ':00 UTC'} ·{' '}
                  {r.idle ? 'Sleep after ' + r.idle + ' min' : 'No automatic stop'} · {s?.active || 0}{' '}
                  connected · {s?.wakes || 0} wake-ups · {Math.floor(elapsed / 60)} min asleep{' '}
                  {s?.memory ? ' · ' + Math.round(s.memory / 1048576) + ' MiB before sleep' : ''}
                </small>
                {r.dependencies.length > 0 && (
                  <small>
                    Start order ·{' '}
                    {r.dependencies
                      .map((cid) => targets.find((c) => c.id === cid)?.name || cid.slice(0, 12))
                      .concat(r.name)
                      .join(' → ')}
                  </small>
                )}
                {remove === r.revision && (
                  <div className="notice v5-row">
                    <span className="fill">
                      Removing a listener closes its connections. Containers keep their current state.
                    </span>
                    <button className="danger" disabled={busy} onClick={() => void save(r.revision)}>
                      Confirm removal
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </section>
      ) : null}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <div className="v5-grid">
        <section className="panel pad col">
          <h2>
            <MonitorPlay /> Start on demand
          </h2>
          <small>
            Route HTTP requests or Minecraft Java logins to a container with a fixed TCP host port. Use the
            new listener address to wake it.
          </small>
          <label>
            Service
            <select value={id} onChange={(e) => pick(e.target.value)}>
              <option value="">Select a container</option>
              {targets
                .filter((c) => ports.some((p) => p.c.id === c.id))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.state}
                  </option>
                ))}
            </select>
          </label>
          {!ports.length && (
            <div className="notice">
              Publish a fixed TCP port first. A Docker bridge IP alone cannot receive host connections after a
              stop.
            </div>
          )}
          {target && (
            <>
              <div className="v5-row">
                <label className="fill">
                  Protocol
                  <select value={protocol} onChange={(e) => mode(e.target.value)}>
                    <option value="http">HTTP</option>
                    {java(target) && <option value="java">Minecraft Java</option>}
                  </select>
                </label>
                <label className="fill">
                  Backend host port
                  <select value={port} onChange={(e) => backend(+e.target.value)}>
                    {ports
                      .filter((p) => p.c.id === id)
                      .map((p, i) => (
                        <option key={i} value={p.host}>
                          {p.host} → {p.port}/tcp
                        </option>
                      ))}
                  </select>
                </label>
              </div>
              <label>
                Waiting message
                <input maxLength={80} value={title} onChange={(e) => titleSet(e.target.value)} />
              </label>
              <div className="v5-row">
                <label className="fill">
                  Listener IPv4
                  <input
                    value={bind}
                    onChange={(e) => {
                      address(e.target.value)
                      ack(false)
                    }}
                  />
                </label>
                <label className="fill">
                  Listener port
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    value={listen || ''}
                    onChange={(e) => front(+e.target.value)}
                  />
                </label>
              </div>
              <small>
                {protocol === 'java'
                  ? 'Server-list checks do not wake the game. Connect again after startup.'
                  : 'Browsers retry the waiting page every five seconds. Use plain HTTP here and terminate HTTPS separately.'}
              </small>
              {bind !== local && (
                <label className="notice">
                  <input type="checkbox" checked={allowLan} onChange={(e) => ack(e.target.checked)} /> I trust
                  this private LAN and have secured the service. Anyone who can reach the listener can start
                  it and connect. No extra authentication or encryption is added.
                </label>
              )}
            </>
          )}
        </section>
        <section className="panel pad col">
          <h2>
            <Clock /> Availability
          </h2>
          <div className="v5-row">
            {(
              [
                ['Start hour', from, start],
                ['End hour', until, end],
              ] as const
            ).map(([label, hour, change]) => (
              <label key={label} className="fill">
                {label} (UTC)
                <select value={hour} onChange={(e) => change(+e.target.value)}>
                  {Array.from({ length: 24 }, (_, n) => (
                    <option key={n} value={n}>
                      {String(n).padStart(2, '0')}:00
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <small>
            {from === until
              ? 'Matching hours allow starts at any time.'
              : 'Outside this window new starts are paused. Overnight windows are supported.'}
          </small>
          <label>
            Idle timeout (minutes)
            <input type="number" min={0} max={1440} value={idle} onChange={(e) => sleep(+e.target.value)} />
          </label>
          <small>
            Zero disables automatic stops. Choose 5–1,440 only for services that can safely stop without
            connections, including after manual starts. Background jobs and UDP traffic cannot be detected.
          </small>
          <label>
            Start dependencies in order
            <select
              value=""
              disabled={!target || deps.length >= 6}
              onChange={(e) => e.target.value && order([...deps, e.target.value])}
            >
              <option value="">Add an optional dependency</option>
              {targets
                .filter((c) => c.id !== id && !deps.includes(c.id))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </label>
          {deps.map((cid, n) => (
            <div className="v5-row" key={cid}>
              <strong>
                {n + 1}. {targets.find((c) => c.id === cid)?.name}
              </strong>
              <button onClick={() => order(deps.filter((d) => d !== cid))}>Remove</button>
            </div>
          ))}
          <small>
            Each dependency waits for its health check when configured. Dependencies stay running when the
            main service sleeps.
          </small>
          {target && (
            <label>
              Type {target.name} to authorize this rule
              <input autoComplete="off" value={confirm} onChange={(e) => sign(e.target.value)} />
            </label>
          )}
          <button
            className="primary"
            disabled={
              busy ||
              !target ||
              confirm !== target.name ||
              !port ||
              !title ||
              listen === port ||
              (bind !== local && !allowLan)
            }
            onClick={() => void save()}
          >
            <Radio /> Enable listener
          </button>
        </section>
      </div>
    </>
  )
}

function Java({ data, call, selected }: Pick<Props, 'data' | 'call'> & { selected: string }) {
  const servers = data.containers.filter((c) => java(c) && !c.protected)
  const current = servers.find((c) => c.id === selected) || (!selected ? servers[0] : undefined)
  return (
    <>
      <section className="panel pad col">
        <h2>
          <Gamepad2 /> Java server
        </h2>
        {servers.length ? (
          <label>
            Server
            <select
              value={current?.id || ''}
              onChange={(e) => (location.hash = '#/game-lab?java=' + e.target.value)}
            >
              {!current && <option value="">Select a server</option>}
              {servers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.state}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <small>Deploy an itzg Minecraft Java server to manage players, regions and branding.</small>
        )}
        <div className="v5-row">
          <a href="#/game-servers">Game servers</a>
          {current &&
            (['console', 'analysis', 'settings', 'backups', 'maintenance', 'share'] as const).map(
              (page, n) => (
                <a key={page} href={'#/game-servers/' + current.id + '/' + page}>
                  {['RCON', 'Map & mods', 'Server settings', 'Backups', 'Countdowns', 'Delegation'][n]}
                </a>
              ),
            )}
        </div>
      </section>
      {current && <JavaService key={current.id + current.state} c={current} call={call} />}
    </>
  )
}
type Sample = {
  list: string
  players: string[]
  tps: string
  mspt: string
  ticks: string
  position: string
  inventory: string
  ping: string
}
function JavaService({ c, call }: { c: Container; call: Call }) {
  const [status, set] = useState<GameStatus>(),
    [issue, report] = useState(''),
    [error, warn] = useState(''),
    [busy, wait] = useState(''),
    [note, show] = useState(''),
    [reload, refresh] = useState(0)
  const [live, poll] = useState(false),
    [sample, stats] = useState<Sample>(),
    [player, select] = useState(''),
    [info, details] = useState<Sample>()
  const [item, enter] = useState(''),
    [slot, place] = useState(0),
    [count, size] = useState(1),
    [signed, sign] = useState('')
  const [playerFile, recoverPlayer] = useState(false),
    [filter, search] = useState('')
  const [world, folder] = useState('world'),
    [region, choose] = useState(''),
    [regions, list] = useState<string[]>([]),
    [backup, archive] = useState(''),
    [confirmRegion, type] = useState(''),
    [confirm, approve] = useState('')
  const [initials, text] = useState('Z'),
    [color, paint] = useState('#783dd6'),
    [tint, ink] = useState('#ffffff'),
    canvas = useRef<HTMLCanvasElement>(null)
  const base = '#/game-servers/' + c.id
  const identity = { container: c.id, key: status?.key }
  useEffect(() => {
    let active = true
    call<GameStatus>('storage.gameStatus', { container: c.id }).then(
      (result) => {
        if (active) {
          set(result)
          report('')
        }
      },
      (e) => {
        if (active) report(message(e))
      },
    )
    return () => {
      active = false
    }
  }, [call, c.id, reload])
  useEffect(() => {
    if (!live || !status?.running) return
    let active = true,
      timer: number
    const read = async () => {
      try {
        const data = await call<Sample>('runtime6.sample', { container: c.id, key: status.key })
        if (active) {
          stats(data)
          timer = window.setTimeout(read, 15000)
        }
      } catch (e) {
        if (active) {
          poll(false)
          warn(message(e))
        }
      }
    }
    void read()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [live, call, status, c.id])
  useEffect(() => {
    const surface = canvas.current?.getContext('2d')
    if (!surface) return
    surface.fillStyle = color
    surface.fillRect(0, 0, 64, 64)
    surface.fillStyle = tint
    surface.font = 'bold 34px sans-serif'
    surface.textAlign = 'center'
    surface.textBaseline = 'middle'
    surface.fillText(initials, 32, 34, 58)
  }, [color, initials, tint, status])
  async function perform(task: string, fn: () => Promise<void>) {
    if (busy) return
    wait(task)
    warn('')
    show('')
    try {
      await fn()
    } catch (e) {
      warn(message(e))
    } finally {
      wait('')
    }
  }
  async function publish(action: 'region' | 'player' | 'icon') {
    await perform('Creating a safety backup and applying changes', async () => {
      await call('runtime6.' + action, {
        ...identity,
        confirm,
        ...(action !== 'icon'
          ? { world, region, confirmRegion, id: backup }
          : { png: canvas.current?.toDataURL().split(',')[1] }),
      })
      approve('')
      type('')
      archive('')
      show('Saved. A separate safety backup is listed in Game backups.')
      refresh((i) => i + 1)
    })
  }
  const writable = status?.writable && !status.running
  return (
    <>
      {(issue || error) && (
        <div className="error" role="alert">
          {issue || error}
        </div>
      )}
      {(busy || note) && (
        <div className="notice" role="status">
          {busy || note}
        </div>
      )}
      {status &&
        (status.running ? (
          <div className="v5-grid">
            <section className="panel pad col">
              <h2>
                <Radio /> Live performance
              </h2>
              <small>
                RCON shows native server replies. TPS, MSPT and ping commands depend on the server
                distribution and installed plugins.
              </small>
              <label>
                <input type="checkbox" checked={live} onChange={(e) => poll(e.target.checked)} /> Refresh
                every 15 seconds
              </label>
              {!live && (
                <button
                  disabled={!!busy}
                  onClick={() =>
                    void perform('Reading server metrics', async () =>
                      stats(await call<Sample>('runtime6.sample', identity)),
                    )
                  }
                >
                  Read metrics
                </button>
              )}
              {sample &&
                [
                  ['Players', sample.list],
                  ['Ticks per second', sample.tps],
                  ['Milliseconds per tick', sample.mspt],
                  ['Tick query', sample.ticks],
                ].map(([label, value]) => (
                  <div key={label} className="v5-item">
                    <strong>{label}</strong>
                    <pre>{value || 'No reply'}</pre>
                  </div>
                ))}
            </section>
            <section className="panel pad col">
              <h2>
                <Users /> Player inventory
              </h2>
              <label>
                Online player
                <select
                  value={player}
                  onChange={(e) => {
                    select(e.target.value)
                    details(undefined)
                    sign('')
                  }}
                  disabled={!!busy}
                >
                  <option value="">Choose a player</option>
                  {sample?.players.map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </label>
              {!sample?.players.length && (
                <small>
                  Read metrics when players are connected. The player list requires a standard Java list
                  response.
                </small>
              )}
              <button
                disabled={!player || !!busy}
                onClick={() =>
                  void perform('Reading player', async () =>
                    details(await call<Sample>('runtime6.sample', { ...identity, player })),
                  )
                }
              >
                Inspect player
              </button>
              {info && (
                <>
                  <strong>Position and ping</strong>
                  <pre>
                    {info.position}
                    {'\n'}
                    {info.ping}
                  </pre>
                  <strong>Inventory</strong>
                  <pre>{info.inventory}</pre>
                  <label>
                    Minecraft item ID
                    <input placeholder="iron_pickaxe" value={item} onChange={(e) => enter(e.target.value)} />
                  </label>
                  <div className="v5-row">
                    <label className="fill">
                      Hotbar slot
                      <select value={slot} onChange={(e) => place(+e.target.value)}>
                        {Array.from({ length: 9 }, (_, i) => (
                          <option key={i} value={i}>
                            {i + 1}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="fill">
                      Quantity
                      <input
                        type="number"
                        min={1}
                        max={64}
                        value={count}
                        onChange={(e) => size(+e.target.value)}
                      />
                    </label>
                  </div>
                  <small>This replaces the current slot contents immediately. No undo is available.</small>
                  <label>
                    Type {player} to replace slot {slot + 1}
                    <input autoComplete="off" value={signed} onChange={(e) => sign(e.target.value)} />
                  </label>
                  <button
                    className="danger"
                    disabled={!!busy || signed !== player || !item || !sample?.players.includes(player)}
                    onClick={() =>
                      void perform('Updating inventory', async () => {
                        const r = await call<{ output: string }>('runtime6.item', {
                          ...identity,
                          player,
                          confirm: signed,
                          item,
                          count,
                          slot,
                        })
                        show(r.output || 'No reply. Inspect the inventory again.')
                        sign('')
                        details(undefined)
                      })
                    }
                  >
                    Replace hotbar item
                  </button>
                </>
              )}
            </section>
          </div>
        ) : (
          <section className="panel pad col">
            <h2>
              <HardDrive /> Offline changes
            </h2>
            <small>
              A complete safety backup is created before each change. Keep the service stopped and disable any
              automatic start rules until the operation finishes.
            </small>
            <label>
              Type {c.name} to authorize one change
              <input value={confirm} autoComplete="off" onChange={(e) => approve(e.target.value)} />
            </label>
            {!writable && <div className="notice">The data mount is read-only.</div>}
            <div className="v5-grid">
              <div className="col">
                <h3>Selective recovery</h3>
                <label>
                  Recovery target
                  <select
                    disabled={!!busy}
                    value={playerFile ? 'player' : 'region'}
                    onChange={(e) => {
                      recoverPlayer(e.target.value === 'player')
                      choose('')
                      list([])
                      type('')
                      archive('')
                      approve('')
                    }}
                  >
                    <option value="region">One terrain region</option>
                    <option value="player">One player file</option>
                  </select>
                </label>
                {playerFile && (
                  <label>
                    Filter by player UUID
                    <input
                      disabled={!!busy}
                      value={filter}
                      placeholder="Optional UUID or fragment"
                      onChange={(e) => {
                        search(e.target.value)
                        list([])
                        choose('')
                        type('')
                      }}
                    />
                    <small>
                      Find the UUID in usercache.json. The first 250 matching file entries are checked.
                    </small>
                  </label>
                )}
                <label>
                  World folder
                  <input
                    value={world}
                    onChange={(e) => {
                      folder(e.target.value)
                      choose('')
                      list([])
                      type('')
                    }}
                    disabled={!!busy}
                  />
                </label>
                <button
                  disabled={!!busy || !world}
                  onClick={() =>
                    void perform('Reading game files', async () => {
                      if (playerFile) {
                        if (!/^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,47}$/.test(world))
                          throw Error('Choose a world folder.')
                        const r = await call<{ entries: { name: string; kind: string }[] }>(
                          'storage.gameList',
                          { ...identity, path: world + '/playerdata', filter },
                        )
                        const names = r.entries
                          .filter(
                            (e) =>
                              e.kind === 'file' &&
                              /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.dat$/.test(e.name),
                          )
                          .map((e) => e.name)
                        if (!names.length) throw Error('No matching player data files found.')
                        list(names)
                        choose(names[0])
                        type('')
                        return
                      }
                      const r = await call<{ regions: string[] }>('tools.playAdmin', {
                        id: c.id,
                        key: status.key,
                        world,
                        action: 'map',
                      })
                      list(r.regions)
                      choose(r.regions[0] || '')
                      type('')
                    })
                  }
                >
                  {playerFile ? 'Find existing players' : 'Find existing regions'}
                </button>
                {regions.length > 0 && (
                  <>
                    <label>
                      {playerFile ? 'Player data file' : 'Region'}
                      <select
                        value={region}
                        onChange={(e) => {
                          choose(e.target.value)
                          type('')
                        }}
                      >
                        {regions.map((r) => (
                          <option key={r}>{r}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Source backup
                      <select
                        value={backup}
                        onChange={(e) => {
                          archive(e.target.value)
                          type('')
                        }}
                      >
                        <option value="">Select a backup</option>
                        {status.archives.map((a) => (
                          <option value={a.id} key={a.id}>
                            {new Date(a.time * 1000).toLocaleString()} · {a.id.slice(0, 8)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <small>
                      {playerFile
                        ? 'Only this player file changes, including inventory, location and experience. Statistics, advancements, other players and terrain stay unchanged.'
                        : 'Only the selected terrain file changes. Entities, player data and points of interest stay at their current versions.'}{' '}
                      The same file must exist in the backup.
                    </small>
                    <label>
                      Type {region} to confirm
                      <input
                        autoComplete="off"
                        value={confirmRegion}
                        onChange={(e) => type(e.target.value)}
                      />
                    </label>
                    <button
                      className="danger"
                      disabled={
                        !writable ||
                        !!busy ||
                        !backup ||
                        !region ||
                        confirmRegion !== region ||
                        confirm !== c.name
                      }
                      onClick={() => void publish(playerFile ? 'player' : 'region')}
                    >
                      {playerFile ? 'Back up and restore player' : 'Back up and restore region'}
                    </button>
                  </>
                )}
              </div>
              <div className="col">
                <h3>Server icon</h3>
                <div className="v5-row">
                  <canvas ref={canvas} width="64" height="64" aria-label="64 by 64 icon preview" />
                  <label className="fill">
                    Initials
                    <input value={initials} maxLength={3} onChange={(e) => text(e.target.value)} />
                  </label>
                </div>
                <div className="v5-row">
                  <label className="fill">
                    Background
                    <input type="color" value={color} onChange={(e) => paint(e.target.value)} />
                  </label>
                  <label className="fill">
                    Text
                    <input type="color" value={tint} onChange={(e) => ink(e.target.value)} />
                  </label>
                </div>
                <small>
                  Replace server-icon.png. Review the message of the day in server settings before restarting.
                </small>
                <button
                  className="primary"
                  disabled={!writable || !!busy || !initials.trim() || confirm !== c.name}
                  onClick={() => void publish('icon')}
                >
                  <Save /> Back up and save icon
                </button>
              </div>
            </div>
          </section>
        ))}
      <section className="panel pad col">
        <h2>
          <Gamepad2 /> Test an upgrade
        </h2>
        <small>
          For a guided project, make an isolated copy with a different name, storage folder and port. Use
          Clone to copy a backup while both servers are stopped. Check gameplay, logs and mod compatibility on
          the copy first. Version and mod changes in guided settings create a verified checkpoint.
        </small>
        <div className="v5-row">
          <a href={base + '/clone-settings'}>Create test server</a>
          <a href={base + '/clone'}>Copy world</a>
          <a href={base + '/analysis'}>Compare mods</a>
          <a href={base + '/settings'}>Review upgrades</a>
        </div>
      </section>
      {!status?.running && (
        <small>Start the game and enable RCON for live metrics and player inventory.</small>
      )}
      {status?.running && (
        <small>Stop the server to restore an individual region or replace the server icon.</small>
      )}
    </>
  )
}

const presets = [
  ['Valheim', '896660', 'valheim'],
  ['Project Zomboid', '380870', 'project-zomboid'],
  ['7 Days to Die', '294420', 'seven-days'],
  ['Palworld', '2394010', 'palworld'],
  ['Other dedicated server', '', 'steam-server'],
]
function Steam({ data, editStack }: Pick<Props, 'data' | 'editStack'>) {
  const [index, pick] = useState(0),
    [app, choose] = useState(presets[0][1]),
    [name, change] = useState(presets[0][2]),
    [path, custom] = useState(''),
    [check, verify] = useState(false)
  const folder = path || '/srv/zentauri/games/' + name
  const valid =
    /^[a-z][a-z0-9-]{1,39}$/.test(name) &&
    /^[1-9]\d{0,8}$/.test(app) &&
    /^\/srv\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+){2,8}$/.test(folder) &&
    !/^\/srv\/zentauri\/(?!games\/)/.test(folder)
  const exists =
    data.deployments.some((d) => d.name === name) || data.containers.some((c) => c.stack === name)
  const command = [
    '+force_install_dir',
    '/data',
    '+login',
    'anonymous',
    '+app_update',
    app,
    ...(check ? ['validate'] : []),
    '+quit',
  ]
  const yaml = JSON.stringify(
    {
      services: {
        steamcmd: {
          image: 'steamcmd/steamcmd:latest',
          restart: 'no',
          command,
          volumes: [{ type: 'bind', source: folder, target: '/data' }],
        },
      },
    },
    null,
    2,
  )
  return (
    <div className="v5-grid">
      <section className="panel pad col">
        <h2>
          <HardDrive /> SteamCMD installer
        </h2>
        <small>
          Prepare a one-shot download for a Linux dedicated server that allows anonymous Steam access. Review
          publisher terms and disk space before deploying.
        </small>
        <label>
          Server
          <select
            value={index}
            onChange={(e) => {
              const i = +e.target.value
              pick(i)
              choose(presets[i][1])
              change(presets[i][2])
              custom('')
            }}
          >
            {presets.map(([label], i) => (
              <option value={i} key={label}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Dedicated server app ID
          <input inputMode="numeric" value={app} onChange={(e) => choose(e.target.value)} />
        </label>
        <label>
          Stack name
          <input value={name} onChange={(e) => change(e.target.value)} />
        </label>
        <label>
          Host folder
          <input
            placeholder={'/srv/zentauri/games/' + name}
            value={path}
            onChange={(e) => custom(e.target.value)}
          />
        </label>
        <small>
          Use a dedicated folder such as /srv/games/steam/server. Keep other applications and controller data
          out of this directory.
        </small>
        <label>
          <input type="checkbox" checked={check} onChange={(e) => verify(e.target.checked)} /> Validate
          installation files. SteamCMD can replace modified files.
        </label>
        {exists && <small className="error">Choose an unused project name.</small>}
        {!valid && (
          <small className="error">
            Check the numeric app ID, project name and absolute folder under /srv.
          </small>
        )}
        <button
          className="primary"
          disabled={!valid || exists}
          onClick={() => editStack({ name, yaml, env: '' })}
        >
          Review in stack editor
        </button>
      </section>
      <section className="panel pad col">
        <h2>Installation plan</h2>
        <pre>{yaml}</pre>
        <small>
          The installer exits after the download. It never publishes ports. Start the resulting server
          separately with the game’s Linux runtime and required configuration. To update files, stop the game
          first and start the installer container again.
        </small>
      </section>
    </div>
  )
}
