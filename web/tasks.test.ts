import test from 'node:test'
import assert from 'node:assert/strict'
import { clearTasks, dismissDeployment, taskSnapshot, track, trackDeployment } from './tasks.ts'

test('deployment polling follows one request, never overlaps and cannot overwrite completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = 'operator:one'
  const move = Promise.withResolvers<string>()
  const sample = Promise.withResolvers<{ phase: string }>()
  const late = Promise.withResolvers<{ phase: string }>()
  let request = ''
  const polls: string[] = []
  const result = trackDeployment(
    scope,
    'deploy.move',
    'games',
    (id) => {
      request = id
      return move.promise
    },
    (id) => {
      polls.push(id)
      return polls.length === 1 ? sample.promise : late.promise
    },
  )
  const task = () => taskSnapshot(scope)[0]
  assert.match(request, /^[0-9a-f]{32}$/)
  assert.equal(task().id, request)
  assert.equal(task().deployment?.stack, 'games')
  assert.deepEqual(taskSnapshot('operator:two'), [])
  t.mock.timers.tick(1000)
  t.mock.timers.tick(8000)
  assert.deepEqual(polls, [request])
  sample.resolve({ phase: 'Starting the replacement container' })
  await Promise.resolve()
  assert.equal(task().status, 'Starting the replacement container')
  t.mock.timers.tick(1000)
  assert.deepEqual(polls, [request, request])
  dismissDeployment(request)
  clearTasks(scope)
  assert.ok(task().deployment?.dismissed)
  move.resolve('private result')
  assert.equal(await result, 'private result')
  late.resolve({ phase: 'Removing the original container' })
  await Promise.resolve()
  t.mock.timers.tick(4000)
  assert.equal(polls.length, 2)
  assert.equal(task().status, 'Completed')
  assert.ok(task().end)
  assert.ok(!task().deployment?.dismissed)
  assert.doesNotMatch(JSON.stringify(task()), /private result/)
  clearTasks(scope)
  assert.deepEqual(taskSnapshot(scope), [])
})

test('a progress outage does not cancel deployment or persist private failures', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = 'operator:errors'
  const job = Promise.withResolvers<void>()
  let attempts = 0
  const result = trackDeployment(
    scope,
    'deploy.save',
    'api',
    () => job.promise,
    async () => {
      attempts++
      if (attempts === 1) throw new Error('private details')
      return { phase: attempts === 2 ? 'PASSWORD=hidden' : 'Downloading images' }
    },
  )
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(1000)
    await Promise.resolve()
    assert.equal(taskSnapshot(scope)[0].status, 'Waiting for the deployment lock')
  }
  t.mock.timers.tick(1000)
  await Promise.resolve()
  assert.equal(taskSnapshot(scope)[0].status, 'Downloading images')
  job.reject(new Error('private settings'))
  await assert.rejects(result, /private settings/)
  t.mock.timers.tick(2000)
  assert.equal(attempts, 3)
  assert.equal(taskSnapshot(scope)[0].status, 'Failed')
  assert.doesNotMatch(JSON.stringify(taskSnapshot(scope)), /private|hidden/)
  clearTasks(scope)
})

test('previews use separate IDs and fast requests leave no polling timers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const scope = 'operator:preview'
  let polls = 0
  const preview = (op: string) =>
    trackDeployment(
      scope,
      op,
      'web',
      async (id) => id,
      async () => {
        polls++
        return { phase: '' }
      },
    )
  const a = await preview('deploy.preview')
  const b = await preview('deploy.movePreview')
  assert.notEqual(a, b)
  t.mock.timers.tick(2000)
  assert.equal(polls, 0)
  assert.ok(taskSnapshot(scope).every((task) => task.deployment?.preview))
  await track(scope, 'image.pull', async () => true)
  assert.equal(taskSnapshot(scope)[0].deployment, undefined)
  assert.equal(taskSnapshot(scope).length, 3)
  clearTasks(scope)
})
