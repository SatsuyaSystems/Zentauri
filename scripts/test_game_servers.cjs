// Run against a native build or pass a local zentauri:<tag> on the default Docker context. Minecraft only goes
// through Compose preview. Set ZENTAURI_TEST_FACTORIO=1 to also launch an isolated
// Factorio server on loopback and remove that project's resources afterwards.
const assert = require('node:assert/strict')
const { spawn, execFileSync, spawnSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const dgram = require('node:dgram')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

const launchFactorio = process.env.ZENTAURI_TEST_FACTORIO === '1'
const shots = process.env.ZENTAURI_SCREENSHOTS
const project = 'zt-game-' + randomBytes(9).toString('hex')
const label = 'com.docker.compose.project'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const docker = (...args) =>
  execFileSync('docker', ['--context', 'default', ...args], { encoding: 'utf8', timeout: 30000 }).trim()

async function freePort(udp = false) {
  const socket = udp ? dgram.createSocket('udp4') : net.createServer()
  if (udp) socket.bind(0, '127.0.0.1')
  else socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  await new Promise((resolve) => socket.close(resolve))
  assert.ok(port > 1023)
  return port
}

function resources(kind) {
  const flags = kind === 'volume' ? [] : ['--no-trunc']
  if (kind === 'container') flags.push('--all')
  return docker(kind, 'ls', '--quiet', ...flags, '--filter', 'label=' + label + '=' + project)
    .split(/\s+/)
    .filter(Boolean)
}
const kinds = ['container', 'network', 'volume']
function cleanup() {
  const failures = []
  for (const kind of kinds) {
    try {
      for (const id of resources(kind)) {
        const [item] = JSON.parse(docker(kind, 'inspect', id))
        const labels = kind === 'container' ? item.Config.Labels : item.Labels
        assert.equal(labels?.[label], project, 'Unexpected Compose owner for ' + id)
        docker(kind, 'rm', ...(kind === 'container' ? ['--force'] : []), id)
      }
    } catch (e) {
      failures.push(e)
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Check cleanup of ' + project)
}

async function checkFactorio(page, port, folder) {
  await page.locator('.game-result').waitFor()
  const ids = resources('container')
  assert.equal(ids.length, 1)
  const [id] = ids
  const [container] = JSON.parse(docker('container', 'inspect', id))
  assert.equal(container.Config.Labels[label], project)
  assert.match(container.Config.Image, /factoriotools\/factorio/)
  const binding = [{ HostIp: '127.0.0.1', HostPort: String(port) }]
  assert.deepEqual(container.HostConfig.PortBindings, { '34197/udp': binding })
  assert.deepEqual(container.NetworkSettings.Ports['34197/udp'], binding)
  const mount = container.Mounts.find((m) => m.Destination === '/factorio')
  assert.equal(mount?.Type, 'bind')
  assert.equal(mount.Source, folder)
  assert.ok(mount.RW)
  await layout(page, 'factorio-result')
  await page.getByText('All servers', { exact: true }).click()
  const inventory = page.locator('.game-inventory')
  await inventory.getByText(project, { exact: false }).first().waitFor()
  await inventory
    .locator('a[href*="/containers/view/' + id + '/logs"]')
    .first()
    .waitFor()
  await layout(page, 'inventory')
  for (let i = 0; i < 60; i++) {
    const logs = spawnSync('docker', ['--context', 'default', 'logs', '--tail', '250', id], {
      encoding: 'utf8',
      timeout: 10000,
    })
    assert.equal(logs.status, 0)
    if (/Hosting game|\bHosting\b/i.test(logs.stdout + logs.stderr)) {
      assert.equal(docker('inspect', '--format', '{{.State.Status}}', id), 'running')
      const settings = JSON.parse(fs.readFileSync(path.join(folder, 'config/server-settings.json'), 'utf8'))
      assert.equal(settings.name, project)
      assert.equal(settings.visibility.public, false)
      assert.equal(settings.max_players, 10)
      assert.ok(fs.readdirSync(path.join(folder, 'saves')).some((name) => name.endsWith('.zip')))
      return
    }
    await sleep(2000)
  }
  assert.fail('Factorio did not report hosting within two minutes')
}

async function layout(page, name) {
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 850 })
    await page.evaluate(() => document.fonts.ready)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(100)
    const excess = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(excess <= 1, name + ' at ' + width + 'px overflows by ' + excess + 'px')
    if (shots)
      await page.screenshot({
        path: path.join(shots, 'game-' + name + '-' + width + '.png'),
        animations: 'disabled',
        fullPage: true,
      })
  }
  await page.setViewportSize({ width: 1366, height: 850 })
}

async function submit(page, action, button) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/action') && response.request().postDataJSON()?.op === action,
      { timeout: action === 'deploy.save' ? 630000 : 45000 },
    ),
    button.click(),
  ])
  const result = await response.json()
  assert.equal(response.status(), 200, action + ' ' + (result.error || response.status()))
  return { args: response.request().postDataJSON().args, result }
}

async function manageFactorio(page, folder, permit) {
  const [id] = resources('container')
  const name = docker('inspect', '--format', '{{.Name}}', id).slice(1)
  const click = (button) => page.getByRole('button', { name: button, exact: true })
  const tab = (label) => page.locator('.gm-tabs').getByRole('link', { name: label, exact: true }).click()
  await page
    .locator('.game-inventory a[href="#/game-servers/' + id + '"]')
    .first()
    .click()
  await page
    .getByText(folder, { exact: true })
    .waitFor()
    .catch(async (e) => {
      console.log(
        'Server view:',
        await page
          .locator('.games')
          .innerText({ timeout: 800 })
          .catch(() => 'No server view'),
      )
      throw e
    })
  await layout(page, 'overview')
  await tab('Files')
  const files = page.locator('[aria-label="Server files"]')
  await files.getByRole('button', { name: 'config', exact: true }).waitFor()
  assert.equal(await files.getByText('New file', { exact: true }).count(), 0)
  await click('Stop server').click()
  await submit(page, 'container.stop', click('Confirm stop'))
  await click('Start server').waitFor()
  await click('New file').click()
  await page.getByLabel('File name', { exact: true }).fill('test.properties')
  await page.getByLabel('File contents').fill('mode=survival')
  await layout(page, 'editor')
  await submit(page, 'storage.gameUpload', click('Create file'))
  await click('test.properties').waitFor()
  const file = path.join(folder, 'test.properties')
  assert.equal(fs.readFileSync(file, 'utf8'), 'mode=survival')
  await click('test.properties').click()
  await page.getByLabel('File contents').fill('mode=creative')
  await submit(page, 'storage.gameSave', click('Save changes'))
  await click('test.properties').waitFor()
  assert.equal(fs.readFileSync(file, 'utf8'), 'mode=creative')
  await files
    .locator('input[aria-label="Upload files"]:enabled')
    .setInputFiles({ name: 'other.txt', mimeType: 'text/plain', buffer: Buffer.from('upload') })
  await click('other.txt')
    .waitFor()
    .catch(async (e) => {
      console.error('Upload', await files.innerText())
      throw e
    })
  const [download] = await Promise.all([page.waitForEvent('download'), click('Download other.txt').click()])
  assert.equal(fs.readFileSync(await download.path(), 'utf8'), 'upload')
  await layout(page, 'files')
  await tab('Backups')
  await submit(page, 'storage.gameBackup', click('Create backup'))
  await click('Verify').waitFor()
  await submit(page, 'storage.gameVerify', click('Verify'))
  await page.getByText(/SHA-256 verified/).waitFor()
  await layout(page, 'backups')
  await tab('Files')
  await click('New folder').click()
  await page.getByLabel('Folder name', { exact: true }).fill('post-backup')
  await submit(page, 'storage.gameMkdir', click('Create folder'))
  await click('post-backup').waitFor()
  await tab('Backups')
  await click('Restore').click()
  assert.ok(await click('Restore backup').isDisabled())
  await page.getByLabel('Type ' + name + ' to confirm').fill(name)
  await submit(page, 'storage.gameRestore', click('Restore backup'))
  await page.getByText(/Restored game data/).waitFor()
  assert.equal(fs.existsSync(path.join(folder, 'post-backup')), false)
  assert.equal(fs.readFileSync(file, 'utf8'), 'mode=creative')
  assert.equal(await click('Verify').count(), 2)
  assert.equal(docker('inspect', '--format', '{{.State.Status}}', id), 'exited')
  await tab('Settings')
  const builder = page.locator('.game-builder')
  await builder.waitFor()
  assert.equal(await builder.getByLabel('Server name', { exact: true }).isDisabled(), true)
  assert.equal(await builder.getByLabel('Max players').inputValue(), '10')
  await builder.getByLabel('Max players').fill('12')
  const { args, result } = await submit(page, 'deploy.preview', click('Review server'))
  assert.equal(args.createOnly, false)
  assert.ok(args.expectedRevision && args.yaml.includes('PLAYER_LIMIT: "12"') && args.yaml.includes(folder))
  permit({ review: result.review, yaml: args.yaml, edit: true })
  await submit(page, 'deploy.save', click('Apply settings'))
  await page.locator('.game-inventory').waitFor()
  for (let n = 0; n < 40; n++) {
    if (
      JSON.parse(fs.readFileSync(path.join(folder, 'config/server-settings.json'), 'utf8')).max_players === 12
    )
      break
    await sleep(500)
  }
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(folder, 'config/server-settings.json'), 'utf8')).max_players,
    12,
  )
  assert.equal(fs.readFileSync(file, 'utf8'), 'mode=creative')
  const [newID] = resources('container')
  await page.locator('.game-inventory a[href="#/game-servers/' + newID + '/backups"]').click()
  await click('Verify').first().waitFor()
  assert.equal(await click('Verify').count(), 2)
  console.log(
    'PASS',
    'stopped edits, uploads, downloads, verified backup, restore, settings redeploy and retained backup history',
  )
}

async function main() {
  const data = fs.mkdtempSync('/tmp/zt-game-test-')
  const folder = path.join(data, 'my games')
  const errors = []
  let browser,
    server,
    packaged,
    cleanupNeeded = false
  try {
    let origin, code
    const target = process.argv[2] || 'target/debug/zentauri'
    if (/^zentauri:[a-z0-9.-]+$/.test(target)) {
      packaged = docker(
        'run',
        '--rm',
        '--pull=never',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges:true',
        '--read-only',
        '--tmpfs',
        '/data:rw,noexec,nosuid,nodev,size=32m',
        '--tmpfs',
        '/tmp:rw,noexec,nosuid,nodev,size=32m',
        '--mount',
        'type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
        '--publish',
        '127.0.0.1::7878',
        '-e',
        'ZENTAURI_LOCAL_VAULT=1',
        '-e',
        'ZENTAURI_MONITOR_CONTEXTS=',
        '-d',
        target,
      )
      const address = docker('port', packaged, '7878/tcp')
      assert.match(address, /^127\.0\.0\.1:\d+$/)
      origin = 'http://' + address
      code = docker(
        'exec',
        packaged,
        'sh',
        '-ec',
        'for i in 1 2 3 4 5; do test -s /data/setup-token && break; sleep 1; done; cat /data/setup-token',
      )
    } else {
      const cli = 'cli-plugins/docker-compose'
      const plugin = path.join(
        process.env.DOCKER_CONFIG || path.join(require('node:os').homedir(), '.docker'),
        cli,
      )
      if (fs.existsSync(plugin)) {
        fs.mkdirSync(path.join(data, '.docker/cli-plugins'), { recursive: true })
        fs.symlinkSync(plugin, path.join(data, '.docker', cli))
      }
      const address = '127.0.0.1:' + (await freePort())
      origin = 'http://' + address
      server = spawn(path.resolve(target), [], {
        env: {
          PATH: process.env.PATH,
          HOME: data,
          ZENTAURI_DATA: path.join(data, 'private'),
          ZENTAURI_LOCAL_VAULT: '1',
          ZENTAURI_BIND: address,
          ZENTAURI_MONITOR_CONTEXTS: '',
        },
        stdio: 'ignore',
      })
      const token = path.join(data, 'private', 'setup-token')
      for (let i = 0; i < 80 && !fs.existsSync(token); i++) await sleep(100)
      code = fs.readFileSync(token, 'utf8').trim()
    }
    browser = await chromium.launch({ headless: true })
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 } })
    const auth = await ctx.request.post(origin + '/api/auth', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { method: 'setup', username: 'owner', password: randomBytes(24).toString('hex'), code },
    })
    assert.equal(auth.status(), 200)
    await ctx.addInitScript(() => {
      if (location.protocol === 'http:') localStorage.setItem('zentauri-poll', '0')
    })
    for (const [game, title, image, target] of [
      ['java', /Minecraft Java/i, 'itzg/minecraft-server', '25565/tcp'],
      ['bedrock', /Minecraft Bedrock/i, 'itzg/minecraft-bedrock-server', '19132/tcp'],
      ['valheim', /Valheim/i, 'ghcr.io/community-valheim-tools/valheim-server', '2456/udp'],
      ['terraria', /Terraria/i, 'passivelemon/terraria-docker', '7777/tcp'],
      ['satisfactory', /Satisfactory/i, 'robtme/satisfactory-server', '7777/tcp'],
      ['palworld', /Palworld/i, 'thijsvanloef/palworld-server-docker', '8211/udp'],
      ['factorio', /Factorio/i, 'factoriotools/factorio', '34197/udp'],
    ]) {
      if (process.env.ZENTAURI_GAME_FILTER && process.env.ZENTAURI_GAME_FILTER !== game) continue
      const page = await ctx.newPage()
      if (process.env.ZENTAURI_GAME_DEBUG) {
        page.on('pageerror', (e) => console.error(e.message))
        page.on('response', async (r) => {
          if (r.url().endsWith('/api/action') && r.status() >= 400)
            console.error(r.request().postDataJSON().op, r.status(), (await r.json()).error)
        })
      }
      page.setDefaultTimeout(18000)
      page.on('pageerror', (err) => errors.push(err.message))
      // Permit mutations only on this run's disposable project.
      let permitted
      await page.route('**/api/action', (route) => {
        const { op, args, context } = route.request().postDataJSON()
        if (op.startsWith('container.') || (op.startsWith('storage.game') && op !== 'storage.gameStatus')) {
          if (!cleanupNeeded || !resources('container').includes(args.container || args.id)) {
            errors.push('Unexpected mutation target: ' + op)
            return route.abort()
          }
        }
        if (op === 'deploy.save') {
          if (
            !permitted ||
            context !== 'default' ||
            args.name !== project ||
            args.createOnly !== !permitted.edit ||
            args.review !== permitted.review ||
            args.yaml !== permitted.yaml ||
            args.source !== 'editor'
          ) {
            errors.push('Unexpected deployment on ' + game)
            return route.abort()
          }
          permitted = undefined
        }
        return route.continue()
      })
      await page.goto(origin + '/#/game-servers')
      const choice = page.getByRole('button', { name: title })
      await choice.waitFor()
      if (game === 'java') await layout(page, 'catalog')
      await choice.click()
      const builder = page.locator('.game-builder')
      const extra = !['java', 'bedrock', 'factorio'].includes(game)
      const port =
        game === 'bedrock'
          ? 19132
          : extra
            ? Number(target.split('/')[0])
            : await freePort(target.endsWith('/udp'))
      await builder.getByLabel(/Server name/i).fill(project)
      if (game !== 'bedrock') await builder.getByLabel(/Host port/i).fill(String(port))
      const location = builder.getByLabel('Host path')
      const auto = '/srv/zentauri/games/' + project
      assert.equal(await location.inputValue(), auto)
      if (game === 'factorio') {
        await location.fill('/srv/zentauri')
        assert.equal(await page.getByRole('button', { name: 'Review server' }).isDisabled(), true)
        await location.fill(folder)
      }
      if (game === 'bedrock') await builder.getByLabel('Game data').selectOption('volume')
      assert.equal(await page.getByRole('checkbox', { name: /EULA/i }).count(), 0)
      await layout(page, game)
      const { args, result } = await submit(
        page,
        'deploy.preview',
        page.getByRole('button', { name: 'Review server' }),
      )
      assert.equal(args.name, project)
      assert.equal(args.action, 'save')
      assert.equal(args.createOnly, true)
      assert.ok(args.yaml.includes(image))
      assert.ok(result.review && !result.conflict)
      assert.equal(result.services.length, 1)
      assert.equal(result.services[0].action, 'Create')
      assert.deepEqual(result.services[0].after, [
        {
          factorio: '/factorio',
          valheim: '/config',
          terraria: '/opt/terraria/config',
          satisfactory: '/config',
          palworld: '/palworld',
        }[game] || '/data',
      ])
      const expectedPorts = ['127.0.0.1:' + port + ' → ' + target]
      if (game === 'bedrock') {
        for (let udp = 19140; udp <= 19155; udp++) expectedPorts.push(`127.0.0.1:${udp} → ${udp}/udp`)
      }
      if (game === 'valheim') expectedPorts.push('127.0.0.1:2457 → 2457/udp')
      if (game === 'satisfactory')
        expectedPorts.push('127.0.0.1:7777 → 7777/udp', '127.0.0.1:8888 → 8888/tcp')
      if (game === 'palworld') expectedPorts.push('127.0.0.1:27015 → 27015/udp')
      assert.deepEqual(result.access[0].ports.slice().sort(), expectedPorts.sort())
      assert.deepEqual(
        result.access[0].mounts,
        game === 'bedrock' ? [] : [(game === 'factorio' ? folder : auto) + ' (writable)'],
      )
      await page.locator('.game-review').waitFor()
      const create = page.getByRole('button', { name: 'Create server' })
      await create.waitFor()
      await layout(page, game + '-review')
      if (game === 'java' || game === 'bedrock') {
        assert.equal(await page.getByRole('checkbox', { name: /EULA/i }).isChecked(), false)
        assert.equal(await create.isDisabled(), true)
      } else if (game === 'factorio' && launchFactorio) {
        for (const kind of kinds) assert.deepEqual(resources(kind), [])
        assert.ok(!args.yaml.includes('itzg/'))
        cleanupNeeded = true
        assert.ok(!fs.existsSync(folder))
        assert.ok(await create.isDisabled())
        await page.getByLabel(/I checked the host folder/).check()
        permitted = { review: result.review, yaml: args.yaml }
        await submit(page, 'deploy.save', create)
        await checkFactorio(page, port, folder)
        await manageFactorio(page, folder, (v) => {
          permitted = v
        })
      }
      await page.close()
      console.log('PASS', game, '1366px and 320px', cleanupNeeded ? 'deployment' : 'preview only')
    }
    assert.deepEqual(errors, [])
  } finally {
    try {
      if (browser) await browser.close()
    } finally {
      if (packaged) docker('rm', '-f', packaged)
      if (server && server.exitCode === null) {
        server.kill()
        await Promise.race([once(server, 'exit'), sleep(2000)])
      }
      if (cleanupNeeded) {
        cleanup()
        // The server hands ownership to its runtime user. Restore the test runner's
        // access only within the unique directory it just created.
        if (fs.existsSync(folder) && fs.realpathSync(folder) === folder) {
          docker(
            'run',
            '--rm',
            '--pull=never',
            '--network=none',
            '--read-only',
            '--cap-drop=ALL',
            '--cap-add=CHOWN',
            '--cap-add=DAC_OVERRIDE',
            '--mount',
            'type=bind,src=' + folder + ',dst=/test-world',
            '--entrypoint',
            'chown',
            'factoriotools/factorio:stable',
            '-Rh',
            process.getuid() + ':' + process.getgid(),
            '/test-world',
          )
        }
      }
      fs.rmSync(data, { recursive: true, force: true })
    }
  }
}
main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
