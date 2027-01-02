import { troubleshoot } from './everyday.ts'
export type Role = 'admin' | 'operator' | 'viewer' | 'helpdesk'
export type Grants = Record<string, Role>
export type ResourceLevel = 'view' | 'operate' | 'owner'
export type ResourceTarget = {
  kind: 'stack' | 'container' | 'network' | 'volume'
  name: string
  ids: string[]
  created: number
}
export type ResourceGrant = { target: ResourceTarget; level: ResourceLevel; version: string }
export interface User {
  resources?: Record<string, { limited: boolean; grants: ResourceGrant[] }>
  limits?: Record<string, string[]>
  provider?: string
  name: string
  admin: boolean
  grants: Grants
}
export interface Team {
  name: string
  members: string[]
  grants: Grants
}
export interface Session {
  exec?: boolean
  attach?: boolean
  editing?: boolean
  directory?: boolean
  maintenance?: boolean
  monitored?: string[]
  groups?: Pick<EnvironmentGroup, 'name' | 'contexts' | 'tags'>[]
  packaged?: boolean
  discoveryFailed?: boolean
  limits?: boolean
  restricted?: boolean
  registries?: string
  gitOnly?: boolean
  changeControl?: boolean
  sso?: boolean
  setup: boolean
  user: User | null
  contexts: string[]
}
export interface Log {
  time: number
  exitCode?: number
  planned?: boolean
  resourceId?: string
  op: string
  user: string
  target: string
  context: string
  success: boolean
  ip: string
}
export type PortList = Record<string, { HostIp: string; HostPort: string }[] | null>
export interface Container {
  bindings?: PortList
  published?: PortList
  startedAt?: string
  restartCount?: number
  imageId?: string
  imageRef?: string
  volumes?: string[]
  networks?: string[]
  metricsAvailable?: boolean
  previousStackIds?: string[]
  enrolled?: boolean
  stackEnrolled?: boolean
  zentauri?: boolean
  oneOff?: boolean
  service?: string
  swarmStack?: string
  swarmService?: string
  protected?: boolean
  id: string
  name: string
  image: string
  ports: string
  state: string
  stack: string
  status: string
  created: number
  cpu: number
  memory: number
  rx: number
  tx: number
}
export interface Image {
  name: string
  id: string
  size: number
  created: number
}
export interface Volume {
  protected?: boolean
  name: string
  driver: string
  mountpoint: string
  created: number
}
export interface Network {
  name: string
  driver: string
  scope: string
  id: string
  gateway?: string
  ipam?: { Subnet?: string; Gateway?: string; IPRange?: string }[]
  subnet: string
}
export interface Registry {
  name: string
}
export interface Deployment {
  displayName?: string
  imported?: boolean
  name: string
  source: 'editor' | 'git'
  repository: string
  branch: string
  file: string
  interval: number
  window: string
  revision: string
  updated: number
  status: string
  message: string
}
export interface Details extends Deployment {
  yaml: string
  history: { revision: string; time: number; change?: string | null; commit?: string }[]
}
export interface Host {
  name: string
  version: string
  os: string
  nvidiaRuntime?: boolean
  kernel?: string
  root?: string
  driver?: string
  logging?: string
  plugins?: Record<string, string[]>
  arch: string
  cpus: number
  memory: number
}
export interface Sample {
  time: number
  cpu: number
  ram: number
}
export interface Snapshot {
  hiddenIds?: string[]
  imageChecks?: Record<
    string,
    { time: number; error?: string | null; update: boolean; remote?: string | null; local?: string | null }
  >
  deploymentBusy?: boolean
  history?: Sample[]
  host: Host
  containers: Container[]
  images: Image[]
  volumes: Volume[]
  networks: Network[]
  registries: Registry[]
  deployments: Deployment[]
  events: Log[]
  warnings?: string[]
}
export interface EnvironmentGroup {
  name: string
  description: string
  tags: string[]
  contexts: string[]
  users: Grants
  teams: Grants
}
export interface Directory {
  groups?: EnvironmentGroup[]
  users: User[]
  teams: Team[]
}
export type Args = Record<string, unknown>
export const now = () => Math.floor(Date.now() / 1000)
export function formatDate(time: number) {
  return time ? new Date(time * 1000).toLocaleString('en-GB') : '—'
}
export function ago(time: number) {
  if (!time) return '—'
  const seconds = now() - time
  for (const [unit, n] of Object.entries({ y: 31536000, mo: 2592000, d: 86400, h: 3600, m: 60, s: 1 }))
    if (seconds >= n && seconds >= 10) return Math.floor(seconds / n) + unit + ' ago'
  return 'Just now'
}
export function bytes(n: number, digits = 1) {
  if (!n) return '0 B'
  const i = Math.max(0, Math.min(4, Math.floor(Math.log(n) / Math.log(1024))))
  return Number((n / 1024 ** i).toFixed(digits)) + ' ' + ['B', 'KB', 'MB', 'GB', 'TB'][i]
}
export interface FleetSummary {
  containers: Pick<Container, 'stack' | 'state' | 'cpu' | 'memory' | 'status'>[]
  deployments: Pick<Deployment, 'name' | 'status'>[]
  host: Host
  warnings?: string[]
}
export const stackNames = (data: FleetSummary) =>
  Array.from(
    new Set([...data.containers.map((c) => c.stack), ...data.deployments.map((d) => d.name)].filter(Boolean)),
  )
export function originOf(data: Snapshot, c: Container) {
  return c.enrolled ||
    c.stackEnrolled ||
    c.zentauri ||
    (c.stack && data.deployments.some((d) => d.name === c.stack))
    ? 'Zentauri'
    : 'External'
}
export function stackOrigin(data: Snapshot, name: string) {
  return data.deployments.some((d) => d.name === name) ||
    data.containers.some((c) => c.stack === name && c.stackEnrolled)
    ? 'Zentauri'
    : 'External'
}
export function usage(data: FleetSummary): Sample {
  return {
    time: now(),
    cpu: data.containers.reduce((t, c) => t + c.cpu, 0) / (data.host.cpus || 1),
    ram: (100 * data.containers.reduce((t, c) => t + c.memory, 0)) / (data.host.memory || 1),
  }
}
export const blank: Snapshot = {
  host: { name: '', version: '', os: '', arch: '', cpus: 0, memory: 0 },
  containers: [],
  images: [],
  networks: [],
  volumes: [],
  registries: [],
  deployments: [],
  events: [],
}
export const actions: Record<string, string> = {
  'swarm.create': 'Swarm service created',
  'swarm.remove': 'Swarm service removed',
  'swarm.image': 'Service image updated',
  'swarm.logs': 'Service logs viewed',
  'workload.create': 'Container created',
  'workload.edit': 'Container replaced',
  'workload.duplicate': 'Container duplicated',
  'workload.update': 'Container image updated',
  'workload.rollback': 'Container rolled back',
  'workload.rename': 'Container renamed',
  'workload.compose': 'Compose draft generated',
  'workload.inspect': 'Container settings viewed',
  'workload.webhook': 'Container webhook changed',
  'workload.trigger': 'Container webhook triggered',
  'workload.discard': 'Recovery point retired',
  'container.console': 'Container terminal opened',
  'storage.gameBackup': 'Game server backed up',
  'storage.gameVerify': 'Game backup checked',
  'storage.gameRestore': 'Game server restored',
  'storage.gameSchedule': 'Game backup schedule changed',
  'storage.gameForget': 'Game backup deleted',
  'storage.gameMkdir': 'Game folder created',
  'storage.gameWritePart': 'Game file written',
  'storage.gameRename': 'Game file renamed',
  'storage.gameMove': 'Game file moved',
  'storage.gameCopy': 'Game file copied',
  'storage.gameExtract': 'Game archive extracted',
  'storage.gameMetadata': 'Game file permissions changed',
  'storage.gameUpload': 'Game file created',
  'storage.gameSave': 'Game file edited',
  'storage.gameRemove': 'Game file deleted',
  'storage.backup': 'Volume backed up',
  'storage.restore': 'Volume restored',
  'local.cleanup': 'Unused images removed',
  'local.build': 'Image built',
  'local.push': 'Image pushed',
  'local.tag': 'Image tagged',
  'image.import': 'Image archive loaded',
  'image.export': 'Image archive exported',
  'local.network': 'Network created',
  'local.connect': 'Container connected',
  'local.disconnect': 'Container disconnected',
  'scope.save': 'Container access restricted',
  'scope.clear': 'Container restriction removed',
  'token.issue': 'API token created',
  'token.revoke': 'API token revoked',
  'updates.save': 'Image monitor configured',
  'updates.scan': 'Image tags checked',
  'backup.run': 'Configuration backup',
  'backup.scheduled': 'Scheduled configuration backup',
  'swarm.scale': 'Service scaled',
  'swarm.update': 'Service update requested',
  'swarm.rollback': 'Service rollback requested',
  'container.die': 'Container exited',
  'container.kill': 'Container killed',
  'container.oom': 'Container out of memory',
  'container.rename': 'Container renamed',
  'container.create': 'Container created',
  'container.start': 'Container started',
  'container.stop': 'Container stopped',
  'container.pause': 'Container paused',
  'container.unpause': 'Container resumed',
  'container.restart': 'Container restarted',
  'container.remove': 'Container removed',
  'container.inspect': 'Container inspected',
  'container.logs': 'Logs viewed',
  'image.check': 'Image checked',
  'image.pull': 'Image pulled',
  'image.remove': 'Image removed',
  'activity.clear': 'Activity cleared',
  'network.create': 'Network created',
  'network.remove': 'Network removed',
  'volume.create': 'Volume created',
  'volume.remove': 'Volume removed',
  'registry.login': 'Registry connected',
  'registry.logout': 'Registry disconnected',
  'stack.start': 'Stack started',
  'stack.stop': 'Stack stopped',
  'stack.restart': 'Stack restarted',
  'deploy.rename': 'Stack renamed',
  'deploy.templateSave': 'Template saved',
  'deploy.templateRemove': 'Template removed',
  'deploy.save': 'Stack deployed',
  'deploy.import': 'Compose file imported',
  'deploy.detach': 'Compose file detached',
  'enrollment.addContainer': 'Container added to Zentauri',
  'enrollment.removeContainer': 'Container released from Zentauri',
  'enrollment.addStack': 'Stack added to Zentauri',
  'enrollment.removeStack': 'Stack released from Zentauri',
  'deploy.sync': 'Stack redeployed',
  'deploy.remove': 'Stack removed',
  'deploy.rollback': 'Stack rolled back',
  'deploy.token': 'Webhook rotated',
  'deploy.poll': 'Stack synchronized',
  'deploy.webhook': 'Webhook triggered',
  'deploy.move': 'Container moved to stack',
  'deploy.movePreview': 'Container move reviewed',
  'deploy.details': 'Deployment viewed',
  'user.save': 'User saved',
  'user.remove': 'User removed',
  'team.save': 'Team saved',
  'team.remove': 'Team removed',
  'group.save': 'Environment group saved',
  'group.remove': 'Environment group removed',
  'monitor.alert': 'Environment alert',
  'monitor.recovered': 'Environment recovered',
  'directory.reconcile': 'Directory membership sync',
  'auth.ldap': 'Directory sign in',
  'kube.apply': 'Kubernetes manifest applied',
  'kube.scale': 'Kubernetes workload scaled',
  'kube.restart': 'Kubernetes rollout restarted',
  'kube.security': 'Pod security settings updated',
  'kube.install': 'Helm release installed',
  'kube.upgrade': 'Helm release upgraded',
  'kube.rollback': 'Helm release rolled back',
  'governance.save': 'Policy saved',
  'governance.repair': 'Container policy applied',
  'governance.reconcile': 'Scheduled policy check',
  'governance.scan': 'Policy scanned',
  'governance.pause': 'Policy paused',
  'governance.remove': 'Policy removed',
  'auth.sso': 'Single sign-on',
  'auth.login': 'Sign in',
  'auth.logout': 'Sign out',
  'auth.passkey': 'Passkey sign in',
  'device.finishRegister': 'Register passkey',
  'device.remove': 'Remove passkey',
  'device.revoke': 'Revoke session',
  'device.secretSave': 'Store shared secret',
  'device.secretRead': 'Reveal shared secret',
  'device.secretRemove': 'Remove shared secret',
  'tools.files': 'Access managed files',
  'tools.doctor': 'Check container health',
  'auth.setup': 'Administrator setup',
}
export async function api<T>(path: string, body?: Args): Promise<T> {
  const response = await fetch(
    '/api/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Zentauri': '1' },
          body: JSON.stringify(body),
        }
      : { cache: 'no-store' },
  )
  const result = await response
    .json()
    .catch(() => ({ error: 'Zentauri server unavailable. Check the Rust service.' }))
  if (response.status === 401 && path === 'action') window.dispatchEvent(new Event('session-ended'))
  if (response.status === 403 && path === 'action') {
    window.dispatchEvent(new Event('access-changed'))
    const error = new Error(result.error || response.statusText)
    error.name = 'AccessError'
    throw error
  }
  if (!response.ok || result.error)
    throw new Error(
      path === 'action'
        ? troubleshoot(String(result.error || response.statusText))
        : result.error || response.statusText,
    )
  return result
}
