// Isolated Docker + Chromium exercise for a packaged controller. A temporary
// alias of the local storage helper simulates an itzg container and RCON CLI.
// No game, third-party pack, registry login or EULA acceptance is needed.
const { withController, docker, sleep } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { randomBytes } = require('node:crypto')
const name = 'zt-game-tools-' + randomBytes(9).toString('hex')
const ref = 'itzg/minecraft-server:' + name
const cached = 'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
const members = () =>
  docker(
    'container',
    'ls',
    '--all',
    '--quiet',
    '--no-trunc',
    '--filter',
    'label=com.docker.compose.project=' + name,
  )
    .split('\n')
    .filter(Boolean)
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  const source = docker('image', 'inspect', '--format', '{{.Id}}', cached)
  assert.equal(docker('image', 'ls', '-q', ref), '')
  assert.deepEqual(members(), [])
  const root = fs.mkdtempSync('/tmp/zt-game-controls-')
  const folder = root + '/games'
  fs.mkdirSync(folder + '/main', { recursive: true })
  fs.writeFileSync(folder + '/main/level.dat', 'example-world')
  const uuid = '00000000-0000-0000-0000-000000000001'
  fs.mkdirSync(folder + '/main/stats')
  fs.writeFileSync(folder + '/usercache.json', JSON.stringify([{ name: 'Bob_1', uuid }]))
  fs.writeFileSync(
    folder + '/main/stats/' + uuid + '.json',
    JSON.stringify({
      stats: { 'minecraft:custom': { 'minecraft:play_time': 72000, 'minecraft:deaths': 4 } },
    }),
  )
  fs.writeFileSync(folder + '/server.properties', '# fixture\npvp=true\nspawn-animals=true\n')
  fs.writeFileSync(
    root + '/client',
    '#!/bin/sh\n[ "$#" -eq 1 ] || exit 1\ncase "$1" in\nlist) echo "There are 2 players online: Alice, Bob_1" ;;\n"save-all flush") if test -f /data/fail-save; then echo failed; else echo "Saved the game"; fi ;;\nsay*) echo "$1" > /data/notice ;;\n*) echo "$1" ;;\nesac\n',
    { mode: 0o755 },
  )
  docker('image', 'tag', source, ref)
  try {
    await withController(null, async ({ ctx, origin, packaged }) => {
      const api = async (op, args, code = 200) => {
        const response = await ctx.request.post(origin + '/api/action', {
          headers: { Origin: origin, 'X-Zentauri': '1' },
          data: { op, args, context: 'default' },
        })
        const body = await response.json()
        assert.equal(response.status(), code, op + ' ' + body.error)
        return body
      }
      const project = {
        name,
        createOnly: true,
        expectedRevision: '',
        source: 'editor',
        yaml: [
          'services:',
          '  server:',
          '    image: ' + ref,
          '    pull_policy: never',
          '    network_mode: none',
          // PID 1 must handle SIGTERM so Docker can stop it gracefully.
          '    entrypoint: ["python3", "-c", "import signal,sys,time; signal.signal(signal.SIGTERM, lambda *_: sys.exit(0)); time.sleep(1200)"]',
          '    stop_grace_period: 1s',
          '    volumes:',
          '      - ' + folder + ':/data',
          '      - ' + root + '/client:/usr/local/bin/rcon-cli:ro',
          '',
        ].join('\n'),
      }
      async function deploy(args, code = 200) {
        const { review } = await api('deploy.preview', { ...args, action: 'save' })
        return api('deploy.save', { ...args, review }, code)
      }
      await deploy(project)
      const [container] = members()
      assert.match(container, /^[a-f0-9]{64}$/)
      const state = await api('storage.gameStatus', { container })
      assert.equal(state.source, folder)
      const base = { container, key: state.key }
      const action = (op, args = {}, code) => api('storage.game' + op, { ...base, ...args }, code)
      if (process.env.ZENTAURI_TEST_GAME_CATALOG === '1') {
        const query = { provider: 'modrinth', version: '1.21.1', loader: 'fabric', query: 'fabric-api' }
        const catalog = await api('storage.gameCatalog', query)
        const result = catalog.projects.find((p) => p.slug === 'fabric-api')
        assert.ok(result)
        const versions = await api('storage.gameCatalog', { ...query, project: result.id })
        assert.ok(versions.releases.length > 0)
        console.log('PASS  live Modrinth metadata, no file downloads')
      }
      assert.match(
        (
          await api(
            'storage.gameCatalog',
            { provider: 'curseforge', loader: 'fabric', version: '1.21.1', query: 'test' },
            400,
          )
        ).error,
        /API key/,
      )
      await action('Commands', { minutes: 1, announcement: true, text: 'test' }, 400)
      await action('Commands', { minutes: 5, announcement: true, text: 'test' })
      const task = (await action('Status')).commands[0]
      assert.equal(task.text, 'test')
      await action('Commands', { remove: task.id })
      assert.equal((await action('Status')).commands.length, 0)
      const listed = await action('WorldList')
      assert.deepEqual(
        listed.worlds.map((w) => w.name),
        ['main'],
      )
      await action('Alerts', { enabled: true, joins: true }, 400)
      await action('Alerts', { enabled: false })
      assert.equal((await action('Status')).alerts, null)
      assert.equal(typeof (await action('Console', { kind: 'logs' })).text, 'string')
      const stats = await action('Players', { world: 'main' })
      assert.equal(stats.players[0].name, 'Bob_1')
      assert.equal(stats.players[0].ticks, 72000)
      await action('Players', { world: '../bad' }, 400)
      await action('Console', { kind: 'kick', player: '@a' }, 400)
      await action('Console', { kind: 'command', command: '--help' }, 400)
      assert.equal(
        (await action('Console', { kind: 'allow', player: 'Alice' })).output,
        'whitelist add Alice',
      )
      for (const kind of ['op', 'deop']) {
        assert.equal((await action('Console', { kind, player: 'Alice' })).output, kind + ' Alice')
        await action('Console', { kind, player: '@a' }, 400)
      }
      await action('Maintenance', { hours: 169, notice: 5, beforeDeploy: true, backup: true }, 400)
      await action('Maintenance', { hours: 24, notice: 5, beforeDeploy: true, backup: true })
      assert.equal((await action('Status')).maintenance.beforeDeploy, true)
      const saved = await action('Checkpoint')
      assert.equal((await action('Verify', { id: saved.id })).sha256, saved.sha256)
      const errors = []
      const page = await ctx.newPage()
      page.setDefaultTimeout(20000)
      page.on('pageerror', (e) => errors.push(e.message))
      const tab = async (id, view) => {
        await page.goto(origin + '/#/game-servers/' + id + '/' + view)
        if (view === 'properties') await page.reload()
        await page.locator('.gm-tabs a[aria-current=page][href$="/' + view + '"]').waitFor()
      }
      const layout = async (label) => {
        for (const width of [1366, 390, 320]) {
          await page.setViewportSize({ width, height: 840 })
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            'layout overflow ' + label + ' ' + width,
          )
          if (process.env.ZENTAURI_SCREENSHOTS)
            await page.locator('.games').screenshot({
              path: process.env.ZENTAURI_SCREENSHOTS + '/game-' + label + '-' + width + '.png',
            })
        }
        await page.setViewportSize({ width: 1366, height: 840 })
      }
      for (const [preset, repository] of [
        ['rust', 'didstopia/rust-server'],
        ['zomboid', 'indifferentbroccoli/projectzomboid-server-docker'],
        ['vrising', 'indifferentbroccoli/vrising-server-docker'],
        ['sevendays', 'silentmecha/7dtd'],
        ['dst', 'jamesits/dst-server'],
        ['cs2', 'joedwards32/cs2'],
      ]) {
        await page.goto(origin + '/#/game-servers/new/' + preset)
        await page.locator('.game-builder dd').filter({ hasText: repository }).waitFor()
        await layout(preset)
      }
      await page.getByText('Settings templates', { exact: true }).click()
      const templateDownload = page.waitForEvent('download')
      await page.getByRole('button', { name: 'Export template' }).click()
      const download = await templateDownload
      const text = fs.readFileSync(await download.path(), 'utf8')
      assert.doesNotMatch(text, /password|whitelist|folder|:27015/i)
      const template = JSON.parse(text)
      assert.equal(template.game, 'cs2')
      template.settings.players = '8'
      page.once('dialog', async (dialog) => {
        if (dialog.message().startsWith('Replace this draft with the template')) await dialog.accept()
        else await dialog.dismiss()
      })
      await page
        .getByLabel('Import template')
        .setInputFiles({
          name: 'cs2.json',
          mimeType: 'application/json',
          buffer: Buffer.from(JSON.stringify(template)),
        })
      await page.locator('.game-builder input[type=number][value="8"]').first().waitFor()
      console.log('PASS  six preset forms and local template transfer without game downloads')
      page.once('dialog', async (dialog) => {
        if (dialog.type() === 'beforeunload') await dialog.accept()
        else await dialog.dismiss()
      })
      await page.goto(origin + '/')
      const username = 'gameguest'
      const password = randomBytes(24).toString('hex')
      await api('user.save', { name: username, password, admin: false, grants: {} })
      await tab(container, 'share')
      await page
        .locator('.games select')
        .filter({ has: page.locator('option[value="gameguest"]') })
        .selectOption(username)
      await page.getByRole('button', { name: 'Grant operator access' }).click()
      await page.getByText('Game access granted.').waitFor()
      const grants = await api('resource.list', {})
      assert.deepEqual(grants.shares[0].target.ids, [container])
      assert.equal(grants.shares[0].users[username], 'operate')
      assert.ok(grants.shares[0].expires > Date.now() / 1000)
      const recipient = await ctx.browser().newContext()
      try {
        const headers = { Origin: origin, 'X-Zentauri': '1' }
        const login = await recipient.request.post(origin + '/api/auth', {
          headers,
          data: { method: 'login', username, password },
        })
        assert.equal(login.status(), 200)
        const inventory = await recipient.request.post(origin + '/api/action', {
          headers,
          data: { context: 'default', op: 'snapshot', args: {} },
        })
        assert.equal(inventory.status(), 200)
        assert.deepEqual(
          (await inventory.json()).containers.map((c) => c.id),
          [container],
        )
        const denied = await recipient.request.post(origin + '/api/action', {
          headers,
          data: { context: 'default', op: 'storage.gameConsole', args: { ...base, kind: 'list' } },
        })
        assert.equal(denied.status(), 403)
      } finally {
        await recipient.close()
      }
      await layout('share')
      await page.getByRole('button', { name: 'Revoke direct access' }).click()
      await page.getByText('Direct game access removed.').waitFor()
      assert.equal((await api('resource.list', {})).shares.length, 0)
      console.log('PASS  scoped game share, expiry, isolated recipient, denied RCON and revocation')
      await tab(container, 'console')
      await page.getByRole('button', { name: 'Bob_1' }).waitFor()
      await page.getByLabel('World folder for statistics').fill('main')
      await page.getByRole('button', { name: 'Load statistics' }).click()
      await page.getByText('1h 0m').waitFor()
      await layout('console')
      await tab(container, 'maintenance')
      await page.getByText('Next restart').waitFor()
      await layout('maintenance')
      const first = await api('deploy.details', { name })
      const update = {
        ...project,
        createOnly: false,
        expectedRevision: first.revision,
        pull: 'never',
        yaml: project.yaml.replace('sleep(1200)', 'sleep(1300)'),
      }
      fs.writeFileSync(folder + '/fail-save', 'exercise pre-deploy failure')
      assert.match((await deploy(update, 400)).error, /world save/i)
      assert.deepEqual(members(), [container])
      fs.unlinkSync(folder + '/fail-save')
      await deploy(update)
      const [after] = members()
      assert.notEqual(after, container)
      base.container = after
      const latest = await action('Status')
      assert.equal(latest.key, state.key)
      assert.equal(latest.archives.length, 2)
      assert.ok(latest.archives.some((a) => a.scheduled))
      console.log(
        'PASS  Docker exec arguments, player list, RCON validation, maintenance and pre-deploy verification',
      )
      if (process.env.ZENTAURI_TEST_GAME_TIMERS === '1') {
        await action('Maintenance', { hours: 1, notice: 1, beforeDeploy: true, backup: true })
        const started = () => docker('inspect', '--format', '{{.State.StartedAt}}', after)
        const initial = started()
        // Advance only the disposable controller's single fixture schedule.
        // Then wait for two real controller ticks without issuing a restart.
        assert.match(packaged, /^[a-f0-9]{64}$/)
        docker(
          'exec',
          packaged,
          'python3',
          '-c',
          [
            'from pathlib import Path',
            'import time, json, sys',
            'p = Path("/data/game-maintenance.json")',
            'row, = json.loads(p.read_text())',
            'assert row["server"] == sys.argv[1] and row["key"] == sys.argv[2]',
            'row["next"] = int(time.time()) + 59',
            'p.write_text(json.dumps([row]))',
          ].join('\n'),
          latest.name,
          state.key,
        )
        const until = Date.now() + 180000
        let announced = false
        while (Date.now() < until) {
          await sleep(2000)
          const current = await action('Status')
          assert.ok(!current.maintenance.error, current.maintenance.error)
          if (current.maintenance.announced && !announced) {
            announced = true
            assert.equal(started(), initial)
            assert.match(fs.readFileSync(folder + '/notice', 'utf8'), /restart in 1 minute/)
          }
          if (current.maintenance.last) break
        }
        assert.ok(announced)
        assert.notEqual(started(), initial)
        assert.equal((await action('Status')).archives.length, 3)
        console.log(
          'PASS  real scheduler ticks, RCON announcement, verified backup and guarded Docker restart',
        )
      }
      docker('stop', '-t', '1', after)
      await action('Console', { kind: 'list' }, 400)
      const row = (await action('List', { path: '', filter: 'main' })).entries[0]
      const zip = await action('WorldExport', { world: 'main', path: 'sample.zip', revision: row.revision })
      const request = { world: 'copied', path: 'sample.zip', revision: zip.revision }
      await action('WorldImport', request)
      await action('WorldImport', request, 400)
      assert.equal(fs.readFileSync(folder + '/copied/level.dat', 'utf8'), 'example-world')
      await tab(after, 'properties')
      await page.getByLabel('Spawn animals').selectOption('false')
      await page.getByRole('button', { name: /Save changes ·/ }).click()
      await page.getByText(/Saved. Start the server/).waitFor()
      // Check the saved value after the editor accepts the new revision.
      await page.getByLabel('Spawn animals').waitFor()
      assert.equal(await page.getByLabel('Spawn animals').inputValue(), 'false')
      assert.equal(
        fs.readFileSync(folder + '/server.properties', 'utf8'),
        '# fixture\npvp=true\nspawn-animals=false\n',
      )
      await layout('properties')
      await tab(after, 'worlds')
      await page.getByLabel('Source folder').selectOption('copied')
      await layout('worlds')
      const dest = root + '/copy'
      fs.mkdirSync(dest)
      fs.writeFileSync(dest + '/keep', 'previous')
      const target = docker(
        'create',
        '--pull=never',
        '--network=none',
        '--name',
        name + '-copy',
        '--mount',
        'type=bind,source=' + dest + ',target=/data',
        ref,
        'python3',
        '-V',
      )
      try {
        const copy = await api('storage.gameStatus', { container: target })
        const destination = { container: target, key: copy.key, confirm: copy.name }
        await action('Clone', { destination: { ...destination, confirm: 'wrong' } }, 400)
        const result = await action('Clone', { destination })
        assert.equal(fs.readFileSync(dest + '/main/level.dat', 'utf8'), 'example-world')
        assert.equal(fs.existsSync(dest + '/keep'), false)
        await api('storage.gameVerify', { container: target, key: copy.key, id: result.previous })
        console.log('PASS  player statistics, task CRUD, key requirement and guarded offline clone')
      } finally {
        assert.equal(docker('inspect', '--format', '{{.Config.Image}}', target), ref)
        docker('rm', target)
      }
      assert.deepEqual(errors, [])
      console.log('PASS  Java world round trip, no-overwrite check, property editor and responsive tabs')
    })
  } finally {
    for (const id of members()) {
      assert.equal(docker('inspect', '--format', '{{.Config.Image}}', id), ref)
      docker('rm', '-f', id)
    }
    assert.equal(docker('image', 'inspect', '--format', '{{.Id}}', ref), source)
    docker('image', 'rm', ref)
    fs.rmSync(root, { recursive: true })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
