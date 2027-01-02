// Opt-in isolated test. Requires preloaded postgres:16-alpine and mariadb:11.
// Random new stacks and named volumes only. Never mounts a host app folder.
const assert = require('node:assert/strict')
const { randomBytes, createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { withController, docker, freePort, sleep } = require('./browser_controller.cjs')
const { quickApps, quickDefaults, installApp } = require('../web/quickInstall.ts')
const { blank } = require('../web/model.ts')
const { portableTemplate } = require('../web/AppPro.ts')
const suffix = () => randomBytes(10).toString('hex')
const scoped = (stack, kind) =>
  docker(
    kind,
    'ls',
    '-q',
    ...(kind === 'container' ? ['--all'] : []),
    '--filter',
    'label=com.docker.compose.project=' + stack,
  )
    .split('\n')
    .filter(Boolean)
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  await withController(null, async ({ ctx, origin }) => {
    const request = async (op, args = {}) =>
      ctx.request.post(origin + '/api/action', {
        headers: { Origin: origin, 'X-Zentauri': '1' },
        data: { op, args, context: 'default' },
        timeout: 90000,
      })
    const call = async (op, args) => {
      const reply = await request(op, args)
      if (!reply.ok()) throw Error(op + ' failed (' + reply.status() + ') ' + (await reply.json()).error)
      return reply.json()
    }
    const text = '{"templates":[ {"title":"Local test","image":"nginx:stable-alpine"} ]}'
    const sha256 = createHash('sha256').update(text).digest('hex')
    const result = await call('deploy.catalog', { action: 'save', sha256, text })
    assert.equal(result.pinned, true)
    assert.equal(result.digest, sha256)
    assert.equal(
      (
        await request('deploy.catalog', {
          action: 'save',
          text: text + ' ',
          sha256,
          revision: result.revision,
        })
      ).ok(),
      false,
    )
    assert.equal((await call('deploy.catalog', { action: 'get' })).revision, result.revision)
    console.log('PASS  Pinned catalog, byte mismatch rejected before replacement')
    const page = await ctx.newPage()
    page.setDefaultTimeout(20000)
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.goto(origin + '/#/app-store')
    await button('Add favorite · MongoDB').click()
    await page.getByLabel('My rating · MongoDB').selectOption('5')
    await page.reload()
    await page.getByLabel('Personal filters').selectOption('favorites')
    await page.locator('[data-app=mongodb]').waitFor()
    assert.equal(await page.locator('.qa-card').count(), 1)
    await page.getByLabel('Personal filters').selectOption('rated')
    assert.equal(await page.locator('.qa-card').count(), 1)
    await button('App groups').click()
    for (const name of ['PostgreSQL', 'MariaDB']) await page.getByLabel(name, { exact: true }).check()
    await button('Review group').click()
    await button('Deploy group').waitFor()
    for (const width of [1366, 390, 320]) {
      await page.setViewportSize({ width, height: 820 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
    }
    await page.close()
    console.log('PASS  Favorites, ratings and group preflight on desktop and mobile')
    for (const [db, app] of [
      ['PostgreSQL', 'Grafana'],
      ['MariaDB', 'WordPress'],
    ]) {
      const recipe = quickApps.find((item) => item.name === db)
      docker('image', 'inspect', '--format', '{{.Id}}', recipe.image)
      const name = 'zt-apptest-' + suffix()
      const settings = {
        ...quickDefaults(recipe, blank),
        name,
        port: String(await freePort()),
        storage: 'volume',
        cpus: '1',
        memory: '512',
      }
      for (const kind of ['container', 'network', 'volume']) assert.deepEqual(scoped(name, kind), [])
      try {
        await installApp(call, recipe, settings, blank, () => {})
        const containers = scoped(name, 'container')
        assert.equal(containers.length, 1)
        const container = docker('container', 'inspect', '--format', '{{.Id}}', containers[0])
        const host = docker('container', 'inspect', '--format', '{{.Name}}', container).replace(/^\//, '')
        const yaml = portableTemplate((await call('workload.compose', { ids: [container] })).yaml)
        assert.equal(yaml.includes(name), false)
        await call('deploy.templateSave', { name: 'recipe-' + suffix(), yaml, overrides: [] })
        const params = {
          container,
          host,
          app,
          network: name + '_default',
          project: 'zt-client-' + suffix(),
          action: 'check',
        }
        let review
        for (let i = 0; i < 45; i++) {
          try {
            review = await call('storage.appDatabase', params)
            break
          } catch (e) {
            if (!String(e).includes('Database operation failed')) throw e
            await sleep(1000)
          }
        }
        assert.equal(review?.state, 'empty')
        assert.equal(review.password, undefined)
        assert.match(review.name, /^zt[a-z0-9]{24,30}$/)
        const create = { ...params, action: 'create', confirm: params.project, expected: review.name }
        for (const override of [
          { confirm: '' },
          { expected: 'wrong' },
          { network: 'bridge' },
          { app: 'Unknown' },
          { action: 'drop' },
        ]) {
          assert.equal((await request('storage.appDatabase', { ...create, ...override })).ok(), false)
        }
        const first = await call('storage.appDatabase', create)
        assert.equal(first.state, 'ready')
        assert.ok(/^[a-f0-9]{64}$/.test(first.password))
        assert.equal((await request('storage.appDatabase', create)).ok(), false)
        assert.equal((await call('storage.appDatabase', params)).state, 'ready')
        const rotated = await call('storage.appDatabase', { ...create, action: 'rotate' })
        assert.ok(first.password !== rotated.password)
        const command =
          db === 'PostgreSQL'
            ? 'read -r PGPASSWORD; export PGPASSWORD; exec psql -w -XAt -h 127.0.0.1 -U "$1" -d "$1" -c "SELECT 1"'
            : 'read -r MYSQL_PWD; export MYSQL_PWD; exec mariadb --skip-column-names --protocol=tcp -u "$1" -h 127.0.0.1 "$1" -e "SELECT 1"'
        const login = execFileSync(
          'docker',
          ['--context', 'default', 'exec', '-i', container, 'sh', '-ec', command, '-', review.name],
          { input: rotated.password + '\n', timeout: 12000, encoding: 'utf8' },
        )
        assert.equal(login.trim(), '1')
        console.log(
          'PASS  ' +
            db +
            ' portable template, dedicated account, duplicate refusal, credential rotation and TCP login',
        )
      } finally {
        for (const kind of ['container', 'network', 'volume']) {
          for (const id of scoped(name, kind)) docker(kind, 'rm', ...(kind === 'container' ? ['-f'] : []), id)
          assert.deepEqual(scoped(name, kind), [])
        }
      }
    }
  })
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
