import { parseDocument, isMap, isSeq } from 'yaml'
import { portBindings } from './insights.ts'
import type { Container } from './model.ts'

export type Change =
  | { op: 'add'; name: string; image: string }
  | { op: 'image'; name: string; image: string }
  | { op: 'remove'; name: string }
  | { op: 'dependency' | 'network'; name: string; peer: string }
  | { op: 'mount'; name: string; path: string; target: string }
  | { op: 'port'; name: string; port: string; target: string }
  | { op: 'detach'; name: string; field: 'ports' | 'volumes' | 'depends_on'; index: number }
type Service = {
  image?: string
  network_mode?: string
  depends_on?: unknown
  networks?: unknown
  ports?: unknown[]
  volumes?: unknown[]
}
function valid(key: string) {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/.test(key) && !['constructor', 'prototype'].includes(key)
}
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function list(v: unknown) {
  return Array.isArray(v) ? v.map(String) : record(v) ? Object.keys(v) : []
}
function source(yaml: string) {
  if (yaml.length > 262144) throw Error('Use the text editor for files over 256 KiB.')
  const doc = parseDocument(yaml.trim() ? yaml : 'services: {}\n', { uniqueKeys: true })
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents) || !isMap(doc.get('services', true)))
    throw Error(
      'Use a single Compose document with a services map. Fix invalid YAML or edit custom tags in text mode.',
    )
  const { services } = doc.toJS({ maxAliasCount: 30 }) as { services: Record<string, Service> }
  const seen = new WeakSet<object>()
  function tree(v: unknown, depth: number) {
    if (!v || typeof v !== 'object') return
    if (depth > 32 || seen.has(v)) throw Error('Use text mode for recursive YAML.')
    seen.add(v)
    Object.values(v).forEach((item) => tree(item, depth + 1))
    seen.delete(v)
  }
  tree(services, 0)
  if (
    Object.keys(services).length > 80 ||
    Object.entries(services).some(
      ([n, s]) =>
        !valid(n) ||
        !record(s) ||
        !isMap(doc.getIn(['services', n], true)) ||
        Object.hasOwn(s, '<<') ||
        [s.ports, s.volumes].some((v) => v != null && !Array.isArray(v)) ||
        (s.image != null && typeof s.image !== 'string'),
    )
  )
    throw Error('Use text mode for merged services, dynamic names or complex projects.')
  return { doc, services }
}
function host(v: unknown) {
  if (record(v)) return { port: Number(v.published), protocol: String(v.protocol || 'tcp') }
  const [pair, protocol = 'tcp'] = String(v).split('/')
  return { port: Number(pair.split(':').at(-2)), protocol }
}
export function graph(yaml: string, containers: Container[] = [], stack = '') {
  const { services } = source(yaml)
  const nodes = Object.entries(services).map(([name, s]) => ({
    name,
    image: s.image || '',
    dependencies: list(s.depends_on),
    nets: s.networks ? list(s.networks) : s.network_mode ? [] : ['default'],
    ports: s.ports || [],
    volumes: s.volumes || [],
  }))
  const problems = new Set<string>()
  const taken = new Map<string, string>()
  for (const b of portBindings(containers))
    if (b.host && (!stack || b.c.stack !== stack)) taken.set(b.host + '/' + b.protocol, b.c.name)
  const seen = new Set<string>(),
    path = new Set<string>()
  function walk(id: string) {
    if (path.has(id)) problems.add('Circular dependency at ' + id)
    if (seen.has(id)) return
    const node = nodes.find((n) => n.name === id)
    if (!node) {
      problems.add('Missing dependency ' + id)
      return
    }
    seen.add(id)
    path.add(id)
    node.dependencies.forEach(walk)
    path.delete(id)
  }
  nodes.forEach((n) => {
    walk(n.name)
    n.ports.forEach((v) => {
      const { port, protocol } = host(v)
      if (!port) return
      const key = port + '/' + protocol
      if (taken.has(key)) problems.add('Check ' + key + ' on ' + n.name + ' and ' + taken.get(key))
      taken.set(key, n.name)
    })
  })
  return { nodes, problems: [...problems] }
}
export function updateYaml(yaml: string, c: Change) {
  const { doc, services } = source(yaml)
  const base = ['services', c.name],
    svc = services[c.name]
  if (!valid(c.name) || (!Object.hasOwn(services, c.name) && c.op !== 'add'))
    throw Error('Choose a valid service name.')
  if ('image' in c && !/^[\w][\w./:@-]*$/.test(c.image)) throw Error('Enter a literal image reference.')
  const append = (key: string, value: string) => {
    const p = [...base, key],
      v = doc.getIn(p, true)
    if (v === undefined) doc.setIn(p, doc.createNode([value]))
    else if (isSeq(v)) {
      if (!list(svc[key as keyof Service]).includes(value)) doc.addIn(p, value)
    } else if (isMap(v) && (key === 'depends_on' || key === 'networks')) {
      if (!v.has(value))
        doc.setIn([...p, value], key === 'depends_on' ? { condition: 'service_started' } : null)
    } else throw Error('Edit this field directly in the YAML.')
  }
  switch (c.op) {
    case 'add':
      if (Object.hasOwn(services, c.name)) throw Error('This service already exists.')
      doc.setIn(base, doc.createNode({ image: c.image, restart: 'unless-stopped' }))
      break
    case 'image':
      doc.setIn([...base, 'image'], c.image)
      break
    case 'remove':
      if (Object.values(services).some((s) => list(s.depends_on).includes(c.name)))
        throw Error('Detach dependent services first.')
      doc.deleteIn(base)
      break
    case 'dependency':
    case 'network': {
      if (c.peer === c.name || !Object.hasOwn(services, c.peer)) throw Error('Choose two different services.')
      if (c.op === 'dependency') {
        append('depends_on', c.peer)
        break
      }
      if (svc.network_mode || services[c.peer].network_mode) throw Error('Check network_mode in YAML first.')
      const network = list(services[c.peer].networks)[0] || 'default'
      if (!svc.networks && network !== 'default') append('networks', 'default')
      append('networks', network)
      break
    }
    case 'mount':
      if (
        ![c.path, c.target].every(
          (v) =>
            /^\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(v) &&
            !v.split('/').some((s) => s === '.' || s === '..'),
        )
      )
        throw Error('Use absolute folder paths without traversal.')
      if (
        svc.volumes?.some(
          (v) =>
            (record(v)
              ? v.target
              : String(v)
                  .split(':')
                  .find((_, i, a) => i === (a.length > 1 ? 1 : 0))) === c.target,
        )
      )
        throw Error('A mount already uses this target.')
      append('volumes', c.path + ':' + c.target)
      break
    case 'port':
      if (![c.port, c.target].every((v) => /^[1-9]\d{0,4}$/.test(v) && Number(v) <= 65535))
        throw Error('Enter ports between 1 and 65535.')
      append('ports', '127.0.0.1:' + c.port + ':' + c.target)
      break
    case 'detach': {
      const p = [...base, c.field]
      const key = isMap(doc.getIn(p, true)) ? list(svc[c.field])[c.index] : c.index
      if (key === undefined || !doc.deleteIn([...p, key])) throw Error('Refresh the diagram.')
      break
    }
  }
  // Reparse after edits so dangling aliases or cycles never replace the original.
  const next = doc.toString({ lineWidth: 0, collectionStyle: 'block' })
  const model = graph(next)
  if (c.op === 'dependency' && model.problems.some((s) => s.startsWith('Circular')))
    throw Error('That would create a circular dependency.')
  return next
}
