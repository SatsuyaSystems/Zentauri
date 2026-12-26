// Opt-in layout checks on a private native server with a read-only Docker inventory.
// Uses the first protected running container for inspection. Never modifies workloads.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const assert = require('node:assert/strict')
const net = require('node:net')
const { once } = require('node:events')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function main() {
  const data = fs.mkdtempSync('/tmp/zt-layout-')
  const shots = process.env.ZENTAURI_SCREENSHOTS
  let server, browser
  const errors = []
  try {
    const sock = net.createServer()
    sock.listen(0, '127.0.0.1')
    await once(sock, 'listening')
    const address = '127.0.0.1:' + sock.address().port
    sock.close()
    const origin = 'http://' + address
    server = spawn(path.resolve(process.argv[2] || 'target/debug/zentauri'), [], {
      env: {
        PATH: process.env.PATH,
        HOME: data,
        ZENTAURI_DATA: path.join(data, 'private'),
        ZENTAURI_LOCAL_VAULT: '1',
        ZENTAURI_BIND: address,
        ZENTAURI_MONITOR_CONTEXTS: '',
      },
      stdio: 'ignore',
    })
    for (let i = 0; i < 80 && !fs.existsSync(data + '/private/setup-token'); i++) await sleep(100)
    const code = fs.readFileSync(data + '/private/setup-token', 'utf8').trim()
    browser = await chromium.launch({ headless: true })
    const ctx = await browser.newContext()
    const post = async (route, body) => {
      const response = await ctx.request.post(origin + '/api/' + route, {
        headers: { Origin: origin, 'X-Zentauri': '1' },
        data: body,
      })
      assert.equal(response.status(), 200, route)
      return response.json()
    }
    await post('auth', {
      method: 'setup',
      username: 'owner',
      password: randomBytes(24).toString('hex'),
      code,
    })
    const snap = await post('action', { op: 'snapshot', context: 'default', args: {} })
    const c = snap.containers.find((item) => item.protected && item.state === 'running')
    assert.ok(c, 'Start a protected test container to display all runtime fields')
    const page = await ctx.newPage()
    page.setDefaultTimeout(12000)
    page.on('pageerror', (err) => errors.push(err.message))
    page.on('response', (resp) => {
      if (resp.status() >= 400 && resp.url().includes('/api/'))
        errors.push('API ' + resp.status() + ' ' + resp.url().split('/api/')[1].split('?')[0])
    })
    await page.addInitScript(() => {
      if (location.protocol === 'http:') localStorage.setItem('zentauri-poll', '0')
    })
    const take = async (name) => {
      if (shots) await page.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' })
    }
    const go = async (route, selector) => {
      await page.goto(origin + '/#/' + route)
      await page
        .locator(selector + ':visible')
        .first()
        .waitFor()
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(100)
    }
    await go('host', '.disk-panel tbody tr')
    const routes = [
      ['host', '.disk-panel tbody tr'],
      ['containers/view/' + c.id, '.runtime-section .diagnostic-facts'],
      ['containers', '.container-list'],
      ['dashboard', '.summaries'],
      ['images', '.inventory-resources'],
      ['operations/security', '.zstudio .ztool'],
      ['settings', '.policy-summary'],
      ['backups', '.backup-center'],
      ['registries', '.registry-actions'],
      ['game-servers', '.game-choices'],
    ]
    for (const [route, selector] of routes) {
      if (route !== 'host') await go(route, selector)
      const detail = route.startsWith('containers/')
      const name = detail ? 'overview' : route.split('/').at(-1)
      for (const width of [1920, 1366, 1024, 768, 390, 320]) {
        const height = width === 1920 ? 1052 : 850
        await page.setViewportSize({ width, height })
        await page.evaluate(() => window.scrollTo(0, 0))
        await page.waitForTimeout(50)
        const result = await page.evaluate(() => {
          const measure = (el) => el.getBoundingClientRect()
          const facts = [...document.querySelectorAll('.container-facts .panel')].filter(
            (el) => el.clientWidth,
          )
          const offsets = facts.flatMap((panel) => {
            const head = panel.querySelector('h2 svg') || panel.querySelector('h2')
            const cells = panel.querySelectorAll('dt')
            if (!head || !cells.length) return []
            return [...cells].map((el) => Math.round(measure(el).left - measure(head).left))
          })
          const nav = document.querySelector('.sidebar nav')
          const oversize = [
            ...document.querySelectorAll(
              '.container-facts dd,.container-facts dt,.container-options summary,.panel-head,.disk-panel,.container-facts .panel,.resource-heading,.resource-actions',
            ),
          ]
            .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
            .map((el) => el.tagName + '.' + el.className)
          const top = document.querySelectorAll('.diagnostic-facts > section')
          return {
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            offsets: [...new Set(offsets.filter((v) => Math.abs(v) > 1))],
            oversize,
            nav: nav ? nav.scrollHeight - nav.clientHeight : 0,
            delta: top.length === 2 ? Math.abs(measure(top[0]).height - measure(top[1]).height) : 0,
          }
        })
        if (
          result.overflow > 1 ||
          result.offsets.length ||
          result.oversize.length ||
          (width >= 1024 && result.nav > 1)
        )
          errors.push([name, width, result])
        if (width === 1920 && result.delta > 1) errors.push([name, 'top card heights differ', result.delta])
        if ([1920, 1366, 320].includes(width)) await take(name + '-' + width)
        if (detail) {
          for (const area of ['container-options', 'runtime-section']) {
            await page.locator('.' + area).evaluate((el) => el.scrollIntoView({ block: 'start' }))
            if ([1920, 1366, 320].includes(width)) await take(area + '-' + width)
          }
          if (width === 1920 || width === 320) {
            const cmd = page.locator('.command-preview summary')
            await cmd.click()
            await page.getByLabel('Docker action').selectOption('stats --no-stream')
            assert.match(await page.locator('.command-preview pre').innerText(), /docker stats --no-stream/)
            await cmd.press('Enter')
            await page.locator('.access-check summary').click()
            await page.locator('.access-check .access-entries').waitFor()
            await page.locator('.access-check summary').click()
          }
        }
      }
      console.log(name, 'checked 320–1920px')
    }
    assert.deepEqual(errors, [])
  } finally {
    if (browser) await browser.close()
    if (server && server.exitCode === null) {
      server.kill('SIGTERM')
      await Promise.race([once(server, 'exit'), sleep(2000)])
    }
    fs.rmSync(data, { recursive: true, force: true })
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
