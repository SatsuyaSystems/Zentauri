// Exercise Docker Compose, controller policy and the client-side plan checks
// against the packaged server. Stop before every save. No application is run.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { withController } = require('./browser_controller.cjs')
const { installApp, quickApps, quickDefaults } = require('../web/quickInstall.ts')
const { blank } = require('../web/model.ts')

async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  const prefix = 'zt-review-' + randomBytes(8).toString('hex')
  await withController(null, async ({ ctx, origin }) => {
    const preview = async (op, args) => {
      assert.equal(op, 'deploy.preview')
      assert.equal(args.createOnly, true)
      const reply = await ctx.request.post(origin + '/api/action', {
        headers: { Origin: origin, 'X-Zentauri': '1' },
        data: { op, args, context: 'default' },
      })
      const data = await reply.json()
      assert.equal(reply.status(), 200, data.error)
      return data
    }
    const reviewed = Error('Preview accepted')
    for (const [index, app] of quickApps.entries()) {
      for (const storage of ['folder', 'volume']) {
        const settings = { ...quickDefaults(app, blank), name: prefix + '-' + index, storage }
        await assert.rejects(
          installApp(preview, app, settings, blank, () => {
            throw reviewed
          }),
          (e) => e === reviewed,
        )
      }
      console.log('PASS  Preview', app.name, '· host and volume')
    }
  })
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
