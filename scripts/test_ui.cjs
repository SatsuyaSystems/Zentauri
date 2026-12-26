// Opt-in Chromium smoke test. Uses a fresh local Zentauri server, private state
// and randomly named Docker fixtures. No live Zentauri login is required.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const assert = require('node:assert/strict')
const net = require('node:net')
const { once } = require('node:events')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const docker = (...args) =>
  execFileSync('docker', ['--context', 'default', ...args], { encoding: 'utf8', timeout: 45000 }).trim()
const marker = 'zt-ui-' + randomBytes(6).toString('hex')
const label = 'io.zentauri.ui-test=' + marker
const fixture = marker + '-app',
  volume = marker + '-files'
const tag = marker + ':local'
const node = 'node:24-bookworm-slim'
const files = process.env.ZENTAURI_SCREENSHOTS
async function test() {
  const dir = fs.mkdtempSync('/tmp/zt-ui-')
  let browser,
    server,
    p,
    id,
    vol = false,
    built = false,
    netId,
    project
  const errors = []
  const shot = async (n) => {
    if (files) await p.screenshot({ path: path.join(files, n + '.png') })
  }
  try {
    const plugin = path.join(process.env.HOME, '.docker/cli-plugins/docker-compose')
    if (fs.existsSync(plugin)) {
      fs.mkdirSync(dir + '/.docker/cli-plugins', { recursive: true })
      fs.symlinkSync(plugin, dir + '/.docker/cli-plugins/docker-compose')
    }
    const sock = net.createServer()
    sock.listen(0, '127.0.0.1')
    await once(sock, 'listening')
    const address = '127.0.0.1:' + sock.address().port
    sock.close()
    const origin = 'http://' + address
    docker('image', 'inspect', node, '--format', '{{.Id}}')
    docker('tag', node, tag)
    built = true
    docker('volume', 'create', '--label', label, volume)
    vol = true
    netId = docker('network', 'create', '--label', label, marker)
    id = docker(
      'run',
      '--rm',
      '-dit',
      '--label',
      label,
      '--name',
      fixture,
      '--network',
      marker,
      '-v',
      volume + ':/work',
      '-p',
      '127.0.0.1::9090',
      '--cpu-period=100000',
      '--cpu-quota=50000',
      '--health-cmd',
      'exit 1',
      '--health-interval=1s',
      '--health-retries=1',
      '--env',
      'DEMO_KEY=private-sample',
      tag,
      'node',
      '-e',
      "console.log('started-ui');process.stdin.on('data',v=>console.log('server received '+v.toString().trim()));setInterval(()=>console.log('listening'),1000)",
    )
    const before = docker('inspect', '--format', '{{.State.Pid}}', id)
    fs.mkdirSync(dir + '/projects')
    fs.writeFileSync(dir + '/projects/project.yaml', 'name: temporary')
    fs.symlinkSync('/etc/hostname', dir + '/projects/blocked')
    server = spawn(path.resolve(process.argv[2] || 'target/debug/zentauri'), [], {
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        ZENTAURI_DATA: path.join(dir, 'state'),
        ZENTAURI_BIND: address,
        ZENTAURI_MONITOR_CONTEXTS: 'default',
        ZENTAURI_LOCAL_VAULT: '1',
        ZENTAURI_BROWSE_ROOT: dir + '/projects',
      },
      stdio: 'ignore',
    })
    for (let i = 0; i < 80; i++) {
      if (fs.existsSync(dir + '/state/setup-token')) break
      await sleep(100)
    }
    const code = fs.readFileSync(dir + '/state/setup-token', 'utf8').trim()
    browser = await chromium.launch({ headless: true })
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 } })
    const post = async (route, data) =>
      ctx.request.post(origin + '/api/' + route, { headers: { Origin: origin, 'X-Zentauri': '1' }, data })
    const login = await post('auth', {
      method: 'setup',
      username: 'owner',
      password: randomBytes(24).toString('hex'),
      code,
    })
    assert.equal(login.status(), 200)
    const call = async (op, args = {}) => {
      const r = await post('action', { op, context: 'default', args })
      if (!r.ok()) throw Error(op + ' ' + r.status() + ' ' + (await r.text()).slice(0, 200))
      return r.json()
    }
    let snap = await call('snapshot')
    for (let i = 0; i < 4 && snap.warnings.some((w) => w.startsWith('Metrics:')); i++) {
      await sleep(600)
      snap = await call('snapshot')
    }
    const c = snap.containers.find((row) => row.id === id)
    assert(c?.volumes?.includes(volume) && c.networks.includes(marker) && c.metricsAvailable)
    assert.equal(c.imageId, docker('inspect', '--format', '{{.Image}}', id))
    assert(snap.warnings.length === 0, snap.warnings.join(' '))
    assert.equal((await call('container.inspect', { id })).text.includes('private-sample'), false)
    const usage = await call('container.stats', { id })
    assert(usage.processes.some((row) => row[0] === before) && usage.limit > 0)
    console.log('PASS  resource IDs, health, stats, processes, inspect redaction')
    p = await ctx.newPage()
    p.setDefaultTimeout(10500)
    p.on('pageerror', (err) => errors.push(err.message))
    p.on('response', (r) => {
      if (r.status() >= 400 && r.url().includes('/api/'))
        errors.push(r.status() + ' ' + r.url().split('/api/')[1].split('?')[0])
    })
    await p.addInitScript(() => {
      if (!localStorage.getItem('zentauri-poll')) localStorage.setItem('zentauri-poll', '0')
    })
    const go = async (r) => {
      await p.goto(origin + '/#/' + r)
      await p.waitForTimeout(140)
    }
    const button = (name) => p.getByRole('button', { name, exact: true }).filter({ visible: true }).first()
    const find = (s) => p.getByText(s, { exact: true }).filter({ visible: true }).first()
    const tab = (name) =>
      p.locator('.container-page .resource-sections').getByRole('link', { name, exact: true }).click()
    const search = p.getByPlaceholder('Search containers…')
    if (process.env.STUDIO_ONLY) {
      assert.equal(fs.statSync(dir + '/state/installation.key').mode & 0o777, 0o600)
      const pub = c.published['9090/tcp'][0].HostPort
      assert.equal(c.published['9090/tcp'][0].HostIp, '127.0.0.1')
      assert.equal((await call('studio.filter', { label })).ids.includes(id), true)
      const host = await call('studio.host', { task: 'list', path: '' })
      assert.equal(host.entries.find((i) => i.name === 'blocked').kind, 'link')
      assert.equal(host.entries.find((i) => i.name === 'project.yaml').kind, 'file')
      const args = { id, image: tag, confirm: fixture, hours: 48, backup: true }
      await call('studio.automate', args)
      assert.equal((await call('studio.status')).rules[0].name, fixture)
      await call('studio.automate', { id, hours: 0 })
      assert.equal((await call('studio.status')).rules.length, 0)
      for (const path of [
        'doctor',
        'ports',
        'map',
        'security',
        'updates',
        'notifications',
        'tasks',
        'files',
      ]) {
        await go('operations/' + path)
        await p.locator('.zstudio .ztool h2').first().waitFor()
        if (path === 'doctor') await p.locator('.zstudio .zline').first().waitFor()
        if (path === 'ports') {
          await p.getByLabel('Find host port').fill(pub)
          await find('In use by Docker').waitFor()
        }
        if (path === 'map') {
          await p.getByLabel('Focus container').selectOption(id)
          await p.locator('.zmap').getByText(volume).waitFor()
        }
        if (path === 'files') {
          await button('Preview').click()
          await find('name: temporary').waitFor()
        }
        await shot('studio-' + path)
        await p.setViewportSize({ width: 320, height: 860 })
        await p.waitForTimeout(125)
        const extra = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        if (extra > 0) errors.push(path + ' width +' + extra)
        await shot('narrow-' + path)
        await p.setViewportSize({ width: 1366, height: 850 })
      }
      console.log(
        'PASS  vault initialization, label match, published port, grants on update rules, project files and operations pages',
      )
      for (const path of ['dashboard', 'containers', 'images', 'volumes', 'networks']) {
        await go(path)
        await p.waitForTimeout(450)
        await shot('list-' + path)
        await p.setViewportSize({ width: 320, height: 820 })
        await p.waitForTimeout(220)
        const extra = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
        if (extra > 0) errors.push(path + ' width +' + extra)
        await shot('small-' + path)
        await p.setViewportSize({ width: 1366, height: 850 })
      }
      await go('settings')
      await p.getByLabel('Label filter').fill(label)
      await button('Apply filter').click()
      await go('containers')
      await p.getByText('Show hidden', { exact: false }).first().waitFor()
      assert.equal(await p.locator('.identity-cell').getByText(fixture, { exact: true }).count(), 0)
      await p.getByText('Show hidden', { exact: false }).first().click()
      await p.locator('.identity-cell').getByText(fixture, { exact: true }).first().waitFor()
      await go('volumes/files?name=' + volume)
      await p
        .locator('input[type=file]:enabled')
        .first()
        .setInputFiles({ name: 'fixture.txt', mimeType: 'text/plain', buffer: Buffer.from('abc') })
      await button('Manage fixture.txt').click()
      await p.getByLabel('File contents').fill('changed=true')
      await p.getByLabel('Type fixture.txt to confirm').fill('fixture.txt')
      await shot('file-editor')
      await button('Apply changes').click()
      await button('Manage fixture.txt').waitFor()
      const entry = (await call('storage.list', { name: volume, path: '' })).entries.find(
        (e) => e.name === 'fixture.txt',
      )
      assert.equal(
        Buffer.from(
          (await call('storage.read', { name: volume, path: entry.name, revision: entry.revision })).data,
          'base64',
        ).toString(),
        'changed=true',
      )
      const graph = await call('studio.history', { id, days: 1 })
      assert(graph.points.length >= 1)
      console.log('PASS  lists, label preference, true volume upload and edit plus stored ID history')
      assert.deepEqual(errors, [])
      return
    }
    if (!process.env.STACK_ONLY && !process.env.SKIP_DOCS) {
      await go('containers')
      await p.locator('.sidebar [title="Help & docs"]').click()
      const docSearch = p.getByPlaceholder('Search guides, settings and commands')
      await docSearch.waitFor()
      assert.equal(await p.locator('h1:visible').count(), 1)
      await p.waitForTimeout(300)
      await shot('docs')
      await docSearch.fill('attach')
      await p.locator('.zd-results a[href^="#/docs/attach"]').first().click()
      const guide = p.locator('.zd article h1')
      await guide.waitFor()
      assert.equal(await guide.innerText(), 'Attach')
      await p.locator('.zd article h2 a').first().click()
      await p.reload()
      await guide.waitFor()
      assert.equal(await guide.innerText(), 'Attach')
      await p.waitForTimeout(220)
      await shot('guide')
      for (const width of [320, 390, 768, 1024, 1366]) {
        await p.setViewportSize({ width, height: 850 })
        await p.waitForTimeout(160)
        assert(
          await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          'docs width: ' + width,
        )
        if (width === 390) await shot('guidemobile')
      }
      await docSearch.fill('Track existing workloads')
      await p.locator('.zd-results a[href^="#/docs/external"]').first().click()
      await guide.filter({ hasText: /^Track existing workloads$/ }).waitFor()
      await p.evaluate(() => history.back())
      await guide.filter({ hasText: /^Attach$/ }).waitFor()
      console.log('PASS  docs, full-text search, section deep link, reload, browser back and mobile widths')
    }
    if (!process.env.STACK_ONLY) {
      await go('containers')

      await search.fill(marker)
      const row = p.locator('.container-list.detailed tbody tr').filter({ hasText: fixture })
      await row.getByText('Unhealthy', { exact: true }).waitFor()
      const box = row.getByRole('checkbox')
      await box.check()
      await p.locator('.batch').getByText('restart', { exact: true }).click()
      await button('Cancel').click()
      assert(await box.isChecked())
      await box.uncheck()
      await row.getByRole('button', { name: 'Actions for ' + fixture }).click()
      await row.getByRole('button', { name: 'Attach', exact: true }).waitFor()
      await p.keyboard.press('Escape')
      await row.locator('a').first().click()
      await find('State & health').waitFor()
      await find('0.5 cores').waitFor()
      await p.locator('.access-check summary').click()
      await p.locator('.access-entries').waitFor()
      await p.locator('.access-check summary').click()
      await shot('overview')
      await tab('Stats')
      await p.locator('.metric-plot').first().waitFor()
      await p.locator('.metric-plot>svg').first().waitFor()
      await p.locator('.metric-plot>svg').nth(5).waitFor()
      await shot('stats')
      await tab('Logs')
      await p.locator('.log-line').filter({ hasText: 'started-ui' }).waitFor()
      await button('Clear view').click()
      await p.locator('.log-line').filter({ hasText: 'started-ui' }).waitFor({ state: 'hidden' })
      await find('Follow').click()
      await p.locator('.log-line').filter({ hasText: 'listening' }).first().waitFor()
      assert.equal(await p.locator('.log-line').filter({ hasText: 'started-ui' }).count(), 0)
      await button('Show history').click()
      await p.locator('.log-line').filter({ hasText: 'started-ui' }).waitFor()
      await p.getByPlaceholder('Search logs…').fill('listening')
      await button('Next match').click()
      await find('Line numbers').click()
      await tab('Inspect')
      await p.locator('.inspect-tree').waitFor()
      await p.getByPlaceholder('Search inspect…').fill('OpenStdin')
      await p.locator('.inspect-tree').getByText('OpenStdin', { exact: false }).first().waitFor()
      await button('Reveal full configuration').click()
      const config = p.locator('.inspection-warning input')
      await config.fill(fixture)
      await button('Show all fields').click()
      await button('Hide sensitive values').waitFor()
      await p.getByPlaceholder('Search inspect…').fill('DEMO_KEY')
      assert((await p.locator('.inspect-tree').innerText()).includes('private-sample'))
      await button('Hide sensitive values').click()
      await p.getByPlaceholder('Search inspect…').fill('DEMO_KEY')
      assert(!(await p.locator('.inspect-tree').innerText()).includes('private-sample'))
      console.log('PASS  health, bulk cancel, access, six-tab detail, live charts, logs, inspect tree')
      await tab('Console')
      await button('Connect').click()
      await button('Disconnect').click()
      await tab('Attach')
      await button('Attach read only').click()
      await p.locator('.term-stream').filter({ hasText: 'listening' }).waitFor()
      await button('Enable input…').click()
      await button('Enable input').click()
      await p.getByPlaceholder('Enter one line').fill('status')
      await button('Send').click()
      await p.locator('.term-stream').filter({ hasText: 'server received status' }).waitFor()
      await shot('attach')
      await button('Disable input').click()
      await button('Detach').click()
      assert.equal(docker('inspect', '--format', '{{.State.Pid}}', id), before)
      console.log('PASS  console, attach, stdin, live output, detach without restarting')
      await go('volumes')
      await p.getByPlaceholder('Search volumes…').fill(volume)
      const vrow = p.locator('.inventory tr').filter({ hasText: volume })
      await vrow.getByRole('link', { name: 'Files', exact: true }).click()
      await find('Volume files').waitFor()
      assert.equal(new URLSearchParams(p.url().split('?')[1]).get('name'), volume)
      await go('volumes/view/' + volume)
      await p.getByRole('link', { name: fixture, exact: true }).filter({ visible: true }).first().waitFor()
      await go('networks/view/' + marker)
      await find('Manage connections').waitFor()
      await go('images')
      await p.getByPlaceholder('Search images…').fill(tag)
      for (const width of [320, 390, 510, 1366]) {
        await p.setViewportSize({ width, height: 844 })
        await button('Actions for ' + tag).click()
        const menu = p.locator('.row-popover:popover-open')
        await menu.waitFor()
        await p.waitForTimeout(120)
        assert.equal(await menu.locator('button').count(), 4)
        const rect = await menu.boundingBox()
        assert(
          rect.x >= 0 && rect.x + rect.width <= width && rect.y >= 0 && rect.y + rect.height <= 844,
          JSON.stringify(rect),
        )
        if (width === 390) await shot('mobile')
        if (width === 1366) await menu.getByText('Run', { exact: true }).click()
        else await p.keyboard.press('Escape')
      }
      await p.getByLabel('Pull before running').waitFor()
      assert.equal(await p.getByLabel('Pull before running').isChecked(), false)
      console.log('PASS  volume target, resource links, mobile image actions and pinned local Run')
      const movedTo = 'python:3.13-alpine'
      docker('tag', movedTo, tag)
      try {
        await go('update-center')
        await button('Refresh data').click()
        const versions = p.locator('.version-report tr').filter({ hasText: fixture })
        await versions.getByText('Recreate required', { exact: true }).waitFor()
        const cells = versions.locator('td')
        assert.equal(await cells.nth(1).getAttribute('title'), c.imageId)
        assert.equal(
          await cells.nth(2).getAttribute('title'),
          docker('image', 'inspect', movedTo, '--format', '{{.Id}}'),
        )
        assert.equal(docker('inspect', '--format', '{{.State.Pid}}', id), before)
        console.log('PASS  changed local tag detected without touching the running container')
      } finally {
        docker('tag', node, tag)
      }
      await go('host')
      await find('Build Cache').waitFor()
      await go('settings')
      await p.locator('.policy-summary').waitFor()
      await find('Offline backup').waitFor()
      await go('stacks/templates')
      await p.locator('.resource-page').waitFor()
      assert(!(await p.locator('.resource-page h1').innerText()).includes('unavailable'))
      await go('stacks/sources')
      await p.locator('.resource-page').waitFor()
      assert(!(await p.locator('.resource-page h1').innerText()).includes('unavailable'))
      console.log('PASS  host storage, policies, restore, templates and Git sources')
    }
    await go('stacks')
    await p.locator('.sidebar a[href="#/stacks"]').waitFor()
    const yaml = 'services:\n  web:\n    image: ' + tag + '\n    command: ["sleep","300"]'
    project = marker + '-stack'
    await call('deploy.save', { name: project, source: 'editor', yaml, createOnly: true })
    await p.evaluate(() => localStorage.setItem('zentauri-poll', '1'))
    await p.reload()
    await p.waitForSelector('.inventory')
    p.on('dialog', (dlg) => dlg.dismiss())
    await button('Refresh data').click()
    await p
      .locator('.stacks-list tr')
      .filter({ hasText: project })
      .getByRole('button', { name: 'Manage', exact: true })
      .click()
    const editor = p.locator('#compose-yaml')
    await editor.fill(yaml + '\n# unsaved changes')
    let busy = 0
    await p.route('**/api/action', async (route) => {
      if (route.request().postDataJSON().op !== 'snapshot') return route.continue()
      const response = await route.fetch()
      const payload = await response.json()
      if (!busy++)
        return route.fulfill({ response, json: { ...payload, deploymentBusy: true, deployments: [] } })
      await route.fulfill({ response })
    })
    for (let attempts = 0; busy < 2 && attempts < 70; attempts++) await p.waitForTimeout(250)
    assert(busy >= 2)
    assert((await editor.inputValue()).includes('unsaved changes'))
    await find('Unsaved changes').waitFor()
    await p.locator('.sidebar a[href="#/containers"]').click()
    await button('Stay').click()
    console.log('PASS  Stay after sidebar navigation')
    await p.evaluate(() => history.back())
    await button('Stay').click()
    assert((await editor.inputValue()).includes('unsaved changes'))
    console.log('PASS  Stay after browser Back')
    await p.locator('.sidebar a[href="#/containers"]').click()
    await button('Discard changes').click()
    await search.waitFor()
    console.log('PASS  real stack draft survives simulated busy snapshot, Stay and Discard')
    assert.deepEqual(errors, [])
  } catch (e) {
    if (p) {
      await shot('failure')
      console.log('Failed on', p.url().split('#')[1], await p.locator('h1:visible').allTextContents())
    }
    throw e
  } finally {
    if (p) await p.unrouteAll({ behavior: 'wait' }).catch(() => {})
    if (browser) await browser.close()
    if (server && server.exitCode === null) {
      server.kill('SIGTERM')
      await Promise.race([once(server, 'exit'), sleep(2000)])
    }
    if (project) {
      for (const cid of docker('ps', '-aq', '--filter', 'label=com.docker.compose.project=' + project)
        .split(/\s+/)
        .filter(Boolean))
        docker('rm', '-f', cid)
      for (const nid of docker(
        'network',
        'ls',
        '-q',
        '--filter',
        'label=com.docker.compose.project=' + project,
      )
        .split(/\s+/)
        .filter(Boolean))
        docker('network', 'rm', nid)
    }
    if (id) docker('rm', '-f', id)
    if (netId) docker('network', 'rm', netId)
    if (vol) docker('volume', 'rm', volume)
    if (built) docker('image', 'rm', tag)
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
test().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
