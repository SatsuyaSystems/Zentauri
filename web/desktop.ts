import type { Container } from './model.ts'
import { portBindings } from './insights.ts'
import { catalog } from './stackCatalog.ts'

const repository = (name: string) =>
  name
    .split('@')[0]
    .replace(/:[^/]*$/, '')
    .replace(/^(?:docker\.io\/)?(?:library\/)?/, '')
const apps = new Map(catalog.map((app) => [repository(app.image), app]))
export function matchApp(image: string) {
  return apps.get(repository(image))
}

export function webAddress(input: string) {
  try {
    const url = new URL(input)
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    )
      return url.href
  } catch {}
  return ''
}

export function launcherLinks(c: Container, hostname: string, local: boolean) {
  if (!local || c.state !== 'running') return []
  const app = matchApp(c.image)
  const links = new Set<string>()
  for (const { port, protocol, external, addr, host, active } of portBindings([c])) {
    if (!active || !host || protocol !== 'tcp') continue
    if (!external && !['localhost', '127.0.0.1', '[::1]'].includes(hostname)) continue
    if (
      !['80', '443', '3000', '5000', '8000', '8080', '8081', '8443', '8888', '9000', '9443'].includes(port) &&
      (!app || app.target !== Number(port) || /database|cache|messaging/i.test(app.category))
    )
      continue
    const target = ['All interfaces', '0.0.0.0', '::'].includes(addr)
      ? hostname
      : addr.includes(':')
        ? '[' + addr + ']'
        : addr
    const link = webAddress(
      (['443', '8443', '9443'].includes(port) ? 'https://' : 'http://') + target + ':' + host,
    )
    if (link) links.add(link)
  }
  return [...links]
}
