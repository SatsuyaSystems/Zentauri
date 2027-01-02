// App proxy fixtures never start the companion or publish a host port.
const assert = require('node:assert/strict')
const { withController } = require('./browser_controller.cjs')

withController(null, async ({ ctx, origin }) => {
  const page = await ctx.newPage()
  const errors = []
  page.setDefaultTimeout(16000)
  page.on('pageerror', (e) => errors.push(e.message))
  const target = 'a'.repeat(64) + ':8080:80'
  const state = {
    available: true,
    enabled: false,
    state: 'disabled',
    active: [],
    address: '192.0.2.10',
    interface: 'eth0',
    port: 9443,
    dns: false,
    dnsPort: 5354,
    targets: [{ id: target, name: 'web-app', port: 8080, internal: 80 }],
    routes: [],
    revision: '0'.repeat(32),
    networkRevision: '1'.repeat(32),
    message: '',
  }
  const writes = []
  await ctx.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    if (url.pathname !== '/api/action') return route.continue()
    const { op, args } = route.request().postDataJSON()
    if (!op.startsWith('sites.')) return route.continue()
    if (op === 'sites.save') {
      writes.push(args)
      Object.assign(state, {
        enabled: args.enabled,
        state: args.enabled ? 'active' : 'disabled',
        revision: '2'.repeat(32),
      })
      if (args.routes) state.routes = args.routes.map(({ label, user, target }) => ({ label, user, target }))
      state.active = state.enabled ? state.routes.map((r) => r.label + '.home.arpa') : []
      if (args.port) Object.assign(state, { port: args.port, dns: args.dns, dnsPort: args.dnsPort })
    }
    await route.fulfill({ json: state })
  })
  await page.goto(origin + '/#/app-proxy')
  const panel = page.getByRole('region', { name: 'App proxy' })
  const button = (name) => panel.getByRole('button', { name, exact: true })
  const field = (name) => panel.getByLabel(name)
  await field('App name').fill('photos')
  await field('HTTP target').selectOption(target)
  await field('Username').fill('viewer')
  await field('Password').fill('a-fixture-password')
  await field('Serve local DNS').check()
  for (const width of [320, 768, 1366]) {
    await page.setViewportSize({ width, height: 900 })
    await page.evaluate(() => document.fonts.ready)
    const overflow = await panel.evaluate((el) =>
      Math.max(
        ...[el, ...el.querySelectorAll('.panel,.sites-route,.sites-row,.sites-network')].map(
          (e) => e.scrollWidth - e.clientWidth,
        ),
      ),
    )
    assert.ok(overflow <= 1, 'App proxy at ' + width + 'px overflowed by ' + overflow + 'px')
  }
  await button('Enable app proxy').click()
  await panel.getByText('App routes saved.').waitFor()
  assert.equal(writes.length, 1)
  assert.equal(writes[0].dns, true)
  assert.deepEqual(writes[0].routes, [
    { label: 'photos', target, user: 'viewer', password: 'a-fixture-password' },
  ])
  assert.equal(await field('Password').inputValue(), '')
  assert.equal(
    await panel.getByRole('link', { name: /photos.home.arpa/ }).getAttribute('href'),
    'https://photos.home.arpa:9443/',
  )
  await button('Disable proxy').click()
  await panel.getByText(/App proxy disabled/).waitFor()
  assert.equal(writes[1].enabled, false)
  await button('Remove route 1').click()
  await button('Remove all routes').click()
  await panel.getByText('App routes removed.').waitFor()
  assert.deepEqual(writes[2].routes, [])
  assert.deepEqual(errors, [])
  console.log('App proxy settings, DNS, authentication, pause, removal and layout fixtures passed.')
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
