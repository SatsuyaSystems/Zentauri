// Local only. Use cached nginx:stable-alpine, no production data, no registry writes.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { withController, docker, freePort, sleep } = require('./browser_controller.cjs')
const { bundles, composeBundle, customRecipe } = require('../web/marketplace.ts')
const name = 'zt-bundle-' + randomBytes(8).toString('hex')
const scoped = (kind) =>
  docker(
    kind,
    'ls',
    '-q',
    ...(kind === 'container' ? ['-a'] : []),
    '--filter',
    'label=com.docker.compose.project=' + name,
  )
    .split(/\s+/)
    .filter(Boolean)
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  for (const item of bundles) {
    const { yaml } = composeBundle(item, name, '/srv/zentauri/apps')
    execFileSync(
      'docker',
      ['compose', '--project-name', name, '--env-file', '/dev/null', '-f', '-', 'config', '--quiet'],
      {
        input: yaml,
        timeout: 14000,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          DB_PASSWORD: 'fixture',
          ADMIN_PASSWORD: 'fixture',
          DB_ROOT_PASSWORD: 'fixture',
          WEBUI_SECRET_KEY: 'fixture',
          RADIO_DEVICE: '/dev/ttyACM0',
        },
      },
    )
    console.log('PASS Compose validation', item.title)
  }
  const image = 'nginx:stable-alpine'
  docker('image', 'inspect', '--format', '{{.Id}}', image)
  const port = await freePort()
  const draft = composeBundle(
    customRecipe({ name: 'web', description: 'Temporary', image, target: 80, port, storage: '' }),
    name,
    '/srv/zentauri/apps',
  )
  const parsed = JSON.parse(draft.yaml)
  assert.deepEqual(parsed.services.web.ports, ['127.0.0.1:' + port + ':80'])
  assert(!parsed.services.web.volumes)
  parsed.services.web.pull_policy = 'never'
  parsed.services.web.restart = 'no'
  parsed.services.web.cpus = 0.2
  parsed.services.web.mem_limit = '96m'
  const request = {
    ...draft,
    yaml: JSON.stringify(parsed),
    source: 'editor',
    createOnly: true,
    expectedRevision: '',
  }
  try {
    await withController(null, async ({ ctx, origin }) => {
      const api = async (op, args) => {
        const res = await ctx.request.post(origin + '/api/action', {
          headers: { Origin: origin, 'X-Zentauri': '1' },
          data: { op, args, context: 'default' },
          timeout: 60000,
        })
        const data = await res.json()
        assert(res.ok(), op + ' / ' + (data.error || res.status()))
        return data
      }
      const plan = await api('deploy.preview', { ...request, action: 'save' })
      assert(plan.review && !plan.conflict)
      await api('deploy.save', { ...request, review: plan.review, removeOrphans: false })
      assert.equal(scoped('container').length, 1)
      const url = 'http://127.0.0.1:' + port + '/'
      for (let i = 0; i < 20; i++) {
        try {
          if ((await fetch(url)).status === 200) break
        } catch {}
        await sleep(200)
      }
      assert.equal((await fetch(url)).status, 200)
      const page = await ctx.newPage()
      await page.goto(origin + '/#/applications?app=project%3A' + name)
      await page.getByRole('heading', { name: 'Service logs' }).waitFor({ timeout: 15000 })
      await page.getByText('Review removal impact').click()
      await page.getByText(/1 service · /).waitFor()
      console.log('PASS custom template, actual loopback deployment, managed project and removal impact')
    })
  } finally {
    for (const kind of ['container', 'network'])
      for (const id of scoped(kind)) docker(kind, 'rm', ...(kind === 'container' ? ['-f'] : []), id)
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
