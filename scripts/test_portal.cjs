// Opt-in local Docker tests. Controller state and credentials live in tmpfs.
const assert = require('node:assert/strict')
const { randomBytes, createHmac } = require('node:crypto')
const { withController, docker } = require('./browser_controller.cjs')
const fixture = 'zt-portal-' + randomBytes(8).toString('hex')
const image =
  process.env.ZENTAURI_DESKTOP_IMAGE ||
  'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
const old = randomBytes(24).toString('hex'),
  next = randomBytes(24).toString('hex')
assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)

function code(key, delta = 0) {
  const bits = Array.from(key, (x) =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x).toString(2).padStart(5, '0'),
  ).join('')
  const bytes = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))
  const input = Buffer.alloc(8)
  input.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + delta))
  const mac = createHmac('sha1', bytes).update(input).digest()
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0')
}
async function run({ ctx, origin, password, packaged }, id) {
  const headers = { 'X-Zentauri': '1', Origin: origin }
  async function send(client, path, body, status = 200, extra = {}) {
    const res = await client.request.post(origin + '/api/' + path, {
      headers: { ...headers, ...extra },
      data: body,
      timeout: 100000,
    })
    const data = await res.json()
    assert.equal(res.status(), status, (body.method || body.op) + ' ' + (data.error || ''))
    return data
  }
  const action = (op, args = {}, status) => send(ctx, 'action', { op, args, context: 'default' }, status)
  const portal = (method, values = {}, status) => send(ctx, 'portal', { method, ...values }, status)
  const auth = (method, values = {}, status) =>
    send(ctx, 'auth', { method: 'device.' + method, ...values }, status)
  const browser = ctx.browser()
  const guest = await browser.newContext({ viewport: { width: 320, height: 780 } })
  const page = await ctx.newPage()
  const errors = []
  page.setDefaultTimeout(13000)
  page.on('pageerror', () => errors.push('Page script error'))
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const width = async () => {
    for (const width of [1366, 390, 320]) {
      await page.setViewportSize({ width, height: 820 })
      await page.waitForTimeout(100)
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'overflow at ' + width,
      )
    }
  }
  await page.goto(origin + '/#/home')
  await page.locator('.house-app').filter({ hasText: fixture }).first().waitFor()
  await btn('Customize').click()
  await page.getByLabel('Title', { exact: true }).fill('Five test')
  await page.getByLabel('Theme name').fill('Warm')
  await btn('Ember').click()
  await btn('Save color theme').click()
  await page.locator('.house-sort').filter({ hasText: fixture }).first().getByLabel('Live status').check()
  await width()
  const [saved] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/api/portal') && r.request().postDataJSON().method === 'save',
    ),
    btn('Done').click(),
  ])
  assert.equal(saved.status(), 200)
  const prefs = await portal('load', { context: 'default' })
  assert.equal(prefs.layout.title, 'Five test')
  assert.equal(prefs.layout.themes[0].name, 'Warm')
  assert.equal(prefs.layout.live.length, 1)
  await portal('save', { context: 'default', revision: '', layout: prefs.layout }, 400)
  const other = await browser.newContext()
  await send(other, 'auth', { method: 'login', username: 'owner', password })
  const otherHome = await other.newPage()
  await otherHome.goto(origin + '/#/home')
  await otherHome.getByRole('heading', { name: 'Five test' }).waitFor({ timeout: 10000 })
  await other.close()
  await btn('Share').click()
  await page.getByLabel('Include service').selectOption(id)
  await page.getByLabel('Visible label').fill('Music')
  await page.getByLabel('Page title').fill('Family apps')
  const url = 'https://music.example.test/'
  await page.getByLabel('App address').fill(url)
  await width()
  await btn('Create private link').click()
  const link = await page.getByLabel('Share link', { exact: false }).inputValue()
  const token = link.split('/').pop()
  assert.equal(token.length, 48)
  const privateStorage = (tab, items) =>
    tab.evaluate((values) => {
      const stored = JSON.stringify([localStorage, sessionStorage, history.state])
      return values.every((v) => !stored.includes(v))
    }, items)
  assert(await privateStorage(page, [token]))
  assert(!docker('exec', packaged, 'cat', '/data/portal.json').includes(token))
  const app = await guest.newPage()
  await app.goto(link)
  await app.getByRole('heading', { name: 'Family apps' }).waitFor()
  assert(await privateStorage(app, [token]))
  assert(!app.url().includes(token))
  assert.equal(await app.locator('a').count(), 1)
  assert.equal(await app.locator('a').getAttribute('href'), url)
  assert(await app.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  const guestView = (data, status) => send(guest, 'portal', data, status)
  const view = await guestView({ method: 'view', token })
  assert.deepEqual(view.tiles, [{ label: 'Music', url, state: 'Running' }])
  assert(!JSON.stringify(view).includes(id))
  await guestView({ method: 'list', token }, 403)
  await guestView({ method: 'status' }, 404)
  for (const op of ['snapshot', 'container.logs', 'container.inspect', 'container.stop']) {
    // A portal token must not grant an administrative session or bearer scope.
    await send(guest, 'action', { op, context: 'default', args: { id }, token }, 401, {
      authorization: 'Bearer ' + token,
    })
  }
  for (const mode of ['exec', 'attach']) {
    const path = '/api/terminal?context=default&id=' + id + '&mode=' + mode
    const response = await guest.request.get(origin + path.replace('terminal?', 'terminal/status?'), {
      headers: { ...headers, authorization: 'Bearer ' + token },
    })
    assert.equal(response.status(), 403)
    assert.equal(
      await app.evaluate(
        (path) =>
          new Promise((resolve) => {
            const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + path, 'zentauri.pty')
            ws.onopen = () => {
              resolve('opened')
              ws.close()
            }
            ws.onerror = () => resolve('denied')
          }),
        path,
      ),
      'denied',
    )
  }
  const first = (await portal('list')).links[0]
  await portal('revoke', { id: first.id })
  await guestView({ method: 'view', token }, 404)
  const status = { kind: 'public', title: 'Systems', hours: 1, tiles: [{ id, label: 'Music' }] }
  await portal('share', status, 400)
  await portal('share', { ...status, publish: true })
  assert.deepEqual((await guestView({ method: 'status' })).tiles, [{ label: 'Music', state: 'Running' }])
  await portal(
    'share',
    { ...status, kind: 'portal', tiles: [{ id, label: 'Music', url: 'javascript:alert(1)' }] },
    400,
  )
  console.log(
    'PASS Home sync, mobile UI, expiring links, separate public status and denied Docker, logs, exec and attach',
  )
  await action('user.save', { name: 'helper', admin: false, grants: { default: 'viewer' }, password })
  await auth('elevate', { password, user: 'helper', minutes: 5 })
  const helper = await browser.newContext()
  await send(helper, 'auth', { method: 'login', username: 'helper', password })
  const role = async () => (await (await helper.request.get(origin + '/api/session')).json()).user
  assert.equal((await role()).grants.default, 'admin')
  assert(!(await role()).admin)
  await send(helper, 'portal', { method: 'list' }, 403)
  await auth('endElevation', { user: 'helper', password })
  assert.equal((await role()).grants.default, 'viewer')
  await page.goto(origin + '/#/settings')
  await btn('Review user access').click()
  await page.getByLabel('Preview user').selectOption('helper')
  await page.getByLabel('Risk review target').selectOption(id)
  await btn('Run risk review').click()
  await page.locator('.access-five details summary').filter({ hasText: fixture }).waitFor()
  await width()
  console.log('PASS temporary authorization, revocation, browser account preview and risk report')
  const values = { password, label: 'credential' }
  await auth('secretSave', { ...values, value: old })
  const preview = await portal('references', values)
  assert(!JSON.stringify(preview).includes(old))
  assert.equal(preview.rows.length, 1)
  assert.equal(preview.rows[0].eligible, true)
  const args = { ...values, newValue: next, ids: [id], confirm: values.label, proof: preview.proof }
  await portal('rotate', { ...args, proof: 'stale' }, 400)
  await portal('rotate', { ...args, newValue: 'fixture-fail' }, 400)
  assert((await auth('secretRead', values)).value === old)
  assert.equal(docker('inspect', '--format', '{{.State.Running}}', id), 'true')
  assert.equal(
    (await portal('rotate', { ...args, proof: (await portal('references', values)).proof })).updated,
    1,
  )
  assert((await auth('secretRead', values)).value === next)
  assert.equal(docker('inspect', '--format', '{{.State.Health.Status}}', fixture), 'healthy')
  assert(docker('inspect', '--format', '{{json .Config.Env}}', fixture).includes('CREDENTIAL=' + next))
  console.log(
    'PASS exact consumers, stale review rejection, failed startup recovery, successful health-checked rotation',
  )
  const setup = await auth('factorBegin', { password })
  assert.equal(setup.recovery.length, 8)
  assert(setup.qr.length > 100)
  const used = code(setup.secret)
  await auth('factorEnable', { password, code: used, saved: true })
  const persisted = docker('exec', packaged, 'cat', '/data/access.json', '/data/audit.json')
  assert([setup.secret, ...setup.recovery, token].every((value) => !persisted.includes(value)))
  const fresh = await browser.newContext({ userAgent: 'Test Other Browser' })
  const login = (otp, status) =>
    send(fresh, 'auth', { method: 'login', username: 'owner', password, otp }, status)
  await login('', 400)
  await login(used, 400)
  await login(code(setup.secret, 1))
  await login(setup.recovery[0])
  await login(setup.recovery[0], 400)
  const state = await auth('factorStatus')
  assert.equal(state.remaining, 7)
  assert(state.history.some((r) => r.new && r.notice))
  await auth('dismiss')
  assert(!(await auth('factorStatus')).history.some((r) => r.notice))
  await auth('factorDisable', { code: setup.recovery[1], password })
  await login('')
  assert.deepEqual(errors, [])
  console.log('PASS TOTP QR, OTP and recovery replay prevention, sign-in history and new-browser notice')
}

async function main() {
  try {
    const id = docker(
      'run',
      '--pull=never',
      '-d',
      '--cpus=0.25',
      '--memory=128m',
      '--pids-limit=32',
      '--label',
      'io.zentauri.ui-test=' + fixture,
      '--name',
      fixture,
      '--publish',
      '127.0.0.1::8080',
      '-e',
      'CREDENTIAL=' + old,
      '--health-cmd',
      'true',
      '--health-interval=1s',
      '--health-retries=1',
      image,
      'python3',
      '-c',
      'import os,time;time.sleep(0 if os.environ["CREDENTIAL"]=="fixture-fail" else 600)',
    )
    assert.match(id, /^[a-f0-9]{64}$/)
    await withController(null, (v) => run(v, id))
  } finally {
    const leftovers = docker('ps', '-aq', '--no-trunc', '--filter', 'label=io.zentauri.ui-test=' + fixture)
      .split('\n')
      .filter(Boolean)
    for (const id of leftovers) {
      assert.equal(
        docker('inspect', '--format', '{{index .Config.Labels "io.zentauri.ui-test"}}', id),
        fixture,
      )
      docker('rm', '-f', id)
    }
  }
}
main().catch((e) => {
  console.error(e.message.split('\n')[0], e.stack?.match(/test_portal\.cjs:\d+:\d+/)?.[0] || '')
  process.exitCode = 1
})
