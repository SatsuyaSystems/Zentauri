// Opt in only on a fresh packaged controller and its isolated home service.
// Configures the initial owner, temporarily enables local HTTPS and disables it again.
const assert = require('node:assert/strict')
const { randomBytes, X509Certificate } = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

const origin = process.env.ZENTAURI_TEST_ORIGIN?.replace(/\/$/, '')
const code = process.env.ZENTAURI_TEST_TOKEN?.trim()
const shots = process.env.ZENTAURI_SCREENSHOTS

async function layout(page, name) {
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 850 })
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(100)
    const overflow = await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - window.innerWidth,
        ...[...document.querySelectorAll('.network-access, .network-access .panel')].map(
          (element) => element.scrollWidth - element.clientWidth,
        ),
      ),
    )
    assert.ok(overflow <= 1, name + ' at ' + width + 'px overflowed by ' + overflow + 'px')
    if (shots)
      await page.screenshot({
        path: path.join(shots, 'network-' + name + '-' + width + '.png'),
        fullPage: true,
        animations: 'disabled',
      })
  }
  await page.setViewportSize({ width: 1366, height: 850 })
}

async function download(page, button, filename) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()])
  assert.equal(file.suggestedFilename(), filename)
  assert.equal(await file.failure(), null)
  return fs.readFile(await file.path())
}

async function actionFromPage(page, op, button) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) => response.url() === origin + '/api/action' && response.request().postDataJSON().op === op,
    ),
    button.click(),
  ])
  const result = await response.json()
  assert.equal(response.status(), 200, op + ' failed: ' + (result.error || response.status()))
  assert.equal(result.available, true, result.reason)
  return response.request().postDataJSON().args
}

async function run() {
  assert.ok(origin && code, 'Set ZENTAURI_TEST_ORIGIN and ZENTAURI_TEST_TOKEN for a disposable controller')
  assert.equal(new URL(origin).origin, origin)
  const headers = { Origin: origin, 'X-Zentauri': '1' }
  const browser = await chromium.launch({ headless: true })
  let cleanup
  try {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 } })
    const session = await (await ctx.request.get(origin + '/api/session')).json()
    assert.ok(session.setup && session.packaged, 'This test requires a fresh packaged controller')
    const auth = await ctx.request.post(origin + '/api/auth', {
      headers,
      data: { method: 'setup', username: 'owner', password: randomBytes(24).toString('hex'), code },
    })
    assert.equal(auth.status(), 200, 'Owner setup failed')
    const action = (client, op, args = {}) =>
      client.request.post(origin + '/api/action', {
        headers,
        data: { op, args, context: 'default' },
      })
    const guest = await browser.newContext()
    assert.equal(
      (await action(guest, 'home.status')).status(),
      403,
      'Anonymous network status must be denied',
    )
    await guest.close()
    async function read() {
      const result = await action(ctx, 'home.status')
      assert.equal(result.status(), 200)
      const status = await result.json()
      assert.equal(status.available, true, status.reason)
      return status
    }

    await ctx.addInitScript(() => {
      if (location.protocol === 'http:' || location.protocol === 'https:')
        localStorage.setItem('zentauri-poll', '0')
    })
    const errors = []
    const page = await ctx.newPage()
    page.on('pageerror', (error) => errors.push(error.message))
    const button = (name) => page.getByRole('button', { name, exact: true })
    const save = button('Save changes')
    const state = (text) => page.locator('.resource-title').getByText(text, { exact: true })
    const port = page.getByLabel('HTTPS port', { exact: true })
    const start = await read()
    assert.equal(start.enabled, false)
    await page.goto(origin + '/#/settings')
    await page.getByRole('link', { name: 'Network access', exact: true }).click()
    await page.waitForURL(origin + '/#/settings/network-access')
    await button('Enable network access').click()
    const network = page.getByLabel('Network interface', { exact: true })
    await network.locator('option').filter({ hasText: 'eth0' }).waitFor({ state: 'attached' })
    const eth = (await read()).interfaces.find((item) => item.name === 'eth0')
    assert.ok(eth, 'The isolated network must provide eth0')
    await network.selectOption(eth.networkId)
    assert.equal(await port.inputValue(), '8443')
    assert.equal(await page.getByLabel('Local hostname', { exact: true }).inputValue(), 'zentauri.local')
    // The host may already publish the default name on another interface.
    const labName = 'zt-test-' + randomBytes(5).toString('hex') + '.local'
    await page.getByLabel('Local hostname', { exact: true }).fill(labName)
    assert.ok(await save.isDisabled(), 'Network trust should require explicit consent')
    await layout(page, 'trust')
    await page.getByRole('checkbox', { name: 'I trust this network' }).check()
    await port.fill('7878')
    assert.ok(await save.isDisabled(), 'Reserved port was accepted')
    await port.fill('8443')
    cleanup = async () => {
      const status = await read()
      if (status.enabled && status.networkId === eth.networkId) {
        const { hostname, port, networkId, revision } = status
        const failure = await action(ctx, 'home.save', {
          enabled: false,
          interface: 'eth0',
          networkId,
          port,
          hostname,
          revision,
        })
        assert.equal(failure.status(), 200, 'Could not disable the temporary network')
      }
    }
    const enabled = await actionFromPage(page, 'home.save', save)
    assert.equal(enabled.networkId, eth.networkId)
    assert.equal(enabled.enabled, true)
    await state('Active').waitFor()
    const active = await read()
    assert.equal(active.state, 'active')
    assert.equal(active.interface, 'eth0')
    assert.ok(active.mdns, active.message)
    assert.equal(new URL(active.url).hostname, labName)
    assert.equal(new URL(active.ipUrl).hostname, eth.address)
    for (const [label, url, qr] of [
      ['Hostname', active.url, active.qr],
      ['IP address', active.ipUrl, active.ipQr],
    ]) {
      await button(label).click()
      const link = page.locator('.network-url')
      assert.equal(await link.getAttribute('href'), url)
      assert.equal(new URL(url).protocol, 'https:')
      assert.equal(new URL(url).port, '8443')
      const image = page.getByRole('img', { name: 'QR code for ' + url, exact: true })
      assert.match(qr, /^data:image\/png;base64,/)
      assert.equal(await image.getAttribute('src'), qr)
      await image.evaluate((img) => img.decode())
    }
    assert.notEqual(active.ipQr, active.qr)
    await layout(page, 'active')
    const pem = await download(page, button('Download certificate'), 'zentauri-ca.crt')
    const der = await download(page, button('Download .cer'), 'zentauri-ca.cer')
    const certificate = new X509Certificate(pem)
    assert.ok(certificate.ca)
    assert.deepEqual(der, certificate.raw)
    assert.equal(pem.toString(), active.certificate.pem)
    assert.equal(certificate.fingerprint256, active.certificate.fingerprint)
    await page.getByText(certificate.fingerprint256, { exact: true }).waitFor()
    await button('Renew certificate').click()
    const renewed = await actionFromPage(page, 'home.renew', button('Confirm renewal'))
    assert.deepEqual(renewed, { revision: active.revision })
    await page.getByText('Server certificate renewed.', { exact: true }).waitFor()
    await state('Active').waitFor()
    assert.equal((await read()).certificate.fingerprint, certificate.fingerprint256)

    await port.fill('8444')
    const changed = await actionFromPage(page, 'home.save', save)
    assert.equal(changed.port, 8444)
    await page.locator('.network-url').filter({ hasText: ':8444' }).waitFor()
    assert.equal((await read()).port, 8444)
    await button('Disable network access').click()
    const disabled = await actionFromPage(page, 'home.save', save)
    assert.equal(disabled.enabled, false)
    await state('Disabled').waitFor()
    assert.equal(await page.locator('.network-url').count(), 0)
    assert.equal((await read()).enabled, false)
    cleanup = undefined
    assert.deepEqual(errors, [])
    console.log('Network access UI passed. Local HTTPS disabled.')
  } finally {
    try {
      if (cleanup) await cleanup()
    } finally {
      await browser.close()
    }
  }
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
