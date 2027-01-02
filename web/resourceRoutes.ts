import type { DialogState } from './Resources'
import { stackNames, type Container, type Deployment, type Snapshot } from './model.ts'
import { registryCatalog } from './registryCatalog.ts'

type Permissions = {
  admin: boolean
  operator: boolean
  global: boolean
  advanced: boolean
  readable?: boolean
  gitOnly?: boolean
  session?: { registries?: string }
}

// Only navigable read views and editors have routes. Destructive operations
// and submitted form data never come from the address bar.
const routes: Record<string, string> = {
  detail: 'containers/view',
  'workload.commit': 'containers/commit',
  'resource.images': 'images/view',
  'resource.networks': 'networks/view',
  'resource.volumes': 'volumes/view',
  'resource.registries': 'registries/view',
  'deploy.templates': 'stacks/templates',
  'deploy.sources': 'stacks/sources',
  'container.create': 'containers/new',
  'image.pull': 'images/pull',
  'registry.login': 'registries/connect',
  'network.create': 'networks/create',
  'volume.create': 'volumes/create',
  'workload.edit': 'containers/edit',
  'workload.history': 'containers/recovery',
  'workload.update': 'containers/update',
  'workload.rollback': 'containers/rollback',
  'workload.compose': 'containers/export',
  'deploy.move': 'containers/move',
  'local.logs': 'containers/logs',
  stack: 'stacks/view',
  'deploy.save': 'stacks/deploy',
  'local.gpus': 'host/gpus',
  'local.explorer': 'images/explore',
  'local.network': 'networks/new',
  'local.volume': 'volumes/new',
  'local.load': 'images/import',
  'local.save': 'images/export',
  'local.tag': 'images/tag',
  'local.push': 'images/push',
  'local.build': 'images/build',
  'local.cleanup': 'images/cleanup',
  'local.map': 'networks/map',
  'local.attach': 'networks/connect',
  'local.registry': 'registries/browse',
  'local.objects': 'swarm/objects',
}
export const containerTabs = ['Overview', 'Logs', 'Stats', 'Inspect', 'Console', 'Attach']
export function resourceHash(
  { op, container, tab, ids, name, image, imageId, since }: DialogState,
  advanced = false,
) {
  if (advanced && op === 'network.create') op = 'local.network'
  if (advanced && op === 'volume.create') op = 'local.volume'
  if (!Object.hasOwn(routes, op)) return
  const path = ['#', routes[op]]
  const query = new URLSearchParams()
  if (imageId) query.set('imageId', imageId)
  if (since) query.set('since', String(since))
  if (container && op === 'local.attach') query.set('container', container.id)
  else if (container) path.push(encodeURIComponent(container.id))
  if (name) path.push(encodeURIComponent(name))
  if (tab && tab !== 'Overview') path.push(tab.toLowerCase())
  if (image) query.set('image', image)
  for (const id of ids || []) query.append('id', id)
  return path.join('/') + (query.size ? '?' + query.toString() : '')
}

export function resourceRoute(hash: string, data: Snapshot, roles: Permissions): DialogState | undefined {
  const [path, search] = hash.split('?')
  const [, parent, view, encoded, section, ...rest] = path.split('/')
  const op = Object.keys(routes).find((key) => routes[key] === parent + '/' + view)
  if (!op || rest.length || (section && op !== 'detail')) return
  let value: string
  try {
    value = decodeURIComponent(encoded || '')
  } catch {
    return
  }
  const query = new URLSearchParams(search)
  const { admin, operator, global, advanced, gitOnly } = roles
  if (op === 'deploy.templates' || op === 'deploy.sources') return !value && global ? { op } : undefined
  if (op === 'resource.registries' || op === 'local.registry') {
    if (!global) return
    if (!value) return op === 'local.registry' ? { op } : undefined
    const entry = registryCatalog(data.registries, roles.session?.registries).find((r) => r.name === value)
    if (!entry || (op === 'local.registry' && !entry.allowed)) return
    return { op, name: value }
  }
  if (op.startsWith('resource.')) {
    const key = op.split('.')[1] as 'networks' | 'volumes' | 'images'
    if (!data[key].some((item) => item.name === value)) return
    return { op, name: value }
  }
  if (['local.explorer', 'local.save', 'local.tag', 'local.push'].includes(op)) {
    if (!(op === 'local.explorer' ? global : advanced)) return
    const imageId = query.get('imageId')
    const existing = data.images.find((i) => i.name === value)
    if ((value && !existing) || (imageId && existing?.id !== imageId)) return
    return { op, ...(value ? { name: value } : {}), ...(imageId ? { imageId } : {}) }
  }
  if (op === 'local.cleanup' || op === 'local.gpus') return !value && global ? { op } : undefined
  if (op === 'local.attach' || op === 'local.map') {
    if (!(op === 'local.attach' ? advanced : global)) return
    const id = query.get('container')
    const container = data.containers.find((item) => item.id === id && !item.protected)
    if (id !== null && (!container || op !== 'local.attach')) return
    if (value && !data.networks.some((item) => item.name === value)) return
    return { op, ...(value ? { name: value } : {}), ...(container ? { container } : {}) }
  }
  if (op === 'detail' || op === 'workload.edit' || op === 'workload.commit' || op === 'deploy.move') {
    const container = data.containers.find((c) => c.id === value)
    if (!container) return
    if (op === 'deploy.move')
      return advanced && global && admin && !gitOnly && canTransfer(data, container)
        ? { op, container }
        : undefined
    if (op === 'workload.commit') return advanced && canCommit(container) ? { op, container } : undefined
    if (op === 'workload.edit') {
      if (!advanced || !editable(container)) return
      return { op, container }
    }
    const tab =
      section === 'terminal' && advanced
        ? 'Console'
        : containerTabs.find((t) => t.toLowerCase() === (section || 'overview'))
    if (!tab || (tab !== 'Overview' && !(roles.readable ?? operator))) return
    const since = Number(query.get('since'))
    return {
      op,
      container,
      tab,
      ...(tab === 'Logs' && Number.isSafeInteger(since) && since > 0 && since < 4102444800 ? { since } : {}),
    }
  }
  if (op === 'stack' || op === 'deploy.save') {
    if (op === 'stack' && !stackNames(data).includes(value)) return
    if (op === 'deploy.save' && (!global || (value && !data.deployments.some((d) => d.name === value))))
      return
    return { op, name: value || undefined }
  }
  if (value) return
  if (op === 'registry.login') return global && admin ? { op } : undefined
  if (op === 'image.pull') return admin ? { op, image: query.get('image') || undefined } : undefined
  if (op === 'network.create' || op === 'volume.create') return admin && !gitOnly ? { op } : undefined
  if (op === 'container.create') {
    if (admin && !gitOnly) {
      const image = query.get('image') || undefined,
        imageId = query.get('imageId') || undefined
      if (imageId && !data.images.some((i) => i.name === image && i.id === imageId)) return
      return { op, image, imageId }
    }
    return
  }
  if (op === 'local.logs' ? !(roles.readable ?? operator) : op === 'workload.compose' ? !global : !advanced)
    return
  if (['workload.compose', 'workload.update', 'workload.rollback', 'local.logs'].includes(op)) {
    const ids = query.getAll('id')
    if (!ids.length || ids.length > (op === 'workload.compose' ? 32 : 8) || new Set(ids).size !== ids.length)
      return
    if (!ids.every((id) => data.containers.some((c) => c.id === id && (!c.protected || op === 'local.logs'))))
      return
    if (
      ['workload.update', 'workload.rollback'].includes(op) &&
      !ids.every((id) => data.containers.some((c) => c.id === id && editable(c)))
    )
      return
    return { op, ids }
  }
  return { op }
}

function managedEditor(project: Deployment) {
  return project.source === 'editor' && !project.imported && project.status === 'deployed'
}

export function transferDestinations(data: Snapshot, c: Container) {
  return data.deployments
    .filter((d) => d.name !== c.stack && managedEditor(d))
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function canTransfer(data: Snapshot, c: Container) {
  if (!replaceable(c)) return false
  if (!c.stack) return true
  return (
    !!c.service &&
    data.deployments.some((d) => d.name === c.stack && managedEditor(d)) &&
    !data.containers.some(
      (other) => other.id !== c.id && other.stack === c.stack && other.service === c.service && !other.oneOff,
    )
  )
}

function replaceable(c: Container) {
  return (
    ['created', 'exited', 'running'].includes(c.state) &&
    !c.swarmStack &&
    !c.oneOff &&
    !c.protected &&
    !c.swarmService &&
    !/^zentauri-(rollback|stage)-/.test(c.name)
  )
}

export function editable(c: Container) {
  return !c.stack && replaceable(c)
}

export function canCommit(c: Snapshot['containers'][number]) {
  return (
    !c.protected &&
    !c.swarmService &&
    !c.swarmStack &&
    ['running', 'exited'].includes(c.state) &&
    !/^zentauri-(rollback|stage)-/.test(c.name)
  )
}
export function health(status: string) {
  return status.match(/\((?:health: )?(unhealthy|healthy|starting)\)/i)?.[1]?.toLowerCase()
}
export function canAct(state: string, verb: string) {
  return (
    (
      {
        start: ['exited', 'created'],
        restart: ['running'],
        stop: ['running', 'restarting'],
        pause: ['running'],
        unpause: ['paused'],
        remove: ['exited', 'dead', 'created'],
      } as Record<string, string[]>
    )[verb]?.includes(state) ?? false
  )
}
