import { WorkspaceSettings, defaults6, simplePages } from './Workspace6'
import { Devices, PasskeyLogin, NewDeviceNotice } from './SecurityCenter'
import { AccountSecurity, ResourceAccess, MyResources, OAuthButton } from './AccountSecurity'
import { GitCredentials } from './GitCredentials'
import { VersionsProvider } from './VersionBadge'
import { emptyLayout, organize, SidebarEditor, Split } from './WorkspaceTools'
const Home = lazy(() => import('./Home').then((m) => ({ default: m.Home })))
import { Logs, Columns2, House } from 'lucide-react'
import { ContainerTabs, Launcher, TerminalDock } from './Desktop'
import { tr, language, chooseLanguage, initLocale } from './locale'
import { PanelsTopLeft, TerminalSquare } from 'lucide-react'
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
const Updates = lazy(() => import('./Updates').then((mod) => ({ default: mod.Updates })))
import { ToolsBar } from './Local'
const StoragePanel = lazy(() => import('./Storage').then((mod) => ({ default: mod.StoragePanel })))
const Governance = lazy(() => import('./Governance').then((mod) => ({ default: mod.Governance })))
const Kubernetes = lazy(() => import('./Kubernetes').then((mod) => ({ default: mod.Kubernetes })))
const Fleet = lazy(() => import('./Fleet').then((mod) => ({ default: mod.Fleet })))
const Swarm = lazy(() => import('./Swarm').then((mod) => ({ default: mod.Swarm })))
const AccessPage = lazy(() => import('./Access').then((mod) => ({ default: mod.AccessPage })))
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
import './workbench.css'
import './workspace.css'
import { Recent, Undo } from './Everyday'
import { usePreference } from './ListViews'
import { Wrench, HardDriveDownload } from 'lucide-react'
import { track, trackDeployment, scopes } from './tasks'
import { DeploymentProgress } from './DeploymentProgress'
import { Studio, OverviewTools, LabelRule, TaskIndicator } from './Studio'
const BackupCenter = lazy(() => import('./BackupCenter').then((mod) => ({ default: mod.BackupCenter })))
import { NetworkAccess, NetworkAccessEntry } from './NetworkAccess.tsx'
import { ResourcePage, ResourceParent } from './ResourcePage'
import type { EditorDraft } from './quickInstall'
import { resourceHash, resourceRoute } from './resourceRoutes'

import { InstallApp } from './InstallApp'
const Sites = lazy(() => import('./Sites').then((mod) => ({ default: mod.Sites })))
import { ChartNoAxesCombined, Globe2 } from 'lucide-react'
const Applications = lazy(() => import('./Applications').then((m) => ({ default: m.Applications })))
const Resilience = lazy(() => import('./Resilience').then((m) => ({ default: m.Resilience })))
const AutomationStudio = lazy(() =>
  import('./AutomationStudio').then((m) => ({ default: m.AutomationStudio })),
)
const HostManager = lazy(() => import('./ControlCenter').then((m) => ({ default: m.HostManager })))
const NetworkCenter = lazy(() => import('./ControlCenter').then((m) => ({ default: m.NetworkCenter })))
const Cleaner = lazy(() => import('./Clean6').then((m) => ({ default: m.Cleaner })))
const Runtime6 = lazy(() => import('./Runtime6').then((m) => ({ default: m.Runtime6 })))
const DatabaseCenter = lazy(() => import('./Data6').then((m) => ({ default: m.DatabaseCenter })))
const MonitoringPro = lazy(() => import('./Infra6').then((m) => ({ default: m.MonitoringPro })))
const UpdatePro = lazy(() => import('./Infra6').then((m) => ({ default: m.UpdatePro })))
const Homelab = lazy(() => import('./Infra6').then((m) => ({ default: m.Homelab })))
const MigrationCenter = lazy(() => import('./Data6').then((m) => ({ default: m.MigrationCenter })))
const Assistant6 = lazy(() => import('./Assist6').then((m) => ({ default: m.Assistant6 })))
const Extensions6 = lazy(() => import('./Assist6').then((m) => ({ default: m.Extensions6 })))
const Marketplace = lazy(() => import('./Marketplace').then((m) => ({ default: m.Marketplace })))
const GamePortal = lazy(() => import('./GamePortal').then((m) => ({ default: m.GamePortal })))
const PublicPortal = lazy(() => import('./Portal').then((m) => ({ default: m.PublicPortal })))
const Files = lazy(() => import('./ReviewCenter').then((m) => ({ default: m.Files })))
const Doctor = lazy(() => import('./ReviewCenter').then((m) => ({ default: m.Doctor })))
const Workbench = lazy(() => import('./Workbench'))
const Insights = lazy(() => import('./HostInsights'))
const QuickApps = lazy(() => import('./QuickApps'))
const GameServers = lazy(() => import('./GameServers'))
const Documentation = lazy(() => import('./Docs').then((m) => ({ default: m.Docs })))
const pages: Record<string, LucideIcon> = {
  Docs: BookOpen,
  Dashboard: LayoutDashboard,
  Home: House,
  Launcher: PanelsTopLeft,
  Compare: Columns2,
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
  Workbench: Workflow,
  Files: HardDriveDownload,
  Diagnostics: Activity,
  Applications: PanelsTopLeft,
  Recovery: HardDriveDownload,
  'Network Center': Network,
  'Host Manager': Server,
  'Automation Studio': Workflow,
  Marketplace: Store,
  'Storage cleaner': HardDriveDownload,
  'Game lab': Gamepad2,
  'Database Center': Database,
  'Monitoring Pro': Activity,
  'Update lab': CircleArrowUp,
  Homelab: Server,
  'Migration Center': HardDriveDownload,
  'Zentauri AI': PanelsTopLeft,
  Extensions: Box,

  Insights: ChartNoAxesCombined,
  'App proxy': Globe2,
  Backups: HardDriveDownload,
  'App Store': Store,
  'Game servers': Gamepad2,
  Governance: ShieldCheck,
  'Users & teams': UsersRound,
  'Audit log': ClipboardList,
  Settings,
}
const groups: Record<string, string[]> = {
  Workspace: [
    'Dashboard',
    'Home',
    'Launcher',
    'Applications',
    'Compare',
    'Containers',
    'Stacks',
    'Images',
    'Volumes',
    'Networks',
    'Activity',
    'Host',
  ],
  Tools: [
    'App Store',
    'Game servers',
    'Game lab',
    'Marketplace',
    'App proxy',
    'Automation Studio',
    'Workbench',
    'Zentauri AI',
    'Extensions',
  ],
  'Data & recovery': [
    'Files',
    'Database Center',
    'Storage cleaner',
    'Backups',
    'Recovery',
    'Migration Center',
  ],
  'Host & operations': [
    'Insights',
    'Monitoring Pro',
    'Diagnostics',
    'Network Center',
    'Host Manager',
    'Homelab',
    'Operations',
    'Update Center',
    'Update lab',
    'Registries',
  ],
  Platforms: ['Environments', 'Swarm', 'Kubernetes'],
  Administration: ['Users & teams', 'Governance', 'Audit log', 'Settings'],
}
const management = [
  'App Store',
  'Game servers',
  'Operations',
  'App proxy',
  'Insights',
  'Workbench',
  'Files',
  'Diagnostics',
  'Applications',
  'Network Center',
  'Automation Studio',
  'Recovery',
  'Host Manager',
  'Marketplace',
  'Storage cleaner',
  'Game lab',
  'Database Center',
  'Monitoring Pro',
  'Update lab',
  'Homelab',
  'Migration Center',
  'Zentauri AI',
  'Extensions',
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
                {!setup && !(session.directory && directory) && (
                  <label>
                    Authenticator or recovery code
                    <input name="otp" type="password" autoComplete="one-time-code" placeholder="If enabled" />
                  </label>
                )}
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
          {!setup && !session.maintenance && <PasskeyLogin complete={login} />}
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
  const localTools = !!agentAccess && context === 'default'
  const allowedPages = Object.keys(pages).filter(
    (p) =>
      (localTools ||
        ![
          'App proxy',
          'Insights',
          'Workbench',
          'Files',
          'Diagnostics',
          'Applications',
          'Network Center',
          'Automation Studio',
          'Recovery',
          'Host Manager',
          'Marketplace',
          'Storage cleaner',
          'Game lab',
          'Database Center',
          'Monitoring Pro',
          'Update lab',
          'Homelab',
          'Migration Center',
          'Zentauri AI',
          'Extensions',
        ].includes(p)) &&
      (!demo || !['Operations', 'Backups', 'Game servers', 'App Store'].includes(p)) &&
      (me.admin || !management.includes(p)),
  )
  const [hash, setHash] = useState(location.hash)
  const page =
    allowedPages.find((p) => toHash(p) === hash.split('?')[0].split('/').slice(0, 2).join('/')) || 'Dashboard'
  const nested =
    ![
      'Docs',
      'Governance',
      'Users & teams',
      'Operations',
      'Backups',
      'Game servers',
      'Game lab',
      'Monitoring Pro',
    ].includes(page) && hash.startsWith(toHash(page) + '/')
  const agentSetup =
    agentAccess && page === 'Environments'
      ? new URLSearchParams(hash.split('?')[1]).get('agent') || undefined
      : undefined
  const [dock, setDock] = useState<'closed' | 'open' | 'hidden'>('closed')
  const terminalAllowed = advanced && (session.exec ?? true)
  useEffect(() => {
    setDock('closed')
  }, [context, terminalAllowed])
  const [dialog, setDialog] = useState<DialogState>()
  const scope = (demo ? 'demo' : me.name) + ':' + context
  useEffect(() => {
    if (!demo && !session.maintenance && !location.hash) {
      let live = true
      void api<{ layout?: { start: boolean } }>('portal', { method: 'load', context })
        .then((r) => {
          if (live && r.layout?.start && !location.hash) location.replace('#/home')
        })
        .catch(() => {})
      return () => {
        live = false
      }
    }
    try {
      if (!location.hash && JSON.parse(localStorage.getItem('zentauri:ui:' + scope + ':home4') || '{}').start)
        location.replace('#/home')
    } catch {}
  }, [scope])
  // Generated credentials stay in memory and never enter the URL or browser storage.
  const [workspace, setWorkspace] = usePreference(scope + ':workspace6', defaults6)
  useEffect(() => {
    document.documentElement.dataset.contrast = workspace.highContrast ? 'high' : 'normal'
    return () => {
      delete document.documentElement.dataset.contrast
    }
  }, [workspace.highContrast])
  const [layout, saveLayout] = usePreference(scope + ':nav4', emptyLayout)
  const [dockType, selectDock] = useState<'logs' | 'terminal'>('terminal')
  const [appDraft, setAppDraft] = useState<{ scope: string; draft: EditorDraft }>()
  const deployHash = resourceHash({ op: 'deploy.save' })!
  const open = useCallback(
    (target?: DialogState) => {
      const next = target && resourceHash(target, advanced)
      if (next === deployHash && target?.appDraft && advanced) setAppDraft({ scope, draft: target.appDraft })
      setDialog(next ? undefined : target)
      if (next) location.hash = next
    },
    [advanced, deployHash, scope],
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
      if (op === 'recovery.apply' || op === 'archives.run') {
        const job = await api<T & { id: string }>('action', { context, op, args })
        void track(
          scope,
          op === 'archives.run'
            ? 'archives.run'
            : args.action === 'restore'
              ? 'recovery.restore'
              : 'recovery.backup',
          async (progress) => {
            while (activeScope.current === scope) {
              await new Promise((resolve) => window.setTimeout(resolve, 1500))
              const { job: state } = await api<{
                job: { id: string; running: boolean; message: string; error?: boolean } | null
              }>('action', { context, op: op === 'archives.run' ? 'archives.job' : 'recovery.job', args: {} })
              if (!state || state.id !== job.id || state.error)
                throw Error(op === 'archives.run' ? 'Check archive status' : 'Check recovery status')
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
    if (!poll || moving || !localTools || typeof EventSource === 'undefined') return
    const source = new EventSource('/api/live')
    let last = 0
    source.onmessage = () => {
      if (!document.hidden && Date.now() - last >= 2500) {
        last = Date.now()
        void loader.current()
      }
    }
    source.onerror = () => source.close()
    return () => source.close()
  }, [poll, moving, localTools, scope])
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
      if (/^#\/(portal|status|play)(?:[/?]|$)/.test(location.hash)) return location.reload()
      if (guardStackRoute()) return
      setHash(location.hash)
      setMobile(false)
      open(undefined)
      window.scrollTo(0, 0)
    }
    function hotkey(e: KeyboardEvent) {
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        !e.repeat &&
        !document.querySelector('dialog,[popover]:popover-open') &&
        !(
          e.target instanceof Element &&
          e.target.closest('input,textarea,select,[contenteditable=true],.xterm')
        )
      ) {
        const p = Object.entries(workspace.keys).find(([, letter]) => letter === e.key.toLowerCase())?.[0]
        if (p) {
          e.preventDefault()
          if (p === 'Command palette') open({ op: 'search' })
          else if (allowedPages.includes(p)) location.hash = toHash(p)
          return
        }
      }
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
  }, [global, workspace, context, localTools])
  useEffect(() => {
    if (!nested) document.title = tr(page) + ' · Zentauri'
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
    [
      'Update Center',
      'Activity',
      'Dashboard',
      'Launcher',
      'Compare',
      'Host',
      'App Store',
      'Game servers',
    ].includes(page)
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
  if (page === 'Home')
    return (
      <Suspense fallback={<Loading />}>
        <Home
          key={scope}
          {...{ scope, call, data, problem, connected }}
          logout={demo ? onConnect : onLogout}
          demo={demo}
          tools={localTools}
          local={!demo && context === 'default'}
        />
      </Suspense>
    )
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
          {Object.entries(
            organize(
              groups,
              layout,
              workspace.simple
                ? allowedPages.filter((p) => simplePages.includes(p) || p === page)
                : allowedPages,
            ).visible,
          ).map(([group, items]) => (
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
                <h3>{tr(group)}</h3>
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
                      title={tr(p)}
                      onClick={() => {
                        setMobile(false)
                        filter('')
                      }}
                    >
                      <Icon />
                      <span>{tr(p)}</span>
                    </a>
                  )
                })}
            </div>
          ))}
          <Recent key={scope} {...{ scope, hash, data }} />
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
            <span>{tr('Help & docs')}</span>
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
            {!demo && (operator || global) && (
              <IconButton
                label="Docked logs"
                onClick={() => {
                  selectDock('logs')
                  setDock(dockType === 'logs' && dock === 'open' ? 'hidden' : 'open')
                }}
              >
                <Logs />
              </IconButton>
            )}
            {terminalAllowed && (
              <IconButton
                label="Docked terminal"
                onClick={() => {
                  selectDock('terminal')
                  setDock(dockType === 'terminal' && dock === 'open' ? 'hidden' : 'open')
                }}
              >
                <TerminalSquare />
              </IconButton>
            )}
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
        {connected && <ContainerTabs key={scope} {...{ data, scope, hash }} />}
        <main className="content">
          <Suspense fallback={<Loading />}>
            <VersionsProvider data={data} enabled={global && !demo}>
              {global && !demo && (
                <>
                  <TaskIndicator scope={scope} />
                  <DeploymentProgress scope={scope} />
                </>
              )}
              <ViewState mode={nested || page === 'Docs' ? 'hidden' : 'visible'}>
                <div className={page === 'Environments' ? 'title-row environment-heading' : 'title-row'}>
                  <h1>
                    {agentSetup ? (agentSetup === 'new' ? 'Add environment' : 'Agent connection') : tr(page)}
                  </h1>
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
              {!demo && !session.maintenance && <NewDeviceNotice />}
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
                    <NetworkAccess
                      proxyAvailable={localTools}
                      call={call}
                      readOnly={!!session.maintenance}
                      close={toList}
                    />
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
                {localTools && page === 'App proxy' && <Sites call={call} />}
                {localTools && page === 'Workbench' && (
                  <Suspense fallback={<Loading />}>
                    {connected ? (
                      <Workbench
                        key={scope}
                        {...{ call, data, open, scope, hash }}
                        refresh={() => void refresh()}
                      />
                    ) : problem ? (
                      <Empty>{problem}</Empty>
                    ) : (
                      <Loading />
                    )}
                  </Suspense>
                )}
                {localTools &&
                  [
                    'Applications',
                    'Network Center',
                    'Automation Studio',
                    'Recovery',
                    'Host Manager',
                    'Marketplace',
                    'Storage cleaner',
                    'Game lab',
                    'Database Center',
                    'Monitoring Pro',
                    'Update lab',
                    'Homelab',
                    'Migration Center',
                    'Zentauri AI',
                    'Extensions',
                  ].includes(page) &&
                  (!connected ? (
                    <Empty>{problem || 'Reading Docker inventory…'}</Empty>
                  ) : (
                    <Suspense fallback={<Loading />}>
                      {page === 'Applications' && (
                        <Applications
                          key={scope + hash}
                          {...{ data, call, scope, hash }}
                          membership={props.membership}
                          refresh={async () => {
                            await refresh()
                          }}
                        />
                      )}
                      {page === 'Recovery' && <Resilience key={scope} {...{ data, call, hash }} />}
                      {page === 'Automation Studio' && <AutomationStudio key={scope} {...{ data, call }} />}
                      {page === 'Network Center' && <NetworkCenter key={scope} {...{ data, call }} />}
                      {page === 'Host Manager' && (
                        <HostManager key={scope} {...{ data, call }} refresh={() => void refresh()} />
                      )}
                      {page === 'Storage cleaner' && <Cleaner key={scope} {...{ call, data, hash }} />}
                      {page === 'Game lab' && (
                        <Runtime6
                          key={scope}
                          {...{ call, data, hash }}
                          editStack={(appDraft: EditorDraft) => open({ op: 'deploy.save', appDraft })}
                        />
                      )}
                      {page === 'Database Center' && <DatabaseCenter key={scope} {...{ call, data, hash }} />}
                      {page === 'Monitoring Pro' && <MonitoringPro key={scope} {...{ call, data, hash }} />}
                      {page === 'Update lab' && <UpdatePro key={scope} {...{ call, data, hash }} />}
                      {page === 'Homelab' && <Homelab key={scope} {...{ call, data, hash }} />}
                      {page === 'Migration Center' && (
                        <MigrationCenter key={scope} {...{ call, data, hash }} />
                      )}
                      {page === 'Zentauri AI' && (
                        <Assistant6
                          key={scope}
                          {...{ call, data, hash }}
                          editStack={(appDraft: EditorDraft) => open({ op: 'deploy.save', appDraft })}
                        />
                      )}
                      {page === 'Extensions' && (
                        <Extensions6
                          key={scope}
                          {...{ call, data, hash }}
                          editStack={(appDraft: EditorDraft) => open({ op: 'deploy.save', appDraft })}
                        />
                      )}
                      {page === 'Marketplace' && (
                        <Marketplace
                          key={scope}
                          {...{ data, call }}
                          editStack={(appDraft) => open({ op: 'deploy.save', appDraft })}
                        />
                      )}
                    </Suspense>
                  ))}
                {localTools && connected && page === 'Files' && (
                  <Files key={scope} {...{ data, call, hash }} />
                )}
                {localTools && connected && page === 'Diagnostics' && (
                  <Doctor key={hash} {...{ data, call, hash }} />
                )}
                {localTools && page === 'Insights' && (
                  <Suspense fallback={<Loading />}>
                    <Insights call={call} hash={hash} />
                  </Suspense>
                )}
                {global && !demo && page === 'Settings' && !nested && <NetworkAccessEntry />}
                {!demo && page === 'Settings' && !nested && <InstallApp />}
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
                  ) : page === 'Compare' ? (
                    <Split
                      key={scope + hash}
                      {...{ data, call, hash, advanced }}
                      refresh={() => void refresh()}
                    />
                  ) : page === 'Launcher' ? (
                    <Launcher key={scope} data={data} scope={scope} local={!demo && context === 'default'} />
                  ) : page === 'Dashboard' ? (
                    <>
                      <Dashboard
                        context={context}
                        call={global && !demo && connected ? call : undefined}
                        data={data}
                        history={snapshot?.history || []}
                        go={go}
                        scope={scope}
                        tools={global && !demo && <OverviewTools {...{ data, call, open, context }} />}
                        containers={<Containers {...props} all={() => go('Containers')} />}
                      />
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
                        context={context}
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
                        context={context}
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
                    <WorkspaceSettings settings={workspace} save={setWorkspace} pages={allowedPages} />
                    <SidebarEditor prefs={layout} save={saveLayout} groups={groups} allowed={allowedPages} />
                    <AccountSecurity {...{ session, call, demo }} />
                    {!demo && !session.maintenance && (
                      <Devices advanced={!!advanced} call={call} data={data} local={localTools} />
                    )}
                    {!demo && <GitCredentials {...{ call, global }} />}
                    <PolicySummary session={session} context={context} demo={demo} />
                    {global && <Restore session={session} demo={demo} call={call} />}
                    <section className="panel pad col">
                      <h2>Preferences</h2>
                      <label>
                        Language
                        <select value={language} onChange={(e) => chooseLanguage(e.target.value)}>
                          <option value="en">English</option>
                          <option value="de">Deutsch</option>
                        </select>
                      </label>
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
          </Suspense>
        </main>
        {(dockType === 'logs' ? !demo && (operator || global) : terminalAllowed) &&
          connected &&
          dock !== 'closed' && (
            <TerminalDock
              call={call}
              logs={dockType === 'logs'}
              key={scope + dockType}
              {...{ data, context }}
              close={() => setDock('closed')}
              hidden={dock === 'hidden'}
              minimize={() => setDock(dock === 'open' ? 'hidden' : 'open')}
            />
          )}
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
      <Undo scope={scope} key={scope} />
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
    ...names.map((p) => ({ name: tr(p), group: tr('Pages'), icon: pages[p], action: () => go(p) })),
    ...(names.includes('Workbench')
      ? Object.entries({
          import: 'Docker run',
          migration: 'Move storage',
          ports: 'Ports',
          links: 'Dependencies',
          rules: 'Uptime & rules',
          crash: 'Crash report',
          forecast: 'Capacity',
          logs: 'Log explorer',
        }).map(([view, label]) => ({
          name: tr(label),
          icon: Workflow,
          group: tr('Workbench'),
          action: () => {
            close()
            location.hash = '#/workbench?view=' + view
          },
        }))
      : []),
    ...data.containers.map((container) => ({
      name: container.name,
      group: 'Containers',
      icon: Box,
      action: () => open({ op: 'detail', container }),
    })),
    ...data.containers.map((container) => ({
      name: tr('Logs') + ' · ' + container.name,
      group: tr('Containers'),
      icon: ClipboardList,
      action: () => open({ op: 'detail', container, tab: 'Logs' }),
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
void initLocale().finally(() =>
  createRoot(document.getElementById('root')!).render(
    <Suspense fallback={<Loading />}>
      {/^#\/play\//.test(location.hash) ? (
        <GamePortal />
      ) : /^#\/(portal|status)(?:[/?]|$)/.test(location.hash) ? (
        <PublicPortal />
      ) : (
        <App />
      )}
    </Suspense>,
  ),
)
