// Real packaged controller for local mode. Browser fixtures only for the GHCR channel.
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
  // Simulate a release build moving the local tag of a protected Compose service.
  const snapshot = async (route) => {
    if (route.request().postDataJSON().op !== 'snapshot') return route.continue()
    const result = await route.fetch()
    const body = await result.json()
    const runningId = 'sha256:' + 'a'.repeat(64)
    const taggedId = 'sha256:' + 'b'.repeat(64)
    const image = 'zentauri:6.0.0'
    body.images = [{ name: image, id: taggedId, size: 1024, created: 1 }]
    body.containers = [true, false].map((protectedService) => ({
      ...body.containers[0],
      id: (protectedService ? '1' : '2').repeat(64),
      name: protectedService ? 'zentauri-zen-1' : 'example-app-1',
      service: protectedService ? 'zentauri' : 'app',
      stack: protectedService ? 'zentauri' : 'example',
      image,
      imageRef: image,
      imageId: runningId,
      protected: protectedService,
    }))
    return route.fulfill({ response: result, json: body })
  }
  await page.route('**/api/action', snapshot)
  await page.goto(origin + '/#/update-center?stack=zentauri')
  await page.reload()
  const report = page.locator('.version-report')
  const protectedRow = report.locator('tr').filter({ hasText: 'zentauri-zen-1' })
  await protectedRow.getByText('Local tag differs').waitFor()
  assert.equal(await protectedRow.getByText('Recreate required').count(), 0)
  assert.equal(await protectedRow.getByText('Manage stack').count(), 0)
  assert.equal(await protectedRow.getByText('Update guide').getAttribute('href'), '#/docs/updates')
  for (const width of [320, 1366]) {
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await report.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    if (process.env.ZENTAURI_SCREENSHOTS)
      await report.screenshot({
        path: process.env.ZENTAURI_SCREENSHOTS + '/version-report-' + width + '.png',
      })
  }
  await report.getByText('Show all containers').click()
  const normalRow = report.locator('tr').filter({ hasText: 'example-app-1' })
  await normalRow.getByText('Recreate required').waitFor()
  await normalRow.getByText('Manage stack').waitFor()
  await page.unroute('**/api/action', snapshot)
  const digest = 'sha256:' + 'b'.repeat(64)
  const release = { target: '6.0.1', digest, available: true }
  let installed = false,
    polls = 0
  await page.route('**/api/action', async (route) => {
    const { op, args } = route.request().postDataJSON()
    if (!op.startsWith('controller.')) return route.continue()
    const result = { enabled: true, current: '6.0.0' }
    if (op === 'controller.check') result.release = release
    if (op === 'controller.install') {
      assert.deepEqual(args, { digest, target: '6.0.1' })
      installed = true
    }
    if (installed) {
      const done = polls++ > 1
      result.job = {
        phase: done ? 'complete' : 'pulling',
        previous: '6.0.0',
        target: '6.0.1',
        backup: 'check.tar.gz',
      }
      if (done) result.current = '6.0.1'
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
  await button('Install 6.0.1 and restart').click()
  await panel.getByText('Updated to 6.0.1.').waitFor()
  assert.equal(installed, true)
  assert.deepEqual(errors, [])
  console.log('Update Center local guard, release review, confirmation, status polling and layout passed')
}).catch((e) => {
  console.error(e)
  process.exitCode = 1
})
