// Opt-in UI regression test for a local debug build. Creates a stopped, labelled
// fixture and its volume. The browser never starts or replaces a workload.
const assert = require('node:assert/strict')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { randomBytes } = require('node:crypto')
const { spawn, execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const { once } = require('node:events')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const docker = (...args) =>
  execFileSync('docker', ['--context', 'default', ...args], { encoding: 'utf8', timeout: 15000 }).trim()
async function run() {
  const dir = fs.mkdtempSync('/tmp/zt-docker-ui-')
  const fixture = 'zt-local-ui-' + randomBytes(12).toString('hex')
  const label = 'io.zentauri.ui-test=' + fixture
  const node = 'node:24-bookworm-slim'
  let browser, server, id, volume
  try {
    docker('image', 'inspect', '--format', '{{.Id}}', node)
    volume = docker('volume', 'create', '--label', label, fixture)
    assert.equal(
      docker('volume', 'inspect', '--format', '{{index .Labels "io.zentauri.ui-test"}}', volume),
      fixture,
    )
    id = docker(
      'create',
      '--pull=never',
      '--network=none',
      '--name',
      fixture,
      '--label',
      label,
      '--mount',
      'type=volume,source=' + volume + ',target=/fixture',
      node,
    )
    const sock = net.createServer()
    sock.listen(0, '127.0.0.1')
    await once(sock, 'listening')
    const addr = '127.0.0.1:' + sock.address().port
    sock.close()
    const origin = 'http://' + addr
    server = spawn(path.resolve(process.argv[2] || 'target/debug/zentauri'), [], {
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        ZENTAURI_DATA: dir + '/data',
        ZENTAURI_BIND: addr,
        ZENTAURI_MONITOR_CONTEXTS: '',
      },
      stdio: 'ignore',
    })
    for (let i = 0; i < 80 && !fs.existsSync(dir + '/data/setup-token'); i++) await sleep(100)
    const code = fs.readFileSync(dir + '/data/setup-token', 'utf8').trim()
    browser = await chromium.launch({ headless: true })
    const ctx = await browser.newContext()
    const auth = await ctx.request.post(origin + '/api/auth', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { method: 'setup', username: 'owner', password: randomBytes(24).toString('hex'), code },
    })
    assert.equal(auth.status(), 200)
    const errors = []
    const build = path.join(dir, 'sample')
    fs.mkdirSync(build)
    for (const [file, text] of Object.entries({
      Dockerfile: 'FROM scratch\nCOPY data ./data\n',
      '.dockerignore': '*.tmp\n',
      data: 'included',
      '.env': 'OMIT=1',
      'cache.tmp': 'omitted',
    }))
      fs.writeFileSync(path.join(build, file), text)
    for (const width of [1366, 320]) {
      const page = await ctx.newPage()
      page.setDefaultTimeout(13000)
      page.on('pageerror', (err) => errors.push(err.message))
      page.on('response', (resp) => {
        if (resp.status() >= 400 && resp.url().includes('/api/')) errors.push(String(resp.status()))
      })
      await page.addInitScript(() => {
        if (location.protocol === 'http:') localStorage.setItem('zentauri-poll', '0')
      })
      await page.setViewportSize({ width, height: 840 })
      const test = async (route, probe) => {
        await page.goto(origin + '/#/' + route)
        await probe(page)
        await page.waitForTimeout(100)
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        assert.ok(overflow <= 1, route + ' at ' + width + 'px has ' + overflow + 'px overflow')
        if (process.env.ZENTAURI_SCREENSHOTS)
          await page.screenshot({
            path: path.join(
              process.env.ZENTAURI_SCREENSHOTS,
              'tools-' + route.split('?')[0].replaceAll('/', '-') + '-' + width + '.png',
            ),
          })
        console.log('PASS', width, route.split('?')[0])
        if (['containers/new', 'networks/new', 'volumes/new', 'images/build'].includes(route)) {
          await page.locator('.resource-crumb button').first().click()
          await page.getByRole('button', { name: 'Stay', exact: true }).click()
          await page.locator('.resource-crumb button').first().click()
          await page.getByRole('button', { name: 'Discard changes', exact: true }).click()
          await page.waitForURL(origin + '/#/' + route.split('/')[0])
        }
        // Use a clean document for the next form, without submitting any changes.
        await page.goto('about:blank')
      }
      await test('containers/new', async (p) => {
        await p.getByPlaceholder('web-01').fill('web')
        await p.getByPlaceholder('nginx:stable-alpine').fill('example:1')
        await p.locator('.wl-sections button').filter({ hasText: 'Resources' }).click()
        await p.getByLabel('Memory reservation', { exact: false }).fill('32')
        await p.getByLabel('Shared memory', { exact: false }).fill('128')
        await p.getByText('Docker command preview', { exact: true }).click()
        const preview = await p.locator('.dv-preview code').innerText()
        assert.ok(preview.includes("--shm-size '128m'") && preview.includes("--memory-reservation '32m'"))
      })
      await test('containers/update?id=' + id, async (p) => {
        const mark = p.getByRole('checkbox', { name: 'Back up Docker volumes before updating' })
        assert.equal(await mark.isChecked(), false)
        await mark.check()
        await p.getByText(fixture, { exact: true }).first().waitFor()
      })
      await test('networks/new', async (p) => {
        await p.getByRole('checkbox', { name: 'IPv6' }).check()
        await p.getByText('IPv6 settings', { exact: true }).waitFor()
      })
      await test('volumes/new', async (p) => {
        await p.getByLabel('Storage type').selectOption('tmpfs')
        assert.equal(await p.getByLabel('Unix permissions').inputValue(), '700')
      })
      await test('images/build', async (p) => {
        await p.getByPlaceholder('my-app:1.0').fill('fixture:1')
        await p.getByLabel('Build source').selectOption('directory')
        await p.getByLabel('Build folder').setInputFiles(build)
        const files = p.locator('.dv-context code')
        await files.first().waitFor()
        assert.deepEqual((await files.allTextContents()).sort(), ['.dockerignore', 'data'])
        await p.getByLabel('Build source').selectOption('url')
        await p.getByLabel('Public build URL').fill('https://example.org/project.git#main')
        await p.getByText('Docker command preview', { exact: true }).click()
        assert.ok((await p.locator('.dv-preview code').innerText()).includes('project.git#main'))
      })
      await test('images/explore/' + encodeURIComponent(node), async (p) => {
        await p
          .getByRole('heading', { name: /Offline|[Ss]can/ })
          .first()
          .waitFor()
        await p.getByText('Platform', { exact: true }).first().waitFor()
      })
      await test('host/gpus', async (p) => {
        await p.getByText('Isolated device test', { exact: true }).waitFor()
      })
      await page.close()
    }
    assert.deepEqual(errors, [])
  } finally {
    if (browser) await browser.close()
    if (server) {
      server.kill()
      if (server.exitCode === null) await Promise.race([once(server, 'exit'), sleep(2000)])
    }
    if (id) docker('container', 'rm', id)
    if (
      volume &&
      docker('volume', 'inspect', '--format', '{{index .Labels "io.zentauri.ui-test"}}', volume) === fixture
    )
      docker('volume', 'rm', volume)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
