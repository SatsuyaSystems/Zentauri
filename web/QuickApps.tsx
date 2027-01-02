import { tr } from './locale'
import { StoragePlaces } from './StoragePlaces'
import { usePreference } from './ListViews'
import { Group, Import, Guided, AppScore, DbSetup, type Likes } from './AppProTools'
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
import { DatabaseChoice, releaseLink } from './QuickAppsOptions'
import { sharedApps } from './quickConnections'
import { TemplateCatalog } from './TemplateCatalog'
import { StoreIcon } from './QuickAppsIcon'
import type { Session, Snapshot } from './model'
import type { Call } from './Resources'
import { resourceHash } from './resourceRoutes'
import { CopyText, SearchBox } from './ui'
import { ServiceHealth } from './StackReview'
import { appStores, companionImages, type BuiltIn } from './stackCatalog'
import {
  appSlug,
  availablePort,
  versionChoices,
  type Installation,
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
import { AppRemoval } from './AppRemoval'
import { InstalledApps } from './QuickAppsInstalled'
import { AppTemplates, SaveRecipe } from './QuickAppsTemplates'
import './stack-pages.css'
import './quick-apps.css'

type Props = {
  call: Call
  context?: string
  data: Snapshot
  session: Session
  connected: boolean
  refresh: () => Promise<void>
  editStack: (draft: EditorDraft) => void
}
const categories = ['All', ...new Set(quickApps.map((app) => app.category))]
function AppTitle({ app, tag }: { app: BuiltIn; tag?: string }) {
  return (
    <div className="qa-title">
      <StoreIcon name={app.name} image={app.image} />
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
      warn(tr('Clipboard unavailable. Reveal the password to copy it manually.'))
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

function Success({
  proxy,
  installed,
  call,
  context,
  back,
}: {
  proxy?: string
  installed: Installed
  call: Call
  context: string
  back: () => void
}) {
  const { app, settings, password, volumes } = installed
  const profile = profiles[app.name]
  const address = '127.0.0.1:' + settings.port
  const local = context === 'default' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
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
        <p>{tr(profile.hint)} Startup can take a moment.</p>
        {proxy && (
          <a
            href={
              '#/app-proxy?' +
              new URLSearchParams({
                route: proxy,
                stack: settings.name,
                port: String(settings.port),
                internal: String(app.target),
              })
            }
          >
            Review HTTPS route for {proxy} →
          </a>
        )}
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
          {appStores(app).map(({ leaf, target }, i) => (
            <div key={leaf}>
              <dt>
                {leaf} {volumes.length ? 'volume' : 'directory'}
              </dt>
              <dd>
                <code>
                  {volumes[i] || storageRoot(settings) + '/' + leaf} → {target}
                </code>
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
export default function QuickApps({
  call,
  data,
  session,
  connected,
  refresh,
  editStack,
  context = '',
}: Props) {
  const [templatesVersion, reloadTemplates] = useState(0)
  const scope = JSON.stringify(['app-store', session.user?.name, context])
  const [likes, like] = usePreference<Likes>(scope + ':personal', {})
  const [view, viewAs] = useState<'all' | 'favorites' | 'rated'>('all')
  const [pro, tool] = useState<'group' | 'import'>()
  const [external, showExternal] = useState(false)
  const [importing, setImporting] = useState(false)
  const [target, select] = useState<Installation & { id: string }>()
  const [removed, report] = useState('')
  const [search, filter] = useState('')
  const [category, choose] = useState('All')
  const [custom, setCustom] = useState<Choice>()
  const [stage, setStage] = useState('')
  const [result, finish] = useState<Installed>()
  const [error, warn] = useState('')
  const [pending, setPending] = useState('')
  const [checking, check] = useState(false)
  const [proxy, route] = useState('')
  const [portHint, suggest] = useState('')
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
      (view === 'all' || (view === 'favorites' ? likes[app.name]?.favorite : likes[app.name]?.stars)) &&
      (category === 'All' || app.category === category) &&
      [
        app.name,
        app.image,
        app.category,
        tr(app.category),
        profiles[app.name].description,
        tr(profiles[app.name].description),
      ]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  if (view === 'rated') visible.sort((a, b) => (likes[b.name]?.stars || 0) - (likes[a.name]?.stars || 0))
  function reset(next?: Choice) {
    route('')
    report('')
    suggest('')
    setCustom(next)
    finish(undefined)
    setPending('')
    warn('')
    window.scrollTo(0, 0)
  }
  const localProbe = context === 'default' && session.packaged
  async function findPort() {
    if (!custom || checking || working.current) return
    check(true)
    const previous = custom
    let listeners: number[] = []
    let checked = false
    if (localProbe) {
      try {
        listeners = await call<number[]>('storage.appPorts')
        checked = Array.isArray(listeners)
      } catch {
        /* Local helper unavailable. Use Docker bindings. */
      }
    }
    check(false)
    if (!live.current || latest.current.call !== call) return
    const port = availablePort(
      latest.current.data,
      Number(previous.settings.port) + 1,
      checked ? listeners : [],
    )
    if (!port) {
      warn(tr('No available TCP port found.'))
      return
    }
    setCustom((c) =>
      c === previous ? { ...previous, settings: { ...previous.settings, port: String(port) } } : c,
    )
    suggest(
      checked
        ? 'Checked host TCP listeners and Docker bindings. Ports are not reserved.'
        : 'Checked Docker bindings only. Other host programs may use this port.',
    )
  }
  async function install({ app, settings }: Choice) {
    if (working.current || blocked || checking) return
    working.current = true
    // Both requests use the original host's call, even if this page closes
    // during preview. Only update the view that started the installation.
    const active = () => live.current && latest.current.call === call
    let saving = false
    setStage(tr('Checking') + ' ' + app.name + '…')
    setPending('')
    warn('')
    window.scrollTo(0, 0)
    try {
      if (localProbe) {
        const reservations = await call<{ reserved: { port: number; proto: string }[] }>(
          'control.status',
          {},
        ).catch(() => undefined)
        const listeners = [
          ...((await call<number[]>('storage.appPorts').catch(() => [])) || []),
          ...(reservations?.reserved || []).filter((r) => r.proto === 'tcp').map((r) => r.port),
        ]
        if (Array.isArray(listeners) && listeners.includes(Number(settings.port))) {
          const port = availablePort(data, Number(settings.port), listeners)
          if (active() && port) setCustom({ app, settings: { ...settings, port: String(port) } })
          throw Error(
            'TCP port ' +
              settings.port +
              ' is already in use on the host or reserved in Network Center.' +
              (port ? ' Review the suggested port before installing.' : ''),
          )
        }
      }
      const installed = await installApp(call, app, settings, data, () => {
        if (!active()) return
        const now = latest.current
        const failure =
          installBlock(now.session, now.connected, now.data) ||
          installIssue(app, settings, now.data, now.session.limits)
        if (failure) throw Error(failure)
        saving = true
        setStage(tr('Installing') + ' ' + app.name + '…')
      })
      if (!active()) return
      finish(installed)
      setCustom(undefined)
    } catch (e) {
      if (!active()) return
      warn(e instanceof Error ? e.message : tr('Installation failed. Check Docker and try again.'))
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
        aria-label={tr('Install') + ' ' + choice.app.name}
        disabled={busy || checking || !!blocked || !!issue}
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
    if (!custom || problem || blocked || checking || working.current) return
    try {
      const { name, yaml, env } = prepareInstall(custom.app, custom.settings, data).request
      editStack({ name, yaml, env })
    } catch (e) {
      warn((e as Error).message)
    }
  }
  function change(key: Exclude<keyof QuickSettings, 'database'>, value: string) {
    if (!custom) return
    if (key === 'port') suggest('')
    setCustom({ ...custom, settings: { ...custom.settings, [key]: value } })
    warn('')
  }
  function field(key: Exclude<keyof QuickSettings, 'database'>, label: string, placeholder?: string) {
    const limit = key === 'cpus' || key === 'memory'
    if (!custom) return null
    return (
      <label>
        {tr(label)}
        <input
          required={limit ? !!session.limits : key !== 'path'}
          placeholder={limit ? (session.limits ? 'Required' : 'Unlimited') : placeholder}
          type={limit || key === 'port' ? 'number' : 'text'}
          value={custom.settings[key]}
          step={key === 'cpus' ? 0.01 : undefined}
          autoComplete="off"
          list={key === 'tag' ? 'qa-versions' : undefined}
          disabled={key === 'port' && checking}
          maxLength={key === 'name' ? 63 : undefined}
          onChange={(event) => change(key, event.target.value)}
        />
      </label>
    )
  }
  const stores = custom
    ? appStores(custom.app).filter((m) => !custom.settings.database || m.service !== 'database')
    : []
  const companions = custom
    ? Object.entries(companionImages(custom.app, custom.settings.tag)).filter(
        ([key]) => !custom.settings.database || key !== 'database',
      )
    : []
  if (pro) {
    const Page = pro === 'group' ? Group : Import
    return (
      <Page
        {...{ data, call, session, context, connected, refresh, editStack, scope }}
        close={() => tool(undefined)}
      />
    )
  }
  if (external)
    return (
      <div className="quick-apps stack-page">
        <button
          className="link"
          disabled={importing}
          onClick={() => {
            showExternal(false)
            filter('')
          }}
        >
          <ArrowLeft />
          All apps
        </button>
        <SearchBox value={search} change={filter} placeholder="Search imported apps…" />
        <section className="panel stack-section qa-import">
          <TemplateCatalog
            call={call}
            busy={importing || !!blocked}
            setBusy={setImporting}
            gitOnly={session.gitOnly}
            search={search.trim().toLowerCase()}
            apply={(draft) => editStack({ ...draft, env: draft.env || '' })}
          />
        </section>
      </div>
    )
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
        <Success
          proxy={result.settings.address === '127.0.0.1' ? proxy : ''}
          context={context}
          installed={result}
          call={call}
          back={() => reset()}
        />
      ) : (
        <>
          {blocked && <div className="notice">{tr(blocked)}</div>}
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
                <Guided key={custom.app.name} app={custom.app} settings={custom.settings} data={data} />
                <div className="form-grid">
                  {field('name', 'Stack name')}
                  <div className="qa-image-tag">
                    {' '}
                    {field('tag', 'Image tag')}
                    <datalist id="qa-versions">
                      {versionChoices(custom.app, data).map((tag) => (
                        <option key={tag} value={tag} />
                      ))}
                    </datalist>
                    <div className="qa-tags">
                      {versionChoices(custom.app, data).map((tag, i) => (
                        <button
                          type="button"
                          key={tag}
                          aria-pressed={custom.settings.tag === tag}
                          onClick={() => change('tag', tag)}
                        >
                          {tag}
                          {i === 0 ? ' · default' : ''}
                        </button>
                      ))}
                    </div>
                  </div>{' '}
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
                  <div className="qa-fields">
                    {field('port', 'Host port')}
                    <button type="button" disabled={checking || !!blocked} onClick={findPort}>
                      {checking ? 'Checking…' : 'Find port'}
                    </button>
                  </div>
                </div>
                {portHint && <small role="status">{tr(portHint)}</small>}
                <a
                  className="action-link qa-notes-link"
                  target="_blank"
                  rel="noopener noreferrer"
                  href={releaseLink(custom.app.name)}
                >
                  Upstream changelog <ArrowUpRight />
                </a>
                {sharedApps.includes(custom.app.name) && (
                  <DatabaseChoice
                    app={custom.app}
                    data={data}
                    value={custom.settings.database}
                    change={(database) =>
                      setCustom({ ...custom, settings: { ...custom.settings, database } })
                    }
                  />
                )}
                {context === 'default' && session.user?.admin && !blocked && custom.settings.database && (
                  <DbSetup
                    key={JSON.stringify([
                      custom.app.name,
                      custom.settings.name,
                      custom.settings.database.target,
                    ])}
                    call={call}
                    data={data}
                    settings={custom.settings}
                    passwordControl={<Password value={custom.settings.database.password} />}
                    app={custom.app}
                    change={(database) =>
                      setCustom((prev) =>
                        prev?.settings.database?.target === database.target &&
                        prev.settings.name === custom.settings.name
                          ? { ...prev, settings: { ...prev.settings, database } }
                          : prev,
                      )
                    }
                  />
                )}
                {companions.length > 0 && (
                  <section className="qa-section">
                    <h3>Included services</h3>
                    {companions.map(([key, image]) => (
                      <code key={key}>{image}</code>
                    ))}
                    <p>
                      Only the main service exposes a port. Runtime limits apply to each service individually.
                    </p>
                  </section>
                )}
                {localProbe && profiles[custom.app.name].web && custom.settings.address === '127.0.0.1' && (
                  <label>
                    HTTPS route (optional)
                    <input
                      maxLength={63}
                      placeholder="photos or photos.example.test"
                      value={proxy}
                      onChange={(e) => route(e.target.value.trim().toLowerCase())}
                    />
                    <small>
                      Review the exact target and login after setup. Sharing stays off until you save the
                      route.
                    </small>
                  </label>
                )}
                {!custom.settings.database && <p>{tr(profiles[custom.app.name].hint)}</p>}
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
                  {!stores.length ? (
                    <p>This app has no persistent storage. Export any work you want to keep.</p>
                  ) : (
                    <>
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
                      {custom.settings.storage === 'custom' && (
                        <>
                          {field('path', 'Host directory', '/srv/my-app')}
                          {context === 'default' && (
                            <StoragePlaces
                              name={custom.settings.name}
                              onPick={(path) => change('path', path)}
                            />
                          )}
                        </>
                      )}
                      {custom.settings.storage === 'volume' ? (
                        <p>Dedicated volumes for {stores.map((m) => m.leaf).join(', ')}.</p>
                      ) : (
                        <>
                          <div className="qa-access">
                            {stores.map(({ leaf, target, readOnly }) => (
                              <code key={leaf}>
                                {storageRoot(custom.settings) || '…'}/{leaf} → {target}
                                {readOnly ? ' (read-only)' : ''}
                              </code>
                            ))}
                          </div>
                          <p>
                            {custom.settings.storage === 'custom'
                              ? 'Create the listed subdirectories on the Docker host before deploying. Back up any existing data.'
                              : 'Zentauri creates these folders on first deployment and keeps them when you remove the stack.'}
                          </p>
                        </>
                      )}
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
                  {profiles[custom.app.name].account &&
                    !(custom.settings.database && ['Nextcloud', 'WordPress'].includes(custom.app.name)) && (
                      <p>
                        Zentauri generates a password for <strong>{profiles[custom.app.name].account}</strong>{' '}
                        and saves it in the stack’s .env file.
                      </p>
                    )}
                  {custom.app.name === 'Uptime Kuma' && (
                    <p>Create your administrator account on first launch.</p>
                  )}
                </div>
                <SaveRecipe choice={custom} call={call} data={data} blocked={blocked || problem} />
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
                    disabled={!!blocked || !!problem || busy || checking}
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
                {...{ call, data, blocked, context }}
                saved={() => reloadTemplates((n) => n + 1)}
                select={(t) => {
                  select(t)
                  window.scrollTo(0, 0)
                }}
              />
              <AppTemplates
                key={templatesVersion}
                {...{ call, data, blocked, editStack }}
                limits={session.limits}
                open={reset}
              />
              <div className="qa-intro">
                <div>
                  <h2>
                    One-click install <small>{quickApps.length} apps</small>
                  </h2>
                  <p>
                    New stacks use /srv/zentauri/apps by default. Ports stay local unless you change the
                    binding.
                  </p>
                </div>
                <div className="qa-shortcuts">
                  <button
                    disabled={!!blocked}
                    onClick={() => {
                      showExternal(true)
                      filter('')
                    }}
                  >
                    External catalog
                  </button>
                  <button type="button" onClick={() => tool('group')}>
                    App groups
                  </button>
                  <button type="button" disabled={!!blocked} onClick={() => tool('import')}>
                    Import configuration
                  </button>
                  <EditorLink />
                </div>
              </div>
              <div className="qa-toolbar">
                <div>
                  {categories.map((c) => (
                    <button type="button" key={c} aria-pressed={category === c} onClick={() => choose(c)}>
                      {tr(c)}
                    </button>
                  ))}
                </div>
                <div className="qa-shortcuts">
                  <select
                    className="qa-sort"
                    aria-label="Personal filters"
                    value={view}
                    onChange={(e) => viewAs(e.target.value as typeof view)}
                  >
                    <option value="all">All apps</option>
                    <option value="favorites">Favorites</option>
                    <option value="rated">My ratings</option>
                  </select>
                  <SearchBox value={search} change={filter} placeholder="Search apps…" />
                </div>
              </div>
              {!visible.length && (
                <div className="panel qa-empty">
                  <p>No matching apps.</p>
                  <button
                    onClick={() => {
                      viewAs('all')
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
                      <div className="qa-card-head">
                        <AppTitle app={app} />
                        <AppScore app={app.name} likes={likes} save={like} />
                      </div>
                      <p>{tr(profile.description)}</p>
                      <div className="qa-meta">
                        <code>127.0.0.1:{settings.port}</code>
                        {Object.keys(companionImages(app, settings.tag)).length > 0 && (
                          <span>{1 + Object.keys(companionImages(app, settings.tag)).length} services</span>
                        )}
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
                          aria-label={tr('Customize') + ' ' + app.name}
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
