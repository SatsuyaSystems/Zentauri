import { portBindings } from './insights.ts'
import { stackNames, type Snapshot, type Session } from './model.ts'
import { catalog, generateTemplate, type BuiltIn } from './stackCatalog.ts'
import type { Reviewed } from './StackReview'
import type { Call } from './Resources'

export type QuickSettings = { name: string; port: string; memory: string; cpus: string }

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
    description: 'Serve a static site from a dedicated volume.',
    web: true,
    memory: 128,
    cpus: 0.5,
    hint: 'Docker copies the default site into the volume. Nginx serves its contents read-only.',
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

export function quickDefaults(app: BuiltIn, data: Snapshot): QuickSettings {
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
    memory: String(profile.memory),
    cpus: String(Math.min(profile.cpus || 1, data.host.cpus || 64)),
  }
}

export function installIssue(app: BuiltIn, s: QuickSettings, data: Snapshot) {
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
  const maxCpu = Math.min(64, data.host.cpus || 64)
  if (!/^\d{1,2}(?:\.\d{1,2})?$/.test(s.cpus) || Number(s.cpus) < 0.01 || Number(s.cpus) > maxCpu)
    return 'Choose a CPU limit between 0.01 and ' + maxCpu + ' cores.'
  const maxMem = Math.min(65536, Math.floor(data.host.memory / 2 ** 20) || 65536)
  if (!/^[1-9]\d{0,4}$/.test(s.memory) || Number(s.memory) < 32 || Number(s.memory) > maxMem)
    return 'Choose a memory limit between 32 and ' + maxMem + ' MiB.'
  return ''
}

const randomHex = (size: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(size)), (n) => n.toString(16).padStart(2, '0')).join('')

export function prepareInstall(app: BuiltIn, s: QuickSettings, data: Snapshot) {
  const issue = installIssue(app, s, data)
  if (issue) throw Error(issue)
  const key =
    'secret' in app
      ? app.secret
      : app.name === 'Redis' || app.name === 'Valkey'
        ? app.name.toUpperCase() + '_PASSWORD'
        : ''
  const password = key ? randomHex(24) : ''
  const volumeId = randomHex(8)
  const volumes = [s.name + '_data_' + volumeId]
  if (app.name === 'MongoDB') volumes.push(s.name + '_config_' + volumeId)
  if (data.volumes.some((v) => volumes.includes(v.name)))
    throw Error('A volume name is already in use. Try installing again.')
  const { yaml, env } = generateTemplate(
    app,
    Number(s.port),
    '',
    key ? [{ key, value: password }] : [],
    { cpus: Number(s.cpus), memory: Number(s.memory) },
    { volumeId },
  )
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
  if (
    !access ||
    plan.access?.length !== 1 ||
    access.service !== app.service ||
    access.mounts.length ||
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
  const { request, result } = prepareInstall(app, s, data)
  const plan = await call<Reviewed['plan']>('deploy.preview', { ...request, action: 'save' })
  const review = approveInstall(plan, app, s)
  beforeSave()
  await call('deploy.save', { ...request, review, removeOrphans: false })
  return result
}
