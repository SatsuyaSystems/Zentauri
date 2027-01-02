// Import only. The temporary directory and its files belong solely to this test.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { withController } = require('./browser_controller.cjs')
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  const fixture = fs.mkdtempSync('/tmp/zentauri-projects-')
  const yaml = 'services:\n  fixture:\n    image: nginx:stable-alpine\n'
  try {
    fs.chmodSync(fixture, 0o755)
    fs.mkdirSync(fixture + '/sites')
    fs.writeFileSync(fixture + '/sites/compose.yaml', yaml)
    fs.writeFileSync(fixture + '/sites/notes.txt', 'No YAML here')
    fs.symlinkSync('compose.yaml', fixture + '/sites/link.yml')
    await withController(
      fixture,
      async ({ ctx, origin }) => {
        const host = (args) =>
          ctx.request.post(origin + '/api/action', {
            headers: { Origin: origin, 'X-Zentauri': '1' },
            data: { op: 'studio.host', context: 'default', args },
          })
        const listed = await host({ task: 'list', path: 'sites' })
        assert.equal(listed.ok(), true, listed.ok() ? undefined : await listed.text())
        const { entries } = await listed.json()
        const link = entries.find((item) => item.name === 'link.yml')
        assert.equal(
          (await host({ task: 'read', path: 'sites/link.yml', revision: link.revision })).ok(),
          false,
        )
        assert.equal(
          (await host({ task: 'read', path: 'sites/compose.yaml', revision: 'stale' })).ok(),
          false,
        )
        assert.equal((await host({ task: 'mkdir', path: 'new-folder' })).ok(), false)
        const page = await ctx.newPage()
        page.setDefaultTimeout(12500)
        await page.route('**/api/action', (route) => {
          if (route.request().postDataJSON().op === 'deploy.save') return route.abort()
          return route.continue()
        })
        const button = (name) => page.getByRole('button', { name, exact: true })
        await page.goto(origin + '/#/app-store')
        for (const step of ['Import configuration', 'From host', 'sites', 'compose.yaml'])
          await button(step).click()
        for (const hidden of ['notes.txt', 'link.yml']) assert.equal(await button(hidden).count(), 0)
        const editor = page.locator('.qa-pro textarea')
        await editor.waitFor()
        assert.equal(await editor.inputValue(), yaml)
        assert.equal(await button('Stack editor').isDisabled(), true)
        await page.locator('.qa-pro input[type=checkbox]').check()
        await button('Stack editor').click()
        await page.waitForFunction(
          (text) =>
            !document.querySelector('.qa-pro') &&
            [...document.querySelectorAll('textarea')].some((field) => field.value === text),
          yaml,
        )
        assert.equal(fs.readFileSync(fixture + '/sites/compose.yaml', 'utf8'), yaml)
        console.log(
          'PASS  Read-only host import, YAML filtering, link and stale revision rejection, reviewed stack editor handoff',
        )
      },
      { projectFixture: true },
    )
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true })
  }
}
run().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
