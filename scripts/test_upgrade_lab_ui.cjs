// Opt-in packaged rehearsal test. Only randomly tagged, offline fixtures are updated.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { docker, sleep, withController } = require('./browser_controller.cjs')
const image = 'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
const name = 'zt-check-' + randomBytes(10).toString('hex')
const flag = 'io.zentauri.ui-test=' + name
assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)

async function run({ ctx, origin }) {
  const send = async (op, args = {}) => {
    const res = await ctx.request.post(origin + '/api/action', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { context: 'default', op, args },
    })
    const v = await res.json()
    assert.ok(res.ok(), op + ' ' + v.error)
    return v
  }
  async function waitFor(values) {
    let current = {}
    for (let i = 0; i < 120; i++) {
      await sleep(900)
      current = (await send('archives.lab')).trial
      if (values.includes(current?.phase)) return current
      if (current?.phase === 'failed') break
    }
    throw Error('Unexpected outcome ' + current?.message)
  }
  const id = docker(
    'run',
    '--name',
    name,
    '--label',
    flag,
    '--network=none',
    '--cpus=0.25',
    '--memory=128m',
    '--pull=never',
    '-d',
    image,
    'python3',
    '-c',
    'import http.server,os; os.chdir("/tmp"); http.server.HTTPServer(("127.0.0.1",8080),http.server.SimpleHTTPRequestHandler).serve_forever()',
  )
  const page = await ctx.newPage()
  page.setDefaultTimeout(25000)
  await page.goto(origin + '/#/update-center')
  const panel = page.locator('.update-lab')
  const button = (name) => panel.getByRole('button', { name, exact: true })
  await button('Test an update').click()
  await panel.getByLabel('Standalone container').selectOption(id)
  await panel.getByLabel('Application check').selectOption('http')
  await panel.getByLabel(/I trust the local image/).check()
  await button('Test update').click()
  const ready = await waitFor(['ready'])
  assert.equal(ready.id, id)
  assert.equal(ready.message, 'HTTP 200')
  const args = {
    ticket: ready.ticket,
    confirm: name,
    start: Math.floor(Date.now() / 1000) + 3600,
    minutes: 10,
  }
  assert.equal((await send('archives.schedule', args)).phase, 'scheduled')
  assert.equal((await send('archives.cancel', args)).phase, 'ready')
  await panel.getByLabel('Type ' + name + ' to approve').fill(name)
  await button('Update live container').click()
  await waitFor(['complete'])
  const next = docker('inspect', '--format', '{{.Id}}', name)
  assert.notEqual(next, id)
  assert.equal(docker('inspect', '--format', '{{.State.Running}}', id), 'false')
  assert.equal(docker('inspect', '--format', '{{.State.Running}}', next), 'true')
  console.log('PASS packaged UI trial, window, cancellation, install and readiness')
  // The test marker is only present in the disposable clone. The replacement returns HTTP 404.
  const fail = await send('archives.run', {
    action: 'trial',
    confirm: true,
    id: next,
    confirmName: name,
    copy: true,
    trigger: 'http',
    port: 8080,
    path: '/.start',
  })
  await waitFor(['ready'])
  await send('archives.schedule', { ...args, start: 0, ticket: fail.ticket })
  const rolled = await waitFor(['failed', 'complete'])
  assert.match(rolled.message, /previous container was restored/)
  assert.equal(docker('inspect', '--format', '{{.Id}}', name), next)
  assert.equal(docker('inspect', '--format', '{{.State.Running}}', next), 'true')
  console.log('PASS automatic rollback after failed application check')
}
withController(null, run, { recovery: true })
  .finally(() => {
    const ids = docker('ps', '-aq', '--filter', 'label=' + flag)
      .split(/\s+/)
      .filter(Boolean)
    if (ids.length) docker('rm', '-fv', ...ids)
  })
  .catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
