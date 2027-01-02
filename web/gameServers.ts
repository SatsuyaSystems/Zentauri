import { portBindings } from './insights.ts'
import { stackNames, type Container, type Snapshot } from './model.ts'
import {
  games,
  gameKeys,
  javaServers,
  runtimes,
  modes,
  difficulties,
  valheimPresets,
  terrariaModes,
  worldSizes,
  languages,
  deathPenalties,
  rateKeys,
  rates,
  multipliers,
  type Game,
} from './gamePresets.ts'

import { addonIssue, addonEnvironment } from './gameAddons.ts'
export { games, gameKeys, javaServers, runtimes, modes, difficulties, type Game } from './gamePresets.ts'

export function identify(c: Container) {
  const full = (c.imageRef || c.image).split(/[:@]/)[0]
  const repo = full.replace(/^(?:index\.|registry-1\.)?docker\.io\//, '')
  if (full === 'ghcr.io/lloesche/valheim-server') return 'valheim'
  if (repo === 'wolveix/satisfactory-server') return 'satisfactory'
  return gameKeys.find((k) => games[k].image === (games[k].image.startsWith('ghcr.io/') ? full : repo))
}

export function gameBinding(c: Container, game: Game) {
  const g = games[game]
  const ports = portBindings([c])
  // The game and query ports move together. Pick the first of the pair, even
  // if the query port happens to equal the usual game port.
  if (game === 'enshrouded' || game === 'cs2') return ports.find((p) => p.protocol === 'udp')
  if (['valheim', 'ark', 'rust', 'zomboid', 'vrising'].includes(game))
    return (
      ports.find(
        (p) =>
          p.protocol === 'udp' &&
          ports.some((q) => q.protocol === 'udp' && Number(q.port) === Number(p.port) + 1),
      ) ?? ports.find((p) => p.protocol === 'udp')
    )
  if (game === 'satisfactory')
    return (
      ports.find(
        (p) => p.protocol === 'tcp' && ports.some((q) => q.protocol === 'udp' && q.port === p.port),
      ) ?? ports.find((p) => p.protocol === 'udp')
    )
  return ports.find((p) => p.port === String(g.port) && p.protocol === g.protocol)
}
function available(base: string, existing: string[]) {
  if (!existing.includes(base)) return base
  let n = 2
  while (existing.includes(base + '-' + n)) n++
  return base + '-' + n
}

function randomHex(bytes: number) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
}
export function newWorld() {
  return 'world_' + randomHex(6)
}
export function newGamePassword() {
  return randomHex(10)
}

export function defaults(game: Game, data: Snapshot, restricted = false) {
  const g = games[game]
  const ports = new Set(portBindings(data.containers).map((p) => p.host + '/' + p.protocol))
  const busy = (n: number, proto: string) => ports.has(n + '/' + proto)
  let port: number = g.port
  while (
    !['dst', 'sevendays'].includes(game) &&
    port < 65535 &&
    (busy(port, g.protocol) ||
      (game === 'satisfactory' && busy(port, 'udp')) ||
      (['valheim', 'ark', 'rust', 'zomboid', 'vrising'].includes(game) && busy(port + 1, 'udp')))
  )
    port++
  let udp = 19140
  if (game === 'bedrock') {
    while (udp <= 65504 && Array.from({ length: 16 }, (_, i) => udp + i).some((n) => busy(n, 'udp')))
      udp += 16
  }
  let auxiliary = game === 'satisfactory' ? 8888 : 27015
  if (game === 'satisfactory' || game === 'palworld' || game === 'ark') {
    while (
      auxiliary < 65535 &&
      (auxiliary === port || (game === 'ark' && auxiliary === port + 1) || busy(auxiliary, g.protocol))
    )
      auxiliary++
  }
  const maxGiB = Math.floor(data.host.memory / 2 ** 30)
  const memory = g.memory
  return {
    game,
    name: available(g.slug, [...stackNames(data), ...data.containers.map((c) => c.name)]),
    port: String(port),
    storage: restricted ? 'volume' : 'folder',
    folder: null as string | null,
    external: false,
    ip: '',
    udp: String(udp),
    auxiliary: String(auxiliary),
    memory: String(maxGiB ? Math.max(1, Math.min(memory, maxGiB - 1)) : memory),
    cpus: String(Math.min(data.host.cpus || 2, 2)),
    players: String(g.players),
    password: ['valheim', 'cs2', 'sevendays'].includes(game) ? newGamePassword() : '',
    adminPassword: ['palworld', 'ark', 'rust', 'zomboid', 'cs2', 'vrising'].includes(game)
      ? newGamePassword()
      : '',
    server: 'Vanilla',
    version: '',
    runtime: 'stable',
    mode: game === 'cs2' ? 'competitive' : 'Survival',
    difficulty: game === 'terraria' ? 'Classic' : game === 'valheim' ? 'Keep current' : 'Normal',
    world: game === 'cs2' ? 'de_inferno' : game === 'ark' ? 'TheIsland' : 'world',
    seed: game === 'rust' ? '12345' : '',
    message: '',
    whitelist: '',
    pvp: game === 'java',
    viewDistance: game === 'bedrock' ? '16' : '10',
    simulationDistance: game === 'bedrock' ? '4' : '10',
    forceMode: false,
    allowFlight: false,
    allowCheats: false,
    spawnProtection: '16',
    idleTimeout: game === 'bedrock' ? '30' : '0',
    spaceAge: false,
    autoPause: true,
    pauseOnJoin: false,
    autosaveInterval: game === 'valheim' ? '30' : '10',
    autosaveSlots: '5',
    backups: true,
    backupDays: '3',
    autoUpdate: true,
    worldSize: game === 'rust' ? '3500' : 'Medium',
    language: 'en-US',
    experimental: false,
    tickRate: '30',
    seasonalEvents: true,
    deathPenalty: 'Item',
    xpRate: '1',
    catchRate: '1',
    daySpeed: '1',
    nightSpeed: '1',
    gatherRate: '1',
    workSpeed: '1',
    pack: '',
    packVersion: '',
    sleep: '0',
    addons: '',
    startupBackups: '',
    npcStream: '',
    playerLogging: false,
  }
}
export type Draft = ReturnType<typeof defaults>

// Build validation and Compose mappings from the same port ranges. Bedrock
// advertises its UDP range to players and Satisfactory advertises its TCP
// messaging port. These need identical host and container port numbers.
function gamePorts(d: Draft) {
  const g = games[d.game]
  const host = Number(d.port)
  const auxiliary = Number(d.auxiliary)
  const target = [
    'valheim',
    'satisfactory',
    'ark',
    'enshrouded',
    'rust',
    'zomboid',
    'vrising',
    'cs2',
  ].includes(d.game)
    ? host
    : g.port
  const ports = [{ host, target, protocol: g.protocol, count: 1 }]
  switch (d.game) {
    case 'ark':
      ports.push(
        { host: host + 1, target: host + 1, protocol: 'udp', count: 1 },
        { host: auxiliary, target: auxiliary, protocol: 'udp', count: 1 },
      )
      break
    case 'bedrock':
      ports.push({ host: Number(d.udp), target: Number(d.udp), protocol: 'udp', count: 16 })
      break
    case 'dst':
      ports.push(
        { host: 11000, target: 11000, protocol: 'udp', count: 1 },
        { host: 12346, target: 12346, protocol: 'udp', count: 2 },
      )
      break
    case 'sevendays':
      ports.push(
        { host: 26901, target: 26901, protocol: 'udp', count: 2 },
        { host: 26900, target: 26900, protocol: 'tcp', count: 1 },
      )
      break
    case 'rust':
    case 'zomboid':
    case 'vrising':
    case 'valheim':
      ports.push({ host: host + 1, target: host + 1, protocol: 'udp', count: 1 })
      break
    case 'satisfactory':
      ports.push({ host, target, protocol: 'udp', count: 1 })
      ports.push({ host: auxiliary, target: auxiliary, protocol: 'tcp', count: 1 })
      break
    case 'palworld':
      ports.push({ host: auxiliary, target: 27015, protocol: 'udp', count: 1 })
      break
  }
  return ports
}
function range(start: number, count: number) {
  return count === 1 ? String(start) : start + '-' + (start + count - 1)
}

export function summary(d: Draft) {
  const g = games[d.game]
  const java = d.game === 'java'
  const image = g.image + ':' + (java ? d.runtime : g.tag)
  const address = d.external ? '0.0.0.0' : '127.0.0.1'
  const udp = range(Number(d.udp), 16)
  const mapped = gamePorts(d).map(
    (p) => address + ':' + range(p.host, p.count) + ':' + range(p.target, p.count) + '/' + p.protocol,
  )
  const subtitle = {
    rust: 'Seed ' + d.seed + ' · ' + d.worldSize,
    cs2: d.world + ' · ' + d.mode,
    dst: 'Klei · Surface & caves',
    vrising: d.world,
    zomboid: 'Steam · ' + d.world,
    sevendays: 'Navezgane',
    ark: d.world,
    enshrouded: 'Dedicated server',
    java: d.server + (d.pack ? ' · ' + d.pack : '') + ' · ' + (d.version || 'Latest'),
    bedrock: 'NetherNet · Latest',
    factorio: d.spaceAge ? 'Space Age' : 'Base game',
    terraria: d.difficulty + ' · ' + d.worldSize,
    valheim: 'Steam · Private',
    palworld: d.pvp ? 'PvP' : 'Cooperative',
    satisfactory: d.experimental ? 'Experimental' : 'Stable',
  }[d.game]
  return {
    image,
    mapped,
    udp,
    address,
    limit: Number(d.memory) + (java ? 1 : 0),
    subtitle,
    players: d.players,
  }
}
function numberIn(s: string, min: number, max: number) {
  return /^[1-9]\d*$/.test(s) && Number(s) >= min && Number(s) <= max
}
function reachableIPv4(ip: string) {
  const parts = ip.split('.')
  return (
    parts.length === 4 &&
    parts.every((p) => p === '0' || numberIn(p, 1, 255)) &&
    Number(parts[0]) > 0 &&
    Number(parts[0]) < 224 &&
    parts[0] !== '127'
  )
}
export const defaultFolder = (name: string) => '/srv/zentauri/games/' + name
export const worldFolder = (d: Draft) => d.folder ?? defaultFolder(d.name)

function folderIssue(folder: string) {
  if (!folder.startsWith('/') || folder.length > 512 || !/^[/\p{L}\p{N}_. -]+$/u.test(folder))
    return 'Enter an absolute Linux folder on the Docker host. Use letters, numbers, spaces, dots, hyphens or underscores.'
  const parts = folder.slice(1).split('/')
  if (
    parts.length < 2 ||
    parts.some((part) => !part || part.startsWith('.') || part.trim() !== part || part.length > 255)
  )
    return 'Choose a dedicated folder without hidden folders, empty segments or a trailing slash.'
  const [root, second, third] = parts
  if (
    ['bin', 'boot', 'dev', 'etc', 'lib', 'lib64', 'proc', 'root', 'run', 'sbin', 'sys', 'usr'].includes(
      root,
    ) ||
    (['home', 'media', 'var'].includes(root) && parts.length < 3) ||
    (root === 'var' &&
      (['run', 'log', 'spool'].includes(second) ||
        (second === 'lib' && ['docker', 'containerd', 'kubelet', 'zentauri'].includes(third)))) ||
    (root === 'srv' && ['zentauri-private', 'zentauri-backups'].includes(second))
  )
    return 'Choose a dedicated game folder outside system, account and backup directories.'
  if (root === 'srv' && second === 'zentauri' && (third !== 'games' || parts.length !== 4))
    return 'Inside /srv/zentauri, choose a separate folder directly under /srv/zentauri/games/.'
  return ''
}

export function checkGame(d: Draft, data: Snapshot, volume: string) {
  const { game, name } = d
  const g = games[game]
  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name))
    return 'Start the name with a lowercase letter or number. Use up to 63 lowercase letters, digits, hyphens or underscores.'
  if (stackNames(data).includes(name) || data.containers.some((c) => c.name === name))
    return 'A stack or container already uses this name.'
  if (d.storage === 'folder') {
    const issue = folderIssue(worldFolder(d))
    if (issue) return issue
  } else if (
    d.storage !== 'volume' ||
    !/^world_[a-f0-9]{12}$/.test(volume) ||
    data.volumes.some((v) => v.name === name + '_' + volume)
  )
    return 'This world volume is unavailable. Start a new draft.'
  const minPort = ['satisfactory', 'valheim', 'palworld', 'ark', 'enshrouded'].includes(game) ? 1024 : 1
  const maxPort = ['valheim', 'ark', 'rust', 'zomboid', 'vrising'].includes(game) ? 65534 : 65535
  if (!numberIn(d.port, minPort, maxPort))
    return 'Choose a host port between ' + minPort + ' and ' + maxPort + '.'
  if (game === 'bedrock') {
    if (!numberIn(d.udp, 1, 65520)) return 'Choose a starting UDP port from 1 to 65520.'
    if (d.external && !reachableIPv4(d.ip))
      return 'Enter the IPv4 address that players can reach on the Docker host.'
  }
  if (game === 'satisfactory' || game === 'palworld' || game === 'ark') {
    if (
      !numberIn(d.auxiliary, 1024, 65535) ||
      d.port === d.auxiliary ||
      (game === 'ark' && Number(d.auxiliary) === Number(d.port) + 1)
    )
      return 'Choose a second port between 1024 and 65535 that differs from the game port.'
  }
  const requested = gamePorts(d)
  const conflict = portBindings(data.containers).find((p) =>
    requested.some((r) => r.protocol === p.protocol && p.host >= r.host && p.host < r.host + r.count),
  )
  if (conflict)
    return (
      'Port ' +
      conflict.host +
      '/' +
      conflict.protocol +
      ' is assigned to ' +
      conflict.c.name +
      '. Choose another port.'
    )
  if (!numberIn(d.memory, 1, 1024)) return 'Choose a whole number of GiB between 1 and 1024.'
  if (data.host.memory && summary(d).limit * 2 ** 30 > data.host.memory)
    return 'The memory limit exceeds host memory. Choose a lower value.'
  if (!numberIn(d.cpus, 1, data.host.cpus || 1024))
    return 'Choose a CPU limit between 1 and ' + (data.host.cpus || 1024) + '.'
  if (!numberIn(d.players, game === 'valheim' ? 10 : 1, g.maxPlayers))
    return game === 'bedrock'
      ? 'This preset supports up to 16 players, one per UDP port.'
      : 'Choose between 1 and ' + g.maxPlayers + ' players.'
  if ((game === 'valheim' || d.password) && !/^[\w.-]{5,32}$/.test(d.password))
    return 'Use 5–32 letters, digits, dots, underscores or hyphens for the join password.'
  if (d.message && !/^[\p{L}\p{N} .,!?:'()_§-]{1,100}$/u.test(d.message))
    return 'Use up to 100 letters, numbers, spaces and simple punctuation for the server message.'
  if (!/^[\w-]{1,48}$/.test(d.world))
    return 'Use letters, numbers, underscores or hyphens for the world folder.'
  if (!/^[a-zA-Z0-9_ -]{0,64}$/.test(d.seed))
    return 'Use up to 64 letters, numbers, spaces, underscores or hyphens for the world seed.'
  if ((game === 'valheim' || game === 'factorio') && !numberIn(d.autosaveInterval, 1, 120))
    return 'Choose an autosave interval between 1 and 120 minutes.'
  if (game === 'factorio' || game === 'satisfactory') {
    if (
      game === 'satisfactory' &&
      d.startupBackups &&
      d.startupBackups !== '0' &&
      !numberIn(d.startupBackups, 1, 100)
    )
      return 'Keep between 0 and 100 startup backups.'
    if (!numberIn(d.autosaveSlots, 1, 100)) return 'Keep between 1 and 100 autosaves.'
    if (game === 'satisfactory' && !numberIn(d.tickRate, 10, 120))
      return 'Choose a tick rate between 10 and 120.'
    return ''
  }
  if (game === 'dst') {
    if (d.port !== '10999') return 'This cluster uses fixed UDP ports.'
    if (!/^pds-g\^[a-zA-Z0-9._^=-]{20,250}$/.test(d.adminPassword)) return 'Enter a Klei cluster token.'
    return ''
  }
  if (game === 'sevendays') return d.port === '26900' ? '' : 'Use port 26900 for this preset.'
  if (['rust', 'zomboid', 'cs2', 'vrising'].includes(game)) {
    if (Number(d.port) < 1024) return 'Choose a port above 1023.'
    if (!/^[a-zA-Z0-9]{12,32}$/.test(d.adminPassword) || d.adminPassword === d.password)
      return 'Use a separate admin password with 12–32 letters or digits.'
    if (
      game === 'rust' &&
      (!numberIn(d.seed, 1, 2147483647) ||
        !numberIn(d.worldSize, 1000, 6000) ||
        !numberIn(d.autosaveInterval, 1, 120))
    )
      return 'Choose a numeric seed, a world size from 1000 to 6000 and a save interval of 1–120 minutes.'
    if (
      game === 'cs2' &&
      (!['competitive', 'casual', 'deathmatch'].includes(d.mode) || !/^[a-z0-9_]{2,40}$/.test(d.world))
    )
      return 'Choose a valid mode and map name.'
    if (game === 'zomboid' && Number(d.memory) < 2) return 'Reserve at least 2 GiB to leave room for the JVM.'
    return ''
  }
  if (game === 'enshrouded') return ''
  if (game === 'palworld' || game === 'ark') {
    if (!/^[a-zA-Z0-9]{12,32}$/.test(d.adminPassword) || d.adminPassword === d.password)
      return 'Use a separate admin password with 12–32 letters or digits.'
    if (game === 'ark')
      return !d.pack || /^\d{1,15}(,\d{1,15}){0,49}$/.test(d.pack)
        ? ''
        : 'Enter up to 50 comma-separated Workshop IDs.'
    if (!Object.hasOwn(deathPenalties, d.deathPenalty)) return 'Choose a death penalty.'
    if (rateKeys.some((k) => !multipliers.includes(d[k]))) return 'Choose a supported gameplay multiplier.'
    return ''
  }
  if (game === 'valheim') {
    if (!valheimPresets.includes(d.difficulty)) return 'Choose a supported Valheim world preset.'
    if ([name, d.world].some((v) => v.toLowerCase().includes(d.password.toLowerCase())))
      return 'Choose a password that does not appear in the server or world name.'
    if (d.backups && !numberIn(d.backupDays, 1, 30)) return 'Keep hourly world backups for 1 to 30 days.'
    return ''
  }
  if (game === 'terraria') {
    if (d.npcStream && d.npcStream !== '0' && !numberIn(d.npcStream, 1, 60))
      return 'Use an NPC stream rate of 0–60.'
    if (
      !terrariaModes.includes(d.difficulty) ||
      !worldSizes.includes(d.worldSize) ||
      !languages.includes(d.language)
    )
      return 'Choose a supported Terraria difficulty, world size and language.'
    return ''
  }
  if (!modes.includes(d.mode) || !difficulties.includes(d.difficulty))
    return 'Choose a game mode and difficulty.'
  const bedrock = game === 'bedrock'
  if (!numberIn(d.viewDistance, bedrock ? 5 : 3, 32))
    return 'Choose a view distance between ' + (bedrock ? 5 : 3) + ' and 32 chunks.'
  if (!numberIn(d.simulationDistance, bedrock ? 4 : 3, bedrock ? 12 : 32))
    return bedrock
      ? 'Choose a tick distance between 4 and 12 chunks.'
      : 'Choose a simulation distance between 3 and 32 chunks.'
  if (d.idleTimeout !== '0' && !numberIn(d.idleTimeout, 1, 1440))
    return 'Set an idle timeout from 0 to 1440 minutes.'
  if (d.whitelist.length > 2048) return 'The player list is too long.'
  if (game === 'java') {
    const addonError = addonIssue(d)
    if (addonError) return addonError
    if (!javaServers.includes(d.server) || !runtimes.includes(d.runtime))
      return 'Choose a supported server and Java runtime.'
    if (d.sleep !== '0' && !numberIn(d.sleep, 1, 1440))
      return 'Choose an empty server timeout from 0 to 1440 minutes.'
    if (d.server === 'Modrinth' || d.server === 'CurseForge') {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(d.pack))
        return 'Enter the modpack slug from its project URL.'
      if (d.server === 'CurseForge' && d.runtime === 'java8')
        return 'Choose Java 17 or newer for the built-in CurseForge integration.'
      if (
        d.packVersion &&
        !(d.server === 'Modrinth' ? /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,95}$/ : /^[1-9]\d{0,14}$/).test(
          d.packVersion,
        )
      )
        return d.server === 'Modrinth'
          ? 'Use a Modrinth version ID or version number.'
          : 'Enter a numeric CurseForge file ID.'
    } else if (d.pack || d.packVersion) return 'Choose a modpack provider or clear the modpack fields.'
    if (d.version && !/^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/.test(d.version))
      return 'Enter a release such as 1.21.4 or leave it blank for the latest release.'
    if (d.whitelist && d.whitelist.split(',').some((n) => !/^\w{1,16}$/.test(n.trim())))
      return 'Separate Java player names with commas. Only letters, digits and underscores are supported.'
    if (d.spawnProtection !== '0' && !numberIn(d.spawnProtection, 1, 1024))
      return 'Choose a spawn protection radius between 0 and 1024 blocks.'
  } else if (d.whitelist && d.whitelist.split(',').some((n) => !/^[\w -]{1,32}:\d{1,20}$/.test(n.trim())))
    return 'Enter each player as Gamertag:XUID, separated by commas.'
  return ''
}

// Keep non-UI settings from the previous file. Use jq environment access for
// all user data and replace only a successfully generated JSON document.
const privateServer = [
  'mkdir -p /factorio/config',
  'cd /factorio/config',
  'if [ ! -f server-settings.json ]; then',
  '  cp /opt/factorio/data/server-settings.example.json server-settings.json',
  'fi',
  "jq -e '",
  '  .visibility = {"public":false,"lan":false}',
  '  | .name = env.INSTANCE_NAME',
  '  | .max_players = (env.PLAYER_LIMIT | tonumber)',
  '  | .game_password = env.GAME_PASSWORD',
  '  | .auto_pause = (env.AUTO_PAUSE == "true")',
  '  | .auto_pause_when_players_connect = (env.PAUSE_ON_JOIN == "true")',
  '  | .autosave_interval = (env.AUTOSAVE_INTERVAL | tonumber)',
  '  | .autosave_slots = (env.AUTOSAVE_SLOTS | tonumber)',
  "' server-settings.json > server-settings.json.tmp",
  'mv server-settings.json.tmp server-settings.json',
  'cd /',
  'exec /docker-entrypoint.sh',
].join('\n')

// Only the single-line environment entries emitted by gameRequest. The
// settings metadata never needs to hold a second copy of the password.
const passwordLine =
  /^( +(?:GAME_PASSWORD|SERVER_PASS|SERVER_PASSWORD|PASSWORD|CS2_PW|SERVERPASSWORD): )(?!""$).*$/gm
const adminLine =
  /^( +(?:ADMIN_PASSWORD|RUST_RCON_PASSWORD|CS2_RCONPW|RCON_PASSWORD|DST_CLUSTER_TOKEN): ).*$/gm
export function redactGamePassword(yaml: string) {
  return yaml.replace(passwordLine, '$1"[hidden]"').replace(adminLine, '$1"[hidden]"')
}
function readSecret(yaml: string, line: RegExp): string {
  const match = yaml.match(line)?.[0]
  if (!match) return ''
  const value = match.slice(match.indexOf(':') + 1).trim()
  return /^"[\w.^=-]*"$/.test(value) ? value.slice(1, -1) : ''
}
export const readGamePassword = (yaml: string) => readSecret(yaml, passwordLine)
export const readGameAdminPassword = (yaml: string) => readSecret(yaml, adminLine)

function environment(d: Draft, udp: string): Record<string, string> {
  switch (d.game) {
    case 'rust':
      return {
        RUST_SERVER_PORT: d.port,
        RUST_SERVER_QUERYPORT: String(Number(d.port) + 1),
        RUST_SERVER_NAME: d.name,
        RUST_RCON_PASSWORD: d.adminPassword,
        RUST_SERVER_SEED: d.seed,
        RUST_SERVER_WORLDSIZE: d.worldSize,
        RUST_SERVER_MAXPLAYERS: d.players,
        RUST_SERVER_SAVE_INTERVAL: String(Number(d.autosaveInterval) * 60),
      }
    case 'zomboid':
      return {
        PUID: '1000',
        PGID: '1000',
        ADMIN_PASSWORD: d.adminPassword,
        SERVER_NAME: d.world,
        DEFAULT_PORT: d.port,
        UDP_PORT: String(Number(d.port) + 1),
        MAX_PLAYERS: d.players,
        MEMORY_XMX_GB: String(Number(d.memory) - 1),
        UPDATE_ON_START: String(d.autoUpdate),
      }
    case 'cs2':
      return {
        CS2_SERVERNAME: d.name,
        CS2_STARTMAP: d.world,
        CS2_GAMEALIAS: d.mode,
        CS2_PORT: d.port,
        CS2_MAXPLAYERS: d.players,
        CS2_RCONPW: d.adminPassword,
        CS2_PW: d.password,
        CS2_LAN: '1',
        TV_ENABLE: '0',
      }
    case 'vrising':
      return {
        SERVER_NAME: d.name,
        SAVE_NAME: d.world,
        GAME_PORT: d.port,
        QUERY_PORT: String(Number(d.port) + 1),
        MAX_PLAYERS: d.players,
        RCON_PASSWORD: d.adminPassword,
        UPDATE_ON_START: String(d.autoUpdate),
      }
    case 'sevendays':
      return {
        SERVERNAME: d.name,
        SERVERPORT: '26900',
        SERVERPORT_1: '26901',
        SERVERPORT_2: '26902',
        SERVERVISIBILITY: '0',
        SERVERPASSWORD: d.password,
        SERVERMAXPLAYERCOUNT: d.players,
        GAMEWORLD: 'Navezgane',
      }
    case 'dst':
      return { DST_SERVER_ARCH: 'amd64', DST_CLUSTER_TOKEN: d.adminPassword }
    case 'enshrouded':
      return {
        PUID: '1000',
        PGID: '1000',
        SERVER_NAME: d.name,
        SERVER_PASSWORD: d.password,
        QUERY_PORT: d.port,
        MAX_PLAYERS: d.players,
      }
    case 'ark':
      return {
        SESSION_NAME: d.name,
        SERVER_MAP: d.world,
        SERVER_PASSWORD: d.password,
        ADMIN_PASSWORD: d.adminPassword,
        GAME_CLIENT_PORT: d.port,
        UDP_SOCKET_PORT: String(Number(d.port) + 1),
        SERVER_LIST_PORT: d.auxiliary,
        MAX_PLAYERS: d.players,
        UPDATE_ON_START: String(d.autoUpdate),
        PRE_UPDATE_BACKUP: String(d.backups),
        BACKUP_ON_STOP: String(d.backups),
        ...(d.pack ? { GAME_MOD_IDS: d.pack } : {}),
      }
    case 'factorio':
      return {
        INSTANCE_NAME: d.name,
        PLAYER_LIMIT: d.players,
        DLC_SPACE_AGE: String(d.spaceAge),
        GAME_PASSWORD: d.password,
        AUTO_PAUSE: String(d.autoPause),
        PAUSE_ON_JOIN: String(d.pauseOnJoin),
        AUTOSAVE_INTERVAL: d.autosaveInterval,
        AUTOSAVE_SLOTS: d.autosaveSlots,
      }
    case 'valheim':
      return {
        SERVER_NAME: d.name,
        WORLD_NAME: d.world,
        SERVER_PORT: d.port,
        SERVER_PUBLIC: 'false',
        SERVER_PASS: d.password,
        SERVER_ARGS:
          '-saveinterval ' +
          Number(d.autosaveInterval) * 60 +
          (d.difficulty === 'Keep current' ? '' : ' -preset ' + d.difficulty.toLowerCase()),
        CROSSPLAY: 'false',
        BACKUPS: String(d.backups),
        ...(d.backups ? { BACKUPS_MAX_AGE: d.backupDays } : {}),
        UPDATE_CRON: d.autoUpdate ? '*/15 * * * *' : '',
        UPDATE_IF_IDLE: 'true',
      }
    case 'terraria':
      return {
        WORLDNAME: d.world,
        ...(d.npcStream ? { NPCSTREAM: d.npcStream } : {}),
        AUTOCREATE: String(worldSizes.indexOf(d.worldSize) + 1),
        DIFFICULTY: String(terrariaModes.indexOf(d.difficulty)),
        LANGUAGE: d.language,
        MAXPLAYERS: d.players,
        SECURE: '1',
        UPNP: '0',
        ...(d.password ? { PASSWORD: d.password } : {}),
        ...(d.message ? { MOTD: d.message } : {}),
        ...(d.seed ? { SEED: d.seed } : {}),
      }
    case 'satisfactory':
      return {
        MAXPLAYERS: d.players,
        SERVERGAMEPORT: d.port,
        ...(d.startupBackups ? { BACKUPLIMIT: d.startupBackups } : {}),
        SERVERMESSAGINGPORT: d.auxiliary,
        AUTOSAVENUM: d.autosaveSlots,
        MAXTICKRATE: d.tickRate,
        STEAMBETA: String(d.experimental),
        DISABLESEASONALEVENTS: String(!d.seasonalEvents),
      }
    case 'palworld':
      return {
        SERVER_NAME: d.name,
        SERVER_DESCRIPTION: d.message,
        SERVER_PASSWORD: d.password,
        PLAYERS: d.players,
        PORT: '8211',
        QUERY_PORT: '27015',
        PUBLIC_PORT: d.port,
        COMMUNITY: 'false',
        // The image uses internal RCON to save before shutdown. Never expose it on the host.
        ADMIN_PASSWORD: d.adminPassword,
        RCON_ENABLED: 'true',
        REST_API_ENABLED: 'false',
        ENABLE_PLAYER_LOGGING: String(d.playerLogging),
        DEATH_PENALTY: d.deathPenalty,
        IS_PVP: String(d.pvp),
        ENABLE_PLAYER_TO_PLAYER_DAMAGE: String(d.pvp),
        ...Object.fromEntries(rateKeys.map((k) => [rates[k].env, d[k]])),
      }
  }
  const list = d.whitelist
    .split(',')
    .map((p) => p.trim())
    .join(',')
  const minecraft = {
    EULA: 'TRUE',
    MAX_PLAYERS: d.players,
    DIFFICULTY: d.difficulty.toLowerCase(),
    ONLINE_MODE: 'true',
    FORCE_GAMEMODE: String(d.forceMode),
    VIEW_DISTANCE: d.viewDistance,
    PLAYER_IDLE_TIMEOUT: d.idleTimeout,
  }
  if (d.game === 'bedrock')
    return {
      ...minecraft,
      SERVER_NAME: d.message || d.name,
      VERSION: 'LATEST',
      LEVEL_NAME: d.world,
      GAMEMODE: d.mode.toLowerCase(),
      SERVER_UDP_PORTS: (d.external ? d.ip : '127.0.0.1') + ':' + udp + ':' + udp,
      TICK_DISTANCE: d.simulationDistance,
      ALLOW_CHEATS: String(d.allowCheats),
      ALLOW_LIST: String(!!list),
      ...(list ? { ALLOW_LIST_USERS: list } : {}),
      ...(d.seed ? { LEVEL_SEED: d.seed } : {}),
    }
  return {
    ...minecraft,
    LEVEL: d.world,
    ...addonEnvironment(d),
    ...(d.server === 'Modrinth'
      ? {
          MODPACK_PLATFORM: 'MODRINTH',
          MODRINTH_MODPACK: d.pack,
          ...(d.packVersion ? { MODRINTH_VERSION: d.packVersion } : {}),
        }
      : d.server === 'CurseForge'
        ? {
            MODPACK_PLATFORM: 'AUTO_CURSEFORGE',
            CF_SLUG: d.pack,
            ...(d.packVersion ? { CF_FILE_ID: d.packVersion } : {}),
          }
        : { TYPE: d.server.toUpperCase() }),
    ...(d.sleep !== '0'
      ? {
          ENABLE_AUTOPAUSE: 'true',
          AUTOPAUSE_TIMEOUT_EST: String(Number(d.sleep) * 60),
          AUTOPAUSE_TIMEOUT_INIT: String(Number(d.sleep) * 60),
        }
      : {}),
    VERSION: d.version || 'LATEST',
    MODE: d.mode.toLowerCase(),
    PVP: String(d.pvp),
    INIT_MEMORY: '1G',
    MAX_MEMORY: d.memory + 'G',
    MOTD: d.message || d.name,
    SIMULATION_DISTANCE: d.simulationDistance,
    SPAWN_PROTECTION: d.spawnProtection,
    ALLOW_FLIGHT: String(d.allowFlight),
    ENABLE_WHITELIST: String(!!list),
    ENFORCE_WHITELIST: String(!!list),
    ...(list ? { WHITELIST: list, EXISTING_WHITELIST_FILE: 'SYNCHRONIZE' } : {}),
    ...(d.seed ? { SEED: d.seed } : {}),
  }
}

export function gameRequest(d: Draft, data: Snapshot, volume: string) {
  const problem = checkGame(d, data, volume)
  if (problem) throw Error(problem)
  const { image, mapped, limit, udp } = summary(d)
  const { game, name } = d
  const factorio = game === 'factorio'
  const env = environment(d, udp)
  const yaml = [
    'services:',
    '  server:',
    '    image: ' + image,
    '    restart: unless-stopped',
    ...(game === 'dst'
      ? ['    stop_signal: SIGINT', '    stop_grace_period: 300s']
      : ['    stop_grace_period: 120s']),
    '    stdin_open: true',
    '    tty: true',
    '    cpus: ' + JSON.stringify(d.cpus),
    '    mem_limit: ' + limit + 'g',
    ...(factorio
      ? [
          '    entrypoint:',
          '      - /bin/sh',
          '      - -ec',
          '      - |',
          ...privateServer.split('\n').map((l) => '        ' + l),
        ]
      : []),
    '    environment:',
    ...Object.entries(env).map(([k, v]) => '      ' + k + ': ' + JSON.stringify(v)),
    '    ports:',
    ...mapped.map((p) => '      - ' + JSON.stringify(p)),
    '    volumes:',
    ...(d.storage === 'folder'
      ? [
          '      - type: bind',
          '        source: ' + JSON.stringify(worldFolder(d)),
          '        target: ' + games[game].path,
          '        bind:',
          '          create_host_path: true',
        ]
      : ['      - ' + volume + ':' + games[game].path, '', 'volumes:', '  ' + volume + ': {}']),
    '',
  ].join('\n')
  return {
    name,
    source: 'editor',
    yaml,
    createOnly: true,
    expectedRevision: '',
    ...(d.storage === 'folder' ? { gameFolder: worldFolder(d) } : {}),
  }
}
