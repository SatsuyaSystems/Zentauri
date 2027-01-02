import { useEffect, useState } from 'react'
import { ArrowUpRight, Activity, Share2, LayoutGrid } from 'lucide-react'
import { api, type Snapshot } from './model'
import { webAddress } from './desktop'
import './home.css'

type View = { title: string; kind: string; tiles: { label: string; state: string; url?: string }[] }
type Tile = { id: string; label: string; url: string }
type Share = { id: string; title: string; until: number; kind: string; tiles: Tile[] }
type Settings = { links: Share[]; token: string; pushReady: boolean }
export function PublicPortal() {
  const [view, set] = useState<View>(),
    [issue, say] = useState(''),
    [updated, at] = useState<Date>(),
    [entry] = useState(() => location.hash.split('/'))
  useEffect(() => {
    document.title = 'Zentauri'
    if (entry[1] === 'portal' && entry.length > 2)
      history.replaceState(null, '', location.pathname + '#/portal')
    let active = true
    let generation = 0
    const load = async () => {
      const current = ++generation
      if (document.hidden) return
      try {
        const response = await fetch('/api/portal', {
          method: 'POST',
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          headers: { 'Content-Type': 'application/json', 'X-Zentauri': '1' },
          body: JSON.stringify(
            entry[1] === 'status' ? { method: 'status' } : { method: 'view', token: entry[2] || '' },
          ),
        })
        if (!response.ok) throw Error()
        const json: View = await response.json()
        if (active && current === generation) {
          set(json)
          say('')
          at(new Date())
          document.title = json.title + ' · Zentauri'
        }
      } catch {
        if (active && current === generation) {
          set(undefined)
          document.title = 'Zentauri'
          say('This page is unavailable or has expired. Reopen the original link to try again.')
        }
      }
    }
    const change = () => location.reload()
    const visible = () => {
      if (document.hidden) {
        generation++
        set(undefined)
        document.title = 'Zentauri'
      } else void load()
    }
    document.addEventListener('visibilitychange', visible)
    void load()
    const timer = setInterval(load, 30000)
    window.addEventListener('hashchange', change)
    return () => {
      active = false
      clearInterval(timer)
      window.removeEventListener('hashchange', change)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [])
  return (
    <main className="house guest">
      <div className="house-area">
        <div className="house-flags">
          <img src="/mark.svg" height="27" width="27" alt="" />
          Zentauri
        </div>
        {view ? (
          <>
            <header>
              <h1>{view.title}</h1>
            </header>
            <div className="house-flags muted">
              {view.kind === 'portal' ? <LayoutGrid /> : <Activity />}
              {view.kind === 'portal' ? 'Shared apps' : 'Service status'} · Updated{' '}
              {updated?.toLocaleTimeString()}
            </div>
            <section className="house-grid">
              {view.tiles.map((t, i) => {
                const href = webAddress(t.url || '')
                const content = (
                  <>
                    <strong>{t.label}</strong>
                    <small className="tile-health" data-state={t.state}>
                      {t.state}
                    </small>
                  </>
                )
                return href ? (
                  <a className="house-app" target="_blank" rel="noopener noreferrer" key={i} href={href}>
                    <span>Open</span>
                    <ArrowUpRight />
                    {content}
                  </a>
                ) : (
                  <article key={i} className="house-app">
                    {content}
                  </article>
                )
              })}
            </section>
            <p className="muted">Status reflects the last service check. Refreshes every 30 seconds.</p>
          </>
        ) : (
          <p role="status">{issue || 'Loading…'}</p>
        )}
      </div>
    </main>
  )
}

function Subscriptions({ ready }: { ready: boolean }) {
  const [issue, say] = useState(''),
    [busy, lock] = useState(false)
  const supported =
    window.isSecureContext &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  async function change(enable: boolean) {
    lock(true)
    try {
      if (enable && (await Notification.requestPermission()) !== 'granted')
        throw Error('Allow notifications in this browser first.')
      const registration = supported ? await navigator.serviceWorker.getRegistration() : undefined
      if (enable && !registration) throw Error('Open the installed controller over HTTPS and reload once.')
      const sub = await registration?.pushManager.getSubscription()
      if (!enable) {
        await api('portal', { method: 'unsubscribe' })
        await sub?.unsubscribe()
        say('Web Push disabled for your account.')
      } else if (registration) {
        const { public: key } = await api<{ public: string }>('portal', { method: 'pushKey' })
        const bytes = Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (v) =>
          v.charCodeAt(0),
        )
        const next =
          sub ||
          (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes }))
        await api('portal', { method: 'subscribe', endpoint: next.endpoint, public: key })
        say('Web Push enabled for this browser.')
      }
    } catch (e) {
      say((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <details className="portal-section">
      <summary>Web Push</summary>
      <div className="col">
        <p>
          Receive a generic alert when shared service availability changes, even with Home closed. Enabling
          this stores the encrypted browser endpoint and contacts your browser’s push service.
        </p>
        {!ready && <p>Configure ZENTAURI_PUSH_CONTACT and enable the installation vault first.</p>}
        <div className="house-flags">
          <button disabled={busy || !supported || !ready} onClick={() => change(true)}>
            Enable Web Push
          </button>
          <button disabled={busy} onClick={() => change(false)}>
            Disable on all devices
          </button>
        </div>
        {issue && <p role="status">{issue}</p>}
      </div>
    </details>
  )
}

export function PortalAdmin({ data, addresses }: { data: Snapshot; addresses: Map<string, string> }) {
  const [settings, set] = useState<Settings>(),
    [tiles, select] = useState<Tile[]>([]),
    [title, name] = useState(''),
    [hours, duration] = useState(168),
    [kind, pick] = useState('portal'),
    [publish, confirm] = useState(false),
    [link, show] = useState(''),
    [issue, say] = useState(''),
    [busy, lock] = useState(false),
    [remove, ask] = useState('')
  useEffect(() => {
    api<Settings>('portal', { method: 'list' })
      .then(set)
      .catch((e) => say(e.message))
  }, [])
  useEffect(() => {
    if (!link) return
    const hide = () => show('')
    const timer = setTimeout(hide, 120000)
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', hide)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', hide)
    }
  }, [link])
  async function update(id?: string) {
    lock(true)
    say('')
    show('')
    try {
      const result = await api<Settings>(
        'portal',
        id
          ? { method: 'revoke', id }
          : {
              method: 'share',
              tiles: tiles.map((t) => ({ ...t, url: kind === 'portal' ? t.url.trim() : '' })),
              title: title.trim(),
              hours,
              kind,
              publish,
            },
      )
      set({ ...result, token: '' })
      ask('')
      if (!id) {
        show(location.origin + (kind === 'public' ? '/#/status' : '/#/portal/' + result.token))
        select([])
        name('')
        confirm(false)
      }
    } catch (e) {
      say((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <section className="panel pad col portal-settings">
      <h2>
        <Share2 />
        Share Home
      </h2>
      <p className="muted">
        Anyone with a private link can see its selected services until it expires. Guests get no workspace
        account. Apps keep their own sign-in requirements.
      </p>
      <div className="house-grid">
        <label>
          Access
          <select
            value={kind}
            onChange={(e) => {
              pick(e.target.value)
              confirm(false)
            }}
          >
            <option value="portal">Private app portal</option>
            <option value="internal">Private status link</option>
            <option value="public">Public status page</option>
          </select>
        </label>
        <label>
          Page title
          <input
            value={title}
            onChange={(e) => name(e.target.value)}
            maxLength={70}
            placeholder="Family apps"
          />
        </label>
        <label>
          Expires in hours
          <input
            type="number"
            min={1}
            max={8760}
            value={hours}
            onChange={(e) => duration(Number(e.target.value))}
          />
        </label>
      </div>
      <label>
        Include service
        <select
          value=""
          onChange={(e) => {
            const id = e.target.value
            if (id) select([...tiles, { id, label: '', url: addresses.get(id) || '' }])
          }}
        >
          <option value="">Choose a container</option>
          {data.containers
            .filter((c) => !c.protected && !tiles.some((t) => t.id === c.id))
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </select>
      </label>
      {tiles.map((t) => (
        <div key={t.id} className="house-grid portal-tile">
          <label>
            {data.containers.find((c) => c.id === t.id)?.name || 'Missing service'}
            <input
              aria-label="Visible label"
              placeholder="Visible label"
              value={t.label}
              onChange={(e) =>
                select(tiles.map((item) => (item === t ? { ...t, label: e.target.value } : item)))
              }
            />
          </label>
          {kind === 'portal' && (
            <label>
              App address
              <input
                type="url"
                value={t.url}
                placeholder="https://music.example.test"
                onChange={(e) =>
                  select(tiles.map((item) => (item === t ? { ...t, url: e.target.value } : item)))
                }
              />
            </label>
          )}
          <button onClick={() => select(tiles.filter((item) => item !== t))}>Remove service</button>
        </div>
      ))}
      {kind === 'portal' && (
        <p className="muted">
          Use an address guests can reach. Avoid localhost and private credentials. Only the labels, addresses
          and service states above are shown.
        </p>
      )}
      {kind === 'public' && (
        <div className="house-flags">
          <label>
            <input type="checkbox" checked={publish} onChange={(e) => confirm(e.target.checked)} />
            Publish these labels and states to anyone who can reach this installation at /#/status.
          </label>
        </div>
      )}
      <div className="house-flags">
        <button
          className="primary"
          disabled={
            busy ||
            !title.trim() ||
            !tiles.length ||
            !Number.isInteger(hours) ||
            hours < 1 ||
            hours > 8760 ||
            (kind === 'public' && !publish) ||
            tiles.some((t) => !t.label.trim() || (kind === 'portal' && !webAddress(t.url)))
          }
          onClick={() => update()}
        >
          {kind === 'public' ? 'Publish status page' : 'Create private link'}
        </button>
      </div>
      {link && (
        <div className="col note">
          <label>
            Share link · copy within two minutes before switching tabs
            <input
              readOnly
              autoComplete="off"
              spellCheck={false}
              value={link}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <div className="house-flags">
            <button onClick={() => show('')}>Hide link</button>
            <button onClick={() => window.open(link, '_blank', 'noopener,noreferrer')}>
              Open in new tab
            </button>
          </div>
        </div>
      )}
      {issue && (
        <p className="error" role="alert">
          {issue}
        </p>
      )}
      {!!settings?.links.length && <h3>Active shares</h3>}
      {settings?.links.map((s) => (
        <div className="house-sort" key={s.id}>
          <div>
            <strong>
              {s.title} · {s.kind}
            </strong>
            <p className="muted">
              {s.tiles.map((t) => t.label).join(', ')} · Expires {new Date(s.until * 1000).toLocaleString()}
            </p>
          </div>
          <button disabled={busy} onClick={() => (remove === s.id ? update(s.id) : ask(s.id))}>
            {remove === s.id ? 'Confirm revocation' : 'Revoke'}
          </button>
        </div>
      ))}
      {settings && <Subscriptions ready={settings.pushReady} />}
    </section>
  )
}
