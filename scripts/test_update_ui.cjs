// Real packaged controller for local mode. Browser fixtures only for the unpublished GHCR channel.
const { withController } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')

withController(null, async ({ ctx, origin }) => {
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(16000)
  const panel = page.getByRole('region', { name: 'Zentauri updates' })
  const button = (name) => panel.getByRole('button', { name })
  await page.goto(origin + '/#/update-center')
  await panel.getByText(/Local build/).waitFor()
  assert.equal(await button('Check for updates').count(), 0)
  for (const op of ['controller.check', 'controller.install']) {
    const reply = await ctx.request.post(origin + '/api/action', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { context: 'default', op, args: {} },
    })
    assert.equal(reply.status(), 400)
  }
  const digest = 'sha256:' + 'b'.repeat(64)
  const release = { target: '1.7.1', digest, available: true }
  let installed = false,
    polls = 0
  await page.route('**/api/action', async (route) => {
    const { op, args } = route.request().postDataJSON()
    if (!op.startsWith('controller.')) return route.continue()
    const result = { enabled: true, current: '1.7.0' }
    if (op === 'controller.check') result.release = release
    if (op === 'controller.install') {
      assert.deepEqual(args, { digest, target: '1.7.1' })
      installed = true
    }
    if (installed) {
      const done = polls++ > 1
      result.job = {
        phase: done ? 'complete' : 'pulling',
        previous: '1.7.0',
        target: '1.7.1',
        backup: 'check.tar.gz',
      }
      if (done) result.current = '1.7.1'
    }
    return route.fulfill({ json: result })
  })
  await page.reload()
  await button('Check for updates').click()
  await button('Review update').click()
  await panel.getByText(new RegExp(digest)).waitFor()
  for (const width of [320, 1366]) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  await button('Cancel').click()
  assert.equal(installed, false)
  await button('Review update').click()
  await button('Install 1.7.1 and restart').click()
  await panel.getByText('Updated to 1.7.1.').waitFor()
  assert.equal(installed, true)
  assert.deepEqual(errors, [])
  console.log('Update Center local guard, release review, confirmation, status polling and layout passed')
}).catch((e) => {
  console.error(e)
  process.exitCode = 1
})
