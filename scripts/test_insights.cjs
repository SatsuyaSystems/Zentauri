// Only random, local, disposable resources. No builder prune is performed.
const { withController, docker } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { randomBytes } = require('node:crypto')
const name = 'zt-guard-' + randomBytes(9).toString('hex')
const filter = 'label=com.docker.compose.project=' + name
const ids = (kind) =>
  docker(kind, 'ls', ...(kind === 'container' ? ['--all'] : []), '-q', '--filter', filter)
    .split('\n')
    .filter(Boolean)
const image = 'python:3.13-alpine@sha256:2dafa4c95926379dcc636436837cce19e084c7c42cf65f141e011529febca06e'
assert.match(process.argv[2], /^zentauri:[0-9.]+$/)
const temp = fs.mkdtempSync('/tmp/zt-readonly-')
const yaml = [
  'services:',
  '  api:',
  '    image: ' + image,
  '    pull_policy: never',
  '    network_mode: none',
  '    entrypoint: ["/bin/sh","-c","echo permission denied test-private-value; sleep 600"]',
  '    healthcheck: {disable: true}',
  '    stop_grace_period: 1s',
  '    volumes:',
  '      - ' + temp + ':/sample:ro',
  '      - files:/files',
  'volumes:',
  '  files: {}',
  '',
].join('\n')
async function run() {
  fs.writeFileSync(temp + '/sample', Buffer.alloc(16384))
  fs.chmodSync(temp, 0o755) // The helper deliberately has no DAC override.
  for (const kind of ['container', 'volume']) assert.deepEqual(ids(kind), [])
  try {
    await withController(null, async ({ ctx, origin }) => {
      const api = async (op, args = {}, expected = 200) => {
        const res = await ctx.request.post(origin + '/api/action', {
          headers: { Origin: origin, 'X-Zentauri': '1' },
          data: { op, args, context: 'default' },
          timeout: 140000,
        })
        const data = await res.json()
        assert.equal(res.status(), expected, op + ' ' + data.error)
        return data
      }
      async function deploy(args, status = 200) {
        const { review } = await api('deploy.preview', { ...args, action: 'save' })
        return api('deploy.save', { ...args, review }, status)
      }
      const stack = {
        source: 'editor',
        name,
        createOnly: true,
        yaml,
        pull: 'never',
        expectedRevision: '',
        safeUpdate: true,
      }
      await deploy(stack)
      const current = await api('deploy.details', { name })
      assert.equal(current.safeUpdate, true)
      const report = await api('inspector.measure', { path: '/etc' })
      const row = report.rows.find((r) => r.name === name + '-api-1')
      assert(row && row.writable >= 0)
      assert(row.mounts.find((m) => m.target === '/sample').size >= 16384)
      assert(!JSON.stringify(report).includes('test-private-value'))
      const id = row.id
      const diag = await api('inspector.diagnose', { id })
      assert(diag.checks.some((c) => c.title.includes('denied')))
      assert(!JSON.stringify(diag).includes('test-private-value'))
      assert((await api('inspector.history', { id, days: 1 })).disk.length > 0)
      assert.equal((await api('inspector.schedule', { enabled: true })).enabled, true)
      await api('inspector.schedule', { enabled: false })
      await api('inspector.diagnose', { id: 'invalid' }, 400)
      console.log(
        'PASS disk, named volumes, read-only bind sizing, checks without log leakage, history and schedule',
      )
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.setDefaultTimeout(20000)
      for (const [tab, text] of [
        ['storage', 'Container storage'],
        ['networks', 'Manage connections'],
        ['diagnose', 'Write or access denied'],
        ['history', 'Last writable size'],
      ]) {
        await page.goto(origin + '/#/insights?tab=' + tab + '&id=' + id)
        await page
          .getByText(text, { exact: tab !== 'diagnose' })
          .first()
          .waitFor()
        if (tab === 'storage') await page.locator('.ins-row summary').filter({ hasText: row.name }).click()
        for (const width of [1366, 390, 320]) {
          await page.setViewportSize({ width, height: 840 })
          assert(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            tab + ' ' + width,
          )
        }
      }
      await page.goto(origin + '/#/containers/export?id=' + id)
      await page.getByRole('button', { name: 'Open in stack editor' }).click()
      await page.waitForFunction(() =>
        [...document.querySelectorAll('textarea')].some(
          (e) => e.value.includes('services:') && e.value.includes('Review host paths'),
        ),
      )
      assert(!page.url().includes('services'))
      console.log('PASS generated Compose opens in the stack editor without URL data')
      assert.deepEqual(errors, [])
      await page.close()
      console.log('PASS four Insights views at 320, 390 and 1366 px')
      const failed = {
        ...stack,
        createOnly: false,
        expectedRevision: current.revision,
        yaml: yaml.replace('sleep 600', 'exit 42').replace('image: ' + image, 'image: nginx:stable-alpine'),
      }
      const attempt = await deploy(failed, 400)
      assert.match(attempt.error, /Previous images and configuration restored/)
      const after = ids('container')
      assert.equal(after.length, 1)
      assert.equal(
        docker('inspect', '--format', '{{.State.Running}} {{.Image}}', after[0]),
        'true ' + docker('image', 'inspect', '--format', '{{.Id}}', image),
      )
      assert.equal((await api('deploy.details', { name })).revision, current.revision)
      assert(
        (await api('storage.status')).archives.some(
          (a) => a.name === name + '_files' || a.volume === name + '_files',
        ),
      )
      console.log('PASS deliberate exit 42, Docker volume backup and automatic image and revision rollback')
    })
  } finally {
    for (const id of ids('container')) docker('rm', '-f', id)
    for (const volume of ids('volume')) if (volume === name + '_files') docker('volume', 'rm', volume)
    fs.rmSync(temp, { recursive: true })
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
