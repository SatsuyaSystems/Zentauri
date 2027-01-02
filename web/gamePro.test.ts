import { test } from 'node:test'
import assert from 'node:assert/strict'
import { issues, manifest } from './gamePro.ts'

test('mod comparison reports dependencies and exact client checksums', () => {
  const mod = {
    name: 'a.jar',
    id: 'a',
    sha512: 'a'.repeat(128),
    loader: 'Fabric',
    serverOnly: false,
    dependencies: [{ id: 'library', range: '1.0' }],
  }
  assert.equal(issues(mod, [mod], new Set()).length, 2)
  const lib = { ...mod, id: 'library', sha512: 'b'.repeat(128), dependencies: [] }
  assert.deepEqual(issues(mod, [mod, lib], new Set([mod.sha512, lib.sha512])), [])
})
test('client manifest excludes server mods, private paths, unknown sources and extra fields', () => {
  const mod = {
    name: 'a.jar',
    id: 'a',
    sha512: 'a'.repeat(128),
    loader: 'Fabric',
    serverOnly: false,
    dependencies: [],
  }
  const hidden = { ...mod, id: 'private', sha512: 'b'.repeat(128), serverOnly: true }
  const file = {
    name: 'safe.jar',
    url: 'https://cdn.modrinth.com/data/mod.jar',
    sha512: mod.sha512,
    secret: 'ignored',
  }
  const out = manifest(
    { mods: [mod, hidden], env: { TYPE: 'FABRIC', KEY: 'ignored' } },
    [file, { ...file, sha512: hidden.sha512 }, { ...file, url: 'https://other.invalid/example.jar' }],
    [mod.sha512, hidden.sha512],
  )
  assert.equal(out.files.length, 1)
  assert.equal(JSON.stringify(out).includes('ignored'), false)
})
