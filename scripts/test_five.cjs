// Opt-in local Chromium and Docker test. Test accounts and files only exist in tmpfs.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { withController, docker } = require('./browser_controller.cjs')
const name = 'zt-five-' + randomBytes(6).toString('hex')
const fixtures = []
const python =
  process.env.ZENTAURI_DESKTOP_IMAGE ||
  'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
function create() {
  docker('network', 'create', '--label', 'io.zentauri.ui-test=' + name, name)
  for (const i of [0, 1]) {
    const id = docker(
      'run',
      '--pull=never',
      '-d',
      ...(i ? [] : ['--cpus=0.25']),
      '--memory=128m',
      '--pids-limit=32',
      '--label',
      'io.zentauri.ui-test=' + name,
      '--name',
      name + '-' + i,
      '--network',
      name,
      '--expose',
      '8077',
      python,
      'python3',
      '-u',
      '-c',
      'import socket,time; s=socket.socket();s.bind(("0.0.0.0",8077));s.listen(5);time.sleep(540)',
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
  const [id, peer] = fixtures
  assert.equal((await api('control.status', {})).active.mode, 'Normal')
  const observed = await api('control.network', { id })
  const target = observed.targets.find((t) => t.id === peer && t.port === 8077)
  assert(target)
  const probe = await api('control.probe', { id, target })
  assert.equal(probe.ok, true, JSON.stringify(probe))
  await api('control.probe', { id, target: { ...target, port: 81 } }, 400)
  const reservation = { port: 41000 + parseInt(name.slice(-3), 16), proto: 'tcp', label: name }
  assert.deepEqual((await api('control.reserve', reservation)).reserved, [reservation])
  assert.match((await api('control.reserve', reservation, 400)).error, /Try /)
  await api('control.release', reservation)
  console.log('PASS isolated namespace, TCP connection, invalid target and port reservations')
  async function change(mode, ids = []) {
    const args = { mode, ids, cores: 0.125 }
    const result = await api('control.preview', args)
    if (mode === 'Gaming') await api('control.apply', { ...args, proof: 'invalid', confirm: mode }, 400)
    await api('control.apply', { ...args, proof: result.proof, confirm: mode })
    assert.equal((await api('control.status', {})).active.mode, mode)
  }
  const state = (field) => docker('inspect', '--format', '{{.' + field + '}}', id)
  await change('Gaming', [id])
  assert.equal(state('State.Paused'), 'true')
  await change('Normal')
  assert.equal(state('State.Status'), 'running')
  await change('Budget', [id])
  assert.equal(state('HostConfig.NanoCpus'), '125000000')
  await change('Normal')
  assert.equal(state('HostConfig.NanoCpus'), '250000000')
  await change('Budget', [peer])
  assert.equal(docker('inspect', '--format', '{{.HostConfig.CpuQuota}}', peer), '12500')
  await change('Normal')
  assert.equal(docker('inspect', '--format', '{{.HostConfig.CpuQuota}}', peer), '-1')
  assert.equal(docker('inspect', '--format', '{{.HostConfig.NanoCpus}}', peer), '0')
  await change('Power Saving', [id])
  assert.equal(state('State.Status'), 'exited')
  await change('Normal')
  assert.equal(state('State.Status'), 'running')
  for (const mode of ['Night', 'Maintenance']) {
    await change(mode)
    await change('Normal')
  }
  console.log('PASS profile transitions, stale proof, pause/resume, CPU budget, idle stop and restart')
  const errors = []
  for (const width of [1440, 390]) {
    const page = await ctx.newPage()
    page.setDefaultTimeout(15500)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.setViewportSize({ width, height: 900 })
    for (const [route, title] of [
      ['network-center', 'Port reservations'],
      ['host-manager', 'Operating profile'],
      ['applications', name + '-0'],
      ['marketplace', 'Personal Cloud'],
    ]) {
      await page.goto(origin + '/#/' + route)
      await page.getByText(title, { exact: true }).first().waitFor()
      await page.waitForTimeout(140)
      if (process.env.ZENTAURI_SCREENSHOTS)
        await page.screenshot({ path: process.env.ZENTAURI_SCREENSHOTS + '/' + route + width + '.png' })
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        route + ' overflow at ' + width,
      )
      if (route === 'applications') {
        await page
          .locator('a.v5-app')
          .filter({ hasText: name + '-0' })
          .first()
          .click()
        await page.getByRole('heading', { name: 'Service logs' }).waitFor()
      }
    }
    await page.getByRole('button', { name: 'Review Personal Cloud' }).click()
    await page.getByRole('button', { name: 'Open stack editor' }).click()
    await page.waitForFunction(() =>
      [...document.querySelectorAll('textarea')].some((t) => t.value.includes('nextcloud:apache')),
    )
    assert.equal(await page.locator('input[value="personal-cloud"]').count(), 1)
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('PASS desktop/mobile network, host and applications, editable complete bundle handoff')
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
    if (docker('network', 'inspect', '--format', '{{index .Labels "io.zentauri.ui-test"}}', name) === name)
      docker('network', 'rm', name)
  }
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
