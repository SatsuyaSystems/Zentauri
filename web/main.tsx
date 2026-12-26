import { AccountSecurity, ResourceAccess, MyResources, OAuthButton } from './AccountSecurity'
import { GitCredentials } from './GitCredentials'
import { VersionsProvider } from './VersionBadge'
import './workspace.css'
import { HostPage } from './Diagnostics'
import { guardStackRoute, deferStackNavigation } from './stackNavigation'
import { lazy, Suspense, Activity as ViewState, useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  CircleArrowUp,
  ArrowRight,
  Bell,
  BookOpen,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Cloud,
  Database,
  Images,
  Gamepad2,
  Store,
  LayoutDashboard,
  Layers,
  LogOut,
  Network,
  Workflow,
  ShipWheel,
  ShieldCheck,
  PanelLeft,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react'
import { Channels, Tokens, Scopes, PolicySummary } from './Personal'
import { ConfigBackup, Restore } from './ConfigBackup'
import { Updates } from './Updates'
import { ToolsBar } from './Local'
import { StoragePanel } from './Storage'
import { Governance } from './Governance'
import { Kubernetes } from './Kubernetes'
import { Fleet } from './Fleet'
import { Swarm } from './Swarm'
import { AccessPage } from './Access'
import { Dashboard, Events } from './Dashboard'
import {
  Containers,
  Inventory,
  ResourceView,
  creates,
  type DialogState,
  type Call,
  type Open,
} from './Resources'
import { Drop, Empty, IconButton, Loading, Modal } from './ui'
import {
  ago,
  api,
  blank,
  bytes,
  now,
  actions,
  stackNames,
  usage,
  type Args,
  type Session,
  type Snapshot,
  type Sample,
} from './model'
import { createDemo, demoSession, sampleHistory } from './demo'
import './styles.css'
import './docker.css'
import './workspace.css'
import { usePreference } from './ListViews'
import { Wrench, HardDriveDownload } from 'lucide-react'
import { track, trackDeployment, scopes } from './tasks'
import { DeploymentProgress } from './DeploymentProgress'
import { Studio, OverviewTools, LabelRule, TaskIndicator } from './Studio'
import { BackupCenter } from './BackupCenter'
import { NetworkAccess, NetworkAccessEntry } from './NetworkAccess.tsx'
import { ResourcePage, ResourceParent } from './ResourcePage'
import type { EditorDraft } from './quickInstall'
import { resourceHash, resourceRoute } from './resourceRoutes'

const QuickApps = lazy(() => import('./QuickApps'))
const GameServers = lazy(() => import('./GameServers'))
const Documentation = lazy(() => import('./Docs').then((m) => ({ default: m.Docs })))
const pages: Record<string, LucideIcon> = {
  Docs: BookOpen,
  Dashboard: LayoutDashboard,
  'Update Center': CircleArrowUp,
  Host: Server,
  Environments: Server,
  Activity,
  Containers: Box,
  Stacks: Layers,
  Images,
  Volumes: Database,
  Networks: Network,
  Registries: Cloud,
  Swarm: Workflow,
  Kubernetes: ShipWheel,
  Operations: Wrench,
  Backups: HardDriveDownload,
  'App Store': Store,
  'Game servers': Gamepad2,
  Governance: ShieldCheck,
  'Users & teams': UsersRound,
  'Audit log': ClipboardList,
  Settings,
}
const groups: Record<string, string[]> = {
  Workspace: ['Dashboard', 'Containers', 'Stacks', 'Images', 'Volumes', 'Networks', 'Activity', 'Host'],
  Tools: ['App Store', 'Game servers', 'Operations', 'Update Center', 'Backups', 'Registries'],
  Platforms: ['Environments', 'Swarm', 'Kubernetes'],
  Administration: ['Users & teams', 'Governance', 'Audit log', 'Settings'],
}
const management = [
  'App Store',
  'Game servers',
  'Operations',
  'Backups',
  'Host',
  'Update Center',
  'Swarm',
  'Kubernetes',
  'Governance',
  'Registries',
  'Users & teams',
  'Audit log',
]
const toHash = (p: string) => '#/' + p.toLowerCase().replace(' & ', '-').replaceAll(' ', '-')
const brand = (
  <a className="brand" href="#/dashboard">
    <img src="/mark.svg" alt="" />
    Zentauri
  </a>
)
const fallback: Session = { setup: true, user: null, contexts: [] }
function App() {
  const [logoutError, setLogoutError] = useState('')
  const [session, setSession] = useState<Session>()
  const [view, setView] = useState<'demo' | 'live' | 'login'>('demo')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [directory, setDirectory] = useState(false)
  const [online, setOnline] = useState(true)
  const [sim] = useState(() => createDemo())
  const sessionRequest = useRef(0)
  async function check(initial = false) {
    const request = ++sessionRequest.current
    try {
      const s = await api<Session>('session')
      if (request !== sessionRequest.current) return
      setSession(s)
      setOnline(true)
      if (s.user) setView('live')
      else if (!initial || !s.setup) setView('login')
    } catch {
      if (request !== sessionRequest.current) return
      setOnline(false)
      setSession(fallback)
      setView('login')
    }
  }
  useEffect(() => {
    check(true)
    const expired = () => {
      ++sessionRequest.current
      setView('login')
      setError('Session expired. Sign in again.')
    }
    window.addEventListener('session-ended', expired)
    return () => window.removeEventListener('session-ended', expired)
  }, [])
  useEffect(() => {
    if (view !== 'live') return
    const sync = () => {
      if (!document.hidden) check()
    }
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('access-changed', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('access-changed', sync)
    }
  }, [view])
  if (!session) return <Loading />
  async function auth(method: string, args: Args = {}) {
    setBusy(true)
    setError('')
    setLogoutError('')
    try {
      await api(method === 'sso' ? 'sso' : 'auth', { method, ...args })
      await check()
    } catch (e) {
      if (method === 'logout') setLogoutError('Sign out failed. Check your connection and try again.')
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const login = () => {
    setError('')
    check()
  }
  if (view === 'login') {
    const setup = session.setup
    return (
      <main className="auth">
        <section className="panel col">
          {brand}
          <h1>{!online ? 'Connect to Zentauri' : setup ? 'Set up live access' : 'Welcome back'}</h1>
          {!online ? (
            <>
              <p>
                Start the Rust server and open the dashboard at its address. By default, Zentauri listens on
                127.0.0.1:7878.
              </p>
              <button className="primary" onClick={login}>
                Retry connection
              </button>
            </>
          ) : (
            <>
              <p className="muted">
                {setup
                  ? 'Create the first administrator to manage the Docker environments on this server.'
                  : 'Sign in to your Docker workspace.'}
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  auth(
                    setup ? 'setup' : session.directory && directory ? 'ldap' : 'login',
                    Object.fromEntries(new FormData(e.currentTarget)),
                  )
                }}
              >
                {!setup && session.directory && (
                  <label>
                    Sign in using
                    <select
                      value={directory ? 'ldap' : 'local'}
                      onChange={(e) => {
                        setDirectory(e.target.value === 'ldap')
                        setError('')
                      }}
                    >
                      <option value="local">Local account</option>
                      <option value="ldap">LDAP / Active Directory</option>
                    </select>
                  </label>
                )}
                {setup && (
                  <label>
                    Setup code
                    <input name="code" required autoComplete="off" />
                    <small>
                      {session.packaged ? (
                        <>
                          Run <code>docker compose exec -T zentauri cat /data/setup-token</code> in the
                          project directory.
                        </>
                      ) : (
                        'Read the setup-token file in the server’s data directory (default .zentauri).'
                      )}
                    </small>
                  </label>
                )}
                <label>
                  Username
                  <input name="username" required autoComplete="username" />
                </label>
                <label>
                  Password
                  <input
                    key={String(directory)}
                    name="password"
                    type="password"
                    required
                    minLength={setup ? 12 : 1}
                    autoComplete={setup ? 'new-password' : 'current-password'}
                  />
                  {setup && <small>Use at least 12 characters.</small>}
                </label>
                {error && <div className="error">{error}</div>}
                <button className="primary" disabled={busy}>
                  {busy ? 'Please wait…' : setup ? 'Create administrator' : 'Sign in'}
                  <ArrowRight />
                </button>
              </form>
              {session.sso && !setup && (
                <button disabled={busy} onClick={() => auth('sso')}>
                  Sign in with SSO
                </button>
              )}
            </>
          )}
          {!setup && <OAuthButton />}
          <button className="link" onClick={() => setView('demo')}>
            Explore demo workspace
          </button>
        </section>
      </main>
    )
  }
  const demo = view === 'demo'
  return (
    <>
      {logoutError && (
        <div role="alert" className="toast error">
          {logoutError}
        </div>
      )}
      <Workspace
        key={view + JSON.stringify(session.user)}
        session={demo ? demoSession : session}
        demo={demo}
        sim={sim}
        onConnect={login}
        onLogout={() => auth('logout')}
        syncSession={() => !demo && check()}
      />
    </>
  )
}

function Workspace({
  session,
  demo,
  sim,
  onConnect,
  onLogout,
  syncSession,
}: {
  session: Session
  demo: boolean
  sim: ReturnType<typeof createDemo>
  onConnect: () => void
  onLogout: () => void
  syncSession: () => void
}) {
  const me = session.user!
  const allowedPages = Object.keys(pages).filter(
    (p) =>
      (!demo || !['Operations', 'Backups', 'Game servers', 'App Store'].includes(p)) &&
      (me.admin || !management.includes(p)),
  )
  const [hash, setHash] = useState(location.hash)
  const page =
    allowedPages.find((p) => toHash(p) === hash.split('?')[0].split('/').slice(0, 2).join('/')) || 'Dashboard'
  const nested =
    !['Docs', 'Governance', 'Users & teams', 'Operations', 'Backups', 'Game servers'].includes(page) &&
    hash.startsWith(toHash(page) + '/')
  const [chosen, setChosen] = useState(session.contexts[0])
  const context = session.contexts.includes(chosen) ? chosen : ''
  const [mobile, setMobile] = useState(false)
  const [collapsed, collapse] = useState(false)
  const [platforms, expand] = useState(
    () => localStorage.getItem('zentauri-platforms') === 'open' || session.contexts.length > 1,
  )
  const global = me.admin,
    admin = !session.maintenance && (global || me.grants[context] === 'admin'),
    operator = !session.maintenance && (admin || me.grants[context] === 'operator')
  const gitOnly = session.gitOnly
  const advanced =
    global &&
    admin &&
    !demo &&
    !gitOnly &&
    session.editing !== false &&
    !session.limits &&
    !session.registries &&
    !session.restricted &&
    !session.changeControl
  const agentAccess = advanced && session.packaged
  const agentSetup =
    agentAccess && page === 'Environments'
      ? new URLSearchParams(hash.split('?')[1]).get('agent') || undefined
      : undefined
  const [dialog, setDialog] = useState<DialogState>()
  const open = useCallback(
    (target?: DialogState) => {
      const next = target && resourceHash(target, advanced)
      setDialog(next ? undefined : target)
      if (next) location.hash = next
    },
    [advanced],
  )
  useEffect(() => {
    open(undefined)
    if (!context) {
      setChosen('')
      snapshotSet(undefined)
    }
  }, [context])
  const [filterByName, filter] = useState('')
  const [poll, setPoll] = useState(() => Number(localStorage.getItem('zentauri-poll') || 15))
  const [snapshot, snapshotSet] = useState<{ data: Snapshot; key: string; time: number; history: Sample[] }>()
  const [loading, setLoading] = useState(false)
  const [problem, setProblem] = useState('')
  const [toast, say] = useState('')
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => tick((v) => v + 1), 10000)
    return () => clearInterval(timer)
  }, [])

  const requestId = useRef(0)
  const data = snapshot?.key === context ? snapshot.data : blank
  const scope = (demo ? 'demo' : me.name) + ':' + context
  // Generated credentials stay in memory and never enter the URL or browser storage.
  const [appDraft, setAppDraft] = useState<{ scope: string; draft: EditorDraft }>()
  const deployHash = resourceHash({ op: 'deploy.save' })!
  useEffect(() => {
    if (hash !== deployHash || scope !== appDraft?.scope) setAppDraft(undefined)
  }, [scope, hash])
  const [readAt, markRead] = usePreference(scope + ':read', 0)
  const [label, setLabel] = usePreference(scope + ':label', '')
  const [matches, setMatches] = useState<{ key: string; ids: string[]; error?: string }>()
  const labelKey = scope + ':' + label
  const props = {
    scope,
    scopeContext: context,
    hiddenIds: matches?.key === labelKey ? matches.ids : [],
    advanced,
    session,
    readable:
      global ||
      !!me.resources?.[context]?.grants.length ||
      ['admin', 'operator', 'helpdesk'].includes(me.grants[context]),
    storageAccess: global && admin && !gitOnly && !session.restricted,
    data,
    admin,
    global,
    operator,
    open,
    gitOnly,
    changeControl: session.changeControl,
    membership: async (op: string, args: Args) => {
      await call(op, args)
      snapshotSet((previous) => {
        if (!previous || previous.key !== context) return previous
        const stack = op.endsWith('Stack')
        const adding = op.startsWith('enrollment.add')
        const containers = previous.data.containers.map((c) => {
          if (stack && c.stack === args.name) return { ...c, stackEnrolled: adding }
          if (!stack && c.id === args.id) return { ...c, enrolled: adding }
          return c
        })
        return { ...previous, data: { ...previous.data, containers } }
      })
      say((demo ? 'Demo · ' : '') + (actions[op] || 'Management updated'))
      void refresh()
    },
    limits: session.limits,
    restricted: session.restricted,
  }
  const loader = useRef<() => Promise<void>>(async () => {})
  const [lastMove, setLastMove] = useState<{ scope: string; route: string; stack: string }>()
  const activeScope = useRef(scope)
  activeScope.current = scope
  useEffect(() => {
    activeScope.current = scope
    return () => {
      activeScope.current = ''
    }
  }, [scope])
  const call: Call = useCallback(
    async <T,>(op: string, args: Args = {}) => {
      if (demo) return sim(context, op, args) as T
      if (global && /^deploy\.(preview|movePreview|move|save|sync|rollback|remove)$/.test(op)) {
        const preview = op === 'deploy.preview' || op === 'deploy.movePreview'
        try {
          const result = await trackDeployment<T>(
            scope,
            op,
            String(args.name || ''),
            (request) => api<T>('action', { context, op, args: { ...args, _progress: request } }),
            (request) =>
              api<{ phase: string }>('action', { context, op: 'deploy.progress', args: { request } }),
          )
          if (op === 'deploy.move' && activeScope.current === scope) {
            setLastMove({ scope, route: '#/containers/move/' + args.id, stack: String(args.name) })
          }
          return result
        } finally {
          // A quick install can leave the initial page before its preview completes.
          // Refresh even after navigating back to the same URL. Let the original
          // view request its own refresh first when it is still mounted.
          if (!preview) {
            const previous = requestId.current
            window.setTimeout(() => {
              if (activeScope.current === scope && previous === requestId.current) void loader.current()
            }, 0)
          }
        }
      }
      if (op === 'recovery.apply') {
        const job = await api<T & { id: string }>('action', { context, op, args })
        void track(
          scope,
          args.action === 'restore' ? 'recovery.restore' : 'recovery.backup',
          async (progress) => {
            while (activeScope.current === scope) {
              await new Promise((resolve) => window.setTimeout(resolve, 1500))
              const { job: state } = await api<{
                job: { id: string; running: boolean; message: string; error?: boolean } | null
              }>('action', { context, op: 'recovery.job', args: {} })
              if (!state || state.id !== job.id || state.error) throw Error('Check recovery status')
              if (!state.running) {
                if (activeScope.current === scope) void loader.current()
                return
              }
              progress(state.message)
            }
          },
        ).catch(() => {})
        return job
      }
      return await track(scope, op, () => api<T>('action', { context, op, args }))
    },
    [context, demo, sim, scope, global],
  )
  useEffect(() => {
    if (!label || demo || !global || !context || data === blank) return
    let stale = false
    call<{ ids: string[] }>('studio.filter', { label }).then(
      ({ ids }) => {
        if (!stale) setMatches({ key: labelKey, ids })
      },
      () => {
        if (!stale)
          setMatches({ key: labelKey, ids: [], error: 'Filter unavailable. Showing all containers.' })
      },
    )
    return () => {
      stale = true
    }
  }, [call, label, labelKey, data, demo, global, context])
  scopes.set(call, scope)
  const refresh = useCallback(
    async (manual = false) => {
      if (!context) return
      const id = ++requestId.current
      if (manual || data === blank) setLoading(true)
      try {
        const result = await call<Snapshot>('snapshot')
        if (requestId.current !== id) return
        snapshotSet((prev) => {
          if (
            (result.deploymentBusy ||
              result.warnings?.some((w) => w.startsWith('A deployment is running.'))) &&
            prev?.key === context &&
            !me.limits?.[context]
          ) {
            result.deployments = prev.data.deployments
          }
          const metric = usage(result)
          let history: Sample[] = prev?.key === context ? prev.history : result.history || []
          if (demo) history = sampleHistory(result)
          else if (
            !result.warnings?.some((w) => w.startsWith('Metrics:') || w.startsWith('Host information:'))
          )
            history = [
              ...history.filter((s) => s.time > metric.time - 86400 && s.time < metric.time - 4),
              metric,
            ]
          return { key: context, data: result, time: now(), history }
        })
        setProblem('')
      } catch (e) {
        if (id === requestId.current) {
          setProblem((e as Error).message)
          if ((e as Error).name === 'AccessError') {
            snapshotSet(undefined)
            open(undefined)
          }
        }
      } finally {
        if (id === requestId.current) setLoading(false)
      }
    },
    [context, call, data === blank, demo, global],
  )
  loader.current = refresh
  useEffect(() => {
    setProblem('')
    setLoading(false)
    loader.current()
    return () => {
      ++requestId.current
    }
  }, [context])
  // During a transfer Docker replaces the source ID before the destination page opens.
  const moving = hash.startsWith('#/containers/move/')
  useEffect(() => {
    if (!poll || moving) return
    let timeout: number
    let active = true
    function schedule() {
      timeout = window.setTimeout(async () => {
        if (!document.hidden) await loader.current()
        if (active) schedule()
      }, poll * 1000)
    }
    schedule()
    return () => {
      active = false
      clearTimeout(timeout)
    }
  }, [poll, context, moving])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => say(''), 3400)
    return () => clearTimeout(t)
  }, [toast])
  useEffect(() => {
    function navigate() {
      if (guardStackRoute()) return
      setHash(location.hash)
      setMobile(false)
      open(undefined)
      window.scrollTo(0, 0)
    }
    function hotkey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (!document.querySelector('dialog')) open({ op: 'search' })
      }
      if (e.key === 'Escape') setMobile(false)
    }
    window.addEventListener('hashchange', navigate)
    window.addEventListener('keydown', hotkey)
    return () => {
      window.removeEventListener('hashchange', navigate)
      window.removeEventListener('keydown', hotkey)
    }
  }, [global])
  useEffect(() => {
    if (!nested) document.title = page + ' · Zentauri'
  }, [page, nested])
  const go = (p: string, name = '') => {
    filter(name)
    open(undefined)
    location.hash = toHash(p)
    setMobile(false)
  }
  const choose = (env: string) => {
    if (deferStackNavigation(() => choose(env))) return
    setChosen(env)
    go('Dashboard')
  }
  const close = () => open(undefined)
  const done = (msg: string) => {
    close()
    say((demo ? 'Demo · ' : '') + msg)
    refresh()
  }
  const unread = data.events.some((e) => e.time > readAt)
  const current = context ? (demo ? context[0].toUpperCase() + context.slice(1) : context) : 'Select host'
  const name = me.name
  const initials = name
    .split(/[ .@_-]/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .toUpperCase()
  const createPages = Object.keys(creates).filter(
    (p) => (!['Stacks', 'Registries'].includes(p) || global) && (!gitOnly || p !== 'Containers'),
  )
  const activePages =
    Object.keys(creates).includes(page) ||
    ['Update Center', 'Activity', 'Dashboard', 'Host', 'App Store', 'Game servers'].includes(page)
  const connected = data !== blank && !problem
  const storage = page === 'Volumes' && connected && global && admin && !gitOnly && !session.restricted
  const screen = nested && data !== blank ? resourceRoute(hash, data, props) : undefined
  const toList = () => go(page)
  const refreshButton = (
    <IconButton
      className="refresh"
      label="Refresh data"
      disabled={loading}
      onClick={() => {
        refresh(true)
        syncSession()
      }}
    >
      <RefreshCw className={loading ? 'spin' : ''} />
    </IconButton>
  )
  const connect = (
    <button onClick={onConnect}>
      <Plug />
      Connect Docker
    </button>
  )
  const toggle = () => (window.innerWidth < 900 ? setMobile(!mobile) : collapse(!collapsed))
  const notices = data.warnings ?? []
  return (
    <div className={'shell ' + (collapsed ? 'compact ' : '') + (mobile ? 'nav-open' : '')}>
      {mobile && <div className="shade" onClick={() => setMobile(false)} />}
      <aside className="sidebar">
        <div className="brand-row">
          {brand}
          <IconButton label="Close menu" onClick={() => setMobile(false)}>
            <X />
          </IconButton>
        </div>
        <nav>
          {Object.entries(groups).map(([group, items]) => (
            <div key={group} className="nav-group">
              {group === 'Platforms' ? (
                <button
                  className="nav-collapse"
                  aria-expanded={platforms}
                  onClick={() => {
                    localStorage.setItem('zentauri-platforms', platforms ? 'closed' : 'open')
                    expand(!platforms)
                  }}
                >
                  <ChevronDown />
                  <span>Platforms</span>
                </button>
              ) : group !== 'Tools' || global ? (
                <h3>{group}</h3>
              ) : null}
              {items
                .filter(
                  (p) =>
                    allowedPages.includes(p) &&
                    (group !== 'Platforms' || platforms || items.includes(page) || collapsed),
                )
                .map((p) => {
                  const Icon = pages[p]
                  return (
                    <a
                      key={p}
                      href={toHash(p)}
                      className={page === p ? 'selected' : ''}
                      aria-current={page === p ? 'page' : undefined}
                      title={p}
                      onClick={() => {
                        setMobile(false)
                        filter('')
                      }}
                    >
                      <Icon />
                      <span>{p}</span>
                    </a>
                  )
                })}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          {demo && (
            <button onClick={onConnect} title="Connect Docker">
              <Plug />
              <span>Connect Docker</span>
            </button>
          )}
          <button
            aria-current={page === 'Docs' ? 'page' : undefined}
            onClick={() => go('Docs')}
            title="Help & docs"
          >
            <BookOpen />
            <span>Help &amp; docs</span>
          </button>
        </div>
      </aside>
      <div className="workspace">
        <header className="top">
          <div className="top-left">
            <IconButton label="Toggle sidebar" onClick={toggle}>
              <PanelLeft />
            </IconButton>
            <a className="mini-logo" href="#/dashboard" aria-label="Zentauri">
              <img src="/mark.svg" alt="" />
            </a>
            <span className="divider" />
            <Drop
              label="Switch environment"
              right={false}
              className="environment"
              trigger={
                <>
                  <span className={'beacon ' + (connected ? '' : 'offline')} />
                  <span>{current}</span>
                  <ChevronDown />
                </>
              }
            >
              <small>Environments</small>
              {session.contexts.map((env) => (
                <button key={env} onClick={() => choose(env)}>
                  <Server />
                  {env}
                  {env === context && <Check />}
                </button>
              ))}
              <hr />
              {demo ? (
                connect
              ) : (
                <button onClick={() => go('Environments')}>
                  <Server />
                  Manage environments
                </button>
              )}
            </Drop>
            {demo && (
              <button
                className="demo-badge"
                title="Using sample data. Connect your Docker host."
                onClick={onConnect}
              >
                Demo
              </button>
            )}
          </div>
          <div className="top-right">
            <button
              className="open-search"
              aria-label="Search resources"
              onClick={() => open({ op: 'search' })}
            >
              <Search />
              <span>Search resources...</span>
              <kbd>⌘ K</kbd>
            </button>
            <IconButton
              label="Notifications"
              className={'bell ' + (unread ? 'unread' : '')}
              onClick={() => {
                if (!global || demo) markRead(now())
                if (global && !demo) location.hash = '#/operations/notifications'
                else go('Activity')
              }}
            >
              <Bell />
            </IconButton>
            <span className="divider" />
            <Drop
              className="profile"
              label="Account menu"
              trigger={
                <>
                  <span className="avatar">{initials}</span>
                  <ChevronDown />
                </>
              }
            >
              <div className="profile-name">
                {name}
                <small>{global ? 'Administrator' : me.grants[context] || 'No role'}</small>
              </div>
              <hr />
              <button onClick={() => go('Settings')}>
                <Settings />
                Settings
              </button>
              {demo ? (
                connect
              ) : (
                <button onClick={onLogout}>
                  <LogOut />
                  Sign out
                </button>
              )}
            </Drop>
          </div>
        </header>
        <main className="content">
          <VersionsProvider data={data} enabled={global && !demo}>
            {global && !demo && (
              <>
                <TaskIndicator scope={scope} />
                <DeploymentProgress scope={scope} />
              </>
            )}
            <ViewState mode={nested || page === 'Docs' ? 'hidden' : 'visible'}>
              <div className={page === 'Environments' ? 'title-row environment-heading' : 'title-row'}>
                <h1>{agentSetup ? (agentSetup === 'new' ? 'Add environment' : 'Agent connection') : page}</h1>
                <div className="row">
                  {(activePages || page === 'Operations') && (
                    <>
                      {snapshot?.time && (
                        <span className="updated">Updated {ago(snapshot.time).toLowerCase()}</span>
                      )}
                      {refreshButton}
                    </>
                  )}
                  {page === 'Dashboard' && admin && connected && createPages.length > 0 && (
                    <Drop
                      label="Create"
                      className="primary create"
                      trigger={
                        <>
                          <Plus />
                          Create
                          <ChevronDown />
                        </>
                      }
                    >
                      {global && !demo && !gitOnly && !session.changeControl && (
                        <>
                          <button onClick={() => go('App Store')}>
                            <Store />
                            Install an app
                          </button>
                          <button onClick={() => go('Game servers')}>
                            <Gamepad2 />
                            Game server
                          </button>
                        </>
                      )}
                      {createPages.map((p) => {
                        const [op, , label] = creates[p]
                        const Icon = pages[p]
                        return (
                          <button key={op} onClick={() => open({ op })}>
                            <Icon />
                            {label}
                          </button>
                        )
                      })}
                    </Drop>
                  )}
                  {admin && connected && createPages.includes(page) && (
                    <button className="primary" onClick={() => open({ op: creates[page][0] })}>
                      <Plus />
                      {creates[page][2]}
                    </button>
                  )}
                  {page === 'Environments' &&
                    !agentSetup &&
                    (demo ? (
                      connect
                    ) : (
                      <>
                        <button
                          onClick={syncSession}
                          aria-label="Discover contexts"
                          title="Discover contexts"
                        >
                          <RefreshCw />
                          <span>Discover contexts</span>
                        </button>
                        {agentAccess && (
                          <button
                            className="primary"
                            onClick={() => {
                              location.hash = '#/environments?agent=new'
                            }}
                          >
                            <Plus />
                            Add environment
                          </button>
                        )}
                      </>
                    ))}
                </div>
              </div>
            </ViewState>
            {session.maintenance && (
              <div role="status" className="notice">
                Maintenance mode · Changes, deployments and automatic jobs are paused. You can inspect the
                restored workspace.
              </div>
            )}
            {session.discoveryFailed && (
              <div role="alert" className="error">
                Docker contexts are unavailable. Check the server’s Docker CLI and retry discovery under
                Environments.
              </div>
            )}
            {(activePages || page === 'Operations') && problem && (
              <div className="error">
                Could not refresh {context}. {problem}
              </div>
            )}
            {activePages &&
              notices.map((msg, i) => (
                <div className="notice" key={i}>
                  {msg}
                </div>
              ))}
            {page === 'Docs' && (
              <Suspense fallback={<Loading />}>
                <Documentation hash={hash} />
              </Suspense>
            )}
            {nested && (
              <ResourceParent.Provider value={page}>
                {global && !demo && hash.split('?')[0] === '#/settings/network-access' ? (
                  <NetworkAccess call={call} readOnly={!!session.maintenance} close={toList} />
                ) : context && data === blank ? (
                  problem ? null : (
                    <Loading />
                  )
                ) : data.deploymentBusy && !screen && page === 'Stacks' ? (
                  <div className="notice">Deployment in progress. Waiting for stack details…</div>
                ) : storage && !screen ? (
                  <StoragePanel
                    key={context + hash}
                    route={hash}
                    volumes={data.volumes}
                    call={call}
                    demo={demo}
                    refresh={() => void refresh()}
                  />
                ) : screen ? (
                  <ResourceView
                    key={context + hash}
                    dialog={
                      hash === deployHash && appDraft?.scope === scope
                        ? { ...screen, appDraft: appDraft.draft }
                        : screen
                    }
                    call={call}
                    close={toList}
                    done={(message) => {
                      if (location.hash === hash) toList()
                      done(message)
                    }}
                    demo={demo}
                    context={context}
                    onRefresh={() => void refresh()}
                    refresh={refreshButton}
                    {...props}
                  />
                ) : lastMove?.scope === scope && lastMove.route === hash && global ? (
                  <ResourcePage title="Container moved" onClose={toList}>
                    <Empty>
                      Docker replaced this container with a service in {lastMove.stack}.
                      <a className="action-link" href={resourceHash({ op: 'stack', name: lastMove.stack })}>
                        <Layers /> View destination stack
                      </a>
                    </Empty>
                  </ResourcePage>
                ) : (
                  <ResourcePage title="Page unavailable" onClose={toList}>
                    <Empty>
                      This resource or action is no longer available in this environment.
                      <button onClick={toList}>Return to {page}</button>
                    </Empty>
                  </ResourcePage>
                )}
              </ResourceParent.Provider>
            )}
            <ViewState mode={nested ? 'hidden' : 'visible'}>
              {global && !demo && context && page === 'Backups' && (
                <BackupCenter {...{ call, open, context, session, readOnly: !!session.maintenance }} />
              )}
              {global && !demo && context && page === 'Operations' && data === blank && !problem && (
                <div className="panel pad">Loading inventory…</div>
              )}
              {global && !demo && context && page === 'Operations' && data !== blank && (
                <Studio
                  key={context}
                  {...{
                    hash,
                    call,
                    open,
                    context,
                    data,
                    advanced,
                    scope,
                    refresh,
                    read: readAt,
                    ack: markRead,
                  }}
                />
              )}
              {global && !demo && page === 'Settings' && !nested && <NetworkAccessEntry />}
              {global && !demo && context && page === 'Settings' && <LabelRule {...{ label, setLabel }} />}
              {global && !demo && context && page === 'Containers' && label && (
                <p className="notice label-notice">
                  {(matches?.key === labelKey && matches.error) || 'Hidden by label · ' + label}{' '}
                  <a href="#/settings">Edit filter</a>
                </p>
              )}
              {global && !demo && context && connected && (
                <ToolsBar page={page} open={open} readOnly={!advanced} />
              )}
              {page === 'Stacks' && !global && connected && !demo && (
                <MyResources {...{ session, data, context, call, demo }} />
              )}
              {storage && (
                <StoragePanel
                  key={context}
                  volumes={data.volumes}
                  call={call}
                  demo={demo}
                  refresh={() => void refresh()}
                />
              )}
              {activePages &&
                (!context ? (
                  session.contexts.length ? (
                    <Empty>
                      <button onClick={() => go('Environments')}>Select an environment</button>
                    </Empty>
                  ) : session.discoveryFailed ? null : (
                    <Empty>No environments assigned. Contact a workspace administrator.</Empty>
                  )
                ) : data === blank ? (
                  loading ? (
                    <Loading />
                  ) : null
                ) : page === 'Dashboard' ? (
                  <>
                    <Dashboard data={data} history={snapshot?.history || []} go={go} />
                    {global && !demo && <OverviewTools {...{ data, call, open, context }} />}
                    <Containers {...props} all={() => go('Containers')} />
                  </>
                ) : page === 'Update Center' ? (
                  session.maintenance ? (
                    <Empty>Image checks are paused during maintenance.</Empty>
                  ) : (
                    <Updates
                      controller={agentAccess && context === 'default'}
                      key={context}
                      call={call}
                      data={data}
                      open={open}
                      demo={demo}
                      advanced={advanced}
                    />
                  )
                ) : page === 'App Store' ? (
                  <Suspense fallback={<Loading />}>
                    <QuickApps
                      editStack={(draft) => {
                        setAppDraft({ scope, draft })
                        location.hash = deployHash
                      }}
                      key={context}
                      {...{ call, data, session, connected }}
                      refresh={() => refresh(true)}
                    />
                  </Suspense>
                ) : page === 'Game servers' ? (
                  <Suspense fallback={<Loading />}>
                    <GameServers
                      hash={hash}
                      key={context}
                      {...{ call, data, session, connected }}
                      refresh={() => refresh(true)}
                    />
                  </Suspense>
                ) : page === 'Host' ? (
                  <HostPage data={data} call={call} demo={demo} />
                ) : page === 'Activity' ? (
                  <Events
                    key={scope}
                    data={data}
                    readable={props.readable}
                    clear={
                      global && !demo && !session.maintenance && connected
                        ? async () => {
                            await call('activity.clear', { confirm: true })
                            if (scope === activeScope.current) await refresh(true)
                          }
                        : undefined
                    }
                  />
                ) : page === 'Containers' ? (
                  <Containers {...props} />
                ) : (
                  <Inventory
                    demo={demo}
                    key={context + page + filterByName}
                    {...props}
                    call={call}
                    refresh={() => void refresh(true)}
                    page={page}
                    query={filterByName}
                  />
                ))}
              {global &&
                page === 'Swarm' &&
                (context ? (
                  <Swarm
                    key={context}
                    call={call}
                    demo={demo}
                    readOnly={
                      !!(
                        session.maintenance ||
                        gitOnly ||
                        session.restricted ||
                        session.registries ||
                        session.limits
                      )
                    }
                  />
                ) : (
                  <Empty>Choose a Docker environment first.</Empty>
                ))}
              {global && page === 'Kubernetes' && (
                <Kubernetes
                  call={call}
                  demo={demo}
                  readOnly={
                    !!(
                      session.maintenance ||
                      gitOnly ||
                      session.restricted ||
                      session.registries ||
                      session.limits
                    )
                  }
                />
              )}
              {global && page === 'Governance' && (
                <Governance
                  hash={hash}
                  key={context}
                  call={call}
                  contexts={session.contexts}
                  context={context}
                  demo={demo}
                  gitOnly={!!gitOnly}
                />
              )}
              {page === 'Environments' && (
                <Fleet
                  session={session}
                  current={context}
                  switchTo={choose}
                  demo={demo}
                  sim={sim}
                  call={agentAccess ? call : undefined}
                  setup={agentSetup}
                  onSync={(removed) => {
                    if (removed === context) setChosen('default')
                    syncSession()
                  }}
                />
              )}
              {page === 'Settings' && (
                <>
                  <AccountSecurity {...{ session, call, demo }} />
                  {!demo && <GitCredentials {...{ call, global }} />}
                  <PolicySummary session={session} context={context} demo={demo} />
                  {global && <Restore session={session} demo={demo} call={call} />}
                  <section className="panel pad col">
                    <h2>Preferences</h2>
                    <label>
                      Auto-refresh
                      <select
                        value={poll}
                        onChange={(e) => {
                          localStorage.setItem('zentauri-poll', e.target.value)
                          setPoll(Number(e.target.value))
                        }}
                      >
                        {[0, 5, 15, 30, 60, 120].map((v) => (
                          <option key={v} value={v}>
                            {v ? v + ' seconds' : 'Off'}
                          </option>
                        ))}
                      </select>
                    </label>
                    <small>
                      This preference applies to this browser. The server keeps up to 24 hours of readings
                      collected during workspace refreshes.
                    </small>
                  </section>
                  <section className="panel pad col">
                    <h2>{current}</h2>
                    <dl>
                      {Object.entries({
                        Server: data.host.name,
                        'Docker Engine': data.host.version,
                        OS: data.host.os,
                        Architecture: data.host.arch,
                        CPUs: data.host.cpus,
                        'Background monitoring': session.maintenance
                          ? 'Paused'
                          : session.monitored?.includes(context)
                            ? 'Enabled'
                            : 'Off',
                        Memory: bytes(data.host.memory),
                        Deployments: session.changeControl
                          ? 'Approved Git commits only'
                          : gitOnly
                            ? 'Git only'
                            : 'Compose editor and Git',
                        'CPU and memory limits': session.limits ? 'Required' : 'Optional',
                        'Compose restrictions': session.restricted ? 'Enabled' : 'Off',
                        'Allowed registries': session.registries || 'All',
                      }).map(([k, v]) => (
                        <div key={k}>
                          <dt>{k}</dt>
                          <dd>{v || '—'}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                  {!demo && !session.maintenance && !me.provider && !session.sso && <Tokens call={call} />}
                  {global && !demo && !session.maintenance && <Channels call={call} />}
                  {global && !demo && (
                    <ConfigBackup call={call} demo={demo} maintenance={session.maintenance} />
                  )}
                  <section className="panel pad col">
                    <h2>{demo ? 'Demo workspace' : name}</h2>
                    {demo ? (
                      <>
                        <p className="muted">
                          All data and changes in the demo are local to this tab. The demo never sends
                          commands to Docker.
                        </p>
                        <div className="row">
                          {connect}
                          <button
                            onClick={() => {
                              location.hash = toHash('Dashboard')
                              location.reload()
                            }}
                          >
                            Reset demo
                          </button>
                        </div>
                      </>
                    ) : (
                      <button onClick={onLogout}>Sign out</button>
                    )}
                  </section>
                </>
              )}
              {global &&
                !demo &&
                !session.maintenance &&
                context &&
                page === 'Users & teams' &&
                hash.split('?')[0] === toHash(page) &&
                data !== blank && (
                  <>
                    <ResourceAccess {...{ session, data, context, call, demo }} />
                    <Scopes session={session} key={context} context={context} data={data} call={call} />
                  </>
                )}
              {global && ['Audit log', 'Users & teams'].includes(page) && (
                <AccessPage
                  hash={hash}
                  audit={page === 'Audit log'}
                  contexts={session.contexts}
                  call={call}
                  refresh={page === 'Audit log' ? () => void refresh() : syncSession}
                  me={name}
                  demo={demo}
                />
              )}
            </ViewState>
          </VersionsProvider>
        </main>
      </div>
      {dialog &&
        (dialog.op === 'search' ? (
          <Palette data={data} names={allowedPages} close={close} go={go} open={open} />
        ) : (
          <ResourceView
            key={context + dialog.op + (dialog.name || dialog.container?.id || '')}
            dialog={dialog}
            call={call}
            close={close}
            done={(message) => {
              if (nested && dialog.op === 'container.remove') toList()
              done(message)
            }}
            demo={demo}
            context={context}
            {...props}
          />
        ))}
      {toast && (
        <div className="toast" role="status">
          <CheckCircle2 />
          {toast}
          <IconButton label="Dismiss" onClick={() => say('')}>
            <X />
          </IconButton>
        </div>
      )}
    </div>
  )
}

function Palette({
  data,
  names,
  close,
  go,
  open,
}: {
  data: Snapshot
  names: string[]
  close: () => void
  go: (p: string, name?: string) => void
  open: Open
}) {
  const [q, set] = useState('')
  const [pos, move] = useState(0)
  const list = [
    ...names.map((p) => ({ name: p, group: 'Pages', icon: pages[p], action: () => go(p) })),
    ...data.containers.map((container) => ({
      name: container.name,
      group: 'Containers',
      icon: Box,
      action: () => open({ op: 'detail', container }),
    })),
    ...stackNames(data).map((name) => ({
      name,
      group: 'Stacks',
      icon: Layers,
      action: () => open({ op: 'stack', name }),
    })),
    ...(['Images', 'Networks', 'Volumes'] as const).flatMap((group) =>
      data[group === 'Images' ? 'images' : group === 'Networks' ? 'networks' : 'volumes'].map((item) => ({
        name: item.name,
        group,
        icon: pages[group],
        action: () => open({ op: 'resource.' + group.toLowerCase(), name: item.name }),
      })),
    ),
  ]
    .filter((r) => (r.name + ' ' + r.group).toLowerCase().includes(q.toLowerCase().trim()))
    .slice(0, 50)
  useEffect(() => {
    document.querySelector('.palette .active')?.scrollIntoView({ block: 'nearest' })
  }, [pos])
  return (
    <Modal title="Search resources" onClose={close}>
      <div className="col">
        <input
          autoFocus
          value={q}
          placeholder="Find a container, stack or page…"
          onChange={(e) => {
            set(e.target.value)
            move(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') list[pos]?.action()
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              move(Math.max(0, Math.min(list.length - 1, pos + (e.key === 'ArrowDown' ? 1 : -1))))
            }
          }}
        />
        <div className="palette">
          {list.map(({ name, icon: Icon, action, group }, i) => (
            <button key={i} onClick={action} className={i === pos ? 'active' : ''}>
              <Icon />
              <span>{name}</span>
              <small>{group}</small>
            </button>
          ))}
          {!list.length && <Empty>No results found</Empty>}
        </div>
      </div>
    </Modal>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
