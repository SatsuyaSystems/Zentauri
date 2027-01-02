// A temporary controller with a private catalog. This smoke test never deploys.
const { withController } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')
const { quickApps } = require('../web/quickInstall.ts')
async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  await withController(null, async ({ ctx, origin }) => {
    const page = await ctx.newPage()
    page.setDefaultTimeout(7500)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('**/api/action', (route) => {
      const { op, args } = route.request().postDataJSON()
      if (op === 'deploy.save' || op === 'sites.save' || (op === 'deploy.catalog' && args.url))
        return route.abort()
      return route.continue()
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    await page.goto(origin + '/#/app-store')
    await button('Customize WordPress').waitFor()
    assert.equal(await page.locator('[data-app]').count(), quickApps.length)
    await button('Customize WordPress').click()
    await page.getByText('mariadb:11.4', { exact: true }).waitFor()
    await page.getByRole('combobox', { name: 'Database' }).waitFor()
    for (const width of [1366, 390, 320]) {
      await page.setViewportSize({ width, height: 820 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    await button('All apps').click()
    await button('External catalog').click()
    const upload = page.locator('.qa-import input[type=file]')
    await upload.waitFor()
    await upload.setInputFiles({
      name: 'recipes.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          templates: [
            { type: 1, title: 'Example site', image: 'nginx:stable-alpine', ports: ['8181:80/tcp'] },
          ],
        }),
      ),
    })
    await button('Import JSON').click()
    await button('Configure').click()
    await page.locator('.qa-import input[type=checkbox]').check()
    await button('Review configuration').click()
    await page.waitForFunction(() =>
      [...document.querySelectorAll('textarea')].some((item) => item.value.includes('nginx:stable-alpine')),
    )
    assert.deepEqual(errors, [])
    console.log(
      'PASS  Built-in catalog, WordPress database settings, responsive layout and isolated JSON import to stack editor',
    )
  })
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
