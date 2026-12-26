// Opt-in local test. Uses an isolated controller and the cached Minecraft
// image with a sleep entrypoint. No game starts, no EULA or published ports.
const { withController, docker } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { randomBytes } = require('node:crypto')
const name = 'zt-retire-' + randomBytes(8).toString('hex')
const image = 'itzg/minecraft-server:stable'
const tag = 'io.zentauri.removal-test=' + name
const filter = 'label=com.docker.compose.project=' + name
const volume = name + '-volume'
const members = (kind, selector = filter) =>
  docker(kind, 'ls', '-q', '--no-trunc', ...(kind === 'container' ? ['-a'] : []), '--filter', selector)
    .split('\n')
    .filter(Boolean)
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  docker('image', 'inspect', '--format', '{{.Id}}', image)
  assert.deepEqual(members('container'), [])
  assert.deepEqual(members('network'), [])
  assert.equal(docker('volume', 'ls', '--filter', 'name=^' + volume + '$', '-q'), '')
  const root = fs.mkdtempSync('/tmp/zt-retire-')
  const folder = root + '/my world'
  const outside = root + '/keep'
  fs.mkdirSync(folder + '/saves', { recursive: true })
  fs.writeFileSync(folder + '/saves/level.dat', 'disposable')
  fs.writeFileSync(outside, 'untouched')
  try {
    await withController(null, async ({ ctx, origin, packaged }) => {
      const api = async (op, args, code = 200) => {
        const res = await ctx.request.post(origin + '/api/action', {
          headers: { Origin: origin, 'X-Zentauri': '1' },
          data: { context: 'default', op, args },
        })
        const data = await res.json()
        assert.equal(res.status(), code, op + ' ' + data.error)
        return data
      }
      const project = {
        name,
        createOnly: true,
        expectedRevision: '',
        source: 'editor',
        yaml:
          'services:\n  server:\n    image: ' +
          image +
          '\n    pull_policy: never\n    entrypoint: ["/bin/sleep","1200"]\n    volumes:\n      - "' +
          folder +
          ':/data"\n',
      }
      const { review } = await api('deploy.preview', { ...project, action: 'save' })
      await api('deploy.save', { ...project, review })
      const first = await api('deploy.details', { name })
      const update = {
        ...project,
        createOnly: false,
        expectedRevision: first.revision,
        pull: 'never',
        yaml: project.yaml.replace('1200', '1300'),
      }
      const next = await api('deploy.preview', { ...update, action: 'save' })
      await api('deploy.save', { ...update, review: next.review })
      const [container] = members('container')
      assert.match(container, /^[a-f0-9]{64}$/)
      const status = await api('storage.gameStatus', { container })
      assert.equal(status.source, folder)
      const args = { container, key: status.key }
      const preview = 'storage.gamePurgePreview'
      const purge = 'storage.gamePurge'
      assert.match((await api(preview, args, 400)).error, /stop/i)
      docker('stop', '-t', '2', container)
      const before = await api(preview, args)
      assert.equal(before.managed, true)
      assert.equal(before.revisions, 2)
      assert.deepEqual(before.networks, [name + '_default'])
      const confirm = { ...args, review: before.review, eraseData: true, confirm: status.name }
      assert.match((await api(purge, { ...confirm, confirm: name + '-wrong' }, 400)).error, /type/i)
      await api(purge, { ...confirm, eraseData: false }, 400)
      const other = docker(
        'create',
        '--label',
        tag,
        '--mount',
        'type=bind,src=' + folder + '/saves,dst=/data,readonly',
        image,
      )
      assert.match((await api(purge, confirm, 400)).error, /another container/i)
      docker('rm', other)
      await api('storage.gameBackup', args)
      await api('storage.gameSchedule', { ...args, hours: 24, keep: 2 })
      assert.match((await api(purge, confirm, 400)).error, /changed/i)
      assert.equal(fs.readFileSync(folder + '/saves/level.dat', 'utf8'), 'disposable')
      fs.symlinkSync(outside, folder + '/saves/outside')
      fs.writeFileSync(folder + '/.hidden', 'test')
      const page = await ctx.newPage()
      page.setDefaultTimeout(18000)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/api/action', (route) => {
        const { op, args } = route.request().postDataJSON()
        if (op.startsWith('storage.game') && args.container !== container) return route.abort()
        return route.continue()
      })
      await page.goto(origin + '/#/game-servers')
      await page
        .locator('.game-inventory a[href="#/game-servers/' + container + '"]')
        .first()
        .click()
      await page.getByRole('link', { name: 'Remove', exact: true }).click()
      await page.getByRole('button', { name: 'Review removal' }).click()
      const panel = page.locator('.gm-purge')
      await panel.getByText(folder, { exact: true }).waitFor()
      await panel.getByText(name + '_default', { exact: true }).waitFor()
      const submit = panel.getByRole('button', { name: 'Permanently remove' })
      assert.ok(await submit.isDisabled())
      for (const width of [1366, 390, 320]) {
        await page.setViewportSize({ width, height: 840 })
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
        if (process.env.ZENTAURI_SCREENSHOTS)
          await page
            .locator('.games')
            .screenshot({ path: process.env.ZENTAURI_SCREENSHOTS + '/retire-' + width + '.png' })
      }
      await panel.getByRole('checkbox').check()
      await panel.getByRole('textbox').fill('wrong')
      assert.ok(await submit.isDisabled())
      await panel.getByRole('textbox').fill(status.name)
      const applied = page.waitForResponse(
        (r) => r.url().endsWith('/api/action') && r.request().postDataJSON().op === purge,
      )
      await submit.click()
      const reply = await applied
      assert.equal(reply.status(), 200, await reply.text())
      await page.getByText('Removed ' + status.name + ' and its game data.').waitFor()
      assert.deepEqual(errors, [])
      assert.deepEqual(members('container'), [])
      assert.deepEqual(members('network'), [])
      assert.equal(fs.existsSync(folder), false)
      assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched')
      const check = (code) =>
        docker('exec', packaged, 'python3', '-c', 'import json,os; os.chdir("/data"); ' + code)
      check(
        'assert not os.listdir("deployments"); assert not json.load(open("game-schedules.json")); assert not json.load(open("game-archives/index.json")); assert os.listdir("game-archives")==["index.json"]',
      )
      console.log('Managed stack, bind folder, isolation, schedules, archives and responsive UI passed')
      docker('volume', 'create', '--label', tag, volume)
      const ext = docker(
        'create',
        '--label',
        tag,
        '--name',
        name + '-external',
        '--mount',
        'type=volume,source=' + volume + ',target=/data',
        image,
      )
      const v = await api('storage.gameStatus', { container: ext })
      const select = { container: ext, key: v.key }
      const shared = docker(
        'create',
        '--label',
        tag,
        '--mount',
        'type=volume,source=' + volume + ',target=/data',
        image,
      )
      assert.match((await api(preview, select, 400)).error, /another container/i)
      docker('rm', shared)
      await api('enrollment.addContainer', { id: ext })
      await api('storage.schedule', { name: volume, hours: 24, keep: 2 })
      const plan = await api(preview, select)
      assert.equal(plan.volumeSchedule, true)
      assert.equal(plan.managed, false)
      await api(purge, { ...select, review: plan.review, confirm: v.name, eraseData: true })
      assert.equal(docker('volume', 'ls', '--filter', 'label=' + tag, '-q'), '')
      assert.deepEqual(members('container', 'label=' + tag), [])
      check(
        'assert not json.load(open("storage.json")); assert "' +
          ext +
          '" not in open("enrollment.json").read()',
      )
      console.log('Standalone server, shared volume guard and volume removal passed')
    })
  } finally {
    for (const id of [...members('container'), ...members('container', 'label=' + tag)])
      docker('rm', '-f', id)
    for (const id of members('network')) docker('network', 'rm', id)
    if (docker('volume', 'ls', '--filter', 'label=' + tag, '-q') === volume) docker('volume', 'rm', volume)
    fs.rmSync(root, { recursive: true, force: true })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
