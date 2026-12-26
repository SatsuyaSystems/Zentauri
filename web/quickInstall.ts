import { portBindings } from './insights.ts'
import { stackNames, type Snapshot, type Session } from './model.ts'
import { appDirectory, catalog, generateTemplate, type BuiltIn } from './stackCatalog.ts'
import type { Reviewed } from './StackReview'
import type { Call } from './Resources'

export type QuickSettings = {
  name: string
  port: string
  memory: string
  cpus: string
  address: string
  tag: string
  restart: string
  storage: 'folder' | 'custom' | 'volume'
  path: string
  environment: string
}
export type EditorDraft = { name: string; yaml: string; env: string }

type Profile = {
  description: string
  hint: string
  account?: string
  web?: boolean
  memory: number
  cpus?: number
}
export const profiles: Record<BuiltIn['name'], Profile> = {
  MongoDB: {
    description: 'Store and query JSON-like documents.',
    account: 'root',
    memory: 1024,
    hint: 'Choose admin as the authentication database in your MongoDB client.',
  },
  PostgreSQL: {
    description: 'Run a relational database for your applications.',
    account: 'postgres',
    memory: 512,
    hint: 'Connect to the postgres database using your SQL client.',
  },
  Nginx: {
    description: 'Serve static files from a read-only directory.',
    web: true,
    memory: 128,
    cpus: 0.5,
    hint: 'Nginx serves the site read-only. Edit index.html in the data directory.',
  },
  MariaDB: {
    description: 'Start a MySQL-compatible SQL database.',
    account: 'root',
    memory: 512,
    hint: 'Connect with a MySQL-compatible client. Create a separate account for your application.',
  },
  Redis: {
    description: 'Cache application data with append-only persistence.',
    account: 'default',
    memory: 256,
    hint: 'Use the default user and the generated password in your Redis client.',
  },
  Valkey: {
    description: 'Store fast-changing data in a persistent key-value store.',
    account: 'default',
    memory: 256,
    hint: 'Use the default user and the generated password in your Valkey client.',
  },
  Grafana: {
    description: 'Build dashboards from your metrics and logs.',
    account: 'admin',
    web: true,
    memory: 512,
    hint: 'Sign in with the generated password to add your first data source.',
  },
  'Uptime Kuma': {
    description: 'Monitor service availability and response times.',
    web: true,
    memory: 512,
    hint: 'Open the local setup page and create the administrator account before sharing access.',
  },
  Ollama: {
    description: 'Run local language models through an HTTP API.',
    memory: 8192,
    cpus: 4,
    hint: 'This CPU-only installation starts with no models. Use the Ollama client to download one.',
  },
}
export const quickApps = Object.keys(profiles).map((name) => catalog.find((app) => app.name === name)!)
export const appSlug = (app: BuiltIn) => app.name.toLowerCase().replaceAll(' ', '-')

export function installBlock(session: Session, connected: boolean, data: Snapshot) {
  if (!connected) return 'Reconnect to Docker before installing an app.'
  if (session.maintenance) return 'Installation is paused during maintenance.'
  if (session.gitOnly || session.changeControl) return 'This host only allows Git deployments.'
  if (data.deploymentBusy) return 'Another deployment is in progress.'
  return ''
}

function taken(app: BuiltIn, data: Snapshot) {
  return new Set([
    ...stackNames(data),
    ...data.containers.flatMap((c) => [
      c.name,
      c.swarmStack,
      ...['-', '_'].flatMap((sep) => {
        const suffix = sep + app.service + sep + '1'
        return c.name.endsWith(suffix) ? [c.name.slice(0, -suffix.length)] : []
      }),
    ]),
    ...data.networks.filter((n) => n.name.endsWith('_default')).map((n) => n.name.slice(0, -8)),
  ])
}

export function quickDefaults(app: BuiltIn, data: Snapshot, limits = false): QuickSettings {
  const busy = taken(app, data)
  const base = appSlug(app)
  let name = base
  for (let i = 2; busy.has(name); i++) name = base + '-' + i
  const ports = new Set(
    portBindings(data.containers)
      .filter((p) => p.protocol === 'tcp')
      .map((p) => p.host),
  )
  let port: number = app.port
  while (port < 65535 && ports.has(port)) port++
  const profile = profiles[app.name]
  return {
    name,
    port: String(port),
    memory: limits ? String(Math.min(profile.memory, Math.floor(data.host.memory / 2 ** 20) || 65536)) : '',
    cpus: limits ? String(Math.min(profile.cpus || 1, data.host.cpus || 64)) : '',
    address: '127.0.0.1',
    tag: app.image.split(':')[1],
    restart: 'unless-stopped',
    storage: 'folder',
    path: '',
    environment: '',
  }
}

export function storageRoot(s: QuickSettings) {
  return s.storage === 'volume' ? '' : s.storage === 'folder' ? appDirectory(s.name) : s.path
}

export function needsReview(app: BuiltIn, s: QuickSettings) {
  return !!(
    s.address !== '127.0.0.1' ||
    s.storage === 'custom' ||
    s.environment.trim() ||
    s.tag !== app.image.split(':')[1]
  )
}

function definition(app: BuiltIn, s: QuickSettings, volumeId: string, password: string) {
  const key =
    'secret' in app
      ? app.secret
      : app.name === 'Redis' || app.name === 'Valkey'
        ? app.name.toUpperCase() + '_PASSWORD'
        : ''
  const variables = s.environment
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => {
      const i = line.indexOf('=')
      if (i < 1) throw Error('Enter one environment variable per line as KEY=value.')
      const name = line.slice(0, i).trim()
      if (name === key || /^(COMPOSE_|DOCKER_)/i.test(name))
        throw Error('The generated password and Docker or Compose settings are reserved.')
      return { key: name, value: line.slice(i + 1) }
    })
  if (key) variables.unshift({ key, value: password })
  if (s.storage === 'custom' && !s.path)
    throw Error('Enter the absolute path of an existing storage directory.')
  if (
    s.storage === 'custom' &&
    (/^\/(?:etc|proc|sys|dev|run|root|boot|var\/(?:lib\/docker|run)|srv\/zentauri(?:-private|-backups)?)(?:\/|$)/.test(
      s.path,
    ) ||
      s.path.split('/').length < 3)
  )
    throw Error('Choose a dedicated data directory outside system and Zentauri directories.')
  const root = storageRoot(s)
  return {
    ...generateTemplate(
      app,
      Number(s.port),
      root ? root + '/data' : '',
      variables,
      {
        tag: s.tag,
        restart: s.restart,
        address: s.address,
        cpus: s.cpus ? Number(s.cpus) : undefined,
        memory: s.memory ? Number(s.memory) : undefined,
      },
      { volumeId, bind: !!root },
    ),
    password: key ? password : '',
  }
}

export function installIssue(app: BuiltIn, s: QuickSettings, data: Snapshot, limits = false) {
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(s.name))
    return 'Use lowercase letters, digits, underscores or hyphens. Start with a letter or digit and use at most 63 characters.'
  if (taken(app, data).has(s.name))
    return 'This name is in use by a stack, container or network. Choose a new stack name.'
  if (!/^[1-9]\d{0,4}$/.test(s.port) || Number(s.port) > 65535)
    return 'Choose a host port between 1 and 65535.'
  const occupied = portBindings(data.containers).find(
    (p) => p.protocol === 'tcp' && p.host === Number(s.port),
  )
  if (occupied) return 'TCP port ' + s.port + ' is assigned to ' + occupied.c.name + '. Choose another port.'
  if (limits && (!s.cpus || !s.memory)) return 'This host requires both CPU and memory limits.'
  const maxCpu = Math.min(64, data.host.cpus || 64)
  if (s.cpus && (!/^\d{1,2}(?:\.\d{1,2})?$/.test(s.cpus) || Number(s.cpus) < 0.01 || Number(s.cpus) > maxCpu))
    return 'Choose a CPU limit between 0.01 and ' + maxCpu + ' cores.'
  const maxMem = Math.min(65536, Math.floor(data.host.memory / 2 ** 20) || 65536)
  if (s.memory && (!/^[1-9]\d{0,4}$/.test(s.memory) || Number(s.memory) < 32 || Number(s.memory) > maxMem))
    return 'Choose a memory limit between 32 and ' + maxMem + ' MiB.'
  try {
    definition(app, s, '0000000000000000', '')
  } catch (e) {
    return (e as Error).message
  }
  return ''
}

const randomHex = (size: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(size)), (n) => n.toString(16).padStart(2, '0')).join('')

export function prepareInstall(app: BuiltIn, s: QuickSettings, data: Snapshot) {
  const issue = installIssue(app, s, data)
  if (issue) throw Error(issue)
  const volumeId = randomHex(8)
  const root = storageRoot(s)
  const volumes = root ? [] : [s.name + '_data_' + volumeId]
  if (!root && app.name === 'MongoDB') volumes.push(s.name + '_config_' + volumeId)
  if (data.volumes.some((v) => volumes.includes(v.name)))
    throw Error('A volume name is already in use. Try installing again.')
  const { yaml, env, password } = definition(app, s, volumeId, randomHex(24))
  const request = { name: s.name, source: 'editor', createOnly: true, expectedRevision: '', yaml, env }
  return { request, result: { app, settings: s, password, volumes } }
}

export type Installed = ReturnType<typeof prepareInstall>['result']

// A single click only approves a new, unprivileged service on exactly the
// loopback port shown on its card. The server verifies the review token again.
function approveInstall(plan: Reviewed['plan'], app: BuiltIn, s: QuickSettings) {
  const [service] = plan.services
  const [access] = plan.access || []
  if (
    !plan.review ||
    plan.conflict ||
    plan.previousUnavailable ||
    plan.orphans !== 0 ||
    plan.jobs !== 0 ||
    plan.services.length !== 1 ||
    service.service !== app.service ||
    service.action !== 'Create' ||
    service.current !== 0 ||
    service.desired !== 1 ||
    service.before.length ||
    plan.files.some((f) => f.change !== 'Added')
  )
    throw Error('This project is no longer empty. Choose a new stack name.')
  const paths = app.name === 'MongoDB' ? [app.path, '/data/configdb'] : [app.path]
  const root = storageRoot(s)
  const mounts = root ? [root + '/data (' + (app.name === 'Nginx' ? 'read only' : 'writable') + ')'] : []
  if (root && app.name === 'MongoDB') mounts.push(root + '/config (writable)')
  if (
    !access ||
    plan.access?.length !== 1 ||
    access.service !== app.service ||
    access.mounts.length !== mounts.length ||
    !mounts.every((m) => access.mounts.includes(m)) ||
    access.devices.length ||
    access.permissions.length ||
    access.ports.length !== 1 ||
    access.ports[0] !== '127.0.0.1:' + s.port + ' → ' + app.target + '/tcp' ||
    service.after.length !== paths.length ||
    !paths.every((path) => service.after.includes(path))
  )
    throw Error('Docker reported unexpected ports, mounts or privileges. No app was installed.')
  return plan.review
}

export async function installApp(
  call: Call,
  app: BuiltIn,
  s: QuickSettings,
  data: Snapshot,
  beforeSave: () => void,
) {
  if (needsReview(app, s)) throw Error('Review these settings in the stack editor before deploying.')
  const { request, result } = prepareInstall(app, s, data)
  const plan = await call<Reviewed['plan']>('deploy.preview', { ...request, action: 'save' })
  const review = approveInstall(plan, app, s)
  beforeSave()
  await call('deploy.save', { ...request, review, removeOrphans: false })
  return result
}
