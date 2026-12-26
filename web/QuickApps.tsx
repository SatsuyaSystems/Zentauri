import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Layers,
  LoaderCircle,
  LockKeyhole,
  SlidersHorizontal,
  SquareCode,
} from 'lucide-react'
import { siMariadb, siOllama, siUptimekuma } from 'simple-icons'
import type { Session, Snapshot } from './model'
import type { Call } from './Resources'
import { resourceHash } from './resourceRoutes'
import { AppIcon, CopyText, SearchBox } from './ui'
import { ServiceHealth } from './StackReview'
import type { BuiltIn } from './stackCatalog'
import {
  appSlug,
  installApp,
  installBlock,
  installIssue,
  profiles,
  quickApps,
  quickDefaults,
  type Installed,
  type QuickSettings,
} from './quickInstall'
import './stack-pages.css'
import './quick-apps.css'

type Props = {
  call: Call
  data: Snapshot
  session: Session
  connected: boolean
  refresh: () => Promise<void>
}
const categories = ['All', ...new Set(quickApps.map((app) => app.category))]
const extraIcons: Record<string, [typeof siMariadb, string]> = {
  MariaDB: [siMariadb, '#6dc8dc'],
  Ollama: [siOllama, '#dfdce7'],
  'Uptime Kuma': [siUptimekuma, '#5cdbb4'],
}

function AppTitle({ app }: { app: BuiltIn }) {
  const logo = extraIcons[app.name]
  return (
    <div className="qa-title">
      {logo ? (
        <span className="app-icon">
          <svg viewBox="0 0 24 24" fill={logo[1]} aria-hidden="true">
            <path d={logo[0].path} />
          </svg>
        </span>
      ) : app.name === 'Valkey' ? (
        <span className="app-icon">
          <KeyRound />
        </span>
      ) : (
        <AppIcon image={app.image} />
      )}
      <div>
        <h3>{app.name}</h3>
        <code>{app.image}</code>
      </div>
    </div>
  )
}

function Password({ value }: { value: string }) {
  const [visible, show] = useState(false)
  const [copied, mark] = useState(false)
  const [error, warn] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      mark(true)
      warn('')
    } catch {
      warn('Clipboard unavailable. Reveal the password to copy it manually.')
    }
  }
  return (
    <div className="qa-password">
      <strong>Password</strong>
      <div>
        <code>{visible ? value : '••••••••••••'}</code>
        <button
          type="button"
          aria-label={visible ? 'Hide password' : 'Reveal password'}
          title={visible ? 'Hide password' : 'Reveal password'}
          onClick={() => show(!visible)}
        >
          {visible ? <EyeOff /> : <Eye />}
        </button>
        <button type="button" aria-label="Copy password" onClick={copy}>
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <small>
        Save this password before leaving. Administrators can retrieve it from the stack’s .env file.
      </small>
    </div>
  )
}

function Success({ installed, call, back }: { installed: Installed; call: Call; back: () => void }) {
  const { app, settings, password, volumes } = installed
  const profile = profiles[app.name]
  const address = '127.0.0.1:' + settings.port
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  return (
    <div className="qa-result">
      <button className="link" onClick={back}>
        <ArrowLeft />
        All apps
      </button>
      <section className="panel qa-summary">
        <h2 role="status">
          <CheckCircle2 />
          {app.name} installed
        </h2>
        <p>{profile.hint} Startup can take a moment.</p>
        <dl>
          <div>
            <dt>Stack</dt>
            <dd>{settings.name}</dd>
          </div>
          <div>
            <dt>Local address</dt>
            <dd>
              <code>{address}</code>
              <CopyText text={address} />
            </dd>
          </div>
          {profile.account && (
            <div>
              <dt>Username</dt>
              <dd>
                <code>{profile.account}</code>
                <CopyText text={profile.account} />
              </dd>
            </div>
          )}
          {volumes.map((name, i) => (
            <div key={name}>
              <dt>{i ? 'Config volume' : 'Data volume'}</dt>
              <dd>
                <code>{name}</code>
              </dd>
            </div>
          ))}
        </dl>
        {password && <Password value={password} />}
        <div className="qa-actions">
          <a className="action-link" href={resourceHash({ op: 'stack', name: settings.name })}>
            <Layers />
            Manage stack
          </a>
          {profile.web && local && (
            <a className="action-link" target="_blank" rel="noopener noreferrer" href={'http://' + address}>
              Open app
              <ArrowUpRight />
            </a>
          )}
        </div>
      </section>
      <div className="stack-page">
        <ServiceHealth name={settings.name} call={call} readOnly />
      </div>
    </div>
  )
}

function EditorLink() {
  return (
    <a className="action-link" href={resourceHash({ op: 'deploy.save' })}>
      <SquareCode />
      Stack editor
    </a>
  )
}

type Choice = { app: BuiltIn; settings: QuickSettings }
export default function QuickApps({ call, data, session, connected, refresh }: Props) {
  const [search, filter] = useState('')
  const [category, choose] = useState('All')
  const [custom, setCustom] = useState<Choice>()
  const [stage, setStage] = useState('')
  const [result, finish] = useState<Installed>()
  const [error, warn] = useState('')
  const [pending, setPending] = useState('')
  const working = useRef(false)
  const live = useRef(true)
  const latest = useRef({ call, data, connected, session, refresh })
  latest.current = { call, data, connected, session, refresh }
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const blocked = installBlock(session, connected, data)
  const busy = !!stage
  const visible = quickApps.filter(
    (app) =>
      (category === 'All' || app.category === category) &&
      [app.name, app.image, app.category, profiles[app.name].description]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  function reset(next?: Choice) {
    setCustom(next)
    finish(undefined)
    setPending('')
    warn('')
    window.scrollTo(0, 0)
  }
  async function install({ app, settings }: Choice) {
    if (working.current || blocked) return
    working.current = true
    // Both requests use the original host's call, even if this page closes
    // during preview. Only update the view that started the installation.
    const active = () => live.current && latest.current.call === call
    let saving = false
    setStage('Checking ' + app.name + '…')
    setPending('')
    warn('')
    window.scrollTo(0, 0)
    try {
      const installed = await installApp(call, app, settings, data, () => {
        if (!active()) return
        const now = latest.current
        const failure =
          installBlock(now.session, now.connected, now.data) || installIssue(app, settings, now.data)
        if (failure) throw Error(failure)
        saving = true
        setStage('Installing ' + app.name + '…')
      })
      if (!active()) return
      finish(installed)
      setCustom(undefined)
    } catch (e) {
      if (!active()) return
      warn(e instanceof Error ? e.message : 'Installation failed. Check Docker and try again.')
      if (saving) {
        try {
          const state = await call<{ pending: boolean }>('deploy.readiness', { name: settings.name })
          if (active() && state.pending) setPending(settings.name)
        } catch {
          /* Installation failed before saving a project. */
        }
      }
    } finally {
      if (saving && active()) await latest.current.refresh().catch(() => {})
      working.current = false
      if (active()) setStage('')
    }
  }
  function installButton(choice: Choice, issue: string) {
    return (
      <button
        type={custom ? 'submit' : 'button'}
        className="primary"
        aria-label={'Install ' + choice.app.name}
        disabled={busy || !!blocked || !!issue}
        onClick={custom ? undefined : () => install(choice)}
      >
        <Download />
        Install
      </button>
    )
  }
  const problem = custom ? installIssue(custom.app, custom.settings, data) : ''
  function field(key: keyof QuickSettings, label: string) {
    if (!custom) return null
    return (
      <label>
        {label}
        <input
          required
          type={key === 'name' ? 'text' : 'number'}
          value={custom.settings[key]}
          step={key === 'cpus' ? 0.01 : undefined}
          autoComplete="off"
          maxLength={key === 'name' ? 63 : undefined}
          onChange={(event) => {
            setCustom({ ...custom, settings: { ...custom.settings, [key]: event.target.value } })
            warn('')
          }}
        />
      </label>
    )
  }
  return (
    <div className="quick-apps">
      {busy ? (
        <section className="panel qa-progress" role="status">
          <LoaderCircle className="spin" />
          <div>
            <h2>{stage}</h2>
            <p>You can leave this page. Installation continues in the background.</p>
          </div>
        </section>
      ) : result ? (
        <Success installed={result} call={call} back={() => reset()} />
      ) : (
        <>
          {blocked && <div className="notice">{blocked}</div>}
          {error && (
            <div className="error" role="alert">
              {error}
              {pending && (
                <a className="action-link" href={resourceHash({ op: 'stack', name: pending })}>
                  Open the saved stack to retry
                  <ArrowUpRight />
                </a>
              )}
            </div>
          )}
          {custom ? (
            <>
              <button className="link" onClick={() => reset()}>
                <ArrowLeft />
                All apps
              </button>
              <form
                className="panel qa-custom"
                onSubmit={(event) => {
                  event.preventDefault()
                  if (!problem) void install(custom)
                }}
              >
                <AppTitle app={custom.app} />
                <div className="form-grid">
                  {field('name', 'Stack name')}
                  {field('port', 'Host port')}
                  {field('cpus', 'CPU limit (cores)')}
                  {field('memory', 'Memory limit (MiB)')}
                </div>
                <div className="qa-access">
                  <h3>
                    <LockKeyhole />
                    Local access
                  </h3>
                  <code>
                    127.0.0.1:{custom.settings.port} → {custom.app.target}/tcp
                  </code>
                  <p>
                    A new volume stores data at <code>{custom.app.path}</code>
                    {custom.app.name === 'Nginx' ? ' (read-only)' : ''}.
                    {custom.app.name === 'MongoDB' && ' A separate volume stores configuration.'}
                  </p>
                  {profiles[custom.app.name].account && (
                    <p>
                      Zentauri generates a password for <strong>{profiles[custom.app.name].account}</strong>{' '}
                      and saves it in the stack’s .env file.
                    </p>
                  )}
                  {custom.app.name === 'Uptime Kuma' && (
                    <p>Create your administrator account on first launch.</p>
                  )}
                </div>
                {problem && (
                  <div role="alert" className="error">
                    {problem}
                  </div>
                )}
                <div className="qa-actions">
                  <EditorLink />
                  {installButton(custom, problem)}
                </div>
              </form>
            </>
          ) : (
            <>
              <div className="qa-intro">
                <div>
                  <h2>One-click install</h2>
                  <p>
                    Each install creates a new stack and volume. Ports are only accessible on the Docker host.
                  </p>
                </div>
                <EditorLink />
              </div>
              <div className="qa-toolbar">
                <div>
                  {categories.map((c) => (
                    <button type="button" key={c} aria-pressed={category === c} onClick={() => choose(c)}>
                      {c}
                    </button>
                  ))}
                </div>
                <SearchBox value={search} change={filter} placeholder="Search apps…" />
              </div>
              {!visible.length && (
                <div className="panel qa-empty">
                  <p>No matching apps.</p>
                  <button
                    onClick={() => {
                      choose('All')
                      filter('')
                    }}
                  >
                    Clear filters
                  </button>
                </div>
              )}
              <div className="qa-grid">
                {visible.map((app) => {
                  const settings = quickDefaults(app, data)
                  const issue = installIssue(app, settings, data)
                  const profile = profiles[app.name]
                  return (
                    <article className="panel qa-card" data-app={appSlug(app)} key={app.name}>
                      <AppTitle app={app} />
                      <p>{profile.description}</p>
                      <div className="qa-meta">
                        <code>127.0.0.1:{settings.port}</code>
                        {profile.account && (
                          <span>
                            <KeyRound />
                            Generated password
                          </span>
                        )}
                      </div>
                      {settings.name !== appSlug(app) && <small>New stack · {settings.name}</small>}
                      {issue && <small className="qa-warning">{issue}</small>}
                      <div className="qa-actions">
                        <button
                          type="button"
                          aria-label={'Customize ' + app.name}
                          onClick={() => reset({ app, settings })}
                        >
                          <SlidersHorizontal />
                          Customize
                        </button>
                        {installButton({ app, settings }, issue)}
                      </div>
                    </article>
                  )
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
