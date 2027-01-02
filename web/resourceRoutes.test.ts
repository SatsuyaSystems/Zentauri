import test from 'node:test'
import assert from 'node:assert/strict'
import { playground } from './demo.ts'
import { resourceHash, resourceRoute, health, canAct, transferDestinations } from './resourceRoutes.ts'
import { gpuOverride } from './gpuOverride.ts'

const { data } = playground('production')
const admin = { admin: true, operator: true, global: true, advanced: true }
const viewer = { admin: false, operator: false, global: false, advanced: false }
const c = data.containers[0]
const standalone = { ...c, id: 'standalone', stack: '', service: '', state: 'running' }
const snapshot = { ...data, containers: [...data.containers, standalone] }
const route = (path: string, roles = admin) => resourceRoute(path, snapshot, roles)

test('container views resolve the current inventory, including reloads and permission changes', () => {
  const path = resourceHash({ op: 'detail', container: standalone, tab: 'Logs' })!
  assert.equal(path, '#/containers/view/standalone/logs')
  assert.equal(route(path)?.tab, 'Logs')
  assert.equal(route(path)?.container, standalone)
  assert.equal(route(path, viewer), undefined)
  assert.equal(route('#/containers/view/standalone', viewer)?.tab, 'Overview')
  assert.equal(route('#/containers/view/missing'), undefined)
  assert.equal(route('#/containers/view/%zz'), undefined)
  assert.equal(route('#/containers/view/standalone/terminal')?.tab, 'Console')
  assert.equal(route('#/containers/view/standalone/terminal', { ...admin, advanced: false }), undefined)
  assert.equal(route('#/containers/edit/' + c.id), undefined)
  assert.equal(route('#/containers/edit/standalone')?.container, standalone)
})
test('links never open destructive actions or select an unintended container', () => {
  assert.equal(resourceHash({ op: 'container.remove', container: standalone }), undefined)
  assert.equal(route('#/containers/remove/standalone'), undefined)
  assert.equal(route('#/containers/rollback?id=standalone&id=standalone'), undefined)
  assert.equal(route('#/containers/export?id=standalone&id=absent'), undefined)
  assert.deepEqual(route('#/containers/export?id=standalone')?.ids, ['standalone'])
  assert.equal(route('#/containers/new', viewer), undefined)
  assert.equal(route('#/containers/new', { ...admin, gitOnly: true }), undefined)
  assert.equal(route('#/images/cleanup', viewer), undefined)
  assert.deepEqual(route('#/images/cleanup'), { op: 'local.cleanup' })
  assert.equal(route('#/containers/new?image=localhost%3A5000%2Fapp%3Av2')?.image, 'localhost:5000/app:v2')
})
test('a stack reference resolves only an existing project', () => {
  const path = resourceHash({ op: 'stack', name: c.stack })!
  assert.equal(route(path)?.name, c.stack)
  assert.equal(route('#/stacks/view/absent'), undefined)
  assert.equal(route('#/stacks/deploy', viewer), undefined)
})

test('moving a container opens only a review form for the exact eligible source', () => {
  const path = resourceHash({ op: 'deploy.move', container: standalone })!
  assert.equal(path, '#/containers/move/standalone')
  assert.deepEqual(route(path + '?name=backend&confirm=standalone&review=unexpected'), {
    op: 'deploy.move',
    container: standalone,
  })
  for (const permissions of [
    viewer,
    { ...admin, admin: false },
    { ...admin, global: false },
    { ...admin, advanced: false },
    { ...admin, gitOnly: true },
  ]) {
    assert.equal(route(path, permissions), undefined)
  }
  assert.equal(route(path + '/confirm'), undefined)
  assert.equal(resourceRoute(path, data, admin), undefined)
  for (const change of [
    { protected: true },
    { oneOff: true },
    { state: 'paused' },
    { swarmStack: 'swarm' },
    { swarmService: 'worker' },
    { name: 'zentauri-rollback-worker' },
    { name: 'zentauri-stage-worker' },
    { stack: 'external', service: 'web', stackEnrolled: true },
  ]) {
    const changed = { ...standalone, ...change }
    assert.equal(resourceRoute(path, { ...data, containers: [changed] }, admin), undefined)
  }
})

test('transfers support individual services in deployed editor stacks and exclude the current project', () => {
  const project = { ...data.deployments[0], name: 'source' }
  const source = { ...standalone, stack: project.name, service: 'worker' }
  const path = resourceHash({ op: 'deploy.move', container: source })!
  const stacks = {
    ...data,
    containers: [source],
    deployments: [
      project,
      { ...project, name: 'destination' },
      { ...project, name: 'imported', imported: true },
      { ...project, name: 'git', source: 'git' as const },
      { ...project, name: 'pending', status: 'pending' },
      { ...project, name: 'failed', status: 'failed' },
    ],
  }
  assert.equal(resourceRoute(path, stacks, admin)?.container, source)
  assert.deepEqual(
    transferDestinations(stacks, source).map((d) => d.name),
    ['destination'],
  )
  assert.deepEqual(
    transferDestinations(stacks, standalone).map((d) => d.name),
    ['destination', 'source'],
  )
  for (const d of stacks.deployments.slice(2)) {
    const invalid = { ...stacks, deployments: [{ ...d, name: project.name }] }
    assert.equal(resourceRoute(path, invalid, admin), undefined)
  }
  const replica = { ...source, id: 'replica' }
  assert.equal(resourceRoute(path, { ...stacks, containers: [source, replica] }, admin), undefined)
})
test('NVIDIA overrides are scoped to one named service with read-only driver files', () => {
  assert.equal(gpuOverride('worker:\n  privileged: true'), '')
  assert.equal(gpuOverride(''), '')
  const yaml = gpuOverride('worker-1')
  assert.match(yaml, /^services:\n  "worker-1":/)
  assert.equal(yaml.match(/create_host_path: false/g)?.length, 4)
  assert.equal(yaml.match(/read_only: true/g)?.length, 4)
  assert.equal(yaml.match(/:rwm/g)?.length, 3)
  assert.doesNotMatch(yaml, /privileged|docker.sock/)
})

test('health and lifecycle actions match Docker states', () => {
  assert.equal(health('Up 3 minutes (unhealthy)'), 'unhealthy')
  assert.equal(health('Up 5 seconds (health: starting)'), 'starting')
  assert.equal(health('Up 1 hour (healthy)'), 'healthy')
  assert.equal(health('Up 1 hour'), undefined)
  assert.equal(canAct('paused', 'unpause'), true)
  assert.equal(canAct('paused', 'stop'), false)
  assert.equal(canAct('restarting', 'stop'), true)
  assert.equal(canAct('created', 'start'), true)
  assert.equal(canAct('running', 'remove'), false)
  assert.equal(canAct('dead', 'remove'), true)
})

test('links preserve local image identity and reject moved tags and replaced targets', () => {
  const { name: image, id: imageId } = data.images[0]
  const link = resourceHash({ op: 'container.create', image, imageId })!
  assert.equal(route(link)?.imageId, imageId)
  assert.equal(route(link + '&ignored=value')?.image, image)
  assert.equal(
    resourceRoute(link, { ...snapshot, images: [{ ...data.images[0], id: 'moved' }] }, admin),
    undefined,
  )
  const attach = resourceHash({ op: 'local.attach', name: data.networks[0].name, container: standalone })!
  assert.equal(route(attach)?.container?.id, standalone.id)
  assert.equal(resourceRoute(attach, data, admin), undefined)
  assert.equal(route('#/containers/update?id=' + c.id), undefined)
  assert.equal(route('#/containers/rollback?id=' + c.id), undefined)
})

test('diagnostic links keep event time and do not automatically execute commands', () => {
  for (const tab of ['Stats', 'Console', 'Attach']) {
    const link = resourceHash({ op: 'detail', container: standalone, tab })!
    assert.deepEqual(route(link), { op: 'detail', container: standalone, tab })
    assert.equal(route(link, viewer), undefined)
  }
  const timed = resourceHash({ op: 'detail', container: standalone, tab: 'Logs', since: 1700000000 })!
  assert.equal(route(timed)?.since, 1700000000)
  assert.equal(route(timed.replace('1700000000', '-1'))?.since, undefined)
})

test('Read-only administrators can use Docker views without gaining write tools', () => {
  const policies = { ...admin, advanced: false, gitOnly: true }
  for (const path of [
    '#/host/gpus',
    '#/images/explore',
    '#/networks/map',
    '#/images/cleanup',
    '#/registries/browse',
  ]) {
    assert.ok(route(path, policies), path)
    assert.equal(route(path, viewer), undefined)
  }
  for (const path of [
    '#/networks/connect',
    '#/networks/new',
    '#/volumes/new',
    '#/images/push',
    '#/images/tag',
    '#/images/build',
    '#/images/import',
  ]) {
    assert.equal(route(path, policies), undefined, path)
    assert.ok(route(path), path)
  }
})

test('network and volume creation stay in the page layout on advanced hosts', () => {
  for (const kind of ['network', 'volume']) {
    const target = { op: kind + '.create' }
    const path = resourceHash(target, true)!
    assert.equal(path, '#/' + kind + 's/new')
    assert.deepEqual(route(path), { op: 'local.' + kind })
    assert.equal(route(path, viewer), undefined)
    const basic = resourceHash(target, false)!
    assert.equal(basic, '#/' + kind + 's/create')
    assert.deepEqual(route(basic), target)
    assert.equal(route(basic, viewer), undefined)
  }
})
