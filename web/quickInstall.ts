import { databaseIssue, connectDatabase, type DatabaseSettings } from './quickConnections.ts'
import { portBindings } from './insights.ts'
import { stackNames, type Snapshot, type Session } from './model.ts'
import {
  appDirectory,
  recipes,
  appStores,
  catalog,
  companionImages,
  generateTemplate,
  type BuiltIn,
} from './stackCatalog.ts'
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
  database?: DatabaseSettings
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
  Jellyfin: {
    description: 'Stream films, music and TV from your own library.',
    memory: 2048,
    web: true,
    hint: 'Put media in the media directory. Add /media as your read-only library during setup.',
  },
  Immich: {
    description: 'Organize photos with machine learning, PostgreSQL and Valkey.',
    memory: 4096,
    cpus: 2,
    web: true,
    hint: 'Create the first administrator in Immich. The generated password is for the database only.',
  },
  Nextcloud: {
    description: 'Share files and calendars with MariaDB and Redis.',
    memory: 1024,
    web: true,
    hint: 'Create the first administrator in Nextcloud. The generated password is for the database only.',
  },
  Vaultwarden: {
    description: 'Host your own password vault and sync your devices.',
    memory: 512,
    web: true,
    hint: 'Create your account locally, then set SIGNUPS_ALLOWED=false in the stack. Use a trusted HTTPS proxy for non-local access.',
  },
  'Home Assistant': {
    description: 'Control your smart home with manual device setup.',
    memory: 1024,
    web: true,
    hint: 'Create an owner account. Bridge networking limits automatic discovery and direct device access.',
  },
  ...Object.fromEntries(
    recipes.map((item) => [
      item.name,
      {
        description: item.summary,
        web: item.web !== false,
        memory: item.memory || 512,
        account: item.account,
        hint:
          item.hint ||
          (item.account
            ? 'Sign in with the generated password.'
            : 'Complete local setup before enabling network access.'),
      },
    ]),
  ),
  Ollama: {
    description: 'Run local language models through an HTTP API.',
    memory: 8192,
    cpus: 4,
    hint: 'This CPU-only installation starts with no models. Use the Ollama client to download one.',
  },
}
export const quickApps = Object.keys(profiles).map((name) => catalog.find((app) => app.name === name)!)
export const appSlug = (app: BuiltIn) => app.name.toLowerCase().replace(/[ .]/g, '-')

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

export function availablePort(data: Snapshot, start: number, listeners: number[] = []) {
  const ports = new Set([
    ...listeners,
    ...portBindings(data.containers)
      .filter((p) => p.protocol === 'tcp')
      .map((p) => p.host),
  ])
  let port = Number.isInteger(start) && start > 0 && start <= 65535 ? start : 1024
  for (let i = 0; i < 65535; i++) {
    if (!ports.has(port)) return port
    port = port === 65535 ? 1024 : port + 1
  }
  return 0
}

export function versionChoices(app: BuiltIn, data: Snapshot) {
  const [repo, tag] = app.image.split(':')
  const candidates = [
    tag,
    ...data.images
      .map((image) => image.name)
      .filter((name) => name.startsWith(repo + ':'))
      .map((name) => name.slice(repo.length + 1)),
    ...(app.name === 'Immich'
      ? ['v4']
      : app.name === 'Nextcloud'
        ? ['stable-apache']
        : app.name === 'Home Assistant'
          ? ['beta']
          : ['latest']),
  ]
  return [...new Set(candidates.filter((value) => /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(value)))]
}

export function quickDefaults(app: BuiltIn, data: Snapshot, limits = false): QuickSettings {
  const busy = taken(app, data)
  const base = appSlug(app)
  let name = base
  for (let i = 2; busy.has(name); i++) name = base + '-' + i
  const port = availablePort(data, app.port)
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
    s.database ||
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
      if (
        name === key ||
        (['Nextcloud', 'WordPress'].includes(app.name) && name === 'MARIADB_ROOT_PASSWORD') ||
        /^(COMPOSE_|DOCKER_)/i.test(name)
      )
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
  if (s.database) {
    const issue = databaseIssue(app, s.database, data)
    if (issue) return issue
  }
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
  const volumes = root
    ? []
    : appStores(app)
        .filter((m) => !s.database || m.service !== 'database')
        .map(({ leaf }) => s.name + '_' + leaf + '_' + volumeId)
  if (data.volumes.some((v) => volumes.includes(v.name)))
    throw Error('A volume name is already in use. Try installing again.')
  const { yaml, env: mainEnv, password } = definition(app, s, volumeId, randomHex(24))
  // Keep the database root password out of startup logs and the app service.
  const env = ['Nextcloud', 'WordPress'].includes(app.name)
    ? mainEnv + "\nMARIADB_ROOT_PASSWORD='" + randomHex(24) + "'"
    : mainEnv
  const request = { name: s.name, source: 'editor', createOnly: true, expectedRevision: '', yaml, env }
  if (s.database) connectDatabase(app, s.database, data, request)
  return { request, result: { app, settings: s, password, volumes } }
}

export type Installed = ReturnType<typeof prepareInstall>['result']

// Require the exact new services and storage described by the chosen recipe.
// Only the primary service may publish a port, and only on loopback.
function approveInstall(plan: Reviewed['plan'], app: BuiltIn, s: QuickSettings) {
  const services = [app.service, ...Object.keys(companionImages(app, s.tag))]
  if (
    !plan.review ||
    plan.conflict ||
    plan.previousUnavailable ||
    plan.orphans !== 0 ||
    plan.jobs !== 0 ||
    plan.services.length !== services.length ||
    plan.files.some((f) => f.change !== 'Added') ||
    services.some((name) => {
      const service = plan.services.find((row) => row.service === name)
      return (
        !service ||
        service.action !== 'Create' ||
        service.current !== 0 ||
        service.desired !== 1 ||
        service.before.length
      )
    })
  )
    throw Error('This project is no longer empty. Choose a new stack name.')
  const root = storageRoot(s)
  for (const name of services) {
    const service = plan.services.find((row) => row.service === name)!
    const access = plan.access?.find((row) => row.service === name)
    const stores = appStores(app).filter((m) => m.service === name)
    const mounts = root
      ? stores.map((m) => root + '/' + m.leaf + ' (' + (m.readOnly ? 'read only' : 'writable') + ')')
      : []
    if (
      !access ||
      plan.access?.length !== services.length ||
      access.mounts.length !== mounts.length ||
      !mounts.every((m) => access.mounts.includes(m)) ||
      access.devices.length ||
      access.permissions.length ||
      access.ports.length !== (name === app.service ? 1 : 0) ||
      (name === app.service && access.ports[0] !== '127.0.0.1:' + s.port + ' → ' + app.target + '/tcp') ||
      service.after.length !== stores.length ||
      !stores.every(({ target }) => service.after.includes(target))
    )
      throw Error('Docker reported unexpected ports, mounts or privileges. No app was installed.')
  }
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

export type Installation = {
  name: string
  app: string
  image: string
  shared?: boolean
  preset?: { restart: string | null; cpus: number | null; memory: number | null; volume: boolean }
  services?: [string, string][]
  history?: { revision: string; time: number; tag: string }[]
}

export function installedState(entry: Installation, data: Snapshot, context: string, hostname: string) {
  const app = quickApps.find((a) => a.name === entry.app)
  const members = data.containers.filter((c) => c.stack === entry.name)
  const expected = entry.services || [[app?.service || '', entry.image]]
  const matching =
    members.length === expected.length &&
    expected.every(([key, image]) =>
      members.some(
        (c) =>
          !c.oneOff &&
          (c.service === key || (!c.service && members.length === 1)) &&
          (c.imageRef || c.image) === image,
      ),
    )
  const member = matching
    ? members.find((c) => c.service === app?.service || members.length === 1)
    : undefined
  const web = app && profiles[app.name].web
  const binding =
    member?.state === 'running' && app
      ? portBindings([member]).find(
          (p) =>
            p.active &&
            p.protocol === 'tcp' &&
            p.port === String(app.target) &&
            p.host > 0 &&
            p.host <= 65535,
        )
      : undefined
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
  let url = ''
  if (binding && web && context === 'default') {
    if (local && ['127.0.0.1', '0.0.0.0', 'All interfaces'].includes(binding.addr))
      url = 'http://127.0.0.1:' + binding.host
    else if (
      binding.external &&
      ['0.0.0.0', 'All interfaces', hostname].includes(binding.addr) &&
      /^[a-z0-9.-]+$/i.test(hostname) &&
      app.name !== 'Vaultwarden'
    )
      url = 'http://' + hostname + ':' + binding.host
  }
  return { member, members, url, binding }
}

// Reusable recipes only persist public settings. The YAML is usable in the
// existing template library, with credentials supplied by the next installer.
export function appTemplate(app: BuiltIn, settings: QuickSettings, data: Snapshot) {
  const { tag, restart, memory, cpus } = settings
  const storage = settings.storage === 'volume' ? 'volume' : 'folder'
  const normalized = { ...quickDefaults(app, data), tag, restart, memory, cpus, storage } as QuickSettings
  const request = prepareInstall(app, normalized, data).request
  const model = JSON.parse(request.yaml)
  if (storage === 'folder') {
    for (const { service, leaf, target } of appStores(app)) {
      const mount = model.services[service].volumes.find((m: { target: string }) => m.target === target)
      mount.source = appDirectory('${COMPOSE_PROJECT_NAME}') + '/' + leaf
    }
  }
  model['x-zentauri-preset'] = { tag, restart, memory, cpus, storage }
  return JSON.stringify(model, null, 2)
}

export function readAppTemplate(yaml: string, data: Snapshot, limits = false) {
  let model
  try {
    model = JSON.parse(yaml)
  } catch {
    return
  }
  const app = quickApps.find((a) => a.name === model?.['x-zentauri-app'])
  const preset = model?.['x-zentauri-preset']
  if (!app || !preset) return
  const { tag, restart, memory, cpus, storage } = preset
  if (
    ![tag, restart, memory, cpus].every((k) => typeof k === 'string') ||
    !['folder', 'volume'].includes(storage)
  )
    throw Error('This template has invalid settings.')
  const base = quickDefaults(app, data, limits)
  // Rebuild from the known recipe. Shared YAML cannot add privileges, extra
  // services or hidden settings to a one-click install.
  return {
    app,
    settings: { ...base, tag, restart, memory: memory || base.memory, cpus: cpus || base.cpus, storage },
  }
}

export function installedTemplate(entry: Installation, data: Snapshot) {
  const app = quickApps.find((item) => item.name === entry.app)
  if (!app || !entry.image.startsWith(app.image.split(':')[0] + ':'))
    throw Error('This installation has an unknown image.')
  const preset = entry.preset
  const settings = {
    ...quickDefaults(app, data),
    tag: entry.image.split(':')[1],
    restart: preset?.restart || 'unless-stopped',
    memory: preset?.memory ? String(preset.memory) : '',
    cpus: preset?.cpus ? String(preset.cpus) : '',
    storage: preset?.volume ? ('volume' as const) : ('folder' as const),
  }
  return appTemplate(app, settings, data)
}
