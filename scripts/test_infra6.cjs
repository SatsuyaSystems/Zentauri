// Opt-in local controller and Chromium tests. Real workloads and host services stay untouched.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { withController, docker } = require('./browser_controller.cjs')
const name = 'zt-infra6-' + randomBytes(6).toString('hex')
const fixtures = []
const python =
  process.env.ZENTAURI_DESKTOP_IMAGE ||
  'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
function create() {
  for (const service of ['cache', 'web']) {
    const id = docker(
      'run',
      '--pull=never',
      '-d',
      '--network=bridge',
      '--name',
      name + '-' + service,
      '--memory=128m',
      '--pids-limit=32',
      '--cpus=.25',
      '--label',
      'io.zentauri.ui-test=' + name,
      '--label',
      'com.docker.compose.project=' + name,
      '--label',
      'com.docker.compose.service=' + service,
      ...(service === 'web'
        ? [
            '--publish',
            '127.0.0.1::8117',
            '--label',
            'com.docker.compose.depends_on=cache:service_started:false',
          ]
        : []),
      python,
      'python3',
      '-u',
      '-c',
      service === 'web'
        ? 'import http.server\nclass Handler(http.server.BaseHTTPRequestHandler):\n def do_GET(self):\n  self.send_response(204)\n  self.end_headers()\nhttp.server.HTTPServer(("0.0.0.0",8117),Handler).serve_forever()'
        : 'import time;print("fixture started");time.sleep(510)',
    )
    assert.match(id, /^[a-f0-9]{64}$/)
    fixtures.push(id)
  }
}
async function test({ ctx, origin, packaged }) {
  assert(packaged)
  async function api(op, args = {}, code = 200) {
    const result = await ctx.request.post(origin + '/api/action', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { op, args, context: 'default' },
      timeout: 90000,
    })
    const body = await result.json()
    assert.equal(result.status(), code, op + ' ' + (body?.error || ''))
    return body
  }
  const id = fixtures[0],
    now = Math.floor(Date.now() / 1000)
  const stats = await api('infra6.telemetry', { id, start: now - 86400, end: now })
  assert(stats.processes.length && stats.memory.usage)
  assert.equal(stats.history.start, now - 86400)
  await api('infra6.telemetry', { id, start: now - 45 * 86400, end: now }, 400)
  const policy = { hours: 72, skip: ['example:2'] }
  await api('infra6.policy', { ...policy, confirm: 'stale' }, 400)
  await api('infra6.policy', { ...policy, confirm: 'POLICY' })
  assert.deepEqual((await api('infra6.status')).policy, policy)
  const catalog = await api('infra6.catalog', { stack: name })
  assert.deepEqual(
    catalog.members.map((m) => m.service),
    ['cache', 'web'],
  )
  const args = { stack: name, confirm: name, proof: catalog.proof, copy: true }
  await api('infra6.trial', { ...args, proof: 'stale' }, 400)
  const trial = await api('infra6.trial', args)
  assert(trial.passed)
  assert.equal(trial.proof, catalog.proof)
  await api('infra6.switch', { proof: 'stale' }, 400)
  const port = docker('port', fixtures[1], '8117/tcp').split(':').at(-1)
  const readiness = docker(
    'exec',
    packaged,
    'sh',
    '-ec',
    'printf %s "$1" | python3 -IB /usr/local/lib/zentauri/infra6.py check',
    'fixture',
    JSON.stringify({ target: fixtures[1] + ':' + port + ':8117', trial }),
  )
  assert.equal(JSON.parse(readiness).ok, true, readiness)
  console.log('PASS green readiness on a temporary published loopback port')
  for (const cid of fixtures) {
    assert.equal(docker('inspect', '--format', '{{.State.Status}}', cid), 'running')
    assert.equal(docker('ps', '-aq', '--filter', 'label=io.zentauri.rehearsal=' + cid), '')
  }
  console.log(
    'PASS real process metrics, release hold, dependency order, isolated stack trial, stale proof rejection and cleanup',
  )
  const hours = new Date().getUTCHours()
  const schedule = { mode: 'Gaming', ids: [id], game: false, start: (hours + 4) % 24, end: (hours + 6) % 24 }
  const proof = (await api('control.preview', schedule)).proof
  await api('infra6.schedule', { ...schedule, proof: 'stale', confirm: 'SCHEDULE' }, 400)
  await api('infra6.schedule', { ...schedule, proof, confirm: 'SCHEDULE' })
  assert.equal((await api('infra6.status')).profile.mode, 'Gaming')
  assert.deepEqual(await api('infra6.schedule', { disable: true, confirm: 'SCHEDULE' }), { disabled: true })
  assert.equal((await api('infra6.status')).profile, null)
  const snapshot = {
    at: now,
    commands: [{ verb: 'wake', name: 'test' }],
    usb: [],
    disks: [],
    readings: [{ label: 'Test sensor', value: '42 °C' }],
  }
  docker(
    'exec',
    packaged,
    'sh',
    '-ec',
    'printf %s "$1" > /data/host-metrics.json',
    'fixture',
    JSON.stringify(snapshot),
  )
  await api('infra6.request', { verb: 'wake', name: 'guest', confirm: 'guest' }, 400)
  await api('infra6.request', { verb: 'wake', name: 'test', confirm: 'test' })
  await api('infra6.request', { verb: 'wake', name: 'test', confirm: 'test' }, 400)
  await api('infra6.device', { device: '/dev/bus/usb/001/001', id }, 400)
  console.log('PASS schedule preview, stale proof, disable, simulated host queue, duplicates and USB refusal')
  const errors = []
  for (const width of [1440, 390]) {
    const page = await ctx.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(18000)
    await page.setViewportSize({ width, height: 900 })
    const fits = async (key) => {
      await page.waitForTimeout(140)
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        key + ' overflow at ' + width,
      )
      if (process.env.ZENTAURI_SCREENSHOTS)
        await page.screenshot({ path: process.env.ZENTAURI_SCREENSHOTS + '/' + key + width + '.png' })
    }
    await page.goto(origin + '/#/monitoring-pro?id=' + id)
    await page.getByText('Container history', { exact: true }).waitFor()
    if ((await page.getByRole('combobox', { name: 'Container', exact: true }).inputValue()) !== id)
      await page.getByRole('combobox', { name: 'Container', exact: true }).selectOption(id)
    await page.getByText('Processes now', { exact: true }).waitFor()
    await fits('monitoring-pro')
    await page.getByRole('button', { name: 'Include logs' }).click()
    await page.getByText('fixture started', { exact: true }).waitFor()
    await page.goto(origin + '/#/update-lab')
    await page.getByLabel('Compose project').selectOption(name)
    await page.getByRole('button', { name: 'Review services' }).click()
    await page.getByText('Depends on cache').waitFor()
    await fits('update-lab')
    await page.getByRole('button', { name: 'Release policy' }).click()
    assert.equal(await page.getByLabel('Minimum observed age in hours').inputValue(), '72')
    await page.goto(origin + '/#/homelab')
    await page.getByText('Test sensor', { exact: true }).waitFor()
    await fits('homelab')
    await page.getByRole('button', { name: 'Profiles', exact: true }).click()
    await page.getByRole('button', { name: 'Preview schedule' }).waitFor()
    await fits('homelab-profiles')
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('PASS desktop and mobile telemetry, logs, release settings, USB inventory and profile forms')
  if (process.env.ZENTAURI_TEST_SCHEDULE === '1') {
    const activity = (gaming) =>
      docker(
        'exec',
        packaged,
        'sh',
        '-ec',
        'printf %s "$1" > /data/synthetic-sensors && mv /data/synthetic-sensors /data/host-metrics.json',
        'fixture',
        JSON.stringify({ gaming, at: Math.floor(Date.now() / 1000) }),
      )
    const expectState = async (state) => {
      const timeout = Date.now() + 95000
      while (Date.now() < timeout) {
        if (docker('inspect', '--format', '{{.State.Status}}', id) === state) return
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
      throw new Error('Scheduled fixture did not enter ' + state)
    }
    activity(true)
    const plan = { ...schedule, game: true }
    await api('infra6.schedule', {
      ...plan,
      proof: (await api('control.preview', plan)).proof,
      confirm: 'SCHEDULE',
    })
    await expectState('paused')
    activity(false)
    await expectState('running')
    await api('infra6.schedule', { disable: true, confirm: 'SCHEDULE' })
    console.log('PASS automatic Gaming pause and restore on synthetic process transitions')
  }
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
