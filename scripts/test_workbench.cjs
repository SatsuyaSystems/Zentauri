// Opt-in local integration test against a disposable packaged controller.
// Only the labeled fixtures below are ever selected for checks or mutations.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { withController, docker } = require('./browser_controller.cjs')

assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
const python =
  process.env.ZENTAURI_WORKBENCH_IMAGE ||
  'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
const key = 'zt-wb-' + randomBytes(8).toString('hex')
const label = 'io.zentauri.ui-test=' + key
const web = key + '-live',
  peer = key + '-peer',
  storage = key + '-storage',
  volume = key + '-data'
const work = fs.mkdtempSync(path.join(os.tmpdir(), key + '-'))
const source = path.join(work, 'source'),
  destination = path.join(work, 'target')
const fixture = ['--pull=never', '--cpus=0.25', '--memory=128m', '--pids-limit=32', '--label', label]
let net, original, active, shared
const details = (id) => JSON.parse(docker('container', 'inspect', id))[0]

function prepare() {
  fs.mkdirSync(source)
  fs.mkdirSync(destination)
  fs.mkdirSync(path.join(source, 'sub'))
  fs.writeFileSync(path.join(source, 'sub', 'marker'), key)
  fs.writeFileSync(path.join(source, 'zero'), '')
  net = docker('network', 'create', '--internal', '--label', label, key)
  active = docker(
    'run',
    '-d',
    ...fixture,
    '--name',
    web,
    '--network',
    key,
    python,
    'python3',
    '-u',
    '-c',
    'import http.server,os,socketserver,tempfile; os.chdir(tempfile.mkdtemp()); open("healthy","w").write("ready"); print("fixture-ready"); socketserver.TCPServer(("127.0.0.1",9080),http.server.SimpleHTTPRequestHandler).serve_forever()',
  )
  shared = docker(
    'run',
    '-d',
    ...fixture,
    '--name',
    peer,
    '--network=container:' + active,
    python,
    'python3',
    '-u',
    '-c',
    'import time; print("peer-ready"); time.sleep(360)',
  )
  original = docker(
    'create',
    ...fixture,
    '--name',
    storage,
    '--network=none',
    '--mount',
    'type=bind,src=' + source + ',dst=/files',
    python,
    'python3',
    '-c',
    'raise SystemExit(7)',
  )
  docker('start', original)
  assert.equal(docker('wait', original), '7')
  assert.equal(
    docker(
      'exec',
      shared,
      'python3',
      '-c',
      'import urllib.request; print(urllib.request.urlopen("http://127.0.0.1:9080/healthy",timeout=8).read().decode())',
    ),
    'ready',
  )
}
function clean() {
  const ids = docker('container', 'ls', '--all', '--quiet', '--no-trunc', '--filter', 'label=' + label)
    .split('\n')
    .filter(Boolean)
  for (const id of [shared, ...ids].filter((v, i, a) => v && ids.includes(v) && a.indexOf(v) === i))
    docker('rm', '-f', id)
  if (
    original &&
    docker('volume', 'ls', '--quiet', '--filter', 'label=io.zentauri.migration=' + original)
      .split('\n')
      .includes(volume)
  )
    docker('volume', 'rm', volume)
  if (net) docker('network', 'rm', net)
  fs.rmSync(work, { recursive: true, force: true })
}

async function test({ ctx, origin, packaged }) {
  const send = (op, args = {}) =>
    ctx.request.post(origin + '/api/action', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { context: 'default', op, args },
      timeout: 60000,
    })
  const action = async (op, args) => {
    const response = await send(op, args)
    if (!response.ok()) throw Error(op + ' ' + response.status() + ': ' + (await response.json()).error)
    return response.json()
  }
  const before = await action('workload.inspect', { id: original })
  assert.equal(before.spec.mounts, source + ':/files:rw')
  const condition = { id: active, name: web, action: 'notify', port: 9080, path: '/healthy', trigger: 'http' }
  for (const trigger of ['http', 'tcp', 'ping', 'health', 'restart', 'weekly']) {
    const check = await action('tools.check', { ...condition, trigger })
    assert.equal(check.ok, true, trigger + ' ' + check.message)
  }
  const missing = await action('tools.check', { ...condition, path: '/missing' })
  assert.equal(missing.ok, false)
  assert.equal(missing.message, 'HTTP 404')
  assert.equal((await send('tools.check', { ...condition, path: '//other' })).status(), 400)
  assert.equal((await send('tools.save', { ...condition, confirm: 'wrong' })).status(), 400)
  assert.deepEqual(await action('tools.status'), [])
  const saved = await action('tools.save', { ...condition, confirm: web })
  assert.equal(saved[0].id, active)
  assert.equal((await action('tools.status'))[0].key, saved[0].key)
  assert.deepEqual(await action('tools.remove', { key: saved[0].key }), [])
  console.log(
    'PASS HTTP, TCP, ping, health, restart and weekly checks. Rule save, status, confirmation and removal.',
  )
  const ports = await action('tools.ports')
  assert.ok(
    ports.some((p) => p.id === packaged && p.target === 7878 && p.port === Number(new URL(origin).port)),
  )
  const dependencies = await action('tools.dependencies')
  assert.ok(
    dependencies.find((n) => n.id === shared)?.dependencies.some((d) => d.ids.includes(active)),
    'Shared namespace dependency',
  )
  const capacity = await action('tools.forecast')
  assert.ok(capacity.free >= 0 && capacity.total > 0 && capacity.samples.length)
  const crash = await action('tools.crash', { id: original })
  assert.equal(crash.exit, 7)
  assert.ok(Array.isArray(crash.checks))
  console.log('PASS port ownership, dependency, capacity and crash reports.')

  const page = await ctx.newPage()
  const errors = []
  page.setDefaultTimeout(15000)
  page.on('pageerror', (err) => errors.push(err.message))
  const tools = page.locator('.workbench')
  const button = (name) => tools.getByRole('button', { name, exact: true })
  const tab = (name) => tools.getByRole('link', { name, exact: true }).click()
  const layout = async (name) => {
    for (const width of [320, 1366]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => document.fonts.ready)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      assert.ok(overflow <= 1, name + ' overflowed by ' + overflow + ' at ' + width)
    }
  }
  await page.goto(origin + '/#/workbench')
  await button('Use example').click()
  await tools.locator('pre').filter({ hasText: 'nginx:stable-alpine' }).waitFor()
  await layout('Import')
  await tab('Uptime & rules')
  await tools.getByLabel('Container', { exact: false }).first().selectOption(active)
  await tools.getByLabel('Internal TCP port').fill('9080')
  await tools.getByLabel('HTTP path').fill('/healthy')
  await button('Test condition').click()
  await tools.getByText(/HTTP 200/).waitFor()
  await tools.getByLabel('Type ' + web + ' to enable').fill(web)
  await button('Enable rule').click()
  await button('Disable and remove').waitFor()
  await layout('Rules')
  await button('Disable and remove').click()
  await tools.getByText('Automation removed.').waitFor()
  await tab('Ports')
  await tools
    .locator('.tool-line')
    .filter({ hasText: new URL(origin).port + '/tcp' })
    .waitFor()
  await tab('Dependencies')
  await tools.locator('.tool-line').filter({ hasText: peer }).filter({ hasText: web }).waitFor()
  await tab('Capacity')
  await tools.getByText('Controller data filesystem').waitFor()
  await tab('Crash report')
  await tools.locator('select').first().selectOption(original)
  await tools.getByText('Exit 7', { exact: true }).waitFor()
  await tab('Move storage')
  await tools.getByRole('heading', { name: 'Source', exact: true }).waitFor()
  await tools.locator('select').first().selectOption(original)
  await tools
    .locator('select')
    .filter({ has: page.locator('option[value="/files"]') })
    .selectOption('/files')
  await layout('Migration')
  console.log('PASS Workbench import preview, rules, migration and reports UI, mobile and desktop.')

  const move = {
    id: original,
    proof: before.proof,
    target: '/files',
    kind: 'volume',
    destination: volume,
    confirm: storage,
  }
  assert.equal((await send('tools.migrate', { ...move, proof: 'stale' })).status(), 400)
  const migrated = await action('tools.migrate', move)
  assert.equal(migrated.copy.files, 2)
  assert.equal(migrated.copy.bytes, key.length)
  let current = details(storage)
  assert.equal(current.State.Running, false)
  assert.equal(current.Mounts[0].Name, volume)
  assert.equal(fs.readFileSync(path.join(source, 'sub', 'marker'), 'utf8'), key)
  console.log('PASS bind → volume with original bytes retained.')
  const view = await action('workload.inspect', { id: current.Id })
  const back = { ...move, id: current.Id, proof: view.proof, kind: 'bind', destination }
  fs.writeFileSync(path.join(destination, 'occupied'), 'fixture')
  assert.equal((await send('tools.migrate', back)).status(), 400)
  assert.equal(details(storage).Id, current.Id)
  fs.unlinkSync(path.join(destination, 'occupied'))
  const returned = await action('tools.migrate', back)
  assert.equal(returned.copy.files, 2)
  current = details(storage)
  assert.equal(current.Mounts[0].Source, destination)
  assert.equal(current.State.Running, false)
  assert.equal(fs.readFileSync(path.join(destination, 'sub', 'marker'), 'utf8'), key)
  assert.equal(fs.statSync(path.join(destination, 'zero')).size, 0)
  console.log('PASS volume → bind, rejected nonempty destinations, preserved stopped state.')
  await tab('Log explorer')
  await tools.getByLabel(web, { exact: true }).check()
  await tools.getByLabel(peer, { exact: true }).check()
  await button('Load last 300 lines each').click()
  await tools
    .locator('pre')
    .filter({ hasText: 'fixture-ready' })
    .filter({ hasText: 'peer-ready' })
    .waitFor({ timeout: 5000 })
  await tools.getByPlaceholder('Search all sources').fill('fixture-ready')
  await button('Save filter').click()
  await button('Remove fixture-ready').click()
  assert.ok(!(await tools.locator('pre').innerText()).includes('peer-ready'))
  assert.deepEqual(errors, [])
  console.log('PASS merged logs and saved filters.')
  if (process.env.ZENTAURI_TEST_RULE_TIMERS === '1') {
    // An unreachable port on the disposable peer triggers only its own stop.
    const rule = {
      id: shared,
      name: peer,
      action: 'stop',
      trigger: 'tcp',
      port: 9081,
      limit: 1,
      confirm: peer,
    }
    assert.equal((await action('tools.check', rule)).ok, false)
    assert.equal(details(shared).State.Running, true)
    const [saved] = await action('tools.save', rule)
    const deadline = Date.now() + 140000
    while (details(shared).State.Running && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 2000))
    assert.equal(details(shared).State.Running, false)
    assert.equal(details(active).State.Running, true)
    await new Promise((resolve) => setTimeout(resolve, 1800))
    const [status] = await action('tools.status')
    assert.equal(status.result, 'Completed')
    assert.equal(status.latched, true)
    assert.equal(status.points.at(-1).ok, false)
    assert.deepEqual(await action('tools.remove', { key: saved.key }), [])
    console.log('PASS real scheduler tick, confirmed stop action and incident latch.')
  }
}

async function run() {
  try {
    prepare()
    await withController(null, test)
  } finally {
    clean()
  }
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
