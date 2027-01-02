export type LocalNetwork = {
  name: string
  address: string
  subnet: string
  gateway: string
  networkId: string
  wireless: boolean
  kind?: string
  reason?: string
}

type Settings = {
  enabled: boolean
  interface: string
  networkId: string
  port: number
  hostname: string
  revision: string
}

export type NetworkStatus = Settings & {
  available: true
  interfaces: LocalNetwork[]
  state: 'disabled' | 'active' | 'waiting' | 'error'
  message: string
  url: string
  ipUrl: string
  mdns: boolean
  qr?: string
  ipQr?: string
  certificate?: { pem: string; fingerprint: string; expires: string }
}

export type HomeStatus = NetworkStatus | { available: false; reason?: string }

export function networkDraft({ enabled, interface: name, networkId, port, hostname, revision }: Settings) {
  return { enabled, interface: name, networkId, port: String(port), hostname, revision, trustedId: '' }
}
export type NetworkDraft = ReturnType<typeof networkDraft>

// Interface names survive a Wi-Fi change. An old choice must never select the new network.
export function selectedNetwork(status: NetworkStatus, draft: NetworkDraft) {
  return status.interfaces.find(
    (item) => item.name === draft.interface && item.networkId && item.networkId === draft.networkId,
  )
}

export function refreshedDraft(status: HomeStatus, draft?: NetworkDraft) {
  if (
    draft?.trustedId &&
    (!status.available || status.revision !== draft.revision || !selectedNetwork(status, draft))
  )
    return { ...draft, trustedId: '' }
  return draft
}

export function reviewSettings(status: NetworkStatus, draft: NetworkDraft) {
  const selected = selectedNetwork(status, draft)
  const conflict = status.revision !== draft.revision
  const newNetwork = draft.interface !== status.interface || draft.networkId !== status.networkId
  const needsTrust = draft.enabled && (!status.enabled || newNetwork)
  const changed =
    status.enabled !== draft.enabled ||
    (draft.enabled &&
      (newNetwork || draft.port !== String(status.port) || draft.hostname !== status.hostname))
  const validHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.local$/.test(draft.hostname)
  const port = Number(draft.port)
  const validPort = /^\d{4,5}$/.test(draft.port) && port >= 1024 && port <= 65535 && port !== 7878
  const valid =
    !draft.enabled ||
    (selected && validHost && validPort && (!needsTrust || draft.trustedId === selected.networkId))
  let payload: Settings | undefined
  if (changed && valid && !conflict) {
    // Switching off must keep the saved trust identity, even when that network is offline.
    const source = draft.enabled ? draft : status
    payload = {
      enabled: draft.enabled,
      interface: source.interface,
      networkId: source.networkId,
      hostname: source.hostname,
      port: Number(source.port),
      revision: status.revision,
    }
  }
  return { selected, changed, needsTrust, validHost, validPort, conflict, payload }
}

export function connectionOptions(status: NetworkStatus) {
  if (status.state !== 'active') return []
  const options = [
    { label: 'Hostname', url: status.url, qr: status.qr },
    { label: 'IP address', url: status.ipUrl, qr: status.ipQr },
  ]
  return options.filter(({ url }) => {
    try {
      const parsed = new URL(url)
      return parsed.protocol === 'https:' && !parsed.username && !parsed.password
    } catch {
      return false
    }
  })
}

export function certificateDer(pem: string) {
  const match = /^-----BEGIN CERTIFICATE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END CERTIFICATE-----$/.exec(
    pem.trim(),
  )
  if (!match) return
  const body = match[1].replace(/[\r\n]/g, '')
  if (!body || body.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return
  const binary = atob(body)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}
