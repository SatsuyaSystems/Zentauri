import type { Snapshot } from './model.ts'
import { quickApps, quickDefaults, installIssue, availablePort, type Installation } from './quickInstall.ts'
import { companionImages } from './stackCatalog.ts'

// Group recipes contain no ports, paths, credentials or per-host overrides.
export function planGroup(
  names: string[],
  data: Snapshot,
  limits = false,
  listeners: number[] = [],
  prefix = '',
  volume = false,
) {
  if (prefix && !/^[a-z0-9][a-z0-9_-]{0,30}$/.test(prefix))
    throw Error('Use a lowercase stack prefix of up to 31 characters.')
  if (names.length < 2 || names.length > 8 || new Set(names).size !== names.length)
    throw Error('Choose two to eight different apps.')
  const ports = [...listeners]
  return names.map((name) => {
    const app = quickApps.find((item) => item.name === name)
    if (!app) throw Error('Unknown application.')
    const settings = quickDefaults(app, data, limits)
    if (prefix) settings.name = prefix + '-' + settings.name
    if (volume) settings.storage = 'volume'
    settings.port = String(availablePort(data, app.port, ports))
    const issue = installIssue(app, settings, data, limits)
    if (issue) throw Error(issue)
    ports.push(Number(settings.port))
    return { app, settings }
  })
}
export function checkUpdate(entry: Installation, tag: string) {
  const app = quickApps.find((item) => item.name === entry.app)
  const version = (v: string) => /^v?(\d+)(?:\.|-|$)/.exec(v)?.[1]
  const current = entry.image.slice(entry.image.lastIndexOf(':') + 1)
  const warnings: string[] = []
  if (!app || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(tag)) return ['Enter a valid image tag.']
  if (current === tag) warnings.push('The tag is unchanged. Check the registry digest before pulling.')
  if (!version(current) || !version(tag))
    warnings.push('Floating or non-numeric tag. Major version compatibility is unknown.')
  else if (version(current) !== version(tag)) {
    warnings.push(
      Number(version(tag)) < Number(version(current))
        ? 'Major downgrade. Restore a matching data backup first.'
        : 'Major version change. Check the migration guide before deploying.',
    )
    if (['PostgreSQL', 'MariaDB', 'MongoDB', 'Redis', 'Valkey'].includes(app.name))
      warnings.push('Database format may change. Test a logical export and restore first.')
    if (app.name === 'Nextcloud' && Math.abs(Number(version(tag)) - Number(version(current))) > 1)
      warnings.push('Use intermediate Nextcloud releases. Do not skip major versions.')
  }
  if (entry.shared) warnings.push('Back up the external database separately and check its server version.')
  for (const [name, image] of Object.entries(companionImages(app, tag))) {
    if (entry.shared && name === 'database') continue
    if (!entry.services?.some(([service, ref]) => name === service && ref === image))
      warnings.push('Review companion ' + name + ' → ' + image)
  }
  return warnings
}

// Accept only the explicit redacted export format. Never carry host paths, ports,
// network ownership, identity fields or privileged settings into a shared preset.
export function portableTemplate(source: string) {
  const lines = source.split('\n'),
    start = lines.indexOf('services:')
  if (start < 0 || !/^  "[^"]+":$/.test(lines[start + 1] || '')) throw Error('Unsupported Compose export.')
  const service: Record<string, unknown> = {}
  for (const line of lines.slice(start + 2)) {
    const match = /^    (\w+): (.*)$/.exec(line)
    if (!match) break
    const [, key, raw] = match
    if (
      ![
        'image',
        'restart',
        'cpus',
        'mem_limit',
        'read_only',
        'init',
        'environment',
        'command',
        'entrypoint',
        'ports',
      ].includes(key)
    )
      continue
    const value = JSON.parse(raw)
    if (key === 'ports') {
      const expose = [
        ...new Set(
          (value as { target: number; protocol: string }[])
            .filter((p) => Number.isInteger(p.target) && ['udp', 'tcp'].includes(p.protocol))
            .map((p) => p.target + '/' + p.protocol),
        ),
      ]
      if (expose.length) service.expose = expose
    } else if (['environment', 'command', 'entrypoint'].includes(key)) {
      if (
        !value ||
        typeof value !== 'object' ||
        !Object.values(value).every(
          (s) => typeof s === 'string' && /^\$\{ZENTAURI_1_\w+:\?Provide \w+ for service 1\}$/.test(s),
        )
      )
        throw Error('Container export includes non-placeholder values.')
      service[key] = value
    } else service[key] = value
  }
  if (typeof service.image !== 'string' || !service.image || /\s|\$/.test(service.image))
    throw Error('Choose a container with a reusable image.')
  return JSON.stringify({ services: { app: service } }, null, 2)
}
