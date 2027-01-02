import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, type Container } from './model.ts'
import {
  defaults,
  gameKeys,
  games,
  redactGamePassword,
  readGamePassword,
  readGameAdminPassword,
  gameRequest,
  checkGame,
  gameBinding,
  identify,
  summary,
  worldFolder,
  newWorld,
} from './gameServers.ts'

const key = 'world_abcdef012345'
const external = {
  name: 'mine',
  stack: 'minecraft',
  state: 'exited',
  image: 'docker.io/itzg/minecraft-server:java21',
  bindings: {
    '25565/tcp': [{ HostIp: '127.0.0.1', HostPort: '25565' }],
    '19145/udp': [{ HostIp: '', HostPort: '19145' }],
  },
} as Container

test('each game defaults to a dedicated host directory and local game ports', () => {
  for (const game of gameKeys) {
    const d = defaults(game, blank)
    if (game === 'dst') d.adminPassword = 'pds-g^test-fixture-not-a-real-token='
    const request = gameRequest(d, blank, key)
    assert.equal(request.createOnly, true)
    assert.equal(request.gameFolder, '/srv/zentauri/games/' + d.name)
    assert.equal(worldFolder({ ...d, name: 'friends' }), '/srv/zentauri/games/friends')
    assert.match(request.yaml, /type: bind/)
    assert.match(request.yaml, /create_host_path: true/)
    assert.ok(summary(d).mapped.every((p) => p.startsWith('127.0.0.1:')))
    const restricted = gameRequest({ ...d, storage: 'volume' }, blank, newWorld())
    assert.equal(restricted.gameFolder, undefined)
    assert.doesNotMatch(restricted.yaml, /type: bind|\/srv\/zentauri/)
    assert.match(restricted.yaml, /world_[0-9a-f]{12}:\s*\{\}/)
  }
})
test('folder override keeps spaces and rejects sensitive directories and Compose expansion', () => {
  const d = defaults('java', blank)
  const folder = '/mnt/Games SSD/meine Welt'
  assert.equal(worldFolder({ ...d, name: 'custom', folder }), folder)
  assert.ok(gameRequest({ ...d, folder }, blank, key).yaml.includes(JSON.stringify(folder)))
  for (const bad of [
    '',
    '/',
    '/home/user',
    '/var/run/docker.sock',
    '/var/lib/docker/data',
    '/srv/zentauri',
    '/srv/zentauri/installation.key',
    '/srv/zentauri/games',
    '/srv/zentauri-private/keys',
    '/srv/zentauri-backups',
    '..',
    '/tmp/../etc',
    '/etc/passwd',
    '/home/user/.ssh',
    '/mnt/saves/$HOME',
    '/mnt/games\ncommand: x',
  ]) {
    assert.throws(() => gameRequest({ ...d, folder: bad }, blank, key), Error, bad)
  }
})
test('Minecraft presets keep input literal and prevent conflicting ports and project names', () => {
  const data = { ...blank, containers: [external] }
  assert.equal(identify(external), 'java')
  assert.equal(identify({ ...external, image: 'another.org/itzg/minecraft-server' }), undefined)
  assert.equal(gameBinding(external, 'java')?.host, 25565)
  const d = defaults('java', data)
  assert.equal(d.name, 'minecraft-2')
  assert.equal(d.port, '25566')
  assert.match(checkGame({ ...d, name: 'minecraft' }, data, key), /already/)
  assert.match(checkGame({ ...d, port: '25565' }, data, key), /assigned/)
  const { yaml } = gameRequest(
    { ...d, server: 'Paper', version: '1.21.4', whitelist: 'Alex, Steve', seed: '-01234' },
    data,
    key,
  )
  assert.match(yaml, /TYPE: "PAPER"/)
  assert.match(yaml, /WHITELIST: "Alex,Steve"/)
  assert.match(yaml, /SEED: "-01234"/)
  assert.match(yaml, /mem_limit: 5g/)
  for (const patch of [
    { name: 'other\nservices:' },
    { world: '../' },
    { whitelist: '@e' },
    { version: 'file://' },
    { players: '0' },
    { port: '65536' },
    { runtime: 'custom' },
    { seed: '$PWD' },
  ]) {
    assert.throws(() => gameRequest({ ...d, ...patch }, data, key))
  }
})
test('Bedrock keeps TCP and UDP independent and requires a reachable IPv4 address for network play', () => {
  const data = { ...blank, containers: [external] }
  const d = defaults('bedrock', data)
  assert.equal(d.udp, '19156')
  assert.match(checkGame({ ...d, udp: '19140' }, data, key), /19145\/udp/)
  assert.match(checkGame({ ...d, external: true, ip: '127.0.0.1' }, data, key), /IPv4/)
  const { yaml } = gameRequest({ ...d, external: true, ip: '192.168.1.10' }, data, key)
  assert.ok(yaml.includes('0.0.0.0:19132:19132/tcp'))
  assert.ok(yaml.includes('192.168.1.10:19156-19171:19156-19171'))
  assert.ok(yaml.includes('0.0.0.0:19156-19171:19156-19171/udp'))
})
test('Factorio has private listing, persistent saves, and no published RCON port', () => {
  const d = defaults('factorio', blank)
  const { yaml } = gameRequest(d, blank, key)
  assert.match(yaml, /factoriotools\/factorio:stable/)
  assert.match(yaml, /DLC_SPACE_AGE: "false"/)
  assert.match(yaml, /if \[ ! -f server-settings.json \]/)
  assert.match(yaml, /"public":false/)
  assert.match(yaml, /\/factorio/)
  assert.doesNotMatch(yaml, /27015|EULA/)
})

test('all supported images work with external containers and only Minecraft requests an EULA', () => {
  for (const game of gameKeys) {
    const d = defaults(game, blank)
    if (game === 'dst') d.adminPassword = 'pds-g^test-fixture-not-a-real-token='
    const { yaml } = gameRequest(d, blank, key)
    assert.equal(identify({ ...external, image: summary(d).image }), game)
    assert.equal(identify({ ...external, image: 'untrusted.invalid/' + games[game].image }), undefined)
    assert.ok(yaml.includes('target: ' + games[game].path + '\n'))
    assert.equal(yaml.includes('EULA:'), game === 'java' || game === 'bedrock')
    assert.ok(summary(d).mapped.every((p) => yaml.includes(JSON.stringify(p))))
  }
  assert.equal(identify({ ...external, image: 'ghcr.io/lloesche/valheim-server:latest' }), 'valheim')
  assert.equal(
    identify({ ...external, image: 'docker.io/wolveix/satisfactory-server:latest' }),
    'satisfactory',
  )
})

test('creators can edit join passwords without leaking them into summaries or preview YAML', () => {
  for (const game of ['terraria', 'valheim', 'palworld', 'factorio'] as const) {
    const d = { ...defaults(game, blank), password: 'Lunar_world-05' }
    const { yaml } = gameRequest(d, blank, key)
    assert.equal(readGamePassword(yaml), d.password)
    assert.equal(redactGamePassword(yaml).includes(d.password), false)
    assert.equal(JSON.stringify(summary(d)).includes(d.password), false)
    for (const password of ['x', 'bad\nvalue', '$PWD', 'a'.repeat(33)]) {
      assert.throws(() => gameRequest({ ...d, password }, blank, key))
    }
  }
  assert.equal(readGamePassword(gameRequest(defaults('java', blank), blank, key).yaml), '')
})

test('Valheim generates a unique required password and reserves two consecutive UDP ports', () => {
  const d = defaults('valheim', blank)
  assert.ok(d.password)
  assert.notEqual(d.password, defaults('valheim', blank).password)
  assert.match(checkGame({ ...d, password: '' }, blank, key), /password/)
  assert.match(checkGame({ ...d, port: '65535' }, blank, key), /65534/)
  const c = { ...external, bindings: { '2457/udp': [{ HostIp: '127.0.0.1', HostPort: '2457' }] } }
  const data = { ...blank, containers: [c] }
  assert.equal(defaults('valheim', data).port, '2458')
  assert.match(checkGame(d, data, key), /2457\/udp/)
  const { yaml } = gameRequest(
    {
      ...d,
      port: '2460',
      backupDays: '10',
      autoUpdate: false,
      difficulty: 'Immersive',
      autosaveInterval: '15',
    },
    data,
    key,
  )
  assert.match(yaml, /SERVER_PORT: "2460"/)
  assert.match(yaml, /SERVER_ARGS: "-saveinterval 900 -preset immersive"/)
  assert.doesNotMatch(gameRequest(d, blank, key).yaml, /-preset/)
  assert.throws(() => gameRequest({ ...d, difficulty: 'easy -crossplay' }, blank, key))
  assert.match(yaml, /SERVER_PUBLIC: "false"/)
  assert.match(yaml, /127.0.0.1:2461:2461\/udp/)
  assert.match(yaml, /UPDATE_CRON: ""/)
  assert.match(yaml, /BACKUPS_MAX_AGE: "10"/)
})

test('Terraria generates a world using numeric world size and mode, without forwarding ports automatically', () => {
  const d = defaults('terraria', blank)
  const { yaml } = gameRequest(
    { ...d, world: 'forest', worldSize: 'Large', difficulty: 'Expert', seed: '123', language: 'de-DE' },
    blank,
    key,
  )
  assert.match(yaml, /WORLDNAME: "forest"/)
  assert.match(yaml, /AUTOCREATE: "3"/)
  assert.match(yaml, /DIFFICULTY: "1"/)
  assert.match(yaml, /LANGUAGE: "de-DE"/)
  assert.match(yaml, /UPNP: "0"/)
  for (const patch of [
    { difficulty: 'unknown' },
    { worldSize: '0' },
    { world: '../world' },
    { players: '256' },
    { message: 'hello $HOME' },
  ])
    assert.throws(() => gameRequest({ ...d, ...patch }, blank, key))
})

test('Satisfactory game and messaging ports are reserved separately, including UDP conflicts', () => {
  const c = {
    ...external,
    bindings: {
      '7777/udp': [{ HostIp: '', HostPort: '7777' }],
      '8888/tcp': [{ HostIp: '', HostPort: '8888' }],
    },
  }
  const data = { ...blank, containers: [c] }
  const d = defaults('satisfactory', data)
  assert.equal(d.port, '7778')
  assert.equal(d.auxiliary, '8889')
  assert.match(checkGame({ ...d, port: '7777' }, data, key), /7777\/udp/)
  assert.match(checkGame({ ...d, auxiliary: '8888' }, data, key), /8888\/tcp/)
  assert.throws(() => gameRequest({ ...d, auxiliary: d.port }, blank, key))
  assert.deepEqual(summary(d).mapped, [
    '127.0.0.1:7778:7778/tcp',
    '127.0.0.1:7778:7778/udp',
    '127.0.0.1:8889:8889/tcp',
  ])
  const { yaml } = gameRequest({ ...d, experimental: true, tickRate: '40' }, data, key)
  assert.match(yaml, /STEAMBETA: "true"/)
  assert.match(yaml, /MAXTICKRATE: "40"/)
  assert.match(yaml, /SERVERMESSAGINGPORT: "8889"/)
  const binding = [{ HostIp: '127.0.0.1', HostPort: '8888' }]
  assert.equal(
    gameBinding(
      { ...c, bindings: { '7777/tcp': binding, '8888/tcp': binding, '8888/udp': binding } },
      'satisfactory',
    )?.port,
    '8888',
  )
})

test('Palworld keeps administration private while configuring world rules and Steam query ports', () => {
  const d = defaults('palworld', blank)
  const { yaml } = gameRequest(
    { ...d, auxiliary: '27016', deathPenalty: 'None', xpRate: '2', catchRate: '1.5', pvp: true },
    blank,
    key,
  )
  assert.match(yaml, /27016:27015\/udp/)
  assert.match(yaml, /IS_PVP: "true"/)
  assert.match(yaml, /DEATH_PENALTY: "None"/)
  assert.match(yaml, /EXP_RATE: "2"/)
  assert.match(yaml, /PAL_CAPTURE_RATE: "1.5"/)
  assert.match(yaml, /RCON_ENABLED: "true"/)
  assert.ok(d.adminPassword)
  assert.equal(readGameAdminPassword(yaml), d.adminPassword)
  assert.equal(redactGamePassword(yaml).includes(d.adminPassword), false)
  assert.throws(() => gameRequest({ ...d, password: d.adminPassword }, blank, key))
  assert.doesNotMatch(yaml, /8212|25575/)
  for (const patch of [
    { players: '33' },
    { xpRate: 'Infinity' },
    { deathPenalty: 'unknown' },
    { auxiliary: d.port },
  ])
    assert.throws(() => gameRequest({ ...d, ...patch }, blank, key))
})

test('Minecraft distance, access, world and simulation settings match each edition', () => {
  const java = defaults('java', blank)
  for (const server of ['NeoForge', 'Purpur']) {
    const request = gameRequest({ ...java, server }, blank, key)
    assert.ok(request.yaml.includes('TYPE: "' + server.toUpperCase() + '"'))
  }
  const { yaml } = gameRequest(
    {
      ...java,
      message: 'Willkommen!',
      whitelist: 'Alex',
      allowFlight: true,
      viewDistance: '18',
      spawnProtection: '0',
      forceMode: true,
    },
    blank,
    key,
  )
  assert.match(yaml, /MOTD: "Willkommen!"/)
  assert.match(yaml, /EXISTING_WHITELIST_FILE: "SYNCHRONIZE"/)
  assert.match(yaml, /ALLOW_FLIGHT: "true"/)
  assert.match(yaml, /VIEW_DISTANCE: "18"/)
  assert.match(yaml, /SPAWN_PROTECTION: "0"/)
  assert.match(yaml, /FORCE_GAMEMODE: "true"/)
  const bedrock = defaults('bedrock', blank)
  assert.match(gameRequest(bedrock, blank, key).yaml, /ALLOW_LIST: "false"/)
  const listed = gameRequest(
    { ...bedrock, whitelist: 'Alex:123456, Steve:987654', simulationDistance: '6', allowCheats: true },
    blank,
    key,
  ).yaml
  assert.match(listed, /ALLOW_LIST: "true"/)
  assert.match(listed, /ALLOW_LIST_USERS: "Alex:123456,Steve:987654"/)
  assert.match(listed, /TICK_DISTANCE: "6"/)
  assert.match(listed, /ALLOW_CHEATS: "true"/)
  assert.throws(() => gameRequest({ ...bedrock, whitelist: 'Alex' }, blank, key))
  assert.throws(() => gameRequest({ ...bedrock, simulationDistance: '13' }, blank, key))
  assert.throws(() => gameRequest({ ...java, message: '%env:SECRET%' }, blank, key))
})

test('Factorio passes configurable autosaves and pauses to jq and keeps player data out of shell commands', () => {
  const d = defaults('factorio', blank)
  const { yaml } = gameRequest(
    {
      ...d,
      autosaveInterval: '15',
      autosaveSlots: '12',
      autoPause: false,
      pauseOnJoin: true,
      password: 'Farming-23',
    },
    blank,
    key,
  )
  assert.match(yaml, /AUTOSAVE_INTERVAL: "15"/)
  assert.match(yaml, /AUTOSAVE_SLOTS: "12"/)
  assert.match(yaml, /AUTO_PAUSE: "false"/)
  assert.match(yaml, /PAUSE_ON_JOIN: "true"/)
  assert.ok(!yaml.split('    environment:')[0].includes('Farming-23'))
  assert.throws(() => gameRequest({ ...d, autosaveSlots: '0' }, blank, key))
})
