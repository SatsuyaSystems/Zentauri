import type { Draft } from './gameServers.ts'

export type Provider = 'modrinth' | 'curseforge'
export type Project = { id: string; slug: string; title: string; summary: string }
export type Dependency = { project: string; kind: 'required' | 'incompatible'; release?: string }
export type Release = { id: string; title: string; date: string; dependencies?: Dependency[] }
export type Addon = {
  provider: Provider
  project: string
  slug: string
  release: string
  dependencies?: Dependency[]
  loader: string
  version: string
}

export function readAddons(value: string): Addon[] {
  if (!value) return []
  const items: unknown = JSON.parse(value)
  if (!Array.isArray(items) || items.length > 50) throw Error('Choose up to 50 projects.')
  const found = new Set<string>()
  for (const item of items) {
    const id = item.provider === 'modrinth' ? /^[A-Za-z0-9]{1,24}$/ : /^\d{1,16}$/
    const key = item.provider + ':' + item.project
    if (
      !['modrinth', 'curseforge'].includes(item.provider) ||
      typeof item.release !== 'string' ||
      typeof item.project !== 'string' ||
      !id.test(item.project) ||
      !id.test(item.release) ||
      typeof item.slug !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(item.slug) ||
      typeof item.loader !== 'string' ||
      !/^[a-z]{3,15}$/.test(item.loader) ||
      typeof item.version !== 'string' ||
      !/^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/.test(item.version) ||
      Object.keys(item).some(
        (k) => !['provider', 'project', 'release', 'slug', 'loader', 'version', 'dependencies'].includes(k),
      ) ||
      (item.dependencies !== undefined &&
        (!Array.isArray(item.dependencies) ||
          item.dependencies.length > 50 ||
          item.dependencies.some(
            (dep: Dependency) =>
              !dep ||
              typeof dep.project !== 'string' ||
              !id.test(dep.project) ||
              !['required', 'incompatible'].includes(dep.kind) ||
              (dep.release !== undefined && (typeof dep.release !== 'string' || !id.test(dep.release))) ||
              Object.keys(dep).some((k) => !['kind', 'project', 'release'].includes(k)),
          ))) ||
      found.has(key)
    )
      throw Error('Choose a release from the catalog.')
    found.add(key)
  }
  return items
}

export function addonIssue(d: Draft) {
  try {
    const items = readAddons(d.addons)
    if (!items.length) return ''
    if (
      !['Paper', 'Purpur', 'Fabric', 'Forge', 'NeoForge'].includes(d.server) ||
      !d.version ||
      items.some((x) => x.loader !== d.server.toLowerCase() || x.version !== d.version)
    )
      return 'Choose compatible releases for the selected Minecraft version and loader, or remove incompatible projects.'
    if (d.runtime === 'java8' && items.some((x) => x.provider === 'curseforge'))
      return 'Choose Java 17 or newer for CurseForge.'
    for (const item of items) {
      for (const dep of item.dependencies || []) {
        const other = items.find((a) => a.provider === item.provider && a.project === dep.project)
        const match = other && (!dep.release || dep.release === other.release)
        const target = (other?.slug || dep.project) + (dep.release ? ' · ' + dep.release : '')
        if (dep.kind === 'required' && !match) return item.slug + ' requires ' + target + '.'
        if (dep.kind === 'incompatible' && match) return item.slug + ' conflicts with ' + target + '.'
      }
    }
    return ''
  } catch {
    return 'Select up to 50 distinct projects from the catalog.'
  }
}

export function addonEnvironment(d: Draft): Record<string, string> {
  if (!d.addons) return {}
  const items = readAddons(d.addons)
  const refs = (provider: Provider) =>
    items
      .filter((x) => x.provider === provider)
      .map((x) => x.project + ':' + x.release)
      .join(',')
  return { MODRINTH_PROJECTS: refs('modrinth'), CURSEFORGE_FILES: refs('curseforge') }
}
