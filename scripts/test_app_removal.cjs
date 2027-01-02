// Opt-in local test. Only use generated fixtures, never existing installations.
const { withController, docker, freePort } = require('./browser_controller.cjs')
const { prepareInstall, quickApps, quickDefaults } = require('../web/quickInstall.ts')
const { blank } = require('../web/model.ts')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const fs = require('node:fs')
const standard = process.env.ZENTAURI_TEST_APP_DEFAULT === '1'
const root = fs.mkdtempSync('/tmp/zt-retire-app-')
const prefix = 'zt-purge-' + randomBytes(8).toString('hex')
const filter = (name) => 'label=com.docker.compose.project=' + name
const resources = (name, kind) =>
  docker(
    kind,
    'ls',
    '-q',
    ...(kind === 'container' ? ['--all'] : []),
    ...(kind !== 'volume' ? ['--no-trunc'] : []),
    '--filter',
    filter(name),
  )
    .split('\n')
    .filter(Boolean)
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  await withController(
    null,
    async ({ ctx, origin, packaged }) => {
      const api = async (op, args = {}, code = 200) => {
        const r = await ctx.request.post(origin + '/api/action', {
          headers: { Origin: origin, 'X-Zentauri': '1' },
          data: { op, args, context: 'default' },
        })
        const value = await r.json()
        assert.equal(r.status(), code, op + ' ' + value.error)
        return value
      }
      const check = (code) => docker('exec', packaged, 'python3', '-c', 'import os;os.chdir("/data");' + code)
      for (const mode of standard
        ? ['folder']
        : process.env.ZENTAURI_TEST_APP_CUSTOM === '1'
          ? ['custom']
          : ['volume', 'custom']) {
        const app = quickApps.find((a) => a.name === (mode === 'volume' ? 'MongoDB' : 'Nginx'))
        const name = prefix + '-' + mode
        const kinds = ['container', 'network', 'volume']
        for (const kind of kinds) assert.deepEqual(resources(name, kind), [])
        const settings = {
          ...quickDefaults(app, blank),
          name,
          port: String(await freePort()),
          storage: mode,
          path: root,
          memory: '512',
          cpus: '1',
        }
        const { request, result } = prepareInstall(app, settings, blank)
        if (mode === 'custom') {
          fs.mkdirSync(root + '/data')
          fs.writeFileSync(root + '/keep', 'untouched')
          fs.symlinkSync(root + '/keep', root + '/data/link')
          const old = JSON.parse(request.yaml)
          delete old['x-zentauri-app']
          request.yaml = JSON.stringify(old, null, 2)
        }
        if (standard) check('assert not os.path.lexists("apps/' + name + '")')
        const args = { ...request, pull: 'never' }
        let helper
        try {
          const { review } = await api('deploy.preview', { ...args, action: 'save' })
          await api('deploy.save', { ...args, review })
          const [container] = resources(name, 'container')
          assert.match(container, /^[0-9a-f]{64}$/)
          const target = { name, container }
          const preview = 'storage.appPurgePreview'
          const purge = 'storage.appPurge'
          const list = await api('storage.appList')
          assert.ok(list.some((item) => item.name === name && item.app === app.name))
          assert.match((await api(preview, target, 400)).error, /stop/i)
          if (mode === 'custom') {
            docker('stop', container)
            const plan = await api(preview, target)
            const confirm = { ...target, confirm: name, eraseData: true, review: plan.review }
            await api(purge, { ...confirm, eraseData: false }, 400)
            await api(purge, { ...confirm, confirm: 'other' }, 400)
            helper = docker(
              'create',
              '--mount',
              'type=bind,source=' + root + '/data,target=/site,readonly',
              'nginx:stable-alpine',
            )
            assert.match((await api(purge, confirm, 400)).error, /another container/i)
            docker('rm', helper)
            helper = null
            fs.writeFileSync(root + '/data/new', 'new')
            assert.match((await api(purge, confirm, 400)).error, /changed/i)
            assert.deepEqual(resources(name, 'container'), [container])
            await api(purge, { ...confirm, review: (await api(preview, target)).review })
            assert.equal(fs.existsSync(root + '/data'), false)
            assert.equal(fs.readFileSync(root + '/keep', 'utf8'), 'untouched')
          } else {
            if (result.volumes.length) {
              assert.equal(result.volumes.length, 2)
              await api('storage.schedule', { name: result.volumes[0], hours: 24, keep: 2 })
            }
            const page = await ctx.newPage()
            const errors = []
            page.on('pageerror', (e) => errors.push(e.message))
            page.setDefaultTimeout(25000)
            await page.route('**/api/action', (route) => {
              const { op, args } = route.request().postDataJSON()
              if (
                (op === 'container.stop' && args.id !== container) ||
                (op.startsWith('storage.appPurge') && args.container !== container)
              )
                return route.abort()
              return route.continue()
            })
            await page.goto(origin + '/#/app-store')
            const button = (name) => page.getByRole('button', { name, exact: true })
            await page
              .locator('.qa-installed-row')
              .filter({ hasText: name })
              .getByRole('button', { name: 'Remove' })
              .click()
            const response = (op) =>
              page.waitForResponse(
                (r) => r.url().endsWith('/api/action') && r.request().postDataJSON().op === op,
              )
            const pending = response(preview)
            await button('Stop and review').click()
            const received = await pending
            assert.equal(received.status(), 200, await received.text())
            const plan = await received.json()
            assert.equal(plan.defaultFolder, standard)
            assert.equal(plan.stores.length, standard ? 1 : 2)
            const panel = page.locator('.qa-purge')
            await panel.waitFor()
            for (const width of [1366, 390, 320]) {
              await page.setViewportSize({ width, height: 820 })
              assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
              assert.ok(
                await panel
                  .locator('dd code')
                  .first()
                  .evaluate((node) => node.parentElement.clientWidth > 185),
              )
              if (process.env.ZENTAURI_SCREENSHOTS)
                await page.locator('.quick-apps').screenshot({
                  path: process.env.ZENTAURI_SCREENSHOTS + '/purge-' + mode + '-' + width + '.png',
                })
            }
            const submit = button('Permanently remove')
            assert.ok(await submit.isDisabled())
            await panel.getByRole('checkbox').check()
            await panel.getByRole('textbox').fill('other')
            assert.ok(await submit.isDisabled())
            await panel.getByRole('textbox').fill(name)
            const applied = response(purge)
            await submit.click()
            const reply = await applied
            assert.equal(reply.status(), 200, await reply.text())
            await page.getByText('Removed ' + name + ' and its app data.').waitFor()
            assert.deepEqual(errors, [])
            await page.close()
            if (standard) check('assert not os.path.lexists("apps/' + name + '")')
            else check('import json;assert not json.load(open("storage.json"))')
          }
          for (const kind of kinds) assert.deepEqual(resources(name, kind), [])
          check('assert not os.listdir("deployments")')
          assert.deepEqual(await api('storage.appList'), [])
          console.log('PASS', app.name, mode, 'installation, review and removal')
        } finally {
          if (helper) docker('rm', helper)
          for (const kind of kinds)
            for (const id of resources(name, kind))
              docker(kind, 'rm', ...(kind === 'container' ? ['-f'] : []), id)
          if (standard)
            check(
              'import shutil; p="apps/' +
                name +
                '"; assert not os.path.islink(p); os.path.isdir(p) and shutil.rmtree(p)',
            )
        }
      }
    },
    { appStorage: standard },
  )
}
run()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => fs.rmSync(root, { recursive: true, force: true }))
