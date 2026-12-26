// An isolated agent behind an internal bridge. No agent port is published on the host.
const { withController, docker } = require('./browser_controller.cjs')
const { randomBytes } = require('node:crypto')
const assert = require('node:assert/strict')
const name = 'zt-agent-' + randomBytes(6).toString('hex')
const [controller, agentImage] = process.argv.slice(2)
async function run() {
  assert.match(controller, /^zentauri:[0-9.]+$/)
  assert.match(agentImage, /^zentauri-agent:[0-9.]+$/)
  docker('network', 'create', '--internal', name)
  try {
    await withController(null, async ({ ctx, origin, packaged }) => {
      docker('network', 'connect', name, packaged)
      const ip =
        docker('network', 'inspect', name, '--format={{(index .IPAM.Config 0).Gateway}}')
          .split('.')
          .slice(0, 3)
          .join('.') + '.10'
      const page = await ctx.newPage()
      const errors = []
      page.setDefaultTimeout(18000)
      page.on('pageerror', (e) => errors.push(e.message))
      const button = (text) => page.getByRole('button', { name: text, exact: true })
      const field = (text) => page.getByLabel(text, { exact: true })
      const layout = async (screen) => {
        for (const width of [320, 1366]) {
          await page.setViewportSize({ width, height: 900 })
          await page.evaluate(() => window.scrollTo(0, 0))
          await page.waitForTimeout(150)
          if (process.env.ZENTAURI_SCREENSHOTS)
            await page.screenshot({
              path: process.env.ZENTAURI_SCREENSHOTS + '/agent-' + screen + '-' + width + '.png',
              fullPage: true,
            })
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            screen + ' overflow at ' + width,
          )
        }
      }
      await page.route('**/api/action', async (route) => {
        if (route.request().postDataJSON().op !== 'snapshot') return route.continue()
        const result = await route.fetch()
        const body = await result.json()
        body.events = [
          {
            op: 'local.objects',
            user: 'test',
            success: false,
            time: Math.floor(Date.now() / 1000),
            target: '',
          },
        ]
        return route.fulfill({ response: result, json: body })
      })
      await page.goto(origin + '/#/dashboard')
      const event = page.locator('.recent .event')
      await event.waitFor()
      assert.ok(
        await event.evaluate(
          (el) =>
            el.clientHeight < 82 &&
            el.getBoundingClientRect().top -
              el.closest('.recent').querySelector('.panel-head').getBoundingClientRect().bottom <
              17,
        ),
      )
      console.log('PASS single recent activity top alignment')
      await page.unroute('**/api/action')
      await page.goto(origin + '/#/environments')
      await button('Add environment').click()
      await field('Environment name').fill(name)
      await field('Docker host IPv4').fill(ip)
      await layout('add')
      await button('Generate install command').click()
      const command = await page.locator('.agent-command pre').innerText()
      assert.ok(
        command.includes('-p ' + ip + ':9001:9001') &&
          command.includes(agentImage) &&
          !command.includes('PRIVATE KEY'),
      )
      const peer = command.match(/ZENTAURI_PEER=([a-zA-Z0-9+/=]+)/)[1]
      assert.ok(peer)
      await layout('install')
      await page.getByRole('link', { name: 'All environments', exact: true }).click()
      await page.getByRole('link', { name: 'Resume setup' }).click()
      assert.equal(await page.locator('.agent-command pre').innerText(), command)
      const agent = docker(
        'run',
        '--rm',
        '-d',
        '--pull=never',
        '--network',
        name,
        '--ip',
        ip,
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges:true',
        '--memory=192m',
        '--cpus=1',
        '--tmpfs',
        '/state:rw,nosuid,noexec,nodev,size=1m',
        '-v',
        '/var/run/docker.sock:/var/run/docker.sock',
        '-e',
        'ZENTAURI_HOST=' + ip,
        '-e',
        'ZENTAURI_PEER=' + peer,
        agentImage,
      )
      try {
        const code = docker('exec', agent, 'zentauri-agent', 'code')
        await field('Agent code').fill(code)
        await button('Verify & connect').click()
        await button('Disconnect').waitFor()
        await layout('linked')
        await page.getByRole('link', { name: 'View environments' }).click()
        const host = page.locator('.fleet-host').filter({ hasText: name })
        await host.locator('.fleet-values').waitFor()
        await layout('fleet')
        await host.getByRole('button', { name: 'Switch' }).click()
        await page.waitForURL('**/#/dashboard')
        await page.locator('.recent').waitFor()
        await page.goto(origin + '/#/environments')
        await page.locator('.agent-endpoint').click()
        await button('Disconnect').click()
        await field('Type ' + name + ' to confirm').fill(name)
        await button('Remove connection').click()
        await page.waitForURL('**/#/environments')
        const contexts = docker('exec', packaged, 'docker', 'context', 'ls', '--quiet').split('\n')
        assert.deepEqual(contexts, ['default'])
        assert.deepEqual(errors, [])
        console.log(
          'PASS agent prepare, resume, real TLS, connection, fleet health, dashboard, disconnect and responsive layout',
        )
      } finally {
        docker('rm', '-f', agent)
      }
    })
  } finally {
    docker('network', 'rm', name)
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
