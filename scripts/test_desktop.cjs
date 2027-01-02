// Opt-in packaged-controller test. All UI state lives in a disposable browser
// profile. Only the two labeled containers below are ever selected or opened.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const path = require('node:path')
const { withController, docker } = require('./browser_controller.cjs')

assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
const python =
  process.env.ZENTAURI_DESKTOP_IMAGE ||
  'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
const key = 'zt-desk-' + randomBytes(6).toString('hex')
const label = 'io.zentauri.ui-test=' + key
const web = key + '-web',
  second = key + '-other',
  folder = 'Fixture ' + key
const flags = [
  '--pull=never',
  '--cpus=0.25',
  '--memory=128m',
  '--pids-limit=32',
  '--label',
  label,
  '--security-opt=no-new-privileges:true',
  '--cap-drop=ALL',
]
let firstId, secondId, endpoint
function setup() {
  firstId = docker(
    'run',
    '-d',
    ...flags,
    '--name',
    web,
    '--publish',
    '127.0.0.1::8080',
    python,
    'python3',
    '-u',
    '-c',
    'import http.server,os,socketserver,tempfile; os.chdir(tempfile.mkdtemp()); open("index.html","w").write("fixture-ready"); print("web-ready"); socketserver.TCPServer(("0.0.0.0",8080),http.server.SimpleHTTPRequestHandler).serve_forever()',
  )
  const address = docker('port', firstId, '8080/tcp')
  assert.match(address, /^127\.0\.0\.1:\d+$/)
  endpoint = 'http://' + address + '/'
  secondId = docker(
    'run',
    '-d',
    ...flags,
    '--name',
    second,
    '--network=none',
    python,
    'python3',
    '-u',
    '-c',
    'import time; print("peer-ready"); time.sleep(360)',
  )
}
function clean() {
  for (const id of [secondId, firstId]) {
    if (!id) continue
    const owner = docker(
      'container',
      'inspect',
      '--format',
      '{{index .Config.Labels "io.zentauri.ui-test"}}',
      id,
    )
    assert.equal(owner, key)
    docker('rm', '-f', id)
  }
}

async function test({ ctx, origin }) {
  const page = await ctx.newPage()
  const errors = []
  page.setDefaultTimeout(12500)
  page.on('pageerror', (err) => errors.push(err.message))
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const side = async (name) => {
    await page
      .locator('.sidebar a')
      .filter({ hasText: new RegExp('^' + name + '$') })
      .first()
      .click()
  }
  const shortcut = async (name, next) => {
    await page.keyboard.press('Control+k')
    const input = page.locator('dialog input').first()
    await input.fill(name)
    await page.locator('.palette').getByText(name, { exact: true }).first().waitFor()
    if (next) {
      await input.press('ArrowDown')
      await page.locator('.palette .active').getByText(next, { exact: true }).waitFor()
    }
    await input.press('Enter')
    await page.locator('dialog').waitFor({ state: 'hidden' })
  }
  const layout = async (name) => {
    for (const width of [320, 390, 1366]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => document.fonts.ready)
      const overflow = await page.evaluate(() =>
        Math.max(
          document.documentElement.scrollWidth - window.innerWidth,
          ...[...document.querySelectorAll('.launch-grid article,.dashboard-widget-row,.dock-bar')].map(
            (e) => e.scrollWidth - e.clientWidth,
          ),
        ),
      )
      assert.ok(overflow <= 1, name + ' overflowed by ' + overflow + ' at ' + width)
    }
  }
  await page.goto(origin + '/#/launcher')
  const launch = page.locator('.launch')
  const search = launch.getByRole('searchbox', { name: 'Search apps' })
  await search.fill(key)
  const card = launch.locator('article').filter({ has: page.getByRole('link', { name: web, exact: true }) })
  const automatic = card.locator('.launch-url')
  await automatic.waitFor()
  assert.equal(await automatic.getAttribute('href'), endpoint)
  assert.equal(await (await ctx.request.get(endpoint)).text(), 'fixture-ready')
  await button('Pin ' + web, card).click()
  await button('Favorites', launch).click()
  assert.equal(await launch.locator('article').count(), 1)
  await button('Customize ' + web, card).click()
  await card.getByLabel('Folder').fill(folder)
  await card.getByLabel('Web address').fill(endpoint + '?unsupported=1')
  await button('Save', card).click()
  await card.getByRole('alert').waitFor()
  await card.getByLabel('Web address').fill(endpoint + 'index.html')
  await card
    .getByLabel('Custom icon')
    .setInputFiles({ name: 'oversize.png', mimeType: 'image/png', buffer: Buffer.alloc(65537) })
  await card.getByRole('alert').filter({ hasText: '64 KiB' }).waitFor()
  await card.getByLabel('Custom icon').setInputFiles(path.join(__dirname, '..', 'public', 'app-icon-180.png'))
  await card.locator('img[src^="data:image/png"]').waitFor()
  await layout('Launcher editor')
  await button('Save', card).click()
  await launch.getByRole('heading', { name: folder, exact: true }).waitFor()
  await layout('Launcher')
  await page.reload()
  await search.fill(folder)
  await card.locator('img[src^="data:image/png"]').waitFor()
  assert.equal(await launch.locator('article').count(), 1)
  assert.equal(await automatic.getAttribute('href'), endpoint + 'index.html')
  assert.equal(await button('Pin ' + web, card).getAttribute('aria-pressed'), 'true')
  console.log('PASS automatic launcher URL, custom folder, favorites, URL validation, icon and persistence.')

  await card.getByRole('link', { name: web, exact: true }).click()
  const tabs = page.getByRole('navigation', { name: 'Open containers' })
  const tab = (name) => tabs.getByRole('link', { name, exact: true })
  await tab(web).waitFor()
  await shortcut(second)
  await tab(second).waitFor()
  assert.equal(await tabs.getByRole('link').count(), 2)
  await shortcut(web, 'Logs · ' + web)
  await page.waitForFunction((id) => location.hash.includes(id) && /logs/i.test(location.hash), firstId)
  await layout('Container tabs')
  await tab(second).click()
  await page.waitForFunction((id) => location.hash.includes(id), secondId)
  await button('Close ' + second, tabs).click()
  await page.waitForFunction((id) => location.hash.includes(id), firstId)
  await tabs.locator('a[aria-current=page]').filter({ hasText: web }).waitFor()
  assert.equal(await tab(web).getAttribute('aria-current'), 'page')
  await shortcut('Log explorer')
  await page.locator('.workbench .tool-logs').waitFor()
  await tab(web).click()
  await page.waitForFunction((id) => location.hash.includes(id), firstId)
  console.log(
    'PASS keyboard search, container log shortcut, Workbench shortcut, tab switching and previous-tab fallback.',
  )

  const socketEvents = []
  page.on('websocket', (ws) => {
    if (new URL(ws.url()).pathname === '/api/terminal') socketEvents.push(ws)
  })
  await button('Docked terminal').click()
  const dock = page.getByRole('region', { name: 'Docked terminal' })
  const target = dock.getByLabel('Terminal container')
  await target.waitFor()
  assert.equal(await target.inputValue(), firstId)
  assert.equal(socketEvents.length, 0)
  await button('Connect', dock).click()
  await dock.getByText('Connected', { exact: true }).waitFor()
  const type = async (line) => {
    await dock.locator('.xterm-helper-textarea').focus()
    await page.keyboard.type(line)
    await page.keyboard.press('Enter')
  }
  await type('ZT_DESKTOP=' + key)
  await button('Minimize terminal', dock).click()
  await side('Launcher')
  await launch.waitFor()
  await button('Expand terminal', dock).click()
  await dock.getByText('Connected', { exact: true }).waitFor()
  await type('printf %s "$ZT_DESKTOP" > /tmp/desktop-proof')
  const proof = docker(
    'exec',
    firstId,
    'python3',
    '-c',
    'from pathlib import Path\nimport time\np=Path("/tmp/desktop-proof")\nfor _ in range(50):\n if p.exists() and p.stat().st_size: break\n time.sleep(.1)\nprint(p.read_text() if p.exists() else "")',
  )
  assert.equal(proof, key)
  assert.equal(socketEvents.length, 1)
  assert.ok(!socketEvents[0].isClosed())
  await layout('Docked terminal')
  await button('Disconnect', dock).click()
  await button('Close terminal', dock).click()
  await dock.waitFor({ state: 'hidden' })
  await button('Close ' + web, tabs).click()
  await tabs.waitFor({ state: 'hidden' })
  console.log(
    'PASS explicit docked shell, shell variable retained across navigation and minimize, disconnect and close.',
  )

  await side('Dashboard')
  const editor = page.getByRole('region', { name: 'Dashboard widgets' })
  const group = (name) => editor.getByRole('group', { name, exact: true })
  const order = () => editor.locator('.dashboard-widget-title').allTextContents()
  await button('Customize dashboard').click()
  await editor.waitFor()
  const initial = await order()
  assert.ok(initial.length >= 3)
  await button('Move down', group(initial[0])).click()
  assert.equal((await order())[1], initial[0])
  await button('Hide', group(initial[0])).click()
  await button('Show', group(initial[0])).waitFor()
  await layout('Dashboard editor')
  await button('Done').click()
  await page.reload()
  await button('Customize dashboard').click()
  await button('Show', group(initial[0])).waitFor()
  assert.equal((await order())[1], initial[0])
  await button('Reset layout', editor).click()
  assert.deepEqual(await order(), initial)
  await button('Hide', group(initial[0])).waitFor()
  await button('Done').click()
  console.log('PASS dashboard widget ordering, visibility, persistence and reset.')

  await side('Settings')
  const language = page
    .locator('select')
    .filter({ has: page.locator('option[value="de"]') })
    .first()
  await language.selectOption('de')
  await page.locator('html[lang=de]').waitFor()
  await page.getByRole('heading', { name: 'Einstellungen', exact: true }).first().waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('zentauri-lang')), 'de')
  await layout('German settings')
  await side('App-Starter')
  await launch.getByRole('searchbox').fill(folder)
  await button('Anpassen ' + web, card).waitFor()
  await card.locator('img[src^="data:image/png"]').waitFor()
  await side('Einstellungen')
  await language.selectOption('en')
  await page.locator('html[lang=en]').waitFor()
  await page.getByRole('heading', { name: 'Settings', exact: true }).first().waitFor()
  assert.deepEqual(errors, [])
  console.log('PASS English → German → English language switch.')
}
async function run() {
  try {
    setup()
    await withController(null, test)
  } finally {
    clean()
  }
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
