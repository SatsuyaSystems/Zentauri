import type { Registry } from './model'

// These hosts offer public images. Listing one must never add a Docker login,
// fetch a remote catalog or imply that a specific repository is accessible.
const defaults = [
  { host: 'docker.io', label: 'Docker Hub', example: 'library/nginx' },
  { host: 'ghcr.io', label: 'GitHub Container Registry', example: 'owner/image' },
  { host: 'quay.io', label: 'Quay.io', example: 'prometheus/prometheus' },
  { host: 'registry.k8s.io', label: 'Kubernetes', example: 'pause' },
]

export type RegistryEntry = {
  name: string
  provider?: (typeof defaults)[number]
  configured: boolean
  allowed: boolean
}

// These aliases identify the same provider in the UI. Keep the original CLI
// key for disconnects. Image policy intentionally has stricter alias rules.
function providerKey(name: string) {
  const key = name.toLowerCase().replace(/:0*443$/, '')
  return [
    'https://index.docker.io/v1/',
    'index.docker.io',
    'registry-1.docker.io',
    'registry.hub.docker.com',
  ].includes(key)
    ? 'docker.io'
    : key
}

export function publicRegistry(name: string) {
  const key = providerKey(name)
  return defaults.find((item) => item.host === key)
}

function policyKey(name: string) {
  const host = name.trim().toLowerCase()
  return host === 'index.docker.io' ? 'docker.io' : host
}

export function registryAllowed(name: string, policy?: string) {
  return !policy || policy.split(',').some((item) => policyKey(item) === policyKey(name))
}

export function registryCatalog(saved: Registry[], policy?: string): RegistryEntry[] {
  const entries = saved.map(({ name }) => ({
    name,
    provider: publicRegistry(name),
    configured: true,
    allowed: registryAllowed(name, policy),
  }))
  for (const provider of defaults) {
    if (!registryAllowed(provider.host, policy)) continue
    if (entries.some((entry) => entry.allowed && entry.provider === provider)) continue
    entries.push({ name: provider.host, provider, allowed: true, configured: false })
  }
  return entries
}

export function imagesFromRegistry<T extends { id: string; name: string }>(images: T[], name: string) {
  const host = providerKey(name)
  return images.filter((image) => {
    if (image.name === image.id) return false
    const [first, path] = image.name.split('/', 2)
    const explicit = path && (first.includes('.') || first.includes(':') || first === 'localhost')
    return (explicit ? providerKey(first) : 'docker.io') === host
  })
}
