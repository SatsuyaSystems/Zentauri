import test from 'node:test'
import assert from 'node:assert/strict'
import { createDemo, playground, sampleHistory } from './demo.ts'
import { usage, stackNames, bytes, type Snapshot, type Details } from './model.ts'

test('dashboard statistics reflect a complete hour and multiple stacks', () => {
  const { data } = playground('production')
  const history = sampleHistory(data)
  assert.equal(stackNames(data).length, 6)
  assert.equal(history.at(-1)!.time - history[0].time, 86400)
  assert.equal(history.at(-1)!.cpu, usage(data).cpu)
  assert.equal(history.at(-1)!.ram, usage(data).ram)
  assert.equal(bytes(1024 ** 3), '1 GB')
  assert.equal(bytes(0), '0 B')
})

test('demo operations are scoped, independent of server state and recorded', () => {
  const demo = createDemo()
  const snapshot = (env = 'production') => demo(env, 'snapshot') as Snapshot
  const get = () => snapshot().containers.find((c) => c.name === 'testing')
  const input = {
    name: 'testing',
    image: 'nginx:stable',
    ports: '127.0.0.1:8080:80',
    env: 'TOKEN=private-value',
  }
  demo('production', 'container.create', input)
  assert.throws(() => demo('production', 'container.create', input), /already in use/)
  assert.equal(get()?.state, 'running')
  assert.equal(
    snapshot('staging').containers.some((c) => c.name === 'testing'),
    false,
  )
  assert.equal(JSON.stringify(snapshot()).includes('private-value'), false)
  const target = { id: get()!.id }
  assert.throws(() => demo('production', 'container.remove', target), /Stop/)
  demo('production', 'container.pause', target)
  assert.equal(get()?.state, 'paused')
  demo('production', 'container.unpause', target)
  assert.equal(get()?.state, 'running')
  demo('production', 'container.stop', target)
  assert.equal(get()?.state, 'exited')
  demo('production', 'container.remove', target)
  assert.equal(get(), undefined)
  assert.equal(snapshot().events[0].op, 'container.remove')
})

test('demo stacks support revisions, rollback and name collision checks', () => {
  const demo = createDemo()
  const args = { name: 'test-app', source: 'editor', yaml: 'services: {}', createOnly: true }
  const read = () => demo('production', 'deploy.details', { name: args.name }) as Details
  demo('production', 'deploy.save', args)
  assert.throws(() => demo('production', 'deploy.save', args))
  const revision = read().revision
  demo('production', 'deploy.save', { ...args, yaml: 'services: {new: {image: nginx}}', createOnly: false })
  assert.equal(read().history[0].revision, revision)
  demo('production', 'deploy.rollback', { name: args.name, revision })
  assert.equal(read().yaml, args.yaml)
  demo('production', 'deploy.remove', { name: args.name })
  assert.equal(read(), undefined)
})

test('simulated credentials are never retained in users, registries or audit data', () => {
  const demo = createDemo()
  const secret = 'only-for-the-test'
  demo('production', 'registry.login', { name: 'registry.example.com', username: 'dev', password: secret })
  demo('production', 'user.save', {
    name: 'operator',
    admin: false,
    grants: { production: 'operator' },
    password: secret,
  })
  for (const op of ['user.list', 'audit.list', 'snapshot'])
    assert.equal(JSON.stringify(demo('production', op)).includes(secret), false)
})

test('existing containers and projects can be added independently without deployment or restart', () => {
  const demo = createDemo()
  const snapshot = () => demo('production', 'snapshot') as Snapshot
  const members = () => snapshot().containers.filter((c) => c.stack === 'gateway')
  const ids = members().map((c) => c.id)
  const before = members()
  assert.ok(ids.length > 1)
  assert.equal(
    snapshot().deployments.some((d) => d.name === 'gateway'),
    false,
  )
  const first = before[0]
  demo('production', 'enrollment.addContainer', { id: first.id })
  assert.ok(members()[0].enrolled)
  demo('production', 'enrollment.addStack', { name: 'gateway', ids })
  assert.ok(members().every((c) => c.stackEnrolled))
  assert.ok(
    members().every(
      (c, i) => c.id === ids[i] && c.state === before[i].state && c.status === before[i].status,
    ),
  )
  demo('production', 'enrollment.removeStack', { name: 'gateway', ids })
  assert.ok(!members().some((c) => c.stackEnrolled))
  assert.ok(members()[0].enrolled)
  demo('production', 'enrollment.removeContainer', { id: first.id })
  assert.equal(members()[0].enrolled, false)
  assert.throws(
    () => demo('production', 'deploy.save', { name: 'gateway', createOnly: true }),
    /already exists/,
  )
  demo('production', 'stack.stop', { name: 'gateway', service: first.service })
  assert.equal(members()[0].state, 'exited')
  assert.equal(members()[1].state, 'running')
  demo('production', 'stack.restart', { name: 'gateway' })
  assert.equal(members()[0].state, 'exited')
  demo('production', 'stack.start', { name: 'gateway' })
  assert.equal(members()[0].state, 'running')
  assert.equal(
    snapshot().deployments.some((d) => d.name === 'gateway'),
    false,
  )
})
