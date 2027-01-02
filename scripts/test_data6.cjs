// Opt-in UI integration on a private, disposable controller and a named Redis fixture.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { withController, docker } = require('./browser_controller.cjs')
const name = 'zt-data6-ui-' + randomBytes(8).toString('hex')
const label = 'io.zentauri.ui-test'
assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
const id = docker(
  'run',
  '--rm',
  '--pull=never',
  '-d',
  '--network=none',
  '--cpus=.5',
  '--memory=128m',
  '--pids-limit=64',
  '--label',
  label + '=' + name,
  '--name',
  name,
  'redis:7-alpine',
)
assert.match(id, /^[a-f0-9]{64}$/)

async function test({ ctx, origin, packaged }) {
  assert(packaged)
  async function api(op, args = {}, success = true) {
    const response = await ctx.request.post(origin + '/api/action', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { context: 'default', op, args },
    })
    const data = await response.json()
    assert.equal(response.ok(), success, op + ' ' + response.status() + ' ' + (data.error || ''))
    return data
  }
  assert(
    (await api('data6.list')).databases.some((r) => r.id === id && r.name === name && r.kind === 'redis'),
  )
  assert.equal((await api('data6.query', { id, db: '0', action: 'databases' })).rows.length, 16)
  await api(
    'data6.manage',
    { id, action: 'import', db: '0', rows: [{ key: 'test', value: 'no' }], readOnly: true, confirm: name },
    false,
  )
  await api('data6.query', { id, action: 'drop', db: '0' }, false)
  await api('data6.policy', { enabled: true, confirm: 'invalid' }, false)
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(13000)
  const button = (n) => page.getByRole('button', { name: n, exact: true })
  const visible = (s) => page.getByText(s, { exact: true }).first().waitFor()
  await page.goto(origin + '/#/database-center')
  await page.locator('.d6-server').filter({ hasText: name }).click()
  await page.locator('.d6-usage').first().click()
  await button('Import data').click()
  await page.getByLabel('JSON records').fill('[{"key":"sample","value":"hello"}]')
  assert(await button('Append records').isDisabled())
  await page.getByLabel('Read-only mode').uncheck()
  await page.getByLabel('Type ' + name).fill(name)
  await button('Append records').click()
  await visible('Change completed.')
  assert.equal(docker('exec', id, 'redis-cli', 'GET', 'sample'), 'hello')
  await page.goto(origin + '/#/migration-center')
  await button('Continue').click()
  await button('Protection').click()
  await page.getByLabel('Type POLICY').fill('POLICY')
  await button('Enable protection').click()
  await button('Disable protection').waitFor()
  assert((await api('data6.migrations')).enabled)
  // Invalid requests must never select or mutate an actual Docker resource.
  await api('workload.rename', { id: 'invalid fixture id', name: '' }, false)
  const listing = await api('data6.migrations')
  assert(listing.points.some((p) => p.label === 'Before workload.rename'))
  for (const view of ['Export app', 'Import app', 'Recover files', 'Compare', 'Move a host']) {
    await button(view).click()
    await page.setViewportSize({ width: 390, height: 844 })
    assert(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2),
      'Overflow in ' + view,
    )
    await page.setViewportSize({ width: 1280, height: 840 })
  }
  assert.deepEqual(errors, [])
  console.log(
    'PASS packaged data API, write confirmation, disposable Redis, automatic snapshot, desktop and mobile migration pages',
  )
}

withController(null, test, { recovery: true })
  .finally(() => {
    if (docker('inspect', '--format', '{{index .Config.Labels "' + label + '"}}', id) === name)
      docker('rm', '-fv', id)
  })
  .catch((e) => {
    console.error(e.message.slice(0, 350))
    process.exitCode = 1
  })
