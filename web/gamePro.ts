export type Mod = {
  name: string
  id?: string
  version?: string
  sha512: string
  loader: string
  serverOnly: boolean
  dependencies: { id: string; range: string }[]
}
export type ModData = { mods: Mod[]; env: Record<string, string> }
export type ManifestEntry = { name: string; url: string; sha512: string }
export function loaderOf(env: Record<string, string>) {
  const type = env.TYPE || 'Unspecified'
  const version = env.FABRIC_LOADER_VERSION || env.NEOFORGE_VERSION || env.FORGE_VERSION || ''
  return { type, version, minecraft: env.VERSION || 'unspecified' }
}
export function issues(mod: Mod, mods: Mod[], client?: Set<string>) {
  const warnings: string[] = []
  if (!mod.id) warnings.push('Unidentified metadata')
  if (!mod.serverOnly && client && !client.has(mod.sha512)) warnings.push('Missing or different client JAR')
  const platforms = new Set(['java', 'minecraft', 'fabricloader', 'forge', 'neoforge'])
  for (const dep of mod.dependencies) {
    if (platforms.has(dep.id)) continue
    const match = mods.find((m) => m.id === dep.id)
    if (!match) warnings.push('Check server dependency ' + dep.id + ' ' + dep.range)
    else if (!mod.serverOnly && !match.serverOnly && client && !client.has(match.sha512))
      warnings.push('Check client dependency ' + dep.id + ' ' + dep.range)
  }
  return warnings
}
export function manifest(data: ModData, downloads: ManifestEntry[], selected: string[]) {
  const files = downloads
    .filter(
      (f) =>
        selected.includes(f.sha512) &&
        data.mods.some((m) => m.id && !m.serverOnly && m.sha512 === f.sha512) &&
        /^https:\/\/cdn\.modrinth\.com\/data\/[^?#]+$/.test(f.url) &&
        /^[a-f0-9]{128}$/.test(f.sha512),
    )
    .map(({ name, url, sha512 }) => ({ name, url, sha512 }))
  return { format: 'zentauri-client-mods-v1', ...loaderOf(data.env), files }
}
export async function hashClient(files: File[]) {
  if (!crypto.subtle) throw Error('Use HTTPS or localhost for local checksum comparison.')
  if (files.length > 512 || files.some((f) => !f.name.endsWith('.jar') || f.size > 128 * 1024 ** 2))
    throw Error('Select up to 512 JARs, each under 128 MiB.')
  const hashes = new Set<string>()
  for (const f of files) {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-512', await f.arrayBuffer()))
    hashes.add(Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(''))
  }
  return hashes
}
