// Opt-in local test. Isolated controller state, synthetic model and uniquely labeled disposable images.
const { withController, docker, sleep } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const repo = 'zt-six-' + randomBytes(7).toString('hex')
const images = new Map()
const label = 'io.zentauri.ui-test'
const fixture = `from http.server import BaseHTTPRequestHandler,HTTPServer
import json
class Server(BaseHTTPRequestHandler):
 def send(self,o):
  self.send_response(200)
  self.end_headers()
  self.wfile.write(json.dumps(o).encode())
 def do_GET(self):
  assert self.path=='/api/tags'
  self.send({'models':[{'name':'fake:1'},{'name':'fake:cloud'}]})
 def do_POST(self):
  assert self.path=='/api/chat'
  body=json.loads(self.rfile.read(int(self.headers['content-length'])))
  assert not body['stream'] and body['model']=='fake:1'
  msg=json.loads(body['messages'][1]['content'])
  assert sorted(msg['context'])==['state_exit_oom_restarts_bytes_nanocpus','symptoms']
  self.send({'message':{'content':json.dumps({'reply':'Synthetic reply','recipe':{'name':'web','image':'nginx:stable-alpine','description':'fixture','target':80,'port':8080,'storage':''}})}})
HTTPServer(('127.0.0.1',11434),Server).serve_forever()`
function create(tag) {
  const name = repo + ':' + tag
  execFileSync(
    'docker',
    [
      '--context',
      'default',
      'import',
      '--change',
      'LABEL ' + label + '=' + repo,
      '--change',
      'LABEL version=' + tag,
      '-',
      name,
    ],
    { input: Buffer.alloc(10240) },
  )
  const id = docker('image', 'inspect', '--format', '{{.Id}}', name)
  assert.match(id, /^sha256:[a-f0-9]{64}$/)
  images.set(name, id)
  return id
}
async function test({ ctx, origin, packaged }) {
  const headers = { Origin: origin, 'X-Zentauri': '1' }
  async function api(op, args = {}, code = 200) {
    const r = await ctx.request.post(origin + '/api/action', {
      headers,
      data: { context: 'default', op, args },
    })
    const body = await r.json()
    assert.equal(r.status(), code, op + ' ' + (body.error || ''))
    return body
  }
  docker('exec', '-d', packaged, 'python3', '-c', fixture)
  await sleep(350)
  assert.deepEqual(await api('assist6.models'), ['fake:1'])
  const ask = { model: 'fake:1', question: 'Explain a restart', container: packaged, confirm: 'LOCAL' }
  assert.equal((await api('assist6.ask', ask)).reply, 'Synthetic reply')
  await api('assist6.ask', { ...ask, question: 'password=synthetic' }, 400)
  await api(
    'assist6.save',
    {
      version: 0,
      cards: [{ title: 'Blocked', kind: 'script', enabled: true, recipe: null }],
      confirm: 'SAVE',
    },
    400,
  )
  console.log('PASS local model fixture, bounded context, blocked credential and invalid card')
  const id = create('1.0')
  create('1.1')
  create('1.10')
  const get = () => api('clean6.status')
  const before = await get()
  assert.equal(before.items.find((i) => i.id === id)?.newer, 2)
  const policy = { keep: 2, days: 10, threshold: 0, enabled: true, pinned: [id], repositories: [repo] }
  const save = { policy, revision: before.policy.revision, confirm: 'ENABLE' }
  await api('clean6.save', { ...save, confirm: '' }, 400)
  await api('clean6.save', save)
  await api('clean6.save', save, 400)
  const after = await get()
  const item = after.items.find((i) => i.id === id)
  assert.equal(item.pinned, true)
  const remove = {
    revision: after.policy.revision,
    items: [{ id, names: [repo + ':1.0'] }],
    confirm: 'REMOVE',
  }
  await api('clean6.apply', remove, 400)
  await api('clean6.save', { ...save, revision: after.policy.revision, policy: { ...policy, pinned: [] } })
  const now = await get()
  assert.equal(now.items.find((i) => i.id === id).eligible, true)
  assert.equal(now.items.find((i) => i.id === images.get(repo + ':1.1')).eligible, false)
  remove.revision = now.policy.revision
  await api('clean6.apply', { ...remove, items: [{ id, names: [repo + ':changed'] }] }, 400)
  await api('clean6.apply', remove)
  assert.equal(docker('image', 'ls', '--quiet', repo + ':1.0'), '')
  images.delete(repo + ':1.0')
  console.log('PASS protected IDs, retention, stale revision, wrong tags and non-forced image removal')
  const errors = []
  for (const width of [1440, 390]) {
    const page = await ctx.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(12500)
    await page.setViewportSize({ width, height: 900 })
    const go = async (route) => {
      await page.goto(origin + '/#/' + route)
    }
    const button = (name) => page.getByRole('button', { name, exact: true }).first()
    async function view(name) {
      await page.waitForTimeout(140)
      if (process.env.ZENTAURI_SCREENSHOTS)
        await page.screenshot({ path: process.env.ZENTAURI_SCREENSHOTS + '/' + name + width + '.png' })
      assert(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        name + ' overflow at ' + width,
      )
    }
    await go('storage-cleaner')
    await page.getByText('Version retention', { exact: true }).first().waitFor()
    await page.getByPlaceholder('Filter images').fill(repo)
    await page
      .getByText(repo + ':1.1', { exact: true })
      .first()
      .waitFor()
    await view('cleaner')
    await go('zentauri-ai')
    await button('Load local models').click()
    await button('Ask local model').waitFor()
    await page
      .getByPlaceholder(/^docker run/)
      .fill('docker run --name demo -p 127.0.0.1:8080:80 nginx:stable-alpine')
    await button('Convert command').click()
    await button('Open stack editor').waitFor()
    await view('assistant')
    await button('Open stack editor').click()
    await button('Visual builder').click()
    await button('redis:7-alpine').click()
    await page.getByLabel('Other service').selectOption('demo')
    await button('Connect services').click()
    assert.match(await page.locator('#compose-yaml').inputValue(), /depends_on/)
    await view('composer')
    await button('Undo diagram change').click()
    assert.doesNotMatch(await page.locator('#compose-yaml').inputValue(), /depends_on/)
    await button('Cancel').click()
    await button('Discard changes').click()
    await page.waitForFunction(() => !location.hash.startsWith('#/stacks/deploy'))
    await go('extensions')
    await button('Container state').click()
    await page.getByRole('checkbox', { name: 'Enable', exact: true }).last().check()
    await button('Save extensions').click()
    await page.getByText('Saved local extensions.', { exact: true }).waitFor()
    await view('extensions')
    await go('images')
    await page.locator('.inventory-resources tbody tr').first().waitFor()
    if (width === 390) {
      await view('mobile-inventory')
      assert.equal(await page.locator('.inventory-resources thead').isVisible(), false)
    } else {
      await page.locator('.six-drag').first().waitFor()
      const heads = () => page.locator('thead th').allTextContents()
      const old = await heads()
      await page.locator('.six-drag').first().press('ArrowRight')
      assert.notDeepEqual(await heads(), old)
      await page.evaluate(() => {
        window.liveTest = new EventSource('/api/live')
        window.liveTest.onmessage = (e) => (window.received = e.data)
      })
      await page.waitForFunction(() => window.liveTest.readyState === 1)
      create('2.0')
      await page.waitForFunction(() => window.received === 'refresh')
      await page.evaluate(() => window.liveTest.close())
      await page.reload()
      const checks = page.locator('.inventory-resources tbody input[aria-label^="Select ' + repo + '"]')
      await checks.nth(2).waitFor()
      await checks.first().click()
      await checks.nth(2).click({ modifiers: ['Shift'] })
      assert.equal(await checks.evaluateAll((boxes) => boxes.filter((box) => box.checked).length), 3)
      await go('settings')
      await page.getByLabel('Simple sidebar', { exact: true }).check()
      await page.getByLabel('Higher contrast', { exact: true }).check()
      await page.getByText('Keyboard shortcuts', { exact: true }).first().click()
      const shortcuts = page
        .locator('section')
        .filter({ has: page.getByRole('heading', { name: 'Workspace preferences' }) })
        .last()
      await shortcuts.locator('label').filter({ hasText: 'Containers' }).locator('select').selectOption('q')
      await page.reload()
      await page.waitForFunction(() => document.documentElement.dataset.contrast === 'high')
      assert.equal(await page.locator('aside a[href="#/extensions"]').count(), 0)
      await page.keyboard.press('Alt+q')
      await page.waitForFunction(() => location.hash === '#/containers')
      console.log('PASS Shift range, persisted contrast, reduced navigation and shortcut remapping')
    }
    await page.close()
  }
  assert.deepEqual(errors, [])
  console.log('PASS desktop/mobile cleanup, assistant, editor, undo, cards, column controls and Docker SSE')
}
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  try {
    await withController(null, test, { modelFixture: true })
  } finally {
    for (const [name, id] of images) {
      const meta = JSON.parse(docker('image', 'inspect', name))[0]
      assert.equal(meta.Id, id)
      assert.equal(meta.Config.Labels[label], repo)
      docker('image', 'rm', '--no-prune', name)
    }
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
