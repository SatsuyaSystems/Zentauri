import { useEffect, useState, useRef, type CSSProperties } from 'react'
import {
  ArrowUpRight,
  ArrowUp,
  ArrowDown,
  SlidersHorizontal,
  LayoutDashboard,
  Gamepad2,
  CloudSun,
} from 'lucide-react'
import { api, bytes, type Snapshot } from './model'
import { PortalAdmin } from './Portal'
import { ContainerIcon, read, stableKey } from './Desktop'
import { launcherLinks, webAddress } from './desktop'
import { usePreference } from './ListViews'
import type { Call } from './Resources'
import { identify } from './gameServers'
import { tr } from './locale'
import './home.css'

type Theme = { name: string; accent: string; surface: string }
const themes: Theme[] = [
  { name: 'Nebula', accent: '#bc99ff', surface: 'violet' },
  { name: 'Lagoon', accent: '#68ded8', surface: 'ocean' },
  { name: 'Ember', accent: '#ffaf86', surface: 'ember' },
  { name: 'Ink', accent: '#e5e6f4', surface: 'ink' },
]
type Config = {
  themes?: Theme[]
  surface?: string
  live?: string[]
  accent: string
  image: string
  games: boolean
  metrics: boolean
  clock: boolean
  hidden: string[]
  order: string[]
  start: boolean
  title: string
}
const empty: Config = {
  accent: '#ad83ff',
  image: '',
  games: true,
  metrics: false,
  clock: true,
  hidden: [],
  order: [],
  start: false,
  title: '',
}
type Props = {
  demo?: boolean
  scope: string
  local: boolean
  tools: boolean
  data: Snapshot
  call: Call
  logout?: () => void
  connected: boolean
  problem: string
}
function Weather({ call }: { call: Call }) {
  const [value, set] = useState<{ temperature: number; wind: number }>(),
    [error, say] = useState(''),
    [busy, lock] = useState(false)
  return (
    <details className="house-widget">
      <summary>
        <CloudSun />
        {value ? value.temperature + ' °C · ' + value.wind + ' km/h' : tr('Weather')}
      </summary>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (busy) return
          const args = Object.fromEntries(new FormData(e.currentTarget))
          lock(true)
          say('')
          try {
            set(await call('tools.weather', args))
          } catch (e) {
            say((e as Error).message)
          } finally {
            lock(false)
          }
        }}
      >
        <p>
          Loading sends these coordinates to{' '}
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Open-Meteo
          </a>{' '}
          once. Use city coordinates.
        </p>
        <label>
          Latitude
          <input required name="latitude" type="number" step="any" min="-90" max="90" />
        </label>
        <label>
          Longitude
          <input required name="longitude" type="number" step="any" min="-180" max="180" />
        </label>
        <button disabled={busy}>Load weather</button>
        {error && <p role="alert">{error}</p>}
      </form>
    </details>
  )
}
function Players({ call, id }: { call: Call; id: string }) {
  const [info, show] = useState(''),
    [busy, set] = useState(false),
    [live, toggle] = useState(false)
  const current = useRef(call),
    active = useRef(false)
  current.current = call
  async function refresh() {
    if (active.current) return
    active.current = true
    set(true)
    try {
      const container = id,
        { key } = await current.current<{ key: string }>('storage.gameStatus', { container })
      const { players } = await current.current<{ players: string[] }>('storage.gameConsole', {
        container,
        key,
        kind: 'list',
      })
      show(players.length + ' ' + tr('online'))
    } catch {
      show(tr('Unavailable'))
      toggle(false)
    } finally {
      set(false)
      active.current = false
    }
  }
  useEffect(() => {
    if (!live) return
    void refresh()
    const timer = setInterval(() => {
      if (!document.hidden) void refresh()
    }, 60000)
    return () => clearInterval(timer)
  }, [id, live])
  return (
    <>
      <button disabled={busy} onClick={refresh}>
        {info || tr('Check players')}
      </button>
      <div className="house-flags">
        <label>
          <input type="checkbox" checked={live} onChange={(e) => toggle(e.target.checked)} />
          Live count · 1 min
        </label>
      </div>
    </>
  )
}
export function Home({ demo, scope, local, tools, call, data, logout, connected, problem }: Props) {
  const [p, save] = usePreference<Config>(scope + ':home4', empty),
    [settings, open] = useState(false),
    [time, tick] = useState(new Date()),
    [error, say] = useState(''),
    [revision, setRevision] = useState<string | undefined>(demo ? '' : undefined),
    [sync, syncError] = useState(''),
    [themeName, nameTheme] = useState(''),
    [busy, lock] = useState(false),
    [drag, dragging] = useState(''),
    [sharing, share] = useState(false),
    [alerts, notify] = useState(false),
    previous = useRef(new Map<string, string>()),
    context = scope.slice(scope.lastIndexOf(':') + 1)
  useEffect(() => {
    if (demo) return
    let active = true
    api<{ layout?: Config; revision: string }>('portal', { method: 'load', context })
      .then((v) => {
        if (!active) return
        if (v.layout) save(v.layout)
        setRevision(v.revision)
      })
      .catch((e) => {
        if (active) {
          syncError(e.message)
          setRevision('')
        }
      })
    return () => {
      active = false
    }
  }, [scope, demo])
  async function finish() {
    if (!demo) {
      lock(true)
      try {
        const result = await api<{ revision: string }>('portal', {
          method: 'save',
          context,
          layout: p,
          revision,
        })
        setRevision(result.revision)
        syncError('')
      } catch (e) {
        syncError((e as Error).message)
        return
      } finally {
        lock(false)
      }
    }
    open(false)
  }
  useEffect(() => {
    if (!alerts || !connected || Notification.permission !== 'granted') return
    const next = new Map(
      data.containers.filter((c) => p.live?.includes(stableKey(c))).map((c) => [c.id, c.state]),
    )
    if (
      Array.from(next).some(([id, state]) => previous.current.has(id) && previous.current.get(id) !== state)
    ) {
      try {
        new Notification('Zentauri Home', {
          body: 'An app changed state. Open Home to review.',
          tag: 'zentauri-home',
        })
      } catch {
        notify(false)
        say('Desktop notifications are unavailable in this browser.')
      }
    }
    previous.current = next
  }, [data, alerts, connected, p.live])
  function update(change: Partial<Config>) {
    const next = { ...p, ...change }
    try {
      localStorage.setItem('zentauri:ui:' + scope + ':home4', JSON.stringify(next))
      save(next)
      say('')
    } catch {
      say(tr('Browser storage is full. Choose a smaller image.'))
    }
  }
  useEffect(() => {
    const timer = setInterval(() => tick(new Date()), 15000)
    return () => clearInterval(timer)
  }, [])
  const apps = data.containers
    .flatMap((c) => {
      const saved = read(scope, c),
        key = stableKey(c)
      const href = webAddress(saved.url || '') || launcherLinks(c, location.hostname, local)[0]
      return href ? [{ c, href, key, saved }] : []
    })
    .sort(
      (a, b) =>
        (p.order.indexOf(a.key) + 1 || 1e6) - (p.order.indexOf(b.key) + 1 || 1e6) ||
        a.c.name.localeCompare(b.c.name),
    )
  const visible = apps.filter((a) => !p.hidden.includes(a.key)),
    games = data.containers.filter((c) => identify(c))
  function move(i: number, by: number) {
    const order = apps.map((a) => a.key)
    order.splice(i + by, 0, order.splice(i, 1)[0])
    update({ order })
  }
  const background = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(p.image)
    ? 'linear-gradient(#07070bd9,#07070bbb),url(' + p.image + ')'
    : undefined
  return (
    <main
      className="house"
      data-surface={p.surface || 'violet'}
      style={{ '--home-accent': p.accent, backgroundImage: background } as CSSProperties}
    >
      <div className="house-area">
        <nav>
          <a href="#/dashboard">
            <LayoutDashboard />
            Workspace
          </a>
          <button
            disabled={revision === undefined || busy}
            aria-pressed={settings}
            onClick={() => {
              open(!settings)
              share(false)
            }}
          >
            <SlidersHorizontal />
            Customize
          </button>
          {tools && (
            <button
              aria-pressed={sharing}
              onClick={() => {
                share(!sharing)
                open(false)
              }}
            >
              Share
            </button>
          )}
          {logout && <button onClick={logout}>Sign out</button>}
        </nav>
        <header>
          <h1>{p.title || tr('Home')}</h1>
          {p.clock && <time>{time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>}
        </header>
        {sharing && tools && (
          <PortalAdmin data={data} addresses={new Map(apps.map((a) => [a.c.id, a.href]))} />
        )}
        {sync && (
          <p role="alert" className="note">
            {sync}
          </p>
        )}
        {settings && (
          <section className="panel pad col">
            <h2>Customize Home</h2>
            <div className="house-grid">
              <label>
                Title
                <input maxLength={54} value={p.title} onChange={(e) => update({ title: e.target.value })} />
              </label>
              <label>
                Accent
                <input type="color" value={p.accent} onChange={(e) => update({ accent: e.target.value })} />
              </label>
              <label>
                Background image
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 700000)
                      return say(tr('Choose a PNG, JPEG or WebP under 700 KB.'))
                    const reader = new FileReader()
                    reader.onload = () => update({ image: String(reader.result) })
                    reader.readAsDataURL(file)
                  }}
                />
              </label>
            </div>
            <div className="house-flags">
              {[...themes, ...(p.themes || [])].map((t, i) => (
                <button
                  key={i}
                  style={{ color: t.accent }}
                  aria-pressed={p.surface === t.surface && p.accent === t.accent}
                  onClick={() => update({ surface: t.surface, accent: t.accent, image: '' })}
                >
                  {t.name}
                </button>
              ))}
              {p.image && <button onClick={() => update({ image: '' })}>Clear background</button>}
            </div>
            <div className="house-flags">
              <input
                aria-label="Theme name"
                placeholder="Theme name"
                value={themeName}
                maxLength={24}
                onChange={(e) => nameTheme(e.target.value)}
              />
              <button
                disabled={!themeName.trim() || (p.themes?.length || 0) >= 8}
                onClick={() => {
                  update({
                    themes: [
                      ...(p.themes || []),
                      { name: themeName.trim(), surface: p.surface || 'violet', accent: p.accent },
                    ],
                  })
                  nameTheme('')
                }}
              >
                Save color theme
              </button>
              {!!p.themes?.length && (
                <button onClick={() => update({ themes: p.themes?.slice(0, -1) })}>Remove last theme</button>
              )}
            </div>
            <div className="house-flags">
              {(['start', 'games', 'clock', 'metrics'] as const).map((field, i) => (
                <label key={field}>
                  <input
                    type="checkbox"
                    checked={p[field]}
                    onChange={(e) => update({ [field]: e.target.checked })}
                  />
                  {[tr('Open Home after sign in'), tr('Game servers'), tr('Clock'), tr('Usage')][i]}
                </label>
              ))}
            </div>
            <p className="muted">
              Only apps with a web address appear here. Set an address and icon in{' '}
              <a href="#/launcher">Launcher</a>. Drag app widgets to reorder or use the arrows. Done syncs
              your Home layout to your account. Launcher addresses stay on this device.
            </p>
            {apps.map(({ key, c }, i) => (
              <div
                className="house-sort"
                key={key}
                draggable
                onDragStart={(e) => {
                  dragging(key)
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', 'Home widget')
                }}
                onDragEnd={() => dragging('')}
                onDragOver={(e) => {
                  if (drag) e.preventDefault()
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  const from = apps.findIndex((a) => a.key === drag)
                  if (from >= 0) move(from, i - from)
                  dragging('')
                }}
              >
                <label>
                  <input
                    type="checkbox"
                    checked={!p.hidden.includes(key)}
                    onChange={() =>
                      update({
                        hidden: p.hidden.includes(key)
                          ? p.hidden.filter((k) => k !== key)
                          : [...p.hidden, key],
                      })
                    }
                  />
                  {c.name}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={!!p.live?.includes(key)}
                    onChange={() =>
                      update({
                        live: p.live?.includes(key)
                          ? p.live.filter((k) => k !== key)
                          : [...(p.live || []), key],
                      })
                    }
                  />
                  Live status
                </label>
                <button aria-label={tr('Move up') + ' ' + c.name} disabled={!i} onClick={() => move(i, -1)}>
                  <ArrowUp />
                </button>
                <button
                  aria-label={tr('Move down') + ' ' + c.name}
                  disabled={i === apps.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ArrowDown />
                </button>
              </div>
            ))}
            {'Notification' in window && (
              <div className="house-flags">
                <button
                  onClick={async () => {
                    if (alerts) {
                      notify(false)
                      return
                    }
                    try {
                      if ((await Notification.requestPermission()) === 'granted') {
                        previous.current.clear()
                        notify(true)
                        say('')
                      } else say('Allow notifications in this browser first.')
                    } catch {
                      say('Notifications unavailable.')
                    }
                  }}
                >
                  {alerts ? 'Stop desktop alerts' : 'Enable desktop alerts'}
                </button>
                <small>Live app state changes while this Home tab stays open.</small>
              </div>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="house-flags">
              <button onClick={() => update(empty)}>Reset Home</button>
              <button className="primary" disabled={busy} onClick={finish}>
                Done
              </button>
            </div>
          </section>
        )}
        {connected ? (
          <>
            <div className="house-flags">
              {p.metrics && (
                <div className="house-widget">
                  {data.containers.filter((c) => c.state === 'running').length} {tr('running')} ·{' '}
                  {data.containers.reduce((t, c) => t + (c.cpu || 0), 0).toFixed(1)}% CPU ·{' '}
                  {bytes(data.containers.reduce((t, c) => t + (c.memory || 0), 0))} RAM
                </div>
              )}
              {tools && <Weather call={call} />}
            </div>
            <section className="house-grid">
              {visible.map(({ c, key, href, saved }) => (
                <a
                  key={key}
                  href={href}
                  className="house-app"
                  target="_blank"
                  rel="noopener noreferrer"
                  draggable={settings}
                  onDragStart={(e) => {
                    dragging(key)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', 'Home widget')
                  }}
                  onDragEnd={() => dragging('')}
                  onDragOver={(e) => {
                    if (settings && drag) e.preventDefault()
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    const from = apps.findIndex((a) => a.key === drag),
                      to = apps.findIndex((a) => a.key === key)
                    if (settings && from >= 0) move(from, to - from)
                    dragging('')
                  }}
                >
                  <ContainerIcon c={c} scope={scope} />
                  <ArrowUpRight />
                  <strong>{c.name}</strong>
                  <small>{saved.note || new URL(href).host}</small>
                  {p.live?.includes(key) && (
                    <small className="tile-health" data-state={c.state === 'running' ? 'Running' : 'Down'}>
                      {c.state}
                      {c.state === 'running' &&
                        c.metricsAvailable !== false &&
                        ' · ' + c.cpu.toFixed(1) + '% CPU · ' + bytes(c.memory)}
                    </small>
                  )}
                </a>
              ))}
            </section>
            {!visible.length && (
              <div className="panel pad col">
                <h2>No visible apps</h2>
                <p>
                  Add a web address in <a href="#/launcher">Launcher</a> or show a hidden app in Customize.
                </p>
              </div>
            )}
            {p.games && games.length > 0 && (
              <>
                <h2>
                  <Gamepad2 />
                  Game servers
                </h2>
                <section className="house-grid">
                  {games.map((c) => (
                    <article className="house-app" key={c.id}>
                      <strong>{c.name}</strong>
                      <small>{c.status}</small>
                      {tools && identify(c) === 'java' && c.state === 'running' && (
                        <Players call={call} id={c.id} />
                      )}
                    </article>
                  ))}
                </section>
              </>
            )}
          </>
        ) : (
          <p>{problem || tr('Connecting…')}</p>
        )}
      </div>
    </main>
  )
}
