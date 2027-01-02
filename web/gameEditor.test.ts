import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, type Container } from './model.ts'
import { defaults, gameKeys, games, redactGamePassword, worldFolder, type Game } from './gameServers.ts'
import { guidedRequest, readSettings, type GameStatus, type GameProject } from './gameEditor.ts'

function fixture(game: Game, volume = false) {
  const draft = defaults(game, blank, volume)
  if (game === 'dst') draft.adminPassword = 'pds-g^test-fixture-not-a-real-token='
  const name = draft.name
  const key = 'world_123456abcdef'
  const source = volume ? name + '_' + key : worldFolder(draft)
  const c = {
    id: 'a'.repeat(64),
    stack: name,
    service: 'server',
    name: name + '-server-1',
    volumes: volume ? [source] : [],
  } as Container
  const p = { ...guidedRequest(draft, blank, key), revision: 'a1' } as GameProject
  const data = { ...blank, containers: [c], deployments: [p] }
  const status = { kind: volume ? 'volume' : 'bind', source, target: games[game].path } as GameStatus
  return { draft, c, p, data, status }
}
test('all guided drafts round-trip on both storage types without duplicating passwords', () => {
  for (const game of gameKeys)
    for (const useVolume of [false, true]) {
      const { draft, c, p, data, status } = fixture(game, useVolume)
      const edit = readSettings(p, game, data, c, status)
      assert.deepEqual(edit?.draft, draft, game)
      const yaml = guidedRequest(draft, blank, edit!.volume, edit).yaml
      const meta = JSON.parse(atob(yaml.split('# zentauri-game-v1 ')[1].trim()))
      assert.equal('password' in meta.settings, false)
      assert.equal('adminPassword' in meta.settings, false)
      for (const secret of [draft.password, draft.adminPassword])
        if (secret) assert.ok(!redactGamePassword(yaml).includes(secret))
    }
})
test('guided edits refuse custom Compose, other services, changed mounts and environment overrides', () => {
  const { p, data, c, status } = fixture('java')
  for (const patch of [
    { yaml: p.yaml + '# edits' },
    { yaml: p.yaml.replace('restart:', 'labels:') },
    { overrides: ['x'] },
    { env: 'OTHER=1' },
    { source: 'git' as const },
    { imported: true },
  ])
    assert.equal(readSettings({ ...p, ...patch }, 'java', data, c, status), undefined)
  assert.equal(readSettings(p, 'java', data, c, { ...status, source: '/other/path' }), undefined)
  assert.equal(readSettings(p, 'java', { ...data, containers: [c, c] }, c, status), undefined)
})
test('1.1 Minecraft Java files retain player, world and runtime settings', () => {
  const { p, data, c, status } = fixture('java')
  p.yaml = `services:
  server:
    image: itzg/minecraft-server:java21
    restart: unless-stopped
    stop_grace_period: 120s
    stdin_open: true
    tty: true
    cpus: "2"
    mem_limit: 5g
    environment:
      EULA: "TRUE"
      MAX_PLAYERS: "7"
      LEVEL: "original"
      DIFFICULTY: "hard"
      ONLINE_MODE: "true"
      TYPE: "PAPER"
      VERSION: "1.21.4"
      MODE: "survival"
      PVP: "false"
      INIT_MEMORY: "1G"
      MAX_MEMORY: "4G"
      MOTD: "minecraft"
      SEED: "123"
      WHITELIST: "Alex"
      ENFORCE_WHITELIST: "true"
      ENABLE_WHITELIST: "true"
    ports:
      - "127.0.0.1:25565:25565/tcp"
    volumes:
      - type: bind
        source: "/srv/zentauri/games/minecraft"
        target: /data
        bind:
          create_host_path: true
`
  const edit = readSettings(p, 'java', data, c, status)
  assert.ok(edit?.legacy)
  assert.equal(edit.draft.server, 'Paper')
  assert.equal(edit.draft.players, '7')
  assert.equal(edit.draft.world, 'original')
  assert.equal(edit.draft.runtime, 'java21')
  assert.equal(edit.draft.seed, '123')
  assert.equal(edit.draft.whitelist, 'Alex')
  assert.equal(edit.draft.pvp, false)
  assert.equal(
    readSettings({ ...p, yaml: p.yaml.replace('MOTD:', 'OTHER:') }, 'java', data, c, status),
    undefined,
  )
})
