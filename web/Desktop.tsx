import { lazy, Suspense, useEffect, useState } from 'react'
import { ArrowUpRight, Box, ChevronDown, ChevronUp, Folder, Pencil, TerminalSquare, X } from 'lucide-react'
import type { Call } from './Resources'
import { Tail } from './WorkspaceTools'
import { Favorite, usePreference } from './ListViews'
import type { Container, Snapshot } from './model'
import { StoreIcon } from './QuickAppsIcon'
import { launcherLinks, matchApp, webAddress } from './desktop'
import { resourceHash } from './resourceRoutes'
import { tr } from './locale'
import './desktop.css'
const Terminal = lazy(() => import('./Terminal'))
type Options = { note?: string; folder?: string; url?: string; icon?: string }
type Access = { scope: string; data: Snapshot }
const detail = (c: Container) => resourceHash({ op: 'detail', container: c })!
const imageValid = (value: string) =>
  /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value) && value.length < 90000
export const stableKey = (c: Container) =>
  'identity:' + JSON.stringify([c.stack || '', c.service || '', c.name])
export const pinned = (ids: string[], c: Container) => ids.includes(stableKey(c)) || ids.includes(c.id)
export const togglePin = (ids: string[], c: Container) =>
  pinned(ids, c) ? ids.filter((i) => i !== c.id && i !== stableKey(c)) : [...ids, stableKey(c)]
const iconKey = (scope: string, id: string) => scope + ':launch:' + id
function Logo({ c, src }: { c: Container; src?: string }) {
  return src && imageValid(src) ? (
    <span className="app-icon">
      <img src={src} alt="" />
    </span>
  ) : (
    <StoreIcon image={c.image} name={matchApp(c.image)?.name || ''} />
  )
}
export function ContainerIcon({ scope, c }: { scope: string; c: Container }) {
  const saved = read(scope, c)
  return <Logo c={c} src={saved.icon} />
}
export function read(scope: string, c: Container): Options {
  try {
    return (
      JSON.parse(
        localStorage.getItem('zentauri:ui:' + iconKey(scope, stableKey(c))) ||
          localStorage.getItem('zentauri:ui:' + iconKey(scope, c.id)) ||
          '{}',
      ) || {}
    )
  } catch {
    return {}
  }
}
export function Launcher({ scope, data, local }: { local: boolean } & Access) {
  const [query, search] = useState(''),
    [only, filter] = useState(false),
    [active, edit] = useState(''),
    [draft, set] = useState<Options>({}),
    [error, say] = useState('')
  const [stars, pin] = usePreference<string[]>(scope + ':favorites', [])
  useEffect(() => {
    let changed = false
    const next = stars.map((id) => {
      const c = data.containers.find((row) => row.id === id)
      if (!c) return id
      changed = true
      return stableKey(c)
    })
    if (changed) pin(Array.from(new Set(next)))
    try {
      for (const c of data.containers) {
        const legacy = localStorage.getItem('zentauri:ui:' + iconKey(scope, c.id)),
          key = 'zentauri:ui:' + iconKey(scope, stableKey(c))
        if (legacy && !localStorage.getItem(key)) localStorage.setItem(key, legacy)
      }
    } catch {}
  }, [scope, data.containers])
  const rows = data.containers
    .map((c) => ({ c, settings: read(scope, c) }))
    .filter(
      ({ c, settings }) =>
        (!only || pinned(stars, c)) &&
        [c.name, c.image, c.stack, settings.folder].some((v) =>
          v?.toLowerCase().includes(query.toLowerCase().trim()),
        ),
    )
  const folders = [...new Set(rows.map((r) => r.settings.folder || ''))].sort((a, b) => a.localeCompare(b))
  function save() {
    if (draft.url && !webAddress(draft.url)) {
      say('Use HTTP or HTTPS without credentials, query or fragment.')
      return
    }
    try {
      localStorage.setItem(
        'zentauri:ui:' + iconKey(scope, stableKey(data.containers.find((c) => c.id === active)!)),
        JSON.stringify({ ...draft, folder: draft.folder?.trim() }),
      )
      edit('')
    } catch {
      say('Browser storage is full. Try a smaller icon.')
    }
  }
  return (
    <div className="col launch">
      <div className="row tools">
        <input
          type="search"
          aria-label="Search apps"
          placeholder="Search apps and folders..."
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        <button aria-pressed={only} onClick={() => filter(!only)}>
          Favorites
        </button>
      </div>
      {!rows.length && <p className="muted">No matching containers.</p>}
      {folders.map((folder) => (
        <section className="col" key={folder}>
          <h2>
            <Folder />
            {folder || tr('Unsorted')}
          </h2>
          <div className="launch-grid">
            {rows
              .filter((r) => (r.settings.folder || '') === folder)
              .sort(
                (a, b) =>
                  Number(pinned(stars, b.c)) - Number(pinned(stars, a.c)) || a.c.name.localeCompare(b.c.name),
              )
              .map(({ c, settings }) => {
                const favorite = pinned(stars, c),
                  links = settings.url
                    ? [webAddress(settings.url)].filter(Boolean)
                    : launcherLinks(c, location.hostname, local)
                return (
                  <article className="panel pad col" key={c.id}>
                    <div className="launch-head">
                      <Logo c={c} src={active === c.id ? draft.icon : settings.icon} />
                      <a href={detail(c)}>{c.name}</a>
                      <Favorite label={c.name} active={favorite} click={() => pin(togglePin(stars, c))} />
                      <button
                        className="icon-btn ghost"
                        aria-label={tr('Customize') + ' ' + c.name}
                        onClick={() => {
                          edit(active === c.id ? '' : c.id)
                          set(settings)
                          say('')
                        }}
                      >
                        <Pencil />
                      </button>
                    </div>
                    {active === c.id ? (
                      <form
                        className="col"
                        onSubmit={(e) => {
                          e.preventDefault()
                          save()
                        }}
                      >
                        <label>
                          Folder
                          <input
                            maxLength={50}
                            list="launch-folders"
                            value={draft.folder || ''}
                            onChange={(e) => set({ ...draft, folder: e.target.value })}
                          />
                        </label>
                        <label>
                          Web address
                          <input
                            type="url"
                            maxLength={500}
                            placeholder={links[0] || 'https://'}
                            value={draft.url || ''}
                            onChange={(e) => set({ ...draft, url: e.target.value })}
                          />
                        </label>
                        <label>
                          Notes
                          <textarea
                            rows={3}
                            maxLength={1500}
                            value={draft.note || ''}
                            onChange={(e) => set({ ...draft, note: e.target.value })}
                            placeholder="Local notes only. Avoid credentials."
                          />
                        </label>
                        <label>
                          Custom icon
                          <input
                            type="file"
                            accept="image/png,image/webp,image/jpeg"
                            onChange={(e) => {
                              const file = e.target.files?.[0]
                              if (!file) return
                              if (!/^image\/(?:png|webp|jpeg)$/.test(file.type) || file.size > 65536) {
                                say('Use a PNG, JPEG or WebP up to 64 KiB.')
                                return
                              }
                              const input = e.target,
                                reader = new FileReader()
                              reader.onload = () => {
                                if (input.isConnected && input.files?.[0] === file) {
                                  set((prev) => ({ ...prev, icon: String(reader.result) }))
                                  say('')
                                }
                              }
                              reader.readAsDataURL(file)
                            }}
                          />
                        </label>
                        <small>Saved in this browser. Leave the address blank for automatic links.</small>
                        {error && <div role="alert">{tr(error)}</div>}
                        <div className="row tools">
                          <button
                            type="button"
                            onClick={() => {
                              set({})
                              say('')
                            }}
                          >
                            Reset
                          </button>
                          <button type="button" onClick={() => edit('')}>
                            Cancel
                          </button>
                          <button className="primary">Save</button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <small>
                          {c.image} · {c.state}
                        </small>
                        {links.length ? (
                          links.map((url) => (
                            <a
                              href={url}
                              key={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="launch-url"
                            >
                              <ArrowUpRight />
                              {url}
                            </a>
                          ))
                        ) : (
                          <a href={detail(c)}>View container</a>
                        )}
                        {settings.note && <p className="muted note">{settings.note}</p>}
                      </>
                    )}
                  </article>
                )
              })}
          </div>
        </section>
      ))}
      <datalist id="launch-folders">
        {folders.filter(Boolean).map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
    </div>
  )
}
const viewed = (hash: string) => hash.match(/^#\/containers\/view\/([^/?]+)/)?.[1]
export function ContainerTabs({ scope, data, hash }: Access & { hash: string }) {
  const [ids, set] = usePreference<string[]>(scope + ':opened', [])
  const current = viewed(hash),
    items = data.containers
  const valid = ids.filter((id) => items.some((c) => c.id === id))
  useEffect(() => {
    if (current && items.some((c) => c.id === current) && !valid.includes(current))
      set([...valid.slice(-11), current])
  }, [current, items])
  useEffect(() => {
    document
      .querySelector('.open-tabs [aria-current=page]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current, ids])
  if (!valid.length) return null
  return (
    <nav className="open-tabs" aria-label="Open containers">
      {valid.map((id, index) => {
        const c = items.find((c) => c.id === id)!
        return (
          <div key={id}>
            <a href={detail(c)} aria-current={current === id ? 'page' : undefined}>
              <Box />
              {c.name}
            </a>
            <button
              className="icon-btn ghost"
              aria-label={tr('Close') + ' ' + c.name}
              onClick={() => {
                const next = valid.filter((x) => x !== id)
                set(next)
                if (current === id)
                  location.hash = next.length
                    ? '#/containers/view/' + next[Math.min(index, next.length - 1)]
                    : '#/containers'
              }}
            >
              <X />
            </button>
          </div>
        )
      })}
    </nav>
  )
}

export function TerminalDock({
  logs,
  call,
  data,
  context,
  minimize,
  close,
  hidden,
}: {
  data: Snapshot
  context: string
  logs: boolean
  call: Call
  minimize: () => void
  close: () => void
  hidden: boolean
}) {
  const options = data.containers.filter((c) => logs || (c.state === 'running' && !c.protected))
  const [id, pick] = useState(() => options.find((c) => c.id === viewed(location.hash))?.id || '')
  const c = options.find((c) => c.id === id)
  return (
    <section
      className={'terminal-dock' + (hidden ? ' minimized' : '')}
      aria-label={logs ? 'Docked logs' : 'Docked terminal'}
    >
      <div className="dock-bar">
        <TerminalSquare />
        <select
          aria-label={logs ? 'Log container' : 'Terminal container'}
          value={c?.id || ''}
          onChange={(e) => pick(e.target.value)}
        >
          <option value="">Select a container</option>
          {options.map((o) => (
            <option value={o.id} key={o.id}>
              {o.name}
            </option>
          ))}
        </select>
        <button
          className="icon-btn ghost"
          onClick={minimize}
          aria-label={tr(
            logs
              ? hidden
                ? 'Expand logs'
                : 'Minimize logs'
              : hidden
                ? 'Expand terminal'
                : 'Minimize terminal',
          )}
        >
          {hidden ? <ChevronUp /> : <ChevronDown />}
        </button>
        <button
          className="icon-btn ghost"
          onClick={close}
          aria-label={logs ? 'Close logs' : 'Close terminal'}
        >
          <X />
        </button>
      </div>
      <div className="dock-body" hidden={hidden}>
        {c ? (
          <Suspense>
            {logs ? <Tail key={c.id} c={c} call={call} /> : <Terminal enabled c={c} context={context} />}
          </Suspense>
        ) : (
          <p className="muted">
            {logs
              ? tr('Choose a container to view logs.')
              : tr('Choose a running container to start a console.')}
          </p>
        )}
      </div>
    </section>
  )
}
