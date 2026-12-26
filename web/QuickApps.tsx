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
  needsReview,
  prepareInstall,
  type EditorDraft,
  profiles,
  quickApps,
  quickDefaults,
  storageRoot,
  type Installed,
  type QuickSettings,
} from './quickInstall'
import { InstalledApps, AppRemoval, type Installation } from './AppRemoval'
import './stack-pages.css'
import './quick-apps.css'

type Props = {
  call: Call
  data: Snapshot
  session: Session
  connected: boolean
  refresh: () => Promise<void>
  editStack: (draft: EditorDraft) => void
}
const categories = ['All', ...new Set(quickApps.map((app) => app.category))]
const extraIcons: Record<string, [typeof siMariadb, string]> = {
  MariaDB: [siMariadb, '#6dc8dc'],
  Ollama: [siOllama, '#dfdce7'],
  'Uptime Kuma': [siUptimekuma, '#5cdbb4'],
}

function AppTitle({ app, tag }: { app: BuiltIn; tag?: string }) {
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
        <code>{tag === undefined ? app.image : app.image.split(':')[0] + ':' + tag}</code>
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
          {storageRoot(settings) && (
            <div>
              <dt>Data directory</dt>
              <dd>
                <code>{storageRoot(settings)}/data</code>
              </dd>
            </div>
          )}
          {storageRoot(settings) && app.name === 'MongoDB' && (
            <div>
              <dt>Config directory</dt>
              <dd>
                <code>{storageRoot(settings)}/config</code>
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
export default function QuickApps({ call, data, session, connected, refresh, editStack }: Props) {
  const [target, select] = useState<Installation & { id: string }>()
  const [removed, report] = useState('')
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
    report('')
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
          installBlock(now.session, now.connected, now.data) ||
          installIssue(app, settings, now.data, now.session.limits)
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
  const problem = custom ? installIssue(custom.app, custom.settings, data, session.limits) : ''
  const review = custom && needsReview(custom.app, custom.settings)
  function editor() {
    if (!custom || problem || blocked || working.current) return
    try {
      const { name, yaml, env } = prepareInstall(custom.app, custom.settings, data).request
      editStack({ name, yaml, env })
    } catch (e) {
      warn((e as Error).message)
    }
  }
  function change(key: keyof QuickSettings, value: string) {
    if (!custom) return
    setCustom({ ...custom, settings: { ...custom.settings, [key]: value } })
    warn('')
  }
  function field(key: keyof QuickSettings, label: string, placeholder?: string) {
    const limit = key === 'cpus' || key === 'memory'
    if (!custom) return null
    return (
      <label>
        {label}
        <input
          required={limit ? !!session.limits : key !== 'path'}
          placeholder={limit ? (session.limits ? 'Required' : 'Unlimited') : placeholder}
          type={limit || key === 'port' ? 'number' : 'text'}
          value={custom.settings[key]}
          step={key === 'cpus' ? 0.01 : undefined}
          autoComplete="off"
          maxLength={key === 'name' ? 63 : undefined}
          onChange={(event) => change(key, event.target.value)}
        />
      </label>
    )
  }
  if (target)
    return (
      <AppRemoval
        {...{ target, data, call, refresh, blocked }}
        close={(name) => {
          select(undefined)
          report(name || '')
          window.scrollTo(0, 0)
        }}
      />
    )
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
                  if (review) editor()
                  else if (!problem) void install(custom)
                }}
              >
                <AppTitle app={custom.app} tag={custom.settings.tag} />
                <div className="form-grid">
                  {field('name', 'Stack name')}
                  {field('tag', 'Image tag')}
                  <label>
                    Bind address
                    <select
                      value={custom.settings.address}
                      onChange={(e) => change('address', e.target.value)}
                    >
                      <option value="127.0.0.1">Local only · 127.0.0.1</option>
                      <option value="0.0.0.0">All IPv4 interfaces · 0.0.0.0</option>
                    </select>
                  </label>
                  {field('port', 'Host port')}
                </div>
                {custom.settings.address === '0.0.0.0' && (
                  <p className="notice">
                    Other computers may reach this app. Restrict access before deployment, especially for
                    databases and first-time setup pages.
                  </p>
                )}
                <section className="qa-section">
                  <h3>Runtime</h3>
                  <div className="form-grid">
                    {field('cpus', 'CPU limit (cores)')}
                    {field('memory', 'Memory limit (MiB)')}
                  </div>
                  <p>
                    {session.limits
                      ? 'Host policy requires both limits.'
                      : 'Leave either field empty for no limit on that resource.'}
                  </p>
                  <label>
                    Restart policy
                    <select
                      value={custom.settings.restart}
                      onChange={(e) => change('restart', e.target.value)}
                    >
                      <option value="unless-stopped">Unless stopped</option>
                      <option value="always">Always</option>
                      <option value="on-failure">On failure</option>
                      <option value="no">Never</option>
                    </select>
                  </label>
                </section>
                <section className="qa-section">
                  <h3>Storage &amp; environment</h3>
                  <label>
                    Storage
                    <select
                      value={custom.settings.storage}
                      onChange={(e) => change('storage', e.target.value)}
                    >
                      <option value="folder">Zentauri app directory</option>
                      <option value="custom">Custom host directory</option>
                      <option value="volume">Docker volume</option>
                    </select>
                  </label>
                  {custom.settings.storage === 'custom' && field('path', 'Host directory', '/srv/my-app')}
                  {custom.settings.storage === 'volume' ? (
                    <p>
                      Docker will create{' '}
                      {custom.app.name === 'MongoDB'
                        ? 'dedicated data and configuration volumes.'
                        : 'a dedicated volume.'}
                    </p>
                  ) : (
                    <>
                      <div className="qa-access">
                        <code>
                          {storageRoot(custom.settings) || '…'}/data → {custom.app.path}
                          {custom.app.name === 'Nginx' ? ' (read-only)' : ''}
                        </code>
                        {custom.app.name === 'MongoDB' && (
                          <code>{storageRoot(custom.settings) || '…'}/config → /data/configdb</code>
                        )}
                      </div>
                      <p>
                        {custom.settings.storage === 'custom'
                          ? 'Create the listed subdirectories on the Docker host before deploying. Back up any existing data.'
                          : 'Zentauri creates these folders on first deployment and keeps them when you remove the stack.'}
                      </p>
                    </>
                  )}
                  <label>
                    Environment variables (optional)
                    <textarea
                      rows={2}
                      placeholder="KEY=value"
                      autoComplete="off"
                      spellCheck={false}
                      value={custom.settings.environment}
                      onChange={(e) => change('environment', e.target.value)}
                    />
                  </label>
                  <p>Enter one variable per line. Values go in the stack’s .env file.</p>
                </section>
                <div className="qa-access">
                  <h3>
                    <LockKeyhole />
                    Access preview
                  </h3>
                  <code>
                    {custom.settings.address}:{custom.settings.port} → {custom.app.target}/tcp
                  </code>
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
                  {review && <p>Review your custom settings before deploying.</p>}
                  <button
                    type="button"
                    className={review ? 'primary' : 'action-link'}
                    disabled={!!blocked || !!problem || busy}
                    onClick={editor}
                  >
                    <SquareCode /> Stack editor
                  </button>
                  {!review && installButton(custom, problem)}
                </div>
              </form>
            </>
          ) : (
            <>
              {removed && (
                <div className="notice" role="status">
                  Removed {removed} and its app data.
                </div>
              )}
              <InstalledApps
                {...{ call, data, blocked }}
                select={(t) => {
                  select(t)
                  window.scrollTo(0, 0)
                }}
              />
              <div className="qa-intro">
                <div>
                  <h2>One-click install</h2>
                  <p>
                    New stacks use /srv/zentauri/apps by default. Ports stay local unless you change the
                    binding.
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
                  const settings = quickDefaults(app, data, session.limits)
                  const issue = installIssue(app, settings, data, session.limits)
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
