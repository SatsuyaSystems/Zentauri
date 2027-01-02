// Opt-in packaged test. The controller is temporary. Only one random stack and its own default folder may be removed.
const { withController, docker, freePort, sleep } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { createServer } = require('node:net')
const { once } = require('node:events')
const name = 'zt-app2-' + randomBytes(10).toString('hex')
const resources = (kind) =>
  docker(
    kind,
    'ls',
    '-q',
    ...(kind === 'container' ? ['--all'] : []),
    '--no-trunc',
    '--filter',
    'label=com.docker.compose.project=' + name,
  )
    .split('\n')
    .filter(Boolean)
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  await withController(
    null,
    async ({ ctx, origin, packaged }) => {
      const check = (code) =>
        docker('exec', packaged, 'python3', '-c', 'import os; p="/data/apps/' + name + '"; ' + code)
      const clean = () => check('assert not os.path.lexists(p)')
      clean()
      for (const kind of ['container', 'network']) assert.deepEqual(resources(kind), [])
      const errors = []
      const page = await ctx.newPage()
      page.setDefaultTimeout(50000)
      page.on('pageerror', (e) => errors.push(e.message))
      const button = (name) => page.getByRole('button', { name, exact: true })
      const response = (op) =>
        page.waitForResponse((r) => r.url().endsWith('/api/action') && r.request().postDataJSON().op === op)
      let id
      await page.route('**/api/action', (route) => {
        const { op, args } = route.request().postDataJSON()
        if (
          (['deploy.preview', 'deploy.save'].includes(op) && (args.name !== name || !args.createOnly)) ||
          (op === 'container.stop' && (!id || args.id !== id)) ||
          (op.startsWith('storage.appPurge') && (!id || args.container !== id || args.name !== name))
        )
          return route.abort()
        return route.continue()
      })
      try {
        await page.goto(origin + '/#/app-store')
        for (const app of ['Jellyfin', 'Immich', 'Nextcloud', 'Vaultwarden', 'Grafana', 'Home Assistant']) {
          await button('Customize ' + app).waitFor()
        }
        await button('Customize Immich').click()
        await page.getByText('Included services', { exact: true }).waitFor()
        await page.getByText('ghcr.io/immich-app/immich-machine-learning:v4.0.1', { exact: true }).waitFor()
        await page.getByText('ghcr.io/immich-app/postgres:19-vectorchord1.5.0', { exact: true }).waitFor()
        for (const width of [390, 1366]) {
          await page.setViewportSize({ width, height: 860 })
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        }
        await button('All apps').click()
        await button('Customize Nginx').click()
        await page.getByLabel('Stack name', { exact: true }).fill(name)
        const held = createServer()
        held.listen(0, '127.0.0.1')
        try {
          await once(held, 'listening')
          const port = held.address().port
          await page.getByLabel('Host port', { exact: true }).fill(String(port - 1))
          const pending = response('storage.appPorts')
          await button('Find port').click()
          const ports = await pending
          assert.equal(ports.status(), 200)
          assert.ok((await ports.json()).includes(port))
          await page.getByText(/Checked host TCP listeners/).waitFor()
          assert.notEqual(await page.getByLabel('Host port', { exact: true }).inputValue(), String(port))
        } finally {
          held.close()
        }
        await page.getByText('Save as shared template', { exact: true }).click()
        await page.getByLabel('Template name', { exact: true }).fill(name)
        await button('Save template').click()
        await page.getByText('Saved ' + name + ' in Shared templates.', { exact: true }).waitFor()
        await button('All apps').click()
        await page.locator('.qa-templates summary').click()
        await button('Use template').click()
        await page.getByLabel('Stack name', { exact: true }).fill(name)
        const port = await freePort()
        await page.getByLabel('Host port', { exact: true }).fill(String(port))
        const saving = response('deploy.save')
        await button('Install Nginx').click()
        const saved = await saving
        assert.equal(saved.status(), 200, (await saved.json())?.error)
        await page.getByText('Nginx installed', { exact: true }).waitFor()
        ;[id] = resources('container')
        assert.match(id, /^[a-f0-9]{64}$/)
        check('assert os.path.isfile(p+"/data/index.html")')
        const url = 'http://127.0.0.1:' + port
        let ready = false
        for (let i = 0; i < 30 && !ready; i++) {
          ready = await fetch(url)
            .then((r) => r.text())
            .then((t) => t.includes('Nginx is running'))
            .catch(() => false)
          if (!ready) await sleep(250)
        }
        assert.ok(ready)
        await button('All apps').click()
        const row = page.locator('.qa-installed-row').filter({ hasText: name })
        const link = row.getByRole('link', { name: 'Open app' })
        assert.equal(await link.getAttribute('href'), url)
        await row.getByText('Version history').click()
        await row.locator('.qa-versions code').filter({ hasText: 'stable-alpine' }).waitFor()
        await page.goto(origin + '/#/dashboard')
        await page.locator('.qa-dashboard .qa-installed-row').waitFor()
        assert.equal(await link.getAttribute('href'), url)
        await page.goto(origin + '/#/app-store')
        await row.getByRole('button', { name: 'Remove' }).click()
        const stopping = response('container.stop')
        const reviewing = response('storage.appPurgePreview')
        await button('Stop and review').click()
        const stop = await stopping
        assert.equal(stop.status(), 200)
        const result = await reviewing
        const plan = await result.json()
        if (process.env.ZENTAURI_TEST_SHARED_ROOT === '1') {
          // A separate running installation owns the parent mount. Never bypass its guard.
          assert.equal(result.status(), 400)
          assert.match(plan.error, /Another container uses the app storage/)
          check('assert os.path.isfile(p+"/data/index.html")')
          console.log(
            'PASS dependencies, port suggestion, template, Nginx HTTP, history, dashboard link and shared parent refusal',
          )
          return
        }
        assert.equal(result.status(), 200, plan.error)
        const form = page.locator('.qa-purge')
        await form.getByRole('checkbox').check()
        await form.getByRole('textbox').fill(name)
        await button('Permanently remove').click()
        await page.getByText('Removed ' + name + ' and its app data.').waitFor()
        clean()
        for (const kind of ['container', 'network']) assert.deepEqual(resources(kind), [])
        assert.deepEqual(errors, [])
        console.log(
          'PASS  App Store dependencies, TCP listener check, reusable template, default Nginx install, version history, Dashboard link and verified removal',
        )
      } finally {
        for (const kind of ['container', 'network']) {
          for (const target of resources(kind))
            docker(kind, 'rm', ...(kind === 'container' ? ['-f'] : []), target)
        }
        check('import shutil; assert not os.path.islink(p); os.path.isdir(p) and shutil.rmtree(p)')
      }
    },
    { appStorage: true },
  )
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
