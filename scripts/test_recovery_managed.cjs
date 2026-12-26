// Opt-in local integration test. Requires a cached nginx:stable-alpine image.
const { withController, docker, sleep } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const name = 'zt-roll-' + randomBytes(8).toString('hex')
const filter = 'label=com.docker.compose.project=' + name

async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  const members = (kind) =>
    docker(kind, 'ls', '-q', ...(kind === 'container' ? ['-a'] : []), '--filter', filter)
  for (const kind of ['container', 'network', 'image']) assert.equal(members(kind), '')
  try {
    await withController(
      null,
      async ({ ctx, origin }) => {
        const api = async (op, args = {}) => {
          const reply = await ctx.request.post(origin + '/api/action', {
            headers: { Origin: origin, 'X-Zentauri': '1' },
            data: { context: 'default', op, args },
          })
          const data = await reply.json()
          assert.equal(reply.status(), 200, op + ' ' + data.error)
          return data
        }
        const deploy = async (version, expectedRevision = '') => {
          const args = {
            name,
            createOnly: !expectedRevision,
            expectedRevision,
            source: 'editor',
            env: "TAG='" + version + "'",
            yaml: 'services:\n  web:\n    image: nginx:stable-alpine\n    environment:\n      VERSION_TEST: "$TAG"\n',
          }
          const { review } = await api('deploy.preview', { ...args, action: 'save' })
          await api('deploy.save', { ...args, review })
          return api('deploy.details', { name })
        }
        const job = async (action, keys, id) => {
          const args = { action, label: 'Stack checkpoint', keys, id }
          const plan = await api('recovery.plan', args)
          assert.deepEqual(plan.stop, [name + '-web-1'])
          const started = await api('recovery.apply', { ...args, review: plan.review, confirm: true })
          for (let i = 0; i < 120; i++) {
            await sleep(500)
            const { job } = await api('recovery.job')
            assert.equal(job.id, started.id)
            if (!job.running) {
              assert.ok(!job.error, job.message)
              return job.point
            }
          }
          throw Error('Timed out waiting for recovery')
        }
        const first = await deploy('first')
        const { items } = await api('recovery.list')
        const keys = ['stack:' + name, 'network:' + name + '_default', 'container:' + name + '-web-1']
        assert.ok(keys.every((k) => items.some((i) => i.key === k)))
        const uid = await job('capture', keys)
        await deploy('second', first.revision)
        const version = () => docker('exec', name + '-web-1', 'printenv', 'VERSION_TEST')
        assert.equal(version(), 'second')
        await job('restore', keys, uid)
        assert.equal(version(), 'first')
        const restored = await api('deploy.details', { name })
        assert.equal(restored.env, first.env)
        assert.equal(restored.revision, first.revision)
        assert.ok((await api('recovery.list')).points.some((p) => p.label.startsWith('Before rollback')))
        console.log(
          'PASS managed stack, restored editor revision, active container environment and safety point',
        )
      },
      { recovery: true },
    )
  } finally {
    for (const kind of ['container', 'network', 'image']) {
      for (const id of new Set(members(kind).split(/\s+/).filter(Boolean))) {
        docker(kind, 'rm', ...(kind === 'container' ? ['-f'] : kind === 'image' ? ['--no-prune'] : []), id)
      }
    }
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
