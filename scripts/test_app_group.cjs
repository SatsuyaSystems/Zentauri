// Opt-in browser test. Only accepts two new, randomly named test stacks
// and verifies the absence of host mounts before allowing the API to run.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { withController, docker } = require('./browser_controller.cjs')
const prefix = 'ztgroup-' + randomBytes(8).toString('hex')
const scoped = (stack, kind) =>
  docker(
    kind,
    'ls',
    '-q',
    ...(kind === 'container' ? ['--all'] : []),
    '--filter',
    'label=com.docker.compose.project=' + stack,
  )
    .split('\n')
    .filter(Boolean)
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  await withController(null, async ({ ctx, origin }) => {
    const created = new Set()
    const save = []
    const page = await ctx.newPage()
    const button = (name) => page.getByRole('button', { name, exact: true })
    page.setDefaultTimeout(45000)
    const allowed = ['postgres:16-alpine', 'mariadb:11']
    for (const image of allowed) docker('image', 'inspect', '--format', '{{.Id}}', image)
    await page.route('**/api/action', (route) => {
      const { op, args } = route.request().postDataJSON()
      if (op === 'deploy.preview' || op === 'deploy.save') {
        const { name, yaml } = args
        const services = Object.values(JSON.parse(yaml).services)
        if (
          !name.startsWith(prefix + '-') ||
          !args.createOnly ||
          services.length !== 1 ||
          !allowed.includes(services[0].image) ||
          services[0].volumes?.length !== 1 ||
          services[0].volumes[0].type !== 'volume' ||
          !services[0].ports[0].startsWith('127.0.0.1:')
        )
          return route.abort()
        if (!created.has(name)) {
          if (
            created.size >= 2 ||
            ['container', 'network', 'volume'].some((kind) => scoped(name, kind).length)
          )
            return route.abort()
          created.add(name)
        }
        if (op === 'deploy.save') save.push(services[0].image)
      }
      return route.continue()
    })
    try {
      await page.goto(origin + '/#/app-store')
      await button('App groups').click()
      for (const name of ['PostgreSQL', 'MariaDB']) await page.getByLabel(name, { exact: true }).check()
      await page.getByLabel('Stack prefix (optional)').fill(prefix)
      await page.getByRole('combobox', { name: 'Storage' }).selectOption('volume')
      await button('Review group').click()
      await button('Deploy group').click()
      await page.getByText('Group deployed.', { exact: true }).waitFor()
      assert.deepEqual(save, allowed)
      for (const name of created) {
        assert.equal(scoped(name, 'container').length, 1)
        assert.equal(scoped(name, 'volume').length, 1)
      }
      console.log('PASS  Two independent groups of services created in order with isolated storage')
    } finally {
      await page.close()
      for (const name of created)
        for (const kind of ['container', 'network', 'volume']) {
          for (const id of scoped(name, kind)) docker(kind, 'rm', ...(kind === 'container' ? ['-f'] : []), id)
          assert.deepEqual(scoped(name, kind), [])
        }
    }
  })
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
