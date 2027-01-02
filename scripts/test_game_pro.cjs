// Temporary game and controller only. No real game launch, bot or outbound requests.
const { withController, docker, sleep } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { randomBytes } = require('node:crypto')
async function run() {
  const app = process.argv[2]
  assert.match(app, /^zentauri:[a-z0-9.-]+$/)
  const name = 'zt-player-' + randomBytes(8).toString('hex')
  const image = 'itzg/minecraft-server:' + name
  assert.equal(docker('image', 'ls', '-q', image), '')
  const root = fs.mkdtempSync('/tmp/zt-player-test-')
  const folder = root + '/games'
  let id,
    tagged = false
  try {
    fs.mkdirSync(folder + '/world/region', { recursive: true })
    fs.mkdirSync(folder + '/mods')
    const region = Buffer.alloc(12288)
    region.writeUInt32BE(513, 0)
    fs.writeFileSync(folder + '/world/region/r.0.0.mca', region)
    fs.writeFileSync(
      root + '/client',
      '#!/bin/sh\ncase "$1" in\nlist) echo "There are 0 of a max of 10 players online:" ;;\n"save-all flush") if test -f /data/fail-save; then echo failed; else echo "Saved the game"; fi ;;\n"whitelist add Steve") echo "Added Steve" ;;\n*) exit 1 ;;\nesac\n',
      { mode: 0o755 },
    )
    // Run only a Python sleep process from the already installed controller image.
    docker('tag', app, image)
    tagged = true
    id = docker(
      'create',
      '--name',
      name,
      '--pull=never',
      '--network=none',
      '--no-healthcheck',
      '--cap-drop=ALL',
      '--cpus=0.25',
      '--memory=128m',
      '--read-only',
      '--label',
      'io.zentauri.protected=false',
      '--entrypoint',
      'python3',
      '-v',
      folder + ':/data',
      '-v',
      root + '/client:/usr/local/bin/rcon-cli:ro',
      image,
      '-c',
      'import time; time.sleep(420)',
    )
    assert.match(id, /^[a-f0-9]{64}$/)
    await withController(null, async ({ ctx, origin }) => {
      const headers = { Origin: origin, 'X-Zentauri': '1' }
      async function api(op, args, status = 200) {
        const r = await ctx.request.post(origin + '/api/action', {
          headers,
          data: { context: 'default', op, args },
        })
        const data = await r.json()
        assert.equal(r.status(), status, op + ' ' + data.error)
        return data
      }
      const { key } = await api('storage.gameStatus', { container: id })
      const admin = (action, args = {}) => api('tools.playAdmin', { id, key, action, ...args })
      const created = await admin('create', {
        title: 'Local game',
        address: 'play.example.org',
        hours: 1,
        wake: true,
        whitelist: true,
      })
      const { token } = created
      assert.equal(token.length, 64)
      const grant = created.links[0].grant
      const play = async (action, status = 200, args = {}) => {
        const r = await fetch(origin + '/api/play', {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, action, ...args }),
        })
        const info = await r.json()
        assert.equal(r.status, status, action + ' ' + info.error)
        return info
      }
      const offline = await play('status')
      assert.equal(offline.state, 'created')
      assert.equal(offline.count, null)
      assert.equal(JSON.stringify(offline).includes(id), false)
      await play('stop', 400)
      await play('wake')
      await play('wake', 400)
      const online = await play('status')
      assert.equal(online.count, 0)
      await play('request', 400, { player: 'Steve\nop Steve' })
      await play('request', 200, { player: 'Steve' })
      assert.equal((await admin('list')).links[0].requests.length, 1)
      await admin('approve', { grant, player: 'Steve' })
      assert.equal((await admin('list')).links[0].requests.length, 0)
      const map = await admin('map', { world: 'world' })
      assert.deepEqual(map.tiles, [[0, 0, 1]])
      assert.deepEqual((await admin('mods')).mods, [])
      const page = await ctx.newPage()
      page.setDefaultTimeout(15000)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      const layout = async () => {
        for (const width of [1366, 390, 320]) {
          await page.setViewportSize({ width, height: 840 })
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            'layout overflow ' + width,
          )
        }
        await page.setViewportSize({ width: 1366, height: 840 })
      }
      await page.goto(origin + '/#/play/' + token)
      await page.locator('.game-portal h1').waitFor()
      await layout()
      await admin('revoke', { grant })
      await play('status', 400)
      await page.goto(origin + '/#/game-servers/' + id + '/portal')
      await page.reload()
      await page.getByText('Create player link', { exact: true }).waitFor()
      await layout()
      await page.goto(origin + '/#/game-servers/' + id + '/analysis')
      await page.getByText('Load map', { exact: true }).click()
      await page.locator('.gp-map').waitFor()
      await layout()
      await page.goto(origin + '/#/automation-studio')
      await page.locator('.as-studio').waitFor()
      await page
        .locator('.as-studio label')
        .filter({ hasText: 'Container' })
        .locator('select')
        .first()
        .selectOption(id)
      await page.getByText('Simulate now', { exact: true }).click()
      await page.getByText('Simulation · Skipped', { exact: true }).waitFor()
      await layout()
      assert.deepEqual(errors, [])
      const plan = {
        trigger: 'idle',
        minutes: 1,
        weekday: 0,
        hour: new Date().getUTCHours(),
        condition: { kind: 'all', children: [{ kind: 'running' }, { kind: 'empty' }] },
        steps: [
          { action: 'checkpoint', timeout: 120, retries: 0, when: 'success' },
          { action: 'stopEmpty', timeout: 30, retries: 0, when: 'success' },
        ],
      }
      const req = { plan, id, name, confirm: name, enabled: false }
      const simulated = await api('tools.flowSimulate', req)
      assert.equal(simulated.count, 0)
      assert.equal(simulated.fire, false)
      await api('tools.flowSave', { ...req, plan: { ...plan, steps: plan.steps.slice(1) } }, 400)
      const flows = (await api('tools.flowSave', req)).flows
      assert.equal(flows[0].enabled, false)
      assert.equal((await api('tools.flowList', {})).flows[0].history.length, 0)
      console.log(
        'PASS  Game portal, scoped wake, revocation, whitelist review, offline map, desktop/mobile layouts, workflow simulation and validation',
      )
      const failure = process.env.ZENTAURI_TEST_GAME_IDLE === 'failure'
      if (failure || process.env.ZENTAURI_TEST_GAME_IDLE === '1') {
        if (failure) {
          fs.writeFileSync(folder + '/fail-save', '')
          await admin('policy', { history: true, threshold: 1, quiet: 2, busy: 4 })
        }
        await api('tools.flowSave', { ...req, key: flows[0].key, enabled: true })
        let run
        for (let i = 0; i < 80; i++) {
          await sleep(2000)
          run = (await api('tools.flowList', {})).flows[0].history[0]
          if (run && run.status !== 'In progress or interrupted') break
        }
        if (failure) {
          assert.match(run?.status || '', /^Failed/, JSON.stringify(run))
          assert.equal(run.steps[0].status, 'Failed')
          assert.equal(run.steps[1].status, 'Skipped')
          assert.equal(docker('inspect', '--format', '{{.State.Status}}', id), 'running')
          assert.equal(docker('inspect', '--format', '{{.HostConfig.NanoCpus}}', id), '200000000')
          assert.equal((await admin('list')).policy.samples[0].count, 0)
          console.log('PASS  Player history, CPU profile and failed save keeps the game running')
        } else {
          assert.equal(run?.status, 'Completed', JSON.stringify(run))
          assert.equal(docker('inspect', '--format', '{{.State.Status}}', id), 'exited')
          console.log('PASS  Scheduled idle checkpoint, archive verification, recheck and stop')
        }
      }
      await api('tools.flowRemove', { key: flows[0].key, confirm: name })
    })
  } finally {
    if (id) docker('rm', '-f', id)
    if (tagged) docker('image', 'rm', image)
    fs.rmSync(root, { recursive: true, force: true })
  }
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
