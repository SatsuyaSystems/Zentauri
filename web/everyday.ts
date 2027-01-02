import type { Snapshot } from './model.ts'

export function recentResource(hash: string, data: Snapshot) {
  const [prefix, group, view, encoded] = hash.split('?')[0].split('/')
  if (prefix !== '#' || view !== 'view' || !encoded) return
  let id: string
  try {
    id = decodeURIComponent(encoded)
  } catch {
    return
  }
  const path = '#/' + group + '/view/' + encodeURIComponent(id)
  if (group === 'containers') {
    const c = data.containers.find((c) => c.id === id)
    if (c) return { path, label: c.name, group }
  } else if (
    group === 'stacks' &&
    (data.deployments.some((d) => d.name === id) || data.containers.some((c) => c.stack === id))
  )
    return { path, label: id, group }
  else if (
    (group === 'images' || group === 'networks' || group === 'volumes') &&
    data[group].some((i) => i.name === id)
  )
    return { path, label: id, group }
}
export function safeDraft(raw: Record<string, unknown>) {
  const spec: Record<string, string> = {}
  for (const k of ['cpus', 'memory', 'pidsLimit', 'memoryReservation', 'shmSize', 'cpuShares']) {
    const v = raw[k]
    if (typeof v === 'string' && /^\d{1,10}(?:\.\d{1,4})?$/.test(v)) spec[k] = v
  }
  if (
    typeof raw.restart === 'string' &&
    ['always', 'on-failure', 'no', 'unless-stopped'].includes(raw.restart)
  )
    spec.restart = raw.restart
  return spec
}
export function troubleshoot(message: string) {
  const hints: [RegExp, string][] = [
    [
      /port is already allocated|address already in use|bind.*failed/i,
      'Check the host port in Network Center. Pick an unused port or stop the conflicting service.',
    ],
    [/no space left|disk quota/i, 'Check free space in Files and review unused images and the build cache.'],
    [
      /manifest unknown|no matching manifest/i,
      'Check the image tag and whether the publisher supports this host architecture.',
    ],
    [
      /pull access denied|authentication required/i,
      'Check the image name and sign in to the matching registry.',
    ],
    [
      /permission denied|read-only file system/i,
      'Check the mount mode and file owner against the user running the service.',
    ],
    [/cannot connect to the docker daemon/i, 'Check the engine and socket for the selected environment.'],
    [/connection refused/i, 'Confirm that the target is running and listening on the expected port.'],
    [/network .*not found/i, 'Check the network name and create the external network first.'],
  ]
  const hint = hints.find(([re]) => re.test(message))?.[1]
  return hint ? message + ' ' + hint : message
}
