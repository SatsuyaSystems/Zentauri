// Opt-in on a disposable local Docker host. Missing app images are pulled.
// Project names, ownership and IDs are checked before cleanup.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { withController, docker, freePort, sleep } = require('./browser_controller.cjs')

const prefix = 'zt-move-' + randomBytes(8).toString('hex')
const label = 'com.docker.compose.project'
const marker = 'dev.zentauri.ui-test=' + prefix
const projects = new Set()
const testFolders = new Set()
const kinds = ['container', 'network', 'volume']
const originalVolume = prefix + '-store'
const shots = process.env.ZENTAURI_SCREENSHOTS
const errors = []
const resources = (kind, filter) =>
  docker(
    kind,
    'ls',
    '--quiet',
    ...(kind === 'container' ? ['--all'] : []),
    ...(kind !== 'volume' ? ['--no-trunc'] : []),
    '--filter',
    'label=' + filter,
  )
    .split(/\s+/)
    .filter(Boolean)
const members = (project, kind = 'container') => resources(kind, label + '=' + project)
const inspect = (id) => JSON.parse(docker('container', 'inspect', id))[0]
function claim(project) {
  if (projects.has(project)) return
  for (const kind of kinds) assert.deepEqual(members(project, kind), [])
  projects.add(project)
}
function cleanup() {
  const failures = []
  for (const kind of kinds) {
    const ids = new Set([...resources(kind, marker), ...[...projects].flatMap((p) => members(p, kind))])
    for (const id of ids) {
      try {
        const info = JSON.parse(docker(kind, 'inspect', id))[0]
        const labels = info.Config?.Labels || info.Labels || {}
        assert.ok(
          labels['dev.zentauri.ui-test'] === prefix || projects.has(labels[label]),
          'Ownership mismatch',
        )
        docker(kind, 'rm', ...(kind === 'container' ? ['--force'] : []), id)
      } catch (e) {
        failures.push(e)
      }
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Cleanup ' + prefix)
}
async function layout(page, view) {
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 850 })
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(100)
    const excess = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(excess <= 1, view + ' overflows at ' + width + 'px by ' + excess + 'px')
    if (view === 'join' || view === 'transfer') {
      const narrowest = await page
        .locator('.stack-transfer dd')
        .evaluateAll((fields) => Math.min(...fields.map((field) => field.getBoundingClientRect().width)))
      assert.ok(narrowest >= 150, 'Container details are too narrow at ' + width + 'px')
    }
    if (shots)
      await page.screenshot({
        path: path.join(shots, 'app-' + view + '-' + width + '.png'),
        animations: 'disabled',
        fullPage: true,
      })
  }
  await page.setViewportSize({ width: 1366, height: 850 })
}
function http({ ctx, origin }) {
  return async (op, args, success = true) => {
    const resp = await ctx.request.post(origin + '/api/action', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { op, args, context: 'default' },
      timeout: 120000,
    })
    const data = await resp.json()
    if (success) assert.equal(resp.status(), 200, op + ': ' + (data.error || resp.status()))
    else assert.ok(resp.status() >= 400, op + ' should fail')
    return data
  }
}
async function buttonRequest(page, op, button) {
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/action') && r.request().postDataJSON().op === op, {
      timeout: op === 'deploy.save' ? 650000 : 120000,
    }),
    button.click(),
  ])
  const data = await response.json()
  assert.equal(response.status(), 200, op + ': ' + (data.error || response.status()))
  return { data, args: response.request().postDataJSON().args }
}
async function launch(t) {
  const page = await t.ctx.newPage()
  page.setDefaultTimeout(25000)
  page.on('pageerror', (e) => errors.push(e.message))
  return page
}
async function install(t, title, slug, expectedImage, secret, custom) {
  const page = await launch(t)
  let preview
  const name = custom ? prefix + '-' + slug : slug
  claim(name)
  const releasePreview = Promise.withResolvers()
  await page.route('**/api/action', async (route) => {
    const { op, args, context } = route.request().postDataJSON()
    if (op === 'deploy.preview' || op === 'deploy.save') {
      if (
        context !== 'default' ||
        !args.createOnly ||
        args.name !== name ||
        args.source !== 'editor' ||
        !args.yaml.includes(expectedImage) ||
        !args.yaml.includes('127.0.0.1:') ||
        (op === 'deploy.save' && (!args.review || preview !== args.yaml))
      ) {
        errors.push('Unexpected deployment: ' + op)
        return route.abort()
      }
      preview = args.yaml
      if (!custom && op === 'deploy.preview') await releasePreview.promise
    }
    return route.continue()
  })
  await page.goto(t.origin + '/#/app-store')
  const card = page.locator('.qa-card[data-app="' + slug + '"]')
  await card.waitFor()
  const button = (name) => page.getByRole('button', { name, exact: true })
  if (!custom) await layout(page, 'store')
  if (custom) {
    await button('Customize ' + title).click()
    await page.getByLabel('Stack name', { exact: true }).fill(name)
    await page.getByLabel('Host port', { exact: true }).fill(String(await freePort()))
    await layout(page, slug)
  }
  const deploying = buttonRequest(page, 'deploy.save', button('Install ' + title))
  let refreshed
  if (!custom) {
    await page
      .locator('.deployment-progress[data-state=running]')
      .filter({ hasText: 'Reviewing nginx' })
      .waitFor()
    await page.locator('a[href="#/images"]').first().click()
    await page.waitForURL('**/#/images')
    refreshed = page.waitForResponse(
      async (r) =>
        r.url().endsWith('/api/action') &&
        r.request().postDataJSON().op === 'snapshot' &&
        (await r.json()).containers.some((c) => c.stack === name),
    )
    releasePreview.resolve()
    await page
      .locator('.deployment-progress[data-state=running]')
      .filter({ hasText: 'Deploying nginx' })
      .waitFor()
  }
  const request = await deploying
  if (!custom) {
    await page
      .locator('.deployment-progress[data-state=completed]')
      .filter({ hasText: /deployed/i })
      .waitFor()
    await refreshed
    assert.ok(page.url().endsWith('/#/images'))
    console.log(
      'PASS',
      'page change during one-click preview, deployment and inventory refresh with polling off',
    )
  } else await page.locator('.qa-result').waitFor()
  const ids = members(name)
  assert.equal(ids.length, 1)
  const id = ids[0]
  const c = inspect(id)
  assert.equal(c.Config.Image, expectedImage)
  assert.ok(
    Object.values(c.HostConfig.PortBindings).every((row) => row.every((p) => p.HostIp === '127.0.0.1')),
  )
  const root = '/srv/zentauri/apps/' + name
  assert.ok(c.Mounts.some((m) => m.Type === 'bind' && m.Source === root + '/data'))
  assert.ok(!c.Mounts.some((m) => m.Type === 'volume'))
  if (slug === 'mongodb') assert.ok(c.Mounts.some((m) => m.Type === 'bind' && m.Source === root + '/config'))
  assert.equal(c.HostConfig.Memory, 0)
  assert.equal(c.HostConfig.NanoCpus, 0)
  testFolders.add(name)
  if (secret) {
    const value = c.Config.Env.find((x) => x.startsWith(secret + '='))?.slice(secret.length + 1)
    assert.ok(
      value && value.length >= 16 && !request.args.yaml.includes(value) && request.args.env.includes(value),
      'Secret must be generated and separate from Compose',
    )
    assert.ok(!(await page.locator('.qa-result').innerText()).includes(value))
    await button('Reveal password').click()
    assert.ok(
      await page
        .locator('.qa-result')
        .evaluate(
          (el, password) =>
            el.innerText.includes(password) ||
            Array.from(el.querySelectorAll('input')).some((input) => input.value === password),
          value,
        ),
    )
  }
  const checks = {
    nginx: 'wget -qO- http://127.0.0.1/ | grep -qi nginx',
    postgresql: 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U postgres -Atc "select 1" | grep -qx 1',
    mongodb:
      'mongosh --quiet --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "db.adminCommand({ping:1}).ok" | grep -qx 1',
    redis:
      'redis-cli ping | grep -q NOAUTH && REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping | grep -qx PONG',
    valkey:
      'valkey-cli ping | grep -q NOAUTH && REDISCLI_AUTH="$VALKEY_PASSWORD" valkey-cli ping | grep -qx PONG',
    mariadb: 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" mariadb -h 127.0.0.1 -u root -Nse "select 1" | grep -qx 1',
  }
  let ok = false
  for (let n = 0; n < 40 && !ok; n++) {
    const r = spawnSync('docker', ['--context', 'default', 'exec', id, 'sh', '-ec', checks[slug]], {
      stdio: 'ignore',
      timeout: 12000,
    })
    ok = r.status === 0
    if (!ok) await sleep(1500)
  }
  assert.ok(ok, title + ' failed its local readiness check')
  await page.close()
  console.log('PASS', title, 'install, local-only ports, storage and in-container readiness')
  return name
}
async function seed(api, name) {
  claim(name)
  const args = {
    name,
    createOnly: true,
    expectedRevision: '',
    source: 'editor',
    env: "FIXTURE='yes'",
    yaml: 'services:\n  primary:\n    image: node:24-bookworm-slim\n    command: ["node", "-e", "setInterval(()=>{},10000)"]\n    cpus: "0.25"\n    mem_limit: 128m\n    environment:\n      CHECK: "${FIXTURE}"\n',
  }
  const plan = await api('deploy.preview', { ...args, action: 'save' })
  assert.ok(plan.review)
  await api('deploy.save', { ...args, review: plan.review })
  return name
}
async function moves(t, a, b) {
  const api = http(t)
  const created = members(a).concat(members(b))
  const originals = new Map()
  for (const name of [a, b]) originals.set(name, await api('deploy.details', { name }))
  const port = await freePort()
  assert.ok(!docker('volume', 'ls', '--quiet').split('\n').includes(originalVolume))
  docker('volume', 'create', '--label', marker, originalVolume)
  let id = docker(
    'run',
    '--detach',
    '--pull=never',
    '--label',
    marker,
    '--name',
    prefix,
    '--cpus=0.25',
    '--memory=128m',
    '-p',
    '127.0.0.1:' + port + ':8080',
    '-e',
    'SIGNAL=preserved',
    '--mount',
    'type=volume,source=' + originalVolume + ',target=/persist',
    'node:24-bookworm-slim',
    'node',
    '-e',
    'setInterval(()=>{},10000)',
  )
  docker('exec', id, 'sh', '-ec', 'echo durable >/persist/check')
  const verify = () => {
    const c = inspect(id)
    assert.equal(c.State.Running, true)
    assert.ok(c.Config.Env.includes('SIGNAL=preserved'))
    assert.ok(c.Mounts.some((m) => m.Name === originalVolume && m.Destination === '/persist'))
    assert.equal(docker('exec', id, 'cat', '/persist/check'), 'durable')
    assert.equal(docker('port', id, '8080/tcp'), '127.0.0.1:' + port)
    assert.ok(created.every((s) => inspect(s).State.Running))
  }
  await api('deploy.movePreview', { name: prefix + '-absent', id, service: 'peer' }, false)
  for (const [name, source, service] of [
    [a, '', 'peer'],
    [b, a, 'transferred'],
  ]) {
    const page = await launch(t)
    const initial = id
    const owner = inspect(initial).Name.slice(1)
    const details = await api('deploy.details', { name })
    const guard = { name, id, service }
    const probe = await api('deploy.movePreview', guard)
    assert.equal(probe.container, owner)
    assert.equal(probe.source || '', source)
    assert.ok(probe.review)
    await api('deploy.move', { ...guard, review: probe.review, confirm: 'wrong' }, false)
    await api('deploy.move', { ...guard, review: 'outdated', confirm: owner }, false)
    assert.equal((await api('deploy.details', { name })).revision, details.revision)
    verify()
    let allowed
    await page.route('**/api/action', (route) => {
      const { op, context, args } = route.request().postDataJSON()
      if (
        op === 'deploy.move' &&
        (!allowed ||
          context !== 'default' ||
          args.name !== name ||
          args.service !== service ||
          args.id !== initial ||
          args.review !== allowed ||
          args.confirm !== owner)
      ) {
        errors.push('Unapproved transfer')
        return route.abort()
      }
      return route.continue()
    })
    await page.goto(t.origin + '/#/containers/view/' + id)
    await page
      .getByRole('link', { name: 'Move to stack', exact: true })
      .or(page.getByRole('button', { name: 'Move to stack', exact: true }))
      .first()
      .click()
    await page.getByLabel('Destination stack', { exact: true }).selectOption(name)
    await page.getByLabel('Service name', { exact: true }).fill(service)
    const button = (label) => page.getByRole('button', { name: label, exact: true })
    const preview = await buttonRequest(page, 'deploy.movePreview', button('Review move'))
    allowed = preview.data.review
    assert.equal(preview.data.id, initial)
    assert.ok(await button('Move container').isDisabled())
    await layout(page, source ? 'transfer' : 'join')
    await page.getByLabel('Type ' + owner + ' to confirm').fill(owner)
    const phases = new Set()
    page.on('response', async (r) => {
      if (r.url().endsWith('/api/action') && r.request().postDataJSON().op === 'deploy.progress') {
        const sample = await r.json().catch(() => ({}))
        if (sample.phase) phases.add(sample.phase)
      }
    })
    const moveUrl = page.url()
    const moving = buttonRequest(page, 'deploy.move', button('Move container'))
    if (source) {
      await page
        .locator('.deployment-progress[data-state=running]')
        .filter({ hasText: 'Moving container' })
        .waitFor()
      await page.getByRole('link', { name: 'View deployment tasks' }).click()
      await page.waitForURL('**/#/operations/tasks')
      await page
        .locator('.zline')
        .filter({ hasText: name })
        .filter({ hasText: 'deploy.move' })
        .first()
        .waitFor()
      if (shots) {
        await page
          .locator('.deployment-message span')
          .filter({ hasText: /Stopping|Checking replacement/ })
          .waitFor()
        await page.screenshot({ path: path.join(shots, 'app-progress-1366.png'), animations: 'disabled' })
      }
      await page.locator('a[href="#/volumes"]').first().click()
      await page.waitForURL('**/#/volumes')
      await page.locator('.deployment-progress[data-state=running]').waitFor()
      await page.goto(moveUrl)
      await page.locator('.stack-transfer').waitFor()
      await page.locator('.deployment-progress[data-state=running]').waitFor()
    }
    const { data } = await moving
    id = data.id
    assert.ok(id && id !== initial)
    assert.ok(!docker('container', 'ls', '--all', '--quiet', '--no-trunc').split('\n').includes(initial))
    const labels = inspect(id).Config.Labels
    assert.equal(labels[label], name)
    assert.equal(labels['com.docker.compose.service'], service)
    const saved = await api('deploy.details', { name })
    assert.ok(saved.env === originals.get(name).env, 'Environment file changed')
    assert.ok(JSON.stringify([saved.yaml, saved.overrides]).includes(service))
    if (source) {
      const previous = await api('deploy.details', { name: source })
      assert.ok(previous.env === originals.get(source).env, 'Source environment file changed')
      assert.equal(members(source).length, 1)
    }
    if (source) {
      await page.locator('.deployment-progress[data-state=completed]').waitFor()
      assert.equal(page.url(), moveUrl)
      await page.getByRole('heading', { name: 'Container moved', exact: true }).waitFor()
      await page.getByRole('link', { name: 'Open deployed stack ' + name }).click()
      await page.waitForURL('**/#/stacks/view/' + name)
      assert.ok(phases.size, 'No active progress sample received')
      console.log('PASS', 'page change during transfer, backend phases:', [...phases].join(', '))
    } else await page.waitForURL('**/#/stacks/view/' + name)
    verify()
    await page.close()
    console.log(
      'PASS',
      source ? 'managed transfer' : 'standalone join',
      'identity, volume data, port, environment, stack revisions and unrelated IDs',
    )
  }
}
async function transferEdges(api, source, destination) {
  const [id] = members(source)
  const stackInfo = (name) => api('deploy.details', { name })
  const before = await stackInfo(destination)
  const old = inspect(id)
  const beforeVolumes = old.Mounts.filter((m) => m.Type === 'volume').map((m) => m.Name)
  const request = { name: destination, id, service: 'lastmember' }
  const plan = await api('deploy.movePreview', request)
  assert.ok(plan.warnings.some((w) => w.includes('empty')))
  const { id: replacement } = await api('deploy.move', {
    ...request,
    confirm: plan.container,
    review: plan.review,
  })
  const changed = inspect(replacement)
  assert.equal(changed.State.Running, true)
  assert.equal(members(source).length, 0)
  assert.deepEqual(
    changed.Mounts.filter((m) => m.Type === 'volume').map((m) => m.Name),
    beforeVolumes,
  )
  assert.equal(changed.Image, old.Image)
  assert.ok((await stackInfo(destination)).env === before.env, 'Destination .env changed')
  assert.ok((await stackInfo(source)).yaml.includes('services'))
  console.log('PASS', 'last service transfer preserves stack history, image and volumes')

  // The first instance has a marker in its writable layer. The replacement
  // cannot see that marker, so its health check must fail and trigger rollback.
  const probe = docker(
    'run',
    '--detach',
    '--pull=never',
    '--label',
    marker,
    '--name',
    prefix + '-health',
    '--cpus=0.25',
    '--memory=128m',
    '--health-cmd',
    'test -f /tmp/original',
    '--health-retries',
    '1',
    '--health-interval',
    '1s',
    'node:24-bookworm-slim',
    'node',
    '-e',
    'setInterval(()=>{},10000)',
  )
  docker('exec', probe, 'touch', '/tmp/original')
  for (let n = 0; n < 20 && inspect(probe).State.Health.Status !== 'healthy'; n++) await sleep(350)
  assert.equal(inspect(probe).State.Health.Status, 'healthy')
  const args = { id: probe, name: source, service: 'failure' }
  const last = await stackInfo(source)
  const preview = await api('deploy.movePreview', args)
  const failure = await api(
    'deploy.move',
    { ...args, review: preview.review, confirm: preview.container },
    false,
  )
  assert.match(failure.error, /health/i)
  assert.equal(inspect(probe).State.Running, true)
  assert.equal((await stackInfo(source)).revision, last.revision)
  assert.equal(members(source).length, 0)
  assert.ok(inspect(replacement).State.Running)
  console.log('PASS', 'failed health check retained original ID, recovered running state and stack revision')
}

async function screens(t) {
  const page = await launch(t)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const field = (name) => page.getByLabel(name, { exact: true })
  await page.goto(t.origin + '/#/networks')
  await button('Create network').click()
  await page.waitForURL('**/#/networks/new')
  const form = page.locator('main .resource-page form')
  await form.waitFor()
  await layout(page, 'network')
  for (const width of [1920, 1366, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await page.waitForTimeout(150)
    assert.ok(
      await form.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const m = document.querySelector('main').getBoundingClientRect()
        return (
          r.left >= m.left &&
          r.right <= innerWidth + 1 &&
          r.top > 0 &&
          document.elementFromPoint(r.left + 10, r.top + 10)?.closest('form') === el
        )
      }),
      'Create form outside main area at ' + width,
    )
  }
  await page.setViewportSize({ width: 1366, height: 850 })
  await form.locator('[name=name]').fill(prefix)
  await form.locator('[name=labels]').fill(marker)
  await buttonRequest(page, 'local.network', form.getByRole('button', { name: 'Create network' }))
  await page.waitForURL('**/#/networks')
  assert.equal(resources('network', marker).length, 1)
  await page.goto(t.origin + '/#/volumes')
  await button('Create volume').first().click()
  await page.waitForURL('**/#/volumes/new')
  await form.waitFor()
  await layout(page, 'volume')
  console.log('PASS full-page Create network, real isolated bridge, Create volume')
  await page.goto(t.origin + '/#/activity')
  await button('Clear activity').click()
  await layout(page, 'activity')
  const { data: cutoff } = await buttonRequest(page, 'activity.clear', button('Clear all activity'))
  const checkFeed = async () => {
    await button('Clear activity').waitFor()
    const { events } = await http(t)('snapshot', {})
    // Other Docker clients can emit new events even during this assertion.
    assert.ok(events.every((e) => e.atMicros > cutoff.since && e.op !== 'activity.clear'))
    assert.ok(!(await page.locator('.event-list').innerText()).includes(prefix))
  }
  await checkFeed()
  await page.reload()
  await checkFeed()
  const audit = await http(t)('audit.list', {})
  assert.ok(audit.events.some((e) => e.op === 'activity.clear' && e.success))
  assert.ok(audit.events.some((e) => e.op === 'local.network'))
  console.log('PASS clear activity, reload, audit preserved')
  await page.goto(t.origin + '/#/app-store')
  await button('Customize MongoDB').click()
  await field('Stack name').fill(prefix + '-editor')
  const port = String(await freePort())
  await field('Host port').fill(port)
  assert.equal(await field('CPU limit (cores)').inputValue(), '')
  assert.equal(await field('Memory limit (MiB)').inputValue(), '')
  await page.getByRole('combobox', { name: 'Restart policy', exact: true }).selectOption('on-failure')
  await field('Environment variables (optional)').fill('TZ=UTC')
  await layout(page, 'custom')
  await button('Stack editor').click()
  await page.waitForURL('**/#/stacks/deploy')
  await page.locator('#compose-yaml').waitFor()
  assert.equal(await field('Stack name').inputValue(), prefix + '-editor')
  const yaml = await page.locator('#compose-yaml').inputValue()
  const db = JSON.parse(yaml).services.db
  assert.equal(db.image, 'mongo:8.0')
  assert.equal(db.restart, 'on-failure')
  assert.deepEqual(db.ports, ['127.0.0.1:' + port + ':27017'])
  assert.ok(!('cpus' in db) && !('mem_limit' in db))
  assert.equal(db.volumes[0].source, '/srv/zentauri/apps/' + prefix + '-editor/data')
  assert.equal(db.volumes[1].source, '/srv/zentauri/apps/' + prefix + '-editor/config')
  const env = await page.locator('[aria-label=".env values"]').inputValue()
  const password = env.match(/MONGO_INITDB_ROOT_PASSWORD='([a-f0-9]{48})'/)?.[1]
  assert.ok(password && env.includes("TZ='UTC'") && !yaml.includes(password))
  assert.ok(
    !(await page.evaluate(
      (secret) =>
        [location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].some((x) =>
          x.includes(secret),
        ),
      password,
    )),
  )
  await button('Cancel').click()
  await button('Discard changes').click()
  await page.waitForURL('**/#/stacks')
  await page.getByRole('heading', { name: 'Stacks', exact: true }).first().waitFor()
  await button('Deploy stack').click()
  assert.equal(await page.locator('#compose-yaml').inputValue(), '')
  await page.close()
  console.log('PASS MongoDB draft, bind paths, private environment, discard and fresh editor')
}

async function run() {
  if (process.env.ZENTAURI_SKIP_APPS !== '1') assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  const data = fs.mkdtempSync('/tmp/zt-app-test-')
  try {
    await withController(
      data,
      async (t) => {
        if (process.env.ZENTAURI_EDITOR_ONLY === '1') {
          await screens(t)
          assert.deepEqual(errors, [])
          return
        }
        if (process.env.ZENTAURI_EXTRA_APPS === '1') {
          await install(t, 'Redis', 'redis', 'redis:7-alpine', 'REDIS_PASSWORD', true)
          await install(t, 'Valkey', 'valkey', 'valkey/valkey:8-alpine', 'VALKEY_PASSWORD', true)
          await install(t, 'MariaDB', 'mariadb', 'mariadb:11', 'MARIADB_ROOT_PASSWORD', true)
          assert.deepEqual(errors, [])
          return
        }
        const api = http(t)
        let first, second
        if (process.env.ZENTAURI_SKIP_APPS === '1') {
          first = await seed(api, prefix + '-first')
          second = await seed(api, prefix + '-second')
        } else {
          first = await install(t, 'Nginx', 'nginx', 'nginx:stable-alpine', null, false)
          second = await install(
            t,
            'PostgreSQL',
            'postgresql',
            'postgres:16-alpine',
            'POSTGRES_PASSWORD',
            true,
          )
          await install(t, 'MongoDB', 'mongodb', 'mongo:8.0', 'MONGO_INITDB_ROOT_PASSWORD', true)
        }
        if (process.env.ZENTAURI_SKIP_MOVES !== '1') {
          if (!process.env.ZENTAURI_EDGE_ONLY) await moves(t, first, second)
          await transferEdges(api, first, second)
        }
        assert.deepEqual(errors, [])
      },
      { appStorage: process.env.ZENTAURI_EDITOR_ONLY !== '1' && process.env.ZENTAURI_SKIP_APPS !== '1' },
    )
  } finally {
    cleanup()
    for (const name of testFolders) {
      assert.ok(name === 'nginx' || name.startsWith(prefix + '-'))
      assert.deepEqual(members(name), [])
      docker(
        'run',
        '--rm',
        '--network=none',
        '--read-only',
        '--security-opt=no-new-privileges:true',
        '--mount',
        'type=bind,source=/srv/zentauri/apps,target=/lab',
        '--entrypoint',
        'python3',
        process.argv[2],
        '-B',
        '-c',
        String.raw`import pathlib,sys,shutil
path=pathlib.Path('/lab')/sys.argv[1]
assert not path.is_symlink() and not (path/'data').is_symlink()
if path.name=='nginx':
 assert [p.name for p in path.iterdir()]==['data']
 assert (path/'data/index.html').read_text()=='<!doctype html><title>Nginx</title><h1>Nginx is running</h1>\n'
 (path/'data/index.html').unlink()
 (path/'data').rmdir()
 path.rmdir()
else:
 shutil.rmtree(path)`,
        name,
      )
    }
    fs.rmSync(data, { recursive: true, force: true })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
