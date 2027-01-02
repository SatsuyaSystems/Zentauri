import assert from 'node:assert/strict'
import test from 'node:test'
import { applicationGroups, appPage, databaseImage } from './applications.ts'
import { recentResource, safeDraft, troubleshoot } from './everyday.ts'
import { bundles, composeBundle, customRecipe, verifyCatalog } from './marketplace.ts'
import type { Snapshot } from './model.ts'

const inventory = {
  containers: [
    { id: 'one', name: 'cloud-app', image: 'nextcloud:apache', stack: 'cloud', stackEnrolled: true },
    { id: 'two', name: 'cloud-db', image: 'mariadb:11', stack: 'cloud' },
    { id: 'three', name: 'backup', image: 'alpine', stack: '' },
    { id: 'four', name: 'cloud-run', oneOff: true, stack: 'cloud' },
  ],
  deployments: [],
} as unknown as Snapshot
test('application identity uses Compose labels, preserves external ownership and excludes tasks', () => {
  const groups = applicationGroups(inventory)
  assert.equal(groups.length, 2)
  const cloud = groups.find((g) => g.name === 'cloud')!
  assert.equal(cloud.managed, false)
  assert.equal(cloud.tracked, true)
  assert.equal(cloud.members.length, 2)
  assert.equal(appPage(cloud.key), '#/applications?app=project%3Acloud')
  assert(databaseImage(cloud.members[1].image))
  assert(!databaseImage(cloud.members[0].image))
})
test('recent views keep only inventory-backed routes, never query values', () => {
  assert.equal(
    recentResource('#/containers/view/one?token=excluded', inventory)?.path,
    '#/containers/view/one',
  )
  assert.equal(recentResource('#/containers/view/missing', inventory), undefined)
  assert.equal(recentResource('#/containers/view/%z', inventory), undefined)
  assert.equal(recentResource('#/play/one', inventory), undefined)
})
test('resource draft has a positive list and hint text retains the original error', () => {
  assert.deepEqual(
    safeDraft({
      cpus: '1.2',
      memory: '512',
      env: 'secret',
      command: 'command',
      cpuShares: 'bad',
      restart: 'no',
    }),
    { cpus: '1.2', memory: '512', restart: 'no' },
  )
  assert.match(troubleshoot('address already in use'), /address already in use.*Network Center/)
})
test('bundles use loopback, bind folders, declared dependencies, explicit credentials and no resource limits', () => {
  assert.equal(bundles.length, 6)
  for (const b of bundles) {
    const draft = composeBundle(b, 'fixture', '/srv/zentauri/apps')
    const parsed = JSON.parse(draft.yaml)
    assert(!parsed.volumes)
    for (const s of Object.values(parsed.services) as Record<string, string[]>[]) {
      assert(!s.cpus && !s.mem_limit && !s.deploy)
      for (const port of s.ports || []) assert(port.startsWith('127.0.0.1:'))
      for (const p of s.volumes || []) assert(p.startsWith('/srv/zentauri/apps/fixture/'))
      for (const dep of s.depends_on || []) assert(parsed.services[dep])
    }
    for (const entry of draft.env.split('\n').filter(Boolean)) assert.match(entry, /^[A-Z_]+=$/)
    assert.throws(() => composeBundle(b, 'fixture', '/srv/../etc'))
  }
})
test('catalog accepts a trusted Ed25519 signature over the exact bytes and rejects changed content', async () => {
  const recipe = {
    name: 'web',
    description: 'local',
    port: 8080,
    target: 80,
    image: 'nginx:stable-alpine',
    storage: '/config',
  }
  const data = new TextEncoder().encode(JSON.stringify({ version: 1, publisher: 'Sample', apps: [recipe] }))
  const keys = (await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as CryptoKeyPair
  const text = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  const key = text(await crypto.subtle.exportKey('raw', keys.publicKey))
  const signature = text(await crypto.subtle.sign('Ed25519', keys.privateKey, data))
  const catalog = await verifyCatalog(data.buffer, signature, key)
  assert.equal(catalog.apps[0].name, recipe.name)
  assert(customRecipe(catalog.apps[0]).services.web)
  data[4] ^= 1
  await assert.rejects(verifyCatalog(data.buffer, signature, key), /signature/)
  assert.throws(() => customRecipe({ ...recipe, image: 'nginx:latest\ncommand: fail' }))
  assert.throws(() => customRecipe({ ...recipe, screenshot: 'https://example.test/track.png' }))
})
