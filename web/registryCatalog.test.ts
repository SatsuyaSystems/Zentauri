import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { blank } from './model.ts'
import { imagesFromRegistry, registryAllowed, registryCatalog } from './registryCatalog.ts'
import { resourceHash, resourceRoute } from './resourceRoutes.ts'

const admin = { admin: true, global: true, operator: true, advanced: true }

test('public registries provide navigable defaults without creating Docker credentials', () => {
  const entries = registryCatalog(blank.registries)
  assert.deepEqual(
    entries.map((r) => r.name),
    ['docker.io', 'ghcr.io', 'quay.io', 'registry.k8s.io'],
  )
  assert.equal(blank.registries.length, 0)
  for (const { name, configured, allowed } of entries) {
    assert.equal(configured, false)
    assert.equal(allowed, true)
    for (const op of ['resource.registries', 'local.registry']) {
      const path = resourceHash({ op, name })!
      assert.deepEqual(resourceRoute(path, blank, admin), { op, name })
      assert.equal(resourceRoute(path, blank, { ...admin, global: false }), undefined)
    }
  }
  assert.equal(resourceRoute('#/registries/view/unknown.example', blank, admin), undefined)
  assert.equal(resourceRoute('#/registries/browse/unknown.example', blank, admin), undefined)
})

test('configured endpoints replace public suggestions while retaining the CLI key', () => {
  for (const name of [
    'index.docker.io',
    'registry-1.docker.io',
    'registry.hub.docker.com',
    'DOCKER.IO:443',
  ]) {
    const saved = [{ name }, { name: 'ghcr.io' }, { name: 'localhost:5000' }]
    const entries = registryCatalog(saved)
    assert.equal(entries.length, 5)
    assert.equal(entries[0].provider?.host, 'docker.io')
    assert.equal(entries[1].provider?.label, 'GitHub Container Registry')
    assert.deepEqual(
      entries.filter((r) => r.configured).map((r) => r.name),
      saved.map((r) => r.name),
    )
  }
  assert.equal(registryCatalog([{ name: 'docker.io:5000' }]).length, 5)
})

test('allow lists filter public shortcuts without hiding blocked credential records', () => {
  const registries = 'index.docker.io, GHCR.IO'
  const data = { ...blank, registries: [{ name: 'quay.io' }] }
  const entries = registryCatalog(data.registries, registries)
  assert.deepEqual(
    entries.map((r) => r.name),
    ['quay.io', 'docker.io', 'ghcr.io'],
  )
  assert.equal(entries[0].allowed, false)
  assert.equal(registryAllowed('registry-1.docker.io', registries), false)
  assert.equal(registryAllowed('ghcr.io:443', registries), false)
  const roles = { ...admin, session: { registries } }
  assert.equal(resourceRoute('#/registries/view/registry.k8s.io', data, roles), undefined)
  assert.equal(resourceRoute('#/registries/view/quay.io', data, roles)?.name, 'quay.io')
  assert.equal(resourceRoute('#/registries/browse/quay.io', data, roles), undefined)
  assert.equal(resourceRoute('#/registries/browse/docker.io', data, roles)?.name, 'docker.io')
})

test('registry detail groups short Docker Hub names and explicit hosts without mixing mirrors', () => {
  const names = [
    'busybox:1',
    'team/image',
    'docker.io/library/node',
    'index.docker.io/user/app:2',
    'ghcr.io/team/image',
    'localhost/image',
    'host:5050/test',
  ]
  const images = [...names.map((name) => ({ name, id: 'id' })), { name: 'id', id: 'id' }]
  assert.deepEqual(
    imagesFromRegistry(images, 'docker.io').map((i) => i.name),
    names.slice(0, 4),
  )
  assert.deepEqual(imagesFromRegistry(images, 'ghcr.io'), [images[4]])
  assert.deepEqual(imagesFromRegistry(images, 'host:5050'), [images[6]])
})
