import type { Container, Details, Snapshot } from './model.ts'
import {
  defaults,
  newGamePassword,
  gameRequest,
  games,
  javaServers,
  modes,
  difficulties,
  readGamePassword,
  readGameAdminPassword,
  worldFolder,
  type Draft,
  type Game,
} from './gameServers.ts'

export interface GameArchive {
  id: string
  time: number
  scheduled: boolean
  size: number
  sha256: string
}
export interface GameStatus {
  name: string
  key: string
  kind: 'bind' | 'volume'
  source: string
  target: string
  running: boolean
  writable: boolean
  archives: GameArchive[]
  alerts?: { joins: boolean } | null
  commands?: {
    id: string
    text: string
    minutes: number
    announcement: boolean
    last?: number
    next: number
    error?: string
  }[]
  maintenance?: {
    hours: number
    notice: number
    backup: boolean
    beforeDeploy: boolean
    next: number
    last?: number
    announced?: string
    error?: string
  } | null
  schedule?: { hours: number; keep: number; next: number; last: number; error: string } | null
}
export type GameProject = Details & {
  currentRevision?: string
  overrides?: string[]
  env?: string
  imageUpdates?: boolean
  credential?: string
  registryAccount?: string
  stablePaths?: boolean
  force?: boolean
  pull?: string
}
export type EditGame = {
  c: Container
  storageKey?: string
  draft: Draft
  volume: string
  revision: string
  legacy: boolean
  options: Pick<
    GameProject,
    'imageUpdates' | 'credential' | 'registryAccount' | 'stablePaths' | 'force' | 'pull'
  >
}

export function availableForEdit(data: Snapshot, c: Container) {
  return {
    ...data,
    containers: data.containers.filter((v) => v.id !== c.id),
    deployments: data.deployments.filter((d) => d.name !== c.stack),
    volumes: data.volumes.filter((v) => !c.volumes?.includes(v.name)),
  }
}

export function copySettings(source: Draft, data: Snapshot, restricted = false): Draft {
  const fresh = defaults(source.game, data, restricted)
  return {
    ...source,
    name: fresh.name,
    port: fresh.port,
    auxiliary: fresh.auxiliary,
    udp: fresh.udp,
    storage: fresh.storage,
    folder: null,
    external: false,
    ip: '',
    password: source.password ? newGamePassword() : fresh.password,
    adminPassword: fresh.adminPassword,
  }
}

// The saved Compose revision is the only settings store. Do not copy passwords into metadata.
// Regenerate and compare the entire file before permitting a guided edit.
const prefix = '# zentauri-game-v1 '
export function guidedRequest(draft: Draft, data: Snapshot, volume: string, edit?: EditGame) {
  const request = gameRequest(draft, data, volume)
  // Omit empty extensions so older presets still round-trip byte for byte.
  const {
    password: _password,
    adminPassword: _admin,
    pack,
    packVersion,
    sleep,
    addons,
    npcStream,
    startupBackups,
    playerLogging,
    ...base
  } = draft
  const settings = {
    ...base,
    ...(pack || packVersion || sleep !== '0' ? { pack, packVersion, sleep } : {}),
    ...(addons || npcStream || startupBackups || playerLogging
      ? { addons, npcStream, startupBackups, playerLogging }
      : {}),
  }
  const meta = JSON.stringify({ settings, volume: draft.storage === 'volume' ? volume : '' })
  const yaml =
    request.yaml.trimEnd() +
    '\n' +
    prefix +
    btoa(Array.from(new TextEncoder().encode(meta), (b) => String.fromCharCode(b)).join('')) +
    '\n'
  if (edit)
    return {
      name: edit.c.stack,
      source: 'editor',
      yaml,
      createOnly: false,
      expectedRevision: edit.revision,
      ...edit.options,
    }
  return { ...request, yaml }
}

export function readSettings(
  p: GameProject,
  game: Game,
  data: Snapshot,
  c: Container,
  status: GameStatus,
): EditGame | undefined {
  const revision = p.currentRevision || p.revision
  if (
    !revision ||
    p.name !== c.stack ||
    p.source !== 'editor' ||
    p.imported ||
    p.overrides?.length ||
    p.env ||
    data.containers.filter((v) => v.stack === c.stack).length !== 1 ||
    c.service !== 'server' ||
    c.oneOff ||
    c.protected
  )
    return
  const free = availableForEdit(data, c)
  try {
    const line = p.yaml.trimEnd().split('\n').at(-1)!
    const legacy = !line.startsWith(prefix)
    let draft: Draft, volume: string
    if (legacy) {
      const match = legacyMinecraft(p, game, free)
      if (!match) return
      ;({ draft, volume } = match)
    } else {
      const meta = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(
          Uint8Array.from(atob(line.slice(prefix.length)), (v) => v.charCodeAt(0)),
        ),
      )
      draft = {
        ...meta.settings,
        pack: meta.settings.pack ?? '',
        packVersion: meta.settings.packVersion ?? '',
        sleep: meta.settings.sleep ?? '0',
        addons: meta.settings.addons ?? '',
        npcStream: meta.settings.npcStream ?? '',
        startupBackups: meta.settings.startupBackups ?? '',
        playerLogging: meta.settings.playerLogging ?? false,
        password: readGamePassword(p.yaml),
        adminPassword: readGameAdminPassword(p.yaml),
      }
      volume = meta.volume
      const schema = defaults(game, free)
      if (
        !Object.entries(schema).every(([key, v]) =>
          key === 'folder'
            ? draft.folder === null || typeof draft.folder === 'string'
            : typeof v === typeof draft[key as keyof Draft],
        )
      )
        return
      if (guidedRequest(draft, free, volume).yaml.trimEnd() !== p.yaml.trimEnd()) return
    }
    const bind = draft.storage === 'folder'
    if (
      draft.game !== game ||
      draft.name !== c.stack ||
      status.target !== games[game].path ||
      status.kind !== (bind ? 'bind' : 'volume') ||
      status.source !== (bind ? worldFolder(draft) : c.stack + '_' + volume)
    )
      return
    const { imageUpdates, credential, registryAccount, stablePaths, force, pull } = p
    return {
      c,
      storageKey: status.key,
      draft,
      volume,
      revision,
      legacy,
      options: { imageUpdates, credential, registryAccount, stablePaths, force, pull },
    }
  } catch {
    // Invalid metadata, an unsupported revision or hand-edited Compose stays in the stack editor.
    return
  }
}

// Recognize the exact Minecraft files written by 1.1.0, including the original field order.
function legacyMinecraft(p: GameProject, game: Game, data: Snapshot) {
  if (game !== 'java' && game !== 'bedrock') return
  const text = p.yaml.trimEnd()
  const java = game === 'java'
  const value = (pattern: RegExp) => JSON.parse(text.match(pattern)?.[1] || 'null')
  const env = Object.fromEntries(
    Array.from(text.matchAll(/^      ([A-Z_]+): (".*")$/gm), (m) => [m[1], JSON.parse(m[2])]),
  )
  const folder = value(/^        source: (".*")$/m)
  const volume = text.match(/^  (world_[a-f0-9]{12}): \{\}$/m)?.[1] || ''
  const runtime = text.match(/    image: itzg\/minecraft-server:(\w+)/)?.[1] || 'stable'
  const [addr, port] = value(/^      - ("[0-9.:]+\/tcp")$/m).split(':')
  const [, ip, udp] = env.SERVER_UDP_PORTS?.match(/^([\d.]+):(\d+)-/) || []
  const pick = (a: string[], v: string) => a.find((k) => k.toLowerCase() === v.toLowerCase())!
  const limit = Number(text.match(/^    mem_limit: (\d+)g$/m)?.[1])
  const d: Draft = {
    ...defaults(game, data),
    game,
    name: p.name,
    folder,
    storage: folder ? 'folder' : 'volume',
    runtime,
    port,
    external: addr === '0.0.0.0',
    ip: ip && ip !== '127.0.0.1' ? ip : '',
    udp: udp || '19140',
    memory: String(limit - Number(java)),
    cpus: value(/^    cpus: (".*")$/m),
    players: env.MAX_PLAYERS,
    server: java ? pick(javaServers, env.TYPE) : 'Vanilla',
    version: env.VERSION === 'LATEST' ? '' : env.VERSION,
    world: java ? env.LEVEL : env.LEVEL_NAME,
    seed: env.SEED || env.LEVEL_SEED || '',
    difficulty: pick(difficulties, env.DIFFICULTY),
    mode: pick(modes, java ? env.MODE : env.GAMEMODE),
    pvp: !java || env.PVP === 'true',
    whitelist: env.WHITELIST || '',
  }
  const keys = [
    'EULA',
    'MAX_PLAYERS',
    ...(java ? ['LEVEL'] : []),
    'DIFFICULTY',
    'ONLINE_MODE',
    ...(java
      ? [
          'TYPE',
          'VERSION',
          'MODE',
          'PVP',
          'INIT_MEMORY',
          'MAX_MEMORY',
          'MOTD',
          ...(d.seed ? ['SEED'] : []),
          ...(d.whitelist ? ['WHITELIST', 'ENFORCE_WHITELIST', 'ENABLE_WHITELIST'] : []),
        ]
      : [
          'SERVER_NAME',
          'VERSION',
          'LEVEL_NAME',
          'GAMEMODE',
          'SERVER_UDP_PORTS',
          ...(d.seed ? ['LEVEL_SEED'] : []),
        ]),
  ]
  if (
    env.EULA !== 'TRUE' ||
    env.ONLINE_MODE !== 'true' ||
    (java
      ? env.MOTD !== p.name ||
        env.INIT_MEMORY !== '1G' ||
        env.MAX_MEMORY !== d.memory + 'G' ||
        (d.whitelist && (env.ENFORCE_WHITELIST !== 'true' || env.ENABLE_WHITELIST !== 'true'))
      : env.SERVER_NAME !== p.name)
  )
    return
  const generated = gameRequest(d, data, volume).yaml
  const original = generated.replace(/    environment:\n[\s\S]*?    ports:\n/, () =>
    [
      '    environment:',
      ...keys.map((k) => '      ' + k + ': ' + JSON.stringify(env[k])),
      '    ports:',
      '',
    ].join('\n'),
  )
  if (original.trimEnd() === text) return { draft: d, volume }
}
