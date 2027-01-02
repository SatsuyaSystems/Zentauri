import assert from 'node:assert/strict'
import { test } from 'node:test'
import { propertyFields, updateProperties } from './gameProperties.ts'
import { blank } from './model.ts'
import { defaults, gameRequest, checkGame } from './gameServers.ts'
import { guidedRequest } from './gameEditor.ts'

test('Only recognized properties change, preserving comments, line endings and hidden fields', () => {
  const body = '# Test\r\nrcon.password=test\r\n  pvp : true  \r\nmotd=PvP\\: here\r\nview-distance=16'
  const fields = propertyFields(body, true)
  assert.deepEqual(
    fields.map((f) => f.key),
    ['pvp', 'view-distance'],
  )
  assert.deepEqual(
    propertyFields(body, false).map((f) => f.key),
    ['view-distance'],
  )
  assert.equal(updateProperties(body, true, { pvp: 'false' }), body.replace('true', 'false'))
  for (const edits of [
    { 'rcon.password': 'new' },
    { pvp: 'test' },
    { pvp: 'true\nlevel-name=foo' },
    { 'view-distance': '5555' },
  ])
    assert.throws(() => updateProperties(body, true, edits))
})
test('Unsupported duplicate or continued properties cannot be rewritten', () => {
  assert.deepEqual(propertyFields('pvp=true\npvp=false\nmotd=hello\\\nspawn-animals=true\n', true), [])
  assert.equal(propertyFields('tick-distance=5\nallow-cheats=true\n', false).length, 2)
})
test('Java modpacks and sleep use image options and keep RCON private', () => {
  const key = 'world_0123456789ab'
  const original = defaults('java', blank)
  const y = guidedRequest(original, blank, key).yaml
  assert.doesNotMatch(y, /MODPACK_PLATFORM|AUTOPAUSE|25575/)
  assert.equal('sleep' in JSON.parse(atob(y.split('# zentauri-game-v1 ')[1])).settings, false)
  const mod = { ...original, server: 'Modrinth', pack: 'example-pack', packVersion: '1.2.3', sleep: '10' }
  const yaml = gameRequest(mod, blank, key).yaml
  assert.match(yaml, /MODPACK_PLATFORM: "MODRINTH"/)
  assert.match(yaml, /MODRINTH_MODPACK: "example-pack"/)
  assert.match(yaml, /MODRINTH_VERSION: "1.2.3"/)
  assert.match(yaml, /AUTOPAUSE_TIMEOUT_EST: "600"/)
  assert.doesNotMatch(yaml, /25575|TYPE: "VANILLA"/)
  const cf = { ...mod, server: 'CurseForge', packVersion: '12345' }
  const curse = gameRequest(cf, blank, key).yaml
  assert.match(curse, /MODPACK_PLATFORM: "AUTO_CURSEFORGE"/)
  assert.match(curse, /CF_SLUG: "example-pack"/)
  assert.match(curse, /CF_FILE_ID: "12345"/)
  assert.doesNotMatch(curse, /CF_API_KEY|MODRINTH|25575/)
  for (const patch of [
    { pack: '../escape' },
    { pack: '$SECRET' },
    { pack: 'https://example.org/' },
    { packVersion: 'latest' },
    { runtime: 'java8' },
    { sleep: '1441' },
    { sleep: '-1' },
  ])
    assert.ok(checkGame({ ...cf, ...patch }, blank, key))
})
