import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, type Container } from './model.ts'
import { defaults, gameRequest, checkGame, worldFolder, redactGamePassword } from './gameServers.ts'
import { copySettings, guidedRequest, readSettings, type GameProject, type GameStatus } from './gameEditor.ts'
import { readAddons } from './gameAddons.ts'
const key = 'world_0123456789ab'
const java = { ...defaults('java', blank), server: 'Fabric', version: '1.21.1' }
const mod = {
  provider: 'modrinth',
  project: 'abc123',
  slug: 'test',
  release: 'def456',
  version: '1.21.1',
  loader: 'fabric',
}
const cf = { ...mod, provider: 'curseforge', project: '123', release: '456', slug: 'test-two' }
test('pin, update and remove a compatible project, checking loader and release constraints', () => {
  const draft = { ...java, addons: JSON.stringify([mod, cf]) }
  const raw = gameRequest(draft, blank, key).yaml
  assert.match(raw, /MODRINTH_PROJECTS: "abc123:def456"/)
  assert.match(raw, /CURSEFORGE_FILES: "123:456"/)
  assert.doesNotMatch(raw, /CF_API_KEY/)
  const update = gameRequest(
    { ...draft, addons: JSON.stringify([{ ...cf, release: '789' }]) },
    blank,
    key,
  ).yaml
  assert.match(update, /MODRINTH_PROJECTS: ""/)
  assert.match(update, /CURSEFORGE_FILES: "123:789"/)
  for (const patch of [
    { version: '1.20.1' },
    { server: 'Forge' },
    { server: 'Vanilla' },
    { runtime: 'java8' },
    { addons: JSON.stringify([mod, mod]) },
  ])
    assert.ok(checkGame({ ...draft, ...patch }, blank, key))
  for (const release of ['@links', 'http://example.test', 'id:other', '$TOKEN'])
    assert.throws(() => readAddons(JSON.stringify([{ ...mod, release }])))
  const p = { ...guidedRequest(draft, blank, key), revision: 'a1' } as GameProject
  const c = { id: 'a'.repeat(64), stack: p.name, name: 'test', service: 'server' } as Container
  const data = { ...blank, containers: [c], deployments: [p] }
  const status = { kind: 'bind', source: worldFolder(draft), target: '/data' } as GameStatus
  assert.deepEqual(readSettings(p, 'java', data, c, status)?.draft, draft)
})
test('new server presets use separate UDP reservations, dedicated paths and hidden secrets', () => {
  const ark = { ...defaults('ark', blank), password: 'Sample1', pack: '12345,67890' }
  const yaml = gameRequest(ark, blank, key).yaml
  for (const p of [7777, 7778, 27015]) assert.ok(yaml.includes('127.0.0.1:' + p + ':' + p + '/udp'))
  assert.match(yaml, /GAME_MOD_IDS: "12345,67890"/)
  assert.match(yaml, /target: \/app/)
  assert.ok(!redactGamePassword(yaml).includes(ark.adminPassword))
  assert.doesNotMatch(redactGamePassword(yaml), /Sample1|27020/)
  assert.ok(checkGame({ ...ark, auxiliary: '7778' }, blank, key))
  assert.ok(checkGame({ ...ark, pack: 'x;other' }, blank, key))
  assert.match(
    gameRequest({ ...defaults('enshrouded', blank), port: '16128' }, blank, key).yaml,
    /16128:16128\/udp/,
  )
  assert.match(
    gameRequest({ ...defaults('satisfactory', blank), startupBackups: '3' }, blank, key).yaml,
    /BACKUPLIMIT: "3"/,
  )
  assert.match(
    gameRequest({ ...defaults('terraria', blank), npcStream: '12' }, blank, key).yaml,
    /NPCSTREAM: "12"/,
  )
  assert.match(
    gameRequest({ ...defaults('palworld', blank), playerLogging: true }, blank, key).yaml,
    /ENABLE_PLAYER_LOGGING: "true"/,
  )
})
test('copying a preset resets storage and credentials and stays on loopback', () => {
  const old = {
    ...defaults('ark', blank),
    name: 'production',
    folder: '/mnt/games/original',
    password: 'Example1',
    external: true,
    port: '30000',
    world: 'Ragnarok',
  }
  const copy = copySettings(old, blank)
  assert.notEqual(copy.name, old.name)
  assert.equal(copy.folder, null)
  assert.equal(copy.external, false)
  assert.notEqual(copy.password, old.password)
  assert.notEqual(copy.adminPassword, old.adminPassword)
  assert.equal(copy.world, 'Ragnarok')
  assert.ok(worldFolder(copy).startsWith('/srv/zentauri/games/'))
})
