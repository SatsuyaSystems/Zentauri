// Isolated controller, two HTTP fixture services and a synthetic Java/RCON server.
// No external requests, game downloads or changes to existing containers.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const net = require('node:net')
const { randomBytes } = require('node:crypto')
const { withController, docker, freePort, sleep } = require('./browser_controller.cjs')
const fixture =
  process.env.ZENTAURI_DESKTOP_IMAGE ||
  'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
const host = '127.0.0.1'

async function retry(fn) {
  let error
  for (let i = 0; i < 35; i++) {
    try {
      return await fn()
    } catch (e) {
      error = e
      await sleep(400)
    }
  }
  throw error
}

function handshake(port, phase) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port }, () =>
      socket.write(Buffer.from([8, 0, 0x80, 6, 1, 65, 99, 221, phase])),
    )
    socket.setTimeout(3000, () => socket.destroy(new Error('Timeout')))
    socket.on('error', reject)
    socket.once('data', (bytes) => {
      socket.end()
      resolve(bytes.toString())
    })
    socket.once('close', () => reject(new Error('No Java reply')))
  })
}

async function test() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  const slug = 'zt-r6-' + randomBytes(8).toString('hex')
  const image = 'itzg/minecraft-server:' + slug
  assert.equal(docker('image', 'ls', '-q', image), '')
  const root = fs.mkdtempSync('/tmp/zt-runtime-test-')
  const folder = root + '/games',
    terrain = folder + '/world/region/r.0.0.mca'
  const fixtures = []
  let tagged = false
  try {
    fs.mkdirSync(folder + '/world/region', { recursive: true })
    const bytes = Buffer.alloc(12288)
    bytes.writeUInt32BE(513, 0)
    const playerFile = '00000000-0000-4000-8000-000000000001.dat'
    const playerPath = folder + '/world/playerdata/' + playerFile
    fs.mkdirSync(folder + '/world/playerdata')
    fs.writeFileSync(playerPath, 'original')
    fs.writeFileSync(terrain, bytes)
    fs.writeFileSync(folder + '/control.txt', 'keep')
    fs.writeFileSync(
      root + '/client',
      '#!/bin/sh\ncase "$1" in\nlist) echo "There are 1 of a max of 10 players online: Alex" ;;\n*) echo "$1" ;;\nesac\n',
      { mode: 0o755 },
    )
    const source = docker('image', 'inspect', '--format', '{{.Id}}', fixture)
    docker('image', 'tag', source, image)
    tagged = true
    const ports = await Promise.all(Array.from({ length: 5 }, () => freePort()))
    for (let i = 0; i < 3; i++) {
      const id = docker(
        'create',
        '--pull=never',
        '--cap-drop=ALL',
        '--cpus=0.25',
        '--memory=128m',
        '--pids-limit=32',
        '--name',
        slug + '-' + i,
        '--read-only',
        '--label',
        'io.zentauri.ui-test=' + slug,
        '-p',
        host + ':' + ports[i] + ':8080',
        ...(i === 2 ? ['-v', folder + ':/data', '-v', root + '/client:/usr/local/bin/rcon-cli:ro'] : []),
        i === 2 ? image : fixture,
        'python3',
        '-m',
        'http.server',
        '8080',
        '--directory',
        '/tmp',
      )
      assert.match(id, /^[a-f0-9]{64}$/)
      fixtures.push(id)
    }
    const [id, dep, game] = fixtures
    await withController(null, async ({ ctx, origin }) => {
      const api = async (op, args = {}, code = 200) => {
        const response = await ctx.request.post(origin + '/api/action', {
          headers: { Origin: origin, 'X-Zentauri': '1' },
          data: { op, args, context: 'default' },
          timeout: 90000,
        })
        const body = await response.json()
        assert.equal(response.status(), code, op + ' ' + (body.error || ''))
        return body
      }
      const rule = {
        id,
        backend: ports[0],
        listen: ports[3],
        title: 'Fixture',
        bind: host,
        confirm: slug + '-0',
        protocol: 'http',
        from: 0,
        until: 0,
        idle: 0,
        dependencies: [dep],
      }
      await api('runtime6.save', { ...rule, bind: '0.0.0.0' }, 400)
      await api('runtime6.save', { ...rule, bind: '192.168.10.12' }, 400)
      await api('runtime6.save', { ...rule, backend: ports[2] }, 400)
      await api('runtime6.save', rule)
      await api('runtime6.save', rule, 400)
      const state = (cid, field = 'Status') => docker('inspect', '--format', '{{.State.' + field + '}}', cid)
      const hit = () => fetch('http://127.0.0.1:' + ports[3] + '/', { signal: AbortSignal.timeout(6000) })
      const first = await retry(hit)
      assert.equal(first.status, 503)
      assert.match(await first.text(), /Starting service|Starting dependency/)
      await retry(async () => assert.equal((await hit()).status, 200))
      assert.equal(state(dep), 'running')
      assert(state(dep, 'StartedAt') <= state(id, 'StartedAt'))
      const remove = async (cid) => {
        const item = (await api('runtime6.status')).rules.find((r) => r.id === cid)
        assert(item)
        await api('runtime6.remove', { revision: item.revision })
        await sleep(1600)
      }
      await remove(id)
      const status = await api('storage.gameStatus', { container: game })
      const identity = { container: game, key: status.key }
      const confirm = slug + '-2'
      const backup = await api('storage.gameBackup', identity)
      fs.writeFileSync(playerPath, 'modified')
      fs.writeFileSync(terrain, Buffer.alloc(12288, 5))
      fs.writeFileSync(folder + '/control.txt', 'unrelated')
      const region = {
        ...identity,
        id: backup.id,
        world: 'world',
        region: 'r.0.0.mca',
        confirm,
        confirmRegion: 'r.0.0.mca',
      }
      await api('runtime6.region', { ...region, confirmRegion: 'wrong' }, 400)
      await api('runtime6.region', region)
      assert.equal(fs.readFileSync(playerPath, 'utf8'), 'modified')
      await api('runtime6.player', { ...region, region: '../level.dat', confirmRegion: '../level.dat' }, 400)
      await api('runtime6.player', { ...region, region: playerFile, confirmRegion: playerFile })
      assert.equal(fs.readFileSync(playerPath, 'utf8'), 'original')
      assert.deepEqual(fs.readFileSync(terrain), bytes)
      assert.equal(fs.readFileSync(folder + '/control.txt', 'utf8'), 'unrelated')
      const page = await ctx.newPage()
      page.setDefaultTimeout(15000)
      const layout = async () => {
        for (const width of [1366, 390, 320]) {
          await page.setViewportSize({ width, height: 840 })
          assert(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            'layout overflow ' + width,
          )
        }
        await page.setViewportSize({ width: 1366, height: 840 })
      }
      await page.goto(origin + '/#/game-lab')
      await page.getByText('Enable listener', { exact: true }).waitFor()
      await layout()
      await page.goto(origin + '/#/game-lab?java=' + game)
      await page.getByText('Find existing regions', { exact: true }).click()
      await page.getByText('Source backup', { exact: false }).first().waitFor()
      await layout()
      await page.getByLabel('Recovery target').selectOption('player')
      await page.getByText('Find existing players', { exact: true }).click()
      await page.getByText('Source backup', { exact: false }).first().waitFor()
      await layout()
      const png = await page
        .locator('canvas')
        .first()
        .evaluate((c) => c.toDataURL().split(',')[1])
      await api('runtime6.icon', { ...identity, confirm, png })
      assert.equal(fs.readFileSync(folder + '/server-icon.png').readUInt32BE(16), 64)
      await page.goto(origin + '/#/game-lab/steam')
      await page.getByText('Review in stack editor', { exact: true }).waitFor()
      await layout()
      await page.getByText('Review in stack editor', { exact: true }).click()
      await page.locator('textarea').filter({ visible: true }).first().waitFor()
      assert(
        (await page.locator('textarea').evaluateAll((nodes) => nodes.map((n) => n.value).join(' '))).includes(
          'steamcmd/steamcmd',
        ),
      )
      await api('runtime6.save', {
        ...rule,
        protocol: 'java',
        id: game,
        backend: ports[2],
        listen: ports[4],
        confirm,
        dependencies: [],
      })
      await api('runtime6.icon', { ...identity, confirm, png }, 400)
      assert.match(await retry(() => handshake(ports[4], 1)), /Fixture/)
      assert.equal(state(game), 'created')
      assert.match(await handshake(ports[4], 2), /Starting service/)
      await retry(async () => assert.equal(state(game), 'running'))
      const sample = await api('runtime6.sample', identity)
      assert.deepEqual(sample.players, ['Alex'])
      assert.equal(sample.mspt, 'mspt')
      const item = { ...identity, player: 'Alex', confirm: 'Alex', slot: 0, item: 'stone', count: 1 }
      await api('runtime6.item', { ...item, item: 'stone\nstop' }, 400)
      assert.equal(
        (await api('runtime6.item', item)).output,
        'item replace entity Alex hotbar.0 with minecraft:stone 1',
      )
      await remove(game)
      assert.equal((await api('runtime6.status')).rules.length, 0)
      console.log(
        'PASS  HTTP dependency wake, Java handshake, binding constraints, recovery, icon, mock RCON and responsive layouts',
      )
    })
  } finally {
    for (const cid of fixtures) docker('rm', '-f', cid)
    if (tagged) docker('image', 'rm', image)
    fs.rmSync(root, { recursive: true, force: true })
  }
}
test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
