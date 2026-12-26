// Local browser regression with a private identity store, seeded audit history
// and the Docker CLI fixture from test_access_v1.py. No host daemon is used.
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const binary = path.resolve(process.argv[2] || 'target/debug/zentauri')
const shots = process.env.ZENTAURI_SCREENSHOTS

async function main() {
  const dir = fs.mkdtempSync('/tmp/zt-audit-ui-')
  const data = path.join(dir, 'data')
  const owner = randomBytes(22).toString('hex')
  const member = randomBytes(22).toString('hex')
  let browser, server
  const stop = async () => {
    if (server && server.exitCode === null) {
      const exited = once(server, 'exit')
      server.kill()
      await exited
    }
  }
  try {
    fs.symlinkSync(path.resolve('dist'), dir + '/dist')
    fs.writeFileSync(
      dir + '/docker',
      '#!/usr/bin/python3 -B\n' + fs.readFileSync(path.join(__dirname, 'test_access_v1.py'), 'utf8'),
      { mode: 0o700 },
    )
    const start = async () => {
      const sock = net.createServer()
      sock.listen(0, '127.0.0.1')
      await once(sock, 'listening')
      const address = '127.0.0.1:' + sock.address().port
      await new Promise((resolve) => sock.close(resolve))
      const origin = 'http://' + address
      const env = {
        PATH: dir + ':/usr/bin:/bin',
        HOME: dir,
        TMPDIR: dir,
        ZENTAURI_LOCAL_VAULT: '1',
        ZENTAURI_DATA: data,
        ZENTAURI_BIND: address,
        ZENTAURI_MONITOR_CONTEXTS: '',
        DOCKER_HOST: 'unix:///absent',
        DOCKER_CONFIG: dir + '/config',
      }
      server = spawn(binary, [], { cwd: dir, env, stdio: ['ignore', 'pipe', 'ignore'] })
      let output = ''
      server.stdout.on('data', (chunk) => (output += chunk))
      for (let i = 0; i < 100 && server.exitCode === null && !output.includes('listening on ' + origin); i++)
        await sleep(100)
      assert.ok(output.includes('listening on ' + origin), 'Private server did not start')
      return origin
    }
    browser = await chromium.launch({ headless: true })
    async function login(origin, username, password, code) {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 } })
      const post = async (route, body, status = 200) => {
        const response = await ctx.request.post(origin + '/api/' + route, {
          headers: { Origin: origin, 'X-Zentauri': '1' },
          data: body,
        })
        assert.equal(response.status(), status, body.op || route)
        return response.json()
      }
      await post('auth', { method: code ? 'setup' : 'login', username, password, code })
      const action = (op, args = {}, status = 200) => post('action', { op, args, context: 'default' }, status)
      return { ctx, action }
    }
    const first = await login(
      await start(),
      'Owner',
      owner,
      fs.readFileSync(data + '/setup-token', 'utf8').trim(),
    )
    await first.action('user.save', {
      name: 'Alex',
      password: member,
      admin: false,
      grants: { default: 'admin' },
    })
    await first.ctx.close()
    await stop()
    const file = path.join(data, 'audit.json')
    const history = JSON.parse(fs.readFileSync(file, 'utf8'))
    const seed = (target, days) => ({
      user: 'Owner',
      op: 'container.stop',
      target,
      context: 'default',
      ip: '127.0.0.1',
      time: Math.floor(Date.now() / 1000) - days * 86400,
      success: true,
    })
    history.push(seed('recent-fixture', 2), seed('old-fixture', 40))
    fs.writeFileSync(file, JSON.stringify(history))
    const origin = await start()
    const { ctx, action } = await login(origin, 'Owner', owner)
    const admin = await login(origin, 'Alex', member)
    await admin.action('audit.list', {}, 403)
    await admin.action('audit.clear', { days: 0, confirm: 'CLEAR' }, 403)
    await admin.ctx.close()
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    page.setDefaultTimeout(15000)
    await page.addInitScript(() => localStorage.setItem('zentauri-poll', '0'))
    const button = (name) => page.getByRole('button', { name, exact: true })
    const activity = (target) => page.locator('.event-list .event').filter({ hasText: target })
    await page.goto(origin + '/#/activity')
    await activity('old-fixture').waitFor()
    await page.goto(origin + '/#/audit-log')
    await button('Clear logs').click()
    const age = page.getByLabel('Entries to remove')
    await age.selectOption('90')
    await page.getByText('0 entries selected').waitFor()
    assert.equal(await button('Clear entries').isDisabled(), true)
    await age.selectOption('30')
    await page.getByText('1 entry selected').waitFor()
    await button('Clear entries').click()
    await page.getByText('Removed 1 audit entry.').waitFor()
    const list = (await action('audit.list')).events
    assert.equal(list[0].op, 'audit.clear')
    assert.ok(list.some((e) => e.target === 'recent-fixture'))
    assert.ok(!list.some((e) => e.target === 'old-fixture'))
    await page.goto(origin + '/#/activity')
    await activity('recent-fixture').waitFor()
    await activity('old-fixture').waitFor({ state: 'hidden' })
    await page.goto(origin + '/#/audit-log')
    await button('Clear logs').click()
    await age.selectOption('0')
    const confirm = page.getByLabel('Type CLEAR to confirm')
    await confirm.fill('clear')
    assert.equal(await button('Clear entries').isDisabled(), true)
    for (const width of [320, 1366]) {
      await page.setViewportSize({ width, height: 850 })
      await page.waitForTimeout(100)
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'Overflow at ' + width,
      )
      if (shots) await page.screenshot({ path: path.join(shots, 'audit-cleanup-' + width + '.png') })
    }
    await confirm.fill('CLEAR')
    await button('Clear entries').click()
    await page.getByText('Removed ' + list.length + ' audit entries.').waitFor()
    const final = (await action('audit.list')).events
    assert.equal(final.length, 1)
    assert.equal(final[0].op, 'audit.clear')
    assert.equal(final[0].user, 'Owner')
    assert.equal(final[0].success, true)
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), final)
    assert.deepEqual(errors, [])
    console.log(
      'PASS  Scoped admin denied, age cutoff, Activity refresh, explicit confirmation and persisted receipt',
    )
  } finally {
    if (browser) await browser.close()
    await stop()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
