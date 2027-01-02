import { useEffect, useState } from 'react'
import {
  BookOpen,
  Cable,
  ExternalLink,
  Globe,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import type { Call } from './Resources'
import { ResourcePage, ResourceParent } from './ResourcePage'
import { Loading } from './ui'
import './sites.css'

type Route = { label: string; target: string; user: string }
type Target = { id: string; name: string; port: number; internal: number }
type Status = {
  available: true
  address: string
  interface: string
  state: 'active' | 'disabled' | 'waiting' | 'error'
  active: string[]
  expires?: number
  message: string
  enabled: boolean
  port: number
  dns: boolean
  dnsPort: number
  revision: string
  networkRevision: string
  targets: Target[]
  routes: Route[]
}
type Response = Status | { available: false; message: string }
type DraftRoute = Route & { auth: boolean; password: string }
type Draft = { port: string; dns: boolean; dnsPort: string; routes: DraftRoute[] }

function blank(): DraftRoute {
  return { label: '', target: '', user: '', auth: true, password: '' }
}

function form(status: Status): Draft {
  return {
    port: String(status.port),
    dns: status.dns,
    dnsPort: String(status.dnsPort),
    routes: status.routes.length
      ? status.routes.map((r) => ({ ...r, auth: !!r.user, password: '' }))
      : [blank()],
  }
}

function label(target: Target) {
  return target.name + ' · ' + target.port + ' → ' + target.internal + '/tcp'
}

export function Sites({ call }: { call: Call }) {
  const [status, setStatus] = useState<Response>()
  const [draft, setDraft] = useState<Draft>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dirty, setDirty] = useState(false)

  function load(result: Response) {
    setStatus(result)
    setDraft(result.available ? form(result) : undefined)
    setDirty(false)
  }

  useEffect(() => {
    let visible = true
    call<Response>('sites.status', {})
      .then((s) => {
        if (!visible) return
        load(s)
        const q = new URLSearchParams(location.hash.split('?')[1]),
          label = q.get('route'),
          stack = q.get('stack')
        if (s.available && label && stack) {
          const matches = s.targets.filter(
            (t) =>
              String(t.port) === q.get('port') &&
              String(t.internal) === q.get('internal') &&
              (t.name.startsWith(stack + '-') || t.name.startsWith(stack + '_')),
          )
          if (matches.length !== 1 || s.routes.length >= 8) {
            setError('Check that the new service is running and a route slot is available.')
            return
          }
          const draft = form(s)
          draft.routes = [
            ...draft.routes.filter((r) => r.target),
            { ...blank(), label, target: matches[0].id },
          ]
          setDraft(draft)
          setDirty(true)
        }
      })
      .catch((e) => {
        if (visible) setError(e instanceof Error ? e.message : 'Could not load the app proxy.')
      })
    return () => {
      visible = false
    }
  }, [call])

  async function send(args?: Record<string, unknown>) {
    setPending(true)
    setError('')
    setNotice('')
    try {
      const result = await call<Response>(args ? 'sites.save' : 'sites.status', args || {})
      load(result)
      if (args && result.available)
        setNotice(
          result.enabled
            ? 'App routes saved.'
            : result.routes.length
              ? 'App proxy disabled. The saved routes are kept.'
              : 'App routes removed.',
        )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update the app proxy.')
    } finally {
      setPending(false)
    }
  }

  function update(partial: Partial<Draft>) {
    if (!draft) return
    setDraft({ ...draft, ...partial })
    setNotice('')
    setError('')
    setDirty(true)
  }

  function edit(index: number, changes: Partial<DraftRoute>) {
    update({ routes: draft!.routes.map((r, i) => (i === index ? { ...r, ...changes } : r)) })
  }

  const state = status?.available ? status.state : undefined

  return (
    <ResourceParent.Provider value="Network access">
      <ResourcePage
        title="App proxy"
        onClose={() => {
          location.hash = '#/settings/network-access'
        }}
        subtitle="Share local web apps over HTTPS on your trusted network."
        icon={
          <span className="app-icon">
            <Globe />
          </span>
        }
        status={
          state && (
            <span
              className={
                'pill ' +
                (state === 'active' ? 'good' : state === 'error' ? 'bad' : state === 'waiting' ? 'warn' : '')
              }
            >
              {state[0].toUpperCase() + state.slice(1)}
            </span>
          )
        }
        actions={
          <>
            <a className="action-link" href="#/docs/sites">
              <BookOpen /> Setup guide
            </a>
            <button disabled={pending || dirty || (!status && !error)} onClick={() => send()}>
              <RefreshCw className={pending ? 'spin' : ''} /> Refresh
            </button>
          </>
        }
      >
        <div className="sites">
          {!status && !error && <Loading />}
          {status?.available && status.expires && (
            <p className={status.expires * 1000 - Date.now() < 45 * 86400000 ? 'notice' : 'muted'}>
              Earliest certificate expiry · {new Date(status.expires * 1000).toLocaleDateString()}.{' '}
              {status.expires * 1000 - Date.now() < 45 * 86400000
                ? 'Renewal due soon. Check the trusted CA and active routes.'
                : 'Route certificates renew automatically.'}
            </p>
          )}
          {status?.message && (
            <p role="status" className={state === 'error' ? 'error' : 'notice'}>
              {status.message}
            </p>
          )}
          {notice && (
            <p role="status" className="notice">
              {notice}
            </p>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {status && !status.available && (
            <div>
              <a className="action-link" href="#/settings/network-access">
                <Cable /> Set up network access
              </a>
            </div>
          )}
          {status?.available && draft && (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                if (pending) return
                send({
                  revision: status.revision,
                  networkRevision: status.networkRevision,
                  enabled: draft.routes.length > 0,
                  port: Number(draft.port),
                  dns: draft.dns,
                  dnsPort: draft.dns ? Number(draft.dnsPort) : status.dnsPort,
                  routes: draft.routes.map(({ label, target, user, password, auth }) => ({
                    label,
                    target,
                    user: auth ? user : '',
                    password: auth ? password : '',
                  })),
                })
              }}
            >
              <section className="panel">
                <div className="panel-head">
                  <h2>
                    <Cable /> Trusted network
                  </h2>
                  {status.enabled && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => send({ revision: status.revision, enabled: false })}
                    >
                      <Power /> Disable proxy
                    </button>
                  )}
                </div>
                <div className="pad sites-network">
                  <div className="sites-destination">
                    <strong>
                      {status.address
                        ? status.interface + ' · ' + status.address
                        : 'Waiting for network access'}
                    </strong>
                    <a href="#/settings/network-access">Network access and certificate</a>
                  </div>
                  <label>
                    HTTPS port
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={draft.port}
                      required
                      disabled={pending}
                      onChange={(e) => update({ port: e.target.value })}
                    />
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.dns}
                      disabled={pending}
                      onChange={(e) => update({ dns: e.target.checked })}
                    />{' '}
                    Serve local DNS
                  </label>
                  {draft.dns && (
                    <label>
                      DNS port · UDP + TCP
                      <input
                        type="number"
                        min={1024}
                        max={65535}
                        value={draft.dnsPort}
                        required
                        disabled={pending}
                        onChange={(e) => update({ dnsPort: e.target.value })}
                      />
                    </label>
                  )}
                </div>
                <p className="sites-hint muted">
                  {draft.dns ? (
                    <>
                      Forward only your app names to{' '}
                      <code>
                        {status.address || 'host'}:{draft.dnsPort}
                      </code>{' '}
                      from your local DNS resolver. Other domains will not resolve through this listener.
                    </>
                  ) : (
                    <>
                      Add an A record or hosts entry for each name pointing to{' '}
                      <code>{status.address || 'the trusted address'}</code>.
                    </>
                  )}{' '}
                  Trust the home certificate authority on each device.
                </p>
              </section>
              <section className="panel">
                <div className="panel-head">
                  <h2>
                    <Globe /> App routes
                  </h2>
                  <button
                    type="button"
                    disabled={pending || draft.routes.length >= 8}
                    onClick={() => update({ routes: [...draft.routes, blank()] })}
                  >
                    <Plus /> Add route
                  </button>
                </div>
                <p className="sites-hint muted">
                  Choose a published HTTP port. The proxy protects its own URL only. Keep the original port on
                  127.0.0.1 to prevent direct LAN access.
                </p>
                {!status.targets.length && (
                  <p className="sites-hint muted">
                    No eligible ports. Start a local container with a published TCP port above 1023.
                  </p>
                )}
                {draft.routes.map((route, i) => {
                  const name = route.label.includes('.') ? route.label : route.label + '.home.arpa'
                  const endpoint = name + ':' + draft.port
                  const exists = status.targets.some((t) => t.id === route.target)
                  const saved = status.routes.find((r) => r.label === route.label)
                  const active =
                    status.active.includes(name) &&
                    saved?.target === route.target &&
                    String(status.port) === draft.port
                  const canKeep = !!route.user && saved?.user === route.user
                  return (
                    <div key={i} className="sites-route pad">
                      <div className="sites-row">
                        <label>
                          App name or domain
                          <span className="sites-name">
                            <input
                              required
                              pattern="[a-z0-9.\-]+"
                              title="Use a short name or a full domain you control"
                              maxLength={63}
                              disabled={pending}
                              value={route.label}
                              placeholder="photos"
                              onChange={(e) => edit(i, { label: e.target.value.toLowerCase() })}
                            />
                            {!route.label.includes('.') && <span>.home.arpa</span>}
                          </span>
                        </label>
                        <label>
                          HTTP target
                          <select
                            disabled={pending}
                            value={exists ? route.target : ''}
                            required
                            onChange={(e) => edit(i, { target: e.target.value })}
                          >
                            <option disabled value="">
                              {route.target
                                ? 'Target unavailable · choose again'
                                : 'Choose container and port'}
                            </option>
                            {status.targets.map((t) => (
                              <option key={t.id} value={t.id}>
                                {label(t)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={'Remove route ' + (i + 1)}
                          disabled={pending}
                          onClick={() => update({ routes: draft.routes.filter((_, index) => index !== i) })}
                        >
                          <Trash2 />
                        </button>
                      </div>
                      <div className="sites-auth">
                        <label className="check">
                          <input
                            disabled={pending}
                            type="checkbox"
                            checked={route.auth}
                            onChange={(e) => edit(i, { auth: e.target.checked, password: '' })}
                          />{' '}
                          Require proxy login
                        </label>
                        {active ? (
                          <a href={'https://' + endpoint + '/'} target="_blank" rel="noopener noreferrer">
                            {endpoint}
                            <ExternalLink />
                          </a>
                        ) : (
                          route.label && <code className="muted">{endpoint}</code>
                        )}
                      </div>
                      {route.auth ? (
                        <div className="sites-login">
                          <label>
                            Username
                            <input
                              autoComplete="off"
                              disabled={pending}
                              required
                              maxLength={48}
                              pattern="[A-Za-z0-9_.\-]+"
                              placeholder="viewer"
                              value={route.user}
                              onChange={(e) => edit(i, { user: e.target.value })}
                            />
                          </label>
                          <label>
                            Password
                            <input
                              autoComplete="new-password"
                              type="password"
                              disabled={pending}
                              required={!canKeep}
                              minLength={12}
                              maxLength={128}
                              placeholder={
                                canKeep ? 'Leave blank to keep saved password' : 'At least 12 characters'
                              }
                              value={route.password}
                              onChange={(e) => edit(i, { password: e.target.value })}
                            />
                          </label>
                        </div>
                      ) : (
                        <small>
                          Anyone on the trusted subnet can reach this app. Its own login still applies.
                        </small>
                      )}
                    </div>
                  )
                })}
                {!draft.routes.length && (
                  <p className="sites-hint muted">Save to remove every route and stop the app proxy.</p>
                )}
                <div className="sites-actions pad">
                  {dirty && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => {
                        load(status)
                        setError('')
                      }}
                    >
                      Discard changes
                    </button>
                  )}
                  <button
                    className="primary"
                    type="submit"
                    disabled={
                      pending ||
                      (draft.routes.length
                        ? !status.address || !status.targets.length
                        : !status.routes.length)
                    }
                  >
                    <ShieldCheck />{' '}
                    {!draft.routes.length
                      ? 'Remove all routes'
                      : status.enabled
                        ? 'Save routes'
                        : 'Enable app proxy'}
                  </button>
                </div>
              </section>
            </form>
          )}
        </div>
      </ResourcePage>
    </ResourceParent.Provider>
  )
}
