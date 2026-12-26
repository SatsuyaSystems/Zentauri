// Chromium regression for access, backups and isolated recovery.
// No connection to a live Docker daemon, identity provider, or storage service.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { execFileSync, spawn, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const assert = require('node:assert/strict')
const net = require('node:net')
const { once } = require('node:events')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const binary = path.resolve(process.argv[2] || 'target/debug/zentauri')
const scripts = path.resolve(__dirname)
const fixture = fs.mkdtempSync('/tmp/zt-access-ui-')
const secret = () => randomBytes(22).toString('hex')
const password = secret(),
  key = secret(),
  token = secret()
const originServer = async (data, maintenance) => {
  const sock = net.createServer()
  sock.listen(0, '127.0.0.1')
  await once(sock, 'listening')
  const address = '127.0.0.1:' + sock.address().port
  sock.close()
  const origin = 'http://' + address
  const env = {
    PATH: fixture + ':/usr/bin:/bin',
    HOME: fixture,
    TMPDIR: fixture,
    ZENTAURI_LOCAL_VAULT: '1',
    ZENTAURI_BIND: address,
    ZENTAURI_DATA: data,
    ZENTAURI_MAINTENANCE: maintenance ? '1' : '0',
    ZENTAURI_MONITOR_CONTEXTS: '',
    ZENTAURI_BACKUP_SCRIPT: path.join(scripts, 'config_backup.py'),
    DOCKER_HOST: 'unix:///absent',
    DOCKER_CONFIG: fixture + '/config',
  }
  const server = spawn(binary, [], { env, cwd: fixture, stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  server.stdout.on('data', (buf) => (output += buf))
  for (let i = 0; i < 100 && !output.includes('listening on ' + origin); i++) {
    if (server.exitCode !== null) break
    await sleep(100)
  }
  if (!output.includes('listening on ' + origin)) {
    server.kill()
    throw Error('Isolated server did not start')
  }
  return { server, origin, env }
}
async function stop(server) {
  if (server && server.exitCode === null) {
    const exited = once(server, 'exit')
    server.kill()
    await exited
  }
}
async function run() {
  let browser, server
  const data = fixture + '/data',
    restored = fixture + '/recovered'
  let p
  try {
    fs.symlinkSync(path.resolve('dist'), fixture + '/dist')
    fs.writeFileSync(
      fixture + '/docker',
      '#!/usr/bin/python3 -B\n' + fs.readFileSync(path.join(scripts, 'test_access_v1.py'), 'utf8'),
      { mode: 0o700 },
    )
    const first = await originServer(data, false)
    server = first.server
    const installation = fs.readFileSync(data + '/installation.key')
    assert.equal(installation.length, 32)
    assert.equal(fs.statSync(data + '/installation.key').mode & 0o777, 0o600)
    browser = await chromium.launch({ headless: true })
    const open = async (origin, setup) => {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 }, acceptDownloads: true })
      const api = async (route, body) => {
        const r = await ctx.request.post(origin + '/api/' + route, {
          headers: { Origin: origin, 'X-Zentauri': '1' },
          data: body,
        })
        if (!r.ok()) throw Error((body.op || route) + ' returned ' + r.status())
        return r.json()
      }
      await api('auth', {
        method: setup ? 'setup' : 'login',
        username: 'Owner',
        password,
        ...(setup ? { code: fs.readFileSync(data + '/setup-token', 'utf8').trim() } : {}),
      })
      return {
        page: await ctx.newPage(),
        call: (op, args = {}) => api('action', { op, context: 'default', args }),
      }
    }
    const firstSession = await open(first.origin, true)
    p = firstSession.page
    p.setDefaultTimeout(13000)
    const errors = []
    p.on('pageerror', (e) => errors.push(e.name))
    const button = (name) => p.getByRole('button', { name, exact: true })
    const route = (hash) => p.goto(first.origin + '/#/' + hash)
    const shot = async (n) => {
      if (process.env.ZENTAURI_SCREENSHOTS)
        await p.screenshot({ path: path.join(process.env.ZENTAURI_SCREENSHOTS, 'access-' + n + '.png') })
    }
    const checkWidth = async () => {
      for (const width of [320, 1366]) {
        await p.setViewportSize({ width, height: 850 })
        await p.waitForTimeout(100)
        assert(
          await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
          'Document overflow at ' + width + ' on ' + new URL(p.url()).hash,
        )
      }
    }
    const call = firstSession.call
    await call('registry.profileSave', {
      name: 'App',
      provider: 'ghcr',
      username: 'bot',
      host: 'ghcr.io',
      password: token,
      shared: true,
    })
    await call('deploy.credentialSave', {
      label: 'Test',
      repository: 'https://example.invalid/team/app.git',
      username: 'bot',
      token,
      shared: true,
    })
    await route('users-teams')
    await button('Add user').click()
    await p.waitForURL('**/#/users-teams/user/new')
    await p.getByLabel('Username', { exact: true }).fill('Alex')
    await p.locator('input[name=password]').fill(secret())
    assert.equal(await p.getByRole('dialog').count(), 0)
    await checkWidth()
    await button('Add user').click()
    await p.waitForURL('**/#/users-teams')
    await p.getByLabel('Share a resource').selectOption({ label: 'stack · site' })
    await p.locator('select[name="u.Alex"]').selectOption('operate')
    await button('Save resource grants').click()
    await p.getByText('Resource grants saved.').waitFor()
    await checkWidth()
    await shot('shares')
    await route('governance/new')
    await p.getByRole('heading', { name: 'New policy' }).waitFor()
    assert.equal(await p.getByRole('dialog').count(), 0)
    await checkWidth()
    await route('settings')
    await p.locator('summary').filter({ hasText: 'Session and Docker access policies' }).click()
    assert.equal(
      await p.locator('input[name=exec]').evaluate((el) => getComputedStyle(el.parentElement).flexDirection),
      'row',
    )
    await p.locator('input[name=minutes]').fill('90')
    await p.locator('input[name=exec]').uncheck()
    await button('Save access policies').click()
    await p.getByText('Security settings saved.').waitFor()
    assert.equal((await call('account.status')).exec, false)
    await checkWidth()
    await shot('security')
    console.log('PASS  user and governance routes, exact stack grants, independent session switches')
    await route('backups')
    await p.getByText('Installation key loaded', { exact: true }).waitFor()
    await p.locator('input[name=hours]').fill('24')
    await p.locator('input[name=keep]').fill('1')
    await button('Save schedule').click()
    await p.getByText('Local schedule saved.').waitFor()
    for (let n = 0; n < 2; n++) {
      await button('Back up now').click()
      await p.getByText('Encrypted snapshot saved on the server.').waitFor()
      await button('Export').waitFor()
    }
    const archives = fs.readdirSync(data + '/local-backups').filter((item) => item.endsWith('.ztv'))
    assert.equal(archives.length, 1)
    const raw = fs.readFileSync(data + '/local-backups/' + archives[0])
    assert(raw.toString('ascii', 0, 16).startsWith('ZENTAURI-VAULT-1'))
    await checkWidth()
    await shot('backups')
    await button('Export').click()
    const forms = p.locator('.backup-pair form')
    await forms.nth(0).locator('[name=passphrase]').fill(key)
    await forms.nth(0).locator('[name=repeat]').fill(key)
    const exportPromise = p.waitForEvent('download')
    await button('Download .ztb').click()
    const backup = await exportPromise
    assert(backup.suggestedFilename().endsWith('.ztb'))
    await backup.saveAs(fixture + '/copy.ztb')
    await checkWidth()
    await forms
      .nth(1)
      .locator('input[type=file]')
      .setInputFiles(fixture + '/copy.ztb')
    await forms.nth(1).locator('[name=passphrase]').fill(secret())
    await button('Verify and unlock').click()
    await p.locator('[role=alert]').first().waitFor()
    await forms.nth(1).locator('[name=passphrase]').fill(key)
    await forms.nth(1).locator('input[type=checkbox]').check()
    const unlock = p.waitForEvent('download')
    await button('Verify and unlock').click()
    const result = await unlock
    const filename = fixture + '/config.tar.gz'
    await result.saveAs(filename)
    await button('Recovery').click()
    await p.getByRole('heading', { name: 'Recovery checklist' }).waitFor()
    await checkWidth()
    assert.deepEqual(errors, [])
    console.log('PASS  encrypted snapshot retention, export download, wrong password refusal and file unlock')
    await p.context().close()
    await stop(server)
    server = null
    execFileSync('python3', ['-B', path.join(scripts, 'backup.py'), 'restore', filename, restored], {
      stdio: 'pipe',
    })
    for (const name of [
      'installation.key',
      'local-backup.json',
      'config-backup.json',
      'local-backups',
      'update-rules.json',
    ]) {
      assert(!fs.existsSync(restored + '/' + name))
    }
    assert(fs.existsSync(restored + '/vault.check'))
    assert(!fs.readFileSync(restored + '/registry-profiles.json').includes(token))
    for (const wrong of [false, true]) {
      if (wrong) fs.writeFileSync(restored + '/installation.key', randomBytes(32), { mode: 0o600 })
      const attempt = spawnSync(binary, [], {
        cwd: fixture,
        timeout: 7000,
        env: {
          ...first.env,
          ZENTAURI_BIND: '127.0.0.1:0',
          ZENTAURI_MAINTENANCE: '1',
          ZENTAURI_DATA: restored,
        },
      })
      assert(
        attempt.status !== 0 && attempt.status !== null,
        'Invalid installation key did not block startup',
      )
      if (!wrong) assert(!fs.existsSync(restored + '/installation.key'))
    }
    fs.writeFileSync(restored + '/installation.key', installation, { mode: 0o600 })
    const second = await originServer(restored, true)
    server = second.server
    const recovered = await open(second.origin, false)
    assert.equal((await recovered.call('registry.profiles')).profiles.length, 1)
    assert.equal((await recovered.call('account.status')).minutes, 90)
    assert.equal((await recovered.call('studio.status')).schedule.hours, 0)
    assert.equal((await recovered.call('resource.list')).shares.length, 1)
    const git = await recovered.call('deploy.credentials')
    assert(JSON.stringify(git).includes('Test') && !JSON.stringify(git).includes(token))
    console.log(
      'PASS  fail-closed missing and incorrect installation keys, isolated maintenance restore, encrypted accounts and inactive schedules',
    )
  } finally {
    await browser?.close()
    await stop(server)
    fs.rmSync(fixture, { recursive: true, force: true })
  }
}
run().catch((e) => {
  console.error(
    e.message.slice(0, 320),
    e.stack
      .split('\n')
      .filter((l) => l.includes(__filename))
      .slice(0, 2),
  )
  process.exitCode = 1
})
