// Opt-in local Chromium and Docker test. Test accounts and files only exist in tmpfs.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { withController, docker } = require('./browser_controller.cjs')
const name = 'zt-four-' + randomBytes(6).toString('hex')
const fixtures = []
const python =
  process.env.ZENTAURI_DESKTOP_IMAGE ||
  'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
function create() {
  for (const i of [0, 1]) {
    const id = docker(
      'run',
      '--pull=never',
      '-d',
      '--cpus=0.25',
      '--memory=128m',
      '--pids-limit=32',
      '--label',
      'io.zentauri.ui-test=' + name,
      '--name',
      name + '-' + i,
      ...(i ? ['--network=none'] : ['--publish', '127.0.0.1::8080']),
      python,
      'python3',
      '-u',
      '-c',
      'import time;print("fixture-ready");time.sleep(540)',
    )
    assert.match(id, /^[a-f0-9]{64}$/)
    fixtures.push(id)
  }
}
async function test({ ctx, origin, packaged, password }) {
  assert(packaged)
  docker('exec', packaged, 'mkdir', '-p', '/data/apps/fixture')
  async function post(url, path, data, code = 200) {
    const res = await ctx.request.post(url + '/api/' + path, {
      headers: { Origin: url, 'X-Zentauri': '1' },
      data,
      timeout: 60000,
    })
    const body = await res.json()
    assert.equal(res.status(), code, (data.op || data.method) + ' ' + (body.error || ''))
    return body
  }
  const api = (op, args, code = 200) => post(origin, 'action', { op, args, context: 'default' }, code)
  const file = (action, args = {}, code) =>
    api('tools.files', { action, path: 'apps/fixture/app.json', ...args }, code)
  await file('new')
  const old = await file('read')
  await file('save', { proof: old.proof, text: '{"mode":1}' })
  await file('save', { proof: old.proof, text: '{"mode":2}' }, 400)
  await file('read', { path: 'apps/../access.json' }, 400)
  await file('trash', { proof: (await file('read')).proof })
  const h = await file('history')
  const key = h.items.find((i) => i.kind === 'trash').key
  await file('restore', { key })
  assert.equal((await file('read')).text, '{"mode":1}')
  const diag = await api('tools.doctor', { id: fixtures[0] })
  assert.equal(diag.exposure, 'Host only')
  assert.equal((await api('tools.doctor', { id: fixtures[1] })).exposure, 'No active Docker port')
  await api('tools.weather', { latitude: 91, longitude: 10 }, 400)
  console.log('PASS files, JSON editor, history, stale and path rejection, offline diagnostics')
  const page = await ctx.newPage(),
    errors = []
  page.setDefaultTimeout(10500)
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message.slice(0, 120))
  })
  const view = async (route) => {
    await page.goto(origin + '/#/' + route)
  }
  const btn = (name, root = page) => root.getByRole('button', { name, exact: true })
  const width = async () => {
    for (const width of [1366, 390, 320]) {
      await page.setViewportSize({ width, height: 800 })
      await page.waitForTimeout(100)
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        page.url().split('#')[1] + ' overflow ' + width,
      )
    }
  }
  await view('home')
  const tile = page.locator('.house-app').filter({ hasText: name + '-0' })
  await tile.waitFor()
  assert.match(await tile.getAttribute('href'), /^http:\/\/127\.0\.0\.1:\d+\/$/)
  await btn('Customize').click()
  await page.getByLabel('Title', { exact: true }).fill('Household')
  await page.getByLabel('Open Home after sign in').check()
  await width()
  await btn('Done').click()
  await page.goto(origin + '/')
  await page.getByRole('heading', { name: 'Household' }).waitFor()
  await page.getByRole('link', { name: 'Workspace', exact: true }).click()
  await page.setViewportSize({ width: 1366, height: 850 })
  console.log('PASS Home, startup, responsive layout, link detection and exit')
  await view('settings')
  const layout = page.locator('.w4-sidebar')
  await layout.locator('summary').click()
  const check = layout.getByRole('checkbox', { name: 'Compare', exact: true })
  const link = page.locator('.sidebar a[href="#/compare"]')
  await link.waitFor()
  await check.uncheck()
  await link.waitFor({ state: 'hidden' })
  await layout.getByLabel('Group Compare', { exact: true }).selectOption('Tools')
  await check.check()
  await link.waitFor()
  await page.reload()
  await page.locator('.w4-sidebar:not([open]) summary').click()
  assert.equal(await layout.getByLabel('Group Compare', { exact: true }).inputValue(), 'Tools')
  await btn('Reset layout', layout).click()
  await btn('Docked logs').click()
  const dock = page.getByRole('region', { name: 'Docked logs' })
  await dock.getByLabel('Log container').selectOption(fixtures[0])
  await dock.locator('pre').filter({ hasText: 'fixture-ready' }).waitFor()
  await btn('Minimize logs', dock).click()
  await view('files')
  await btn('Expand logs', dock).click()
  await dock.locator('pre').filter({ hasText: 'fixture-ready' }).waitFor()
  await btn('Close logs', dock).click()
  console.log('PASS sidebar hide, move, persist, reset and docked logs across navigation')
  await btn('apps/fixture', page)
    .or(page.locator('.w4-map button').filter({ hasText: 'apps/fixture' }))
    .first()
    .click()
  await btn('app.json').click()
  const editor = page.locator('textarea.tool-code')
  await editor.fill('{"mode":3}')
  await btn('Save version').click()
  await btn('app.json').waitFor()
  assert.equal((await file('read')).text, '{"mode":3}')
  await view('diagnostics?id=' + fixtures[0])
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    btn('Anonymous support report').click(),
  ])
  const content = require('node:fs').readFileSync(await download.path(), 'utf8')
  for (const v of [name, fixtures[0], '127.0.0.1', password]) assert(!content.includes(v))
  assert.equal(JSON.parse(content).exposure, 'Host only')
  await width()
  await page.setViewportSize({ width: 1366, height: 850 })
  const ids = 'id=' + fixtures.join('&id=')
  await view('compare?' + ids)
  await page.locator('.w4-split select').nth(1).waitFor()
  await btn('Logs', page.locator('main')).click()
  await page.locator('.w4-tail pre').filter({ hasText: 'fixture-ready' }).nth(1).waitFor()
  await width()
  await view('compare?bulk=1&' + ids)
  await page.getByLabel('CPU limit (cores)').fill('0.2')
  await btn('Review changes').click()
  await page.getByLabel('Type UPDATE to apply').fill('UPDATE')
  await btn('Apply changes').click()
  await page.getByText('2 updated in place.').waitFor()
  for (const id of fixtures)
    assert.equal(docker('inspect', '--format', '{{.HostConfig.NanoCpus}}', id), '200000000')
  console.log('PASS browser save and report export, split logs and two-container live CPU edit')
  await page.setViewportSize({ width: 1366, height: 850 })
  const host = origin.replace('127.0.0.1', 'localhost')
  await post(host, 'auth', { method: 'login', username: 'owner', password })
  const auth = (op, args = {}, code = 200) => post(host, 'auth', { method: 'device.' + op, ...args }, code)
  const sessions = await auth('status')
  assert.equal(sessions.sessions.length, 2)
  const other = sessions.sessions.find((s) => !s.current)
  await auth('revoke', { id: other.id })
  await post(origin, 'auth', { method: 'device.status' }, 403)
  const value = randomBytes(28).toString('hex')
  const secret = { label: 'test', password }
  await auth('secretSave', { ...secret, value })
  const stored = docker('exec', packaged, 'cat', '/data/secrets.json')
  assert(!stored.includes(value))
  assert.equal((await auth('secretRead', secret)).value, value)
  await auth('secretRemove', secret)
  assert.deepEqual(await auth('secrets'), [])
  console.log('PASS sessions, revocation and encrypted shared secrets')
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  await page.goto(host + '/#/settings')
  const devices = page.locator('section.devices')
  await devices.getByLabel('Current password').fill(password)
  await devices.getByLabel('Passkey name').fill('Test device')
  const [registration] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/api/auth') && r.request().postDataJSON().method === 'device.finishRegister',
    ),
    btn('Add passkey', devices).click(),
  ])
  assert.equal(registration.status(), 200)
  await btn('Remove passkey', devices).waitFor()
  await post(host, 'auth', { method: 'logout' })
  await page.reload()
  const [login] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/api/auth') && r.request().postDataJSON().method === 'device.finishLogin',
    ),
    btn('Sign in with a passkey').click(),
  ])
  assert.equal(login.status(), 200)
  await post(host, 'auth', login.request().postDataJSON(), 400)
  const state = await auth('status')
  assert.equal(state.keys.length, 1)
  await auth('remove', { password, key: state.keys[0].key })
  assert.equal((await auth('status')).keys.length, 0)
  await width()
  assert.deepEqual(errors, [])
  console.log('PASS virtual WebAuthn registration, passwordless login, replay rejection and removal')
}
async function main() {
  try {
    create()
    await withController(null, test)
  } finally {
    for (const id of fixtures) {
      assert.equal(docker('inspect', '--format', '{{index .Config.Labels "io.zentauri.ui-test"}}', id), name)
      docker('rm', '-f', id)
    }
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
