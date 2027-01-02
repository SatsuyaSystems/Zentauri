import { useState } from 'react'
import { Map, PackageOpen } from 'lucide-react'
import { formatDate, type Args } from './model'
import { hashClient, issues, manifest, loaderOf, type ModData, type ManifestEntry } from './gamePro'
import { modes, difficulties } from './gamePresets'
import { usePreference } from './ListViews'
import './game-pro.css'

type Terrain = [number, string]
function color(tile?: Terrain) {
  if (!tile) return
  const [height, block] = tile
  const hue = /water|ice/.test(block)
    ? 211
    : /leaves|grass|moss/.test(block)
      ? 114
      : /sand|birch/.test(block)
        ? 45
        : /lava|magma/.test(block)
          ? 11
          : /log|dirt|path|wood/.test(block)
            ? 28
            : 0
  return (
    'hsl(' +
    hue +
    ' ' +
    (hue ? 56 : 4) +
    '% ' +
    (/snow/.test(block) ? 93 : Math.max(28, Math.min(70, 46 + (height - 64) * 0.34))) +
    '%)'
  )
}
type MapResult = {
  surface?: Record<number, Terrain>
  region: string
  regions: string[]
  total: number
  tiles: [number, number, number][]
}
type Call = <T>(action: string, args?: Args) => Promise<T>
type Profile = { name: string; world: string; mode: string; difficulty: string; players: string }

export function Profiles({ base, storageKey }: { base: string; storageKey: string }) {
  const [profiles, save] = usePreference<Profile[]>('world-profiles-' + storageKey, [])
  return (
    <section className="panel game-pro">
      <h3>World profiles</h3>
      <p>
        Save a preset in this browser. Review the change in Settings. Switching a guided Java world requires a
        verified checkpoint.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const p = Object.fromEntries(new FormData(e.currentTarget)) as Profile
          save([...profiles.filter((i) => i.name !== p.name), p])
          e.currentTarget.reset()
        }}
      >
        <div className="gm-fields">
          <label>
            Profile name
            <input name="name" required maxLength={50} placeholder="Survival weekends" />
          </label>
          <label>
            World folder
            <input name="world" required pattern="[a-zA-Z0-9][a-zA-Z0-9_\\-]{0,47}" placeholder="world" />
          </label>
          <label>
            Game mode
            <select name="mode">
              {modes.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label>
            Difficulty
            <select name="difficulty" defaultValue="Normal">
              {difficulties.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label>
            Player limit
            <input name="players" type="number" min={1} max={1000} defaultValue={20} required />
          </label>
          <button>Save profile</button>
        </div>
      </form>
      {profiles.map(({ name, ...p }) => (
        <div className="gp-line" key={name}>
          <span>
            {name} · {p.world} · {p.mode} · {p.difficulty} · {p.players} slots
          </span>
          <a className="action-link" href={base + '/settings?' + new URLSearchParams(p)}>
            Review switch
          </a>
          <button onClick={() => save(profiles.filter((i) => i.name !== name))}>Forget</button>
        </div>
      ))}
    </section>
  )
}

function WorldMap({ call }: { call: Call }) {
  const [world, set] = useState('world')
  const [data, show] = useState<MapResult>()
  const [error, warn] = useState('')
  const [busy, work] = useState(false)
  const [slot, pick] = useState(0)
  async function load(region?: string) {
    warn('')
    work(true)
    try {
      const map = await call<MapResult>('map', { world, region })
      show(map)
      pick(map.tiles[0]?.[0] ?? 0)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  const coords = data?.region.split('.') || []
  const x = Number(coords[1]) * 512 + (slot % 32) * 16
  const z = Number(coords[2]) * 512 + Math.floor(slot / 32) * 16
  const tiles = new MapIndex(data?.tiles.map((t) => [t[0], t] as const))
  const current = tiles.get(slot)
  return (
    <section className="panel game-pro">
      <h3>
        <Map />
        World map
      </h3>
      <p>
        Overworld chunks in the selected Java region. Color shows the highest non-air block at each chunk
        center. Purple marks saved chunks without a terrain sample. North is up.
      </p>
      <form
        className="gp-line"
        onSubmit={(e) => {
          e.preventDefault()
          void load()
        }}
      >
        <input
          aria-label="World folder"
          required
          value={world}
          onChange={(e) => {
            set(e.target.value)
            show(undefined)
          }}
        />
        <button disabled={busy}>{busy ? 'Reading…' : 'Load map'}</button>
      </form>
      {error && <div className="error">{error}</div>}
      {data && (
        <>
          <label>
            Region · {data.tiles.length} / 1,024 chunks
            <select value={data.region} disabled={busy} onChange={(e) => void load(e.target.value)}>
              {data.regions.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          {data.total > data.regions.length && (
            <small>Showing the {data.regions.length} regions closest to spawn coordinates 0, 0.</small>
          )}
          <div className="gp-map">
            {Array.from({ length: 1024 }, (_, i) => (
              <button
                key={i}
                aria-label={'Chunk ' + i}
                tabIndex={i === slot ? 0 : -1}
                aria-pressed={i === slot}
                data-used={tiles.has(i)}
                style={i === slot ? undefined : { backgroundColor: color(data.surface?.[i]) }}
                onClick={() => pick(i)}
                onKeyDown={(e) => {
                  const delta: Record<string, number> = {
                    ArrowDown: 32,
                    ArrowUp: -32,
                    ArrowRight: 1,
                    ArrowLeft: -1,
                  }
                  if (delta[e.key]) {
                    e.preventDefault()
                    const next = Math.max(0, Math.min(i + delta[e.key], 1023))
                    pick(next)
                    ;(e.currentTarget.parentElement?.children[next] as HTMLElement)?.focus()
                  }
                }}
              />
            ))}
          </div>
          <strong>
            X {x} to {x + 15} · Z {z} to {z + 15}
            {data.surface?.[slot] && ' · ' + data.surface[slot][1] + ' at Y ' + data.surface[slot][0]}
          </strong>
          <small>
            {current
              ? 'Saved ' + formatDate(current[1]) + ' · ' + current[2] * 4 + ' KiB allocated'
              : 'No saved chunk'}
          </small>
        </>
      )}
    </section>
  )
}
const MapIndex = globalThis.Map

function Mods({ call }: { call: Call }) {
  const [data, show] = useState<ModData>()
  const [client, set] = useState<Set<string>>()
  const [selected, select] = useState<string[]>([])
  const [error, warn] = useState('')
  const [message, report] = useState('')
  const [busy, work] = useState(false)
  const [loader, change] = useState('')
  const [version, type] = useState('')
  const runtime = loaderOf(data?.env || {})
  async function run(fn: () => Promise<void>) {
    work(true)
    warn('')
    report('')
    try {
      await fn()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  async function download() {
    if (!data) return
    const files = (await call<{ files: ManifestEntry[] }>('downloads', { hashes: selected })).files
    const out = manifest(data, files, selected)
    if (!out.files.length) throw Error('No approved client downloads matched these checksums.')
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' }))
    link.download = 'client-mods.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    report(
      'Exported ' +
        out.files.length +
        ' of ' +
        selected.length +
        ' selected files. Review any missing dependencies before playing.',
    )
  }
  return (
    <section className="panel game-pro">
      <h3>
        <PackageOpen />
        Client compatibility
      </h3>
      <p>Inspect server JAR metadata and SHA-512 hashes. Client files are compared in this browser.</p>
      <button
        disabled={busy}
        onClick={() =>
          void run(async () => {
            show(await call<ModData>('mods'))
            select([])
          })
        }
      >
        {busy ? 'Working…' : 'Inspect server mods'}
      </button>
      {error && <div className="error">{error}</div>}
      {message && <div className="notice">{message}</div>}
      {data && (
        <>
          <strong>
            {runtime.type} {runtime.version} · Minecraft {runtime.minecraft} · {data.mods.length} mods
          </strong>
          <div className="gm-fields">
            <label>
              Client loader
              <input placeholder="Fabric" value={loader} onChange={(e) => change(e.target.value)} />
            </label>
            <label>
              Loader version
              <input placeholder="0.16.0" value={version} onChange={(e) => type(e.target.value)} />
            </label>
          </div>
          {loader && (
            <small>
              {loader.toUpperCase() === runtime.type.toUpperCase() ? 'Loader matches' : 'Check loader type'} ·{' '}
              {!runtime.version || !version
                ? 'Version unknown'
                : runtime.version === version
                  ? 'Version matches'
                  : 'Version differs'}
            </small>
          )}
          <label>
            Compare client JARs
            <input
              type="file"
              accept=".jar"
              multiple
              disabled={busy}
              onChange={(e) => {
                const files = Array.from(e.target.files || [])
                void run(async () => {
                  set(undefined)
                  set(await hashClient(files))
                })
              }}
            />
          </label>
          {client && (
            <p>
              {data.mods.filter((m) => client.has(m.sha512)).length} exact server matches ·{' '}
              {[...client].filter((h) => !data.mods.some((m) => m.sha512 === h)).length} client-only or
              changed
            </p>
          )}
          <div className="gp-track">
            {data.mods.map((m) => {
              const notes = issues(m, data.mods, client)
              return (
                <div key={m.name}>
                  <label className="check">
                    <input
                      type="checkbox"
                      disabled={m.serverOnly || !m.id || busy}
                      checked={selected.includes(m.sha512)}
                      onChange={(e) =>
                        select(
                          e.target.checked ? [...selected, m.sha512] : selected.filter((h) => h !== m.sha512),
                        )
                      }
                    />
                    {m.name}
                  </label>
                  <small>
                    {m.loader} {m.version}
                    {m.serverOnly ? ' · Excluded from export' : ''}
                  </small>
                  {m.dependencies.length > 0 && (
                    <small>Requires {m.dependencies.map((d) => d.id + ' ' + d.range).join(', ')}</small>
                  )}
                  {notes.map((n, i) => (
                    <small key={i} className="gp-warning">
                      {n}
                    </small>
                  ))}
                </div>
              )
            })}
          </div>
          <p>
            Select client mods only. Export sends the selected hashes to Modrinth and includes listed
            client-compatible files with matching checksums. No JARs or settings are uploaded.
          </p>
          <button
            disabled={busy || !selected.length || selected.length > 100}
            onClick={() => void run(download)}
          >
            Export client manifest · {selected.length} / 100
          </button>
        </>
      )}
    </section>
  )
}
export function GameAnalysis({ call }: { call: Call }) {
  return (
    <div className="gm-overview">
      <WorldMap call={call} />
      <Mods call={call} />
    </div>
  )
}
