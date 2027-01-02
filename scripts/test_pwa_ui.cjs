// Packaged image only. No site install dialog or actual device enrollment.
const assert = require('node:assert/strict')
const { withController } = require('./browser_controller.cjs')

withController(null, async ({ ctx, origin }) => {
  const page = await ctx.newPage()
  const errors = []
  page.setDefaultTimeout(16000)
  page.on('pageerror', (e) => errors.push(e.message))
  await ctx.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  await page.goto(origin + '/#/settings')
  const panel = page.getByRole('region', { name: 'Install Zentauri' })
  await panel.waitFor()
  const url = await page.locator('link[rel=manifest]').getAttribute('href')
  assert.equal(url, '/manifest.webmanifest')
  const response = await ctx.request.get(origin + url)
  assert.equal(response.status(), 200)
  assert.match(response.headers()['content-type'], /^application\/manifest\+json/)
  const manifest = await response.json()
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.scope, '/')
  assert.equal(manifest.start_url, '/')
  const icons = [
    ...manifest.icons,
    {
      src: await page.locator('link[rel=apple-touch-icon]').getAttribute('href'),
      sizes: '180x180',
    },
  ]
  assert.ok(icons.some((icon) => icon.purpose === 'maskable'))
  for (const { src, sizes } of icons) {
    assert.match(src, /^\/app-[a-z]+-\d+\.png$/)
    const icon = await ctx.request.get(origin + src)
    assert.equal(icon.status(), 200)
    assert.equal(icon.headers()['content-type'], 'image/png')
    const data = await icon.body()
    assert.equal(data.readUInt32BE(0), 0x89504e47)
    assert.equal(data.readUInt32BE(16) + 'x' + data.readUInt32BE(20), sizes)
  }

  await page.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration('/'))?.active)
  await page.reload()
  await panel.waitFor()
  assert.equal(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL), origin + '/sw.js')
  const session = page.waitForResponse((response) => response.url() === origin + '/api/session')
  await page.evaluate(() => fetch('/api/session').then((r) => r.status))
  const reply = await session
  assert.equal(reply.fromServiceWorker(), false)
  assert.equal(reply.headers()['cache-control'], 'no-store')
  assert.deepEqual(await page.evaluate(() => caches.keys()), [])

  // Headless Chromium cannot show a native install dialog. Dispatch the same
  // interface to verify a single prompt, cancellation and installed status.
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true })
    window.installCount = 0
    event.prompt = async () => {
      window.installCount++
    }
    event.userChoice = Promise.resolve({ outcome: 'dismissed' })
    window.dispatchEvent(event)
  })
  await panel.getByRole('button', { name: 'Install app' }).click()
  await panel.getByText(/Installation dismissed/).waitFor()
  assert.equal(await page.evaluate(() => window.installCount), 1)
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')))
  await panel.getByText('Installed', { exact: true }).waitFor()
  assert.equal(await panel.getByRole('button', { name: 'Install app' }).count(), 0)
  assert.deepEqual(errors, [])
  console.log('PWA manifest, icons, worker, uncached API and synthetic installation prompt passed.')
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
