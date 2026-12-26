// Opt-in local test. Only use the private test controller and our own labeled bridge.
const { withController, docker } = require('./browser_controller.cjs')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const name = 'zt-point-' + randomBytes(8).toString('hex')
const label = 'io.zentauri.ui-test=' + name

async function run() {
  assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
  const network = docker('network', 'create', '--label', label, name)
  try {
    await withController(null, async ({ ctx, origin }) => {
      const page = await ctx.newPage()
      page.setDefaultTimeout(15000)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      const button = (name) => page.getByRole('button', { name, exact: true })
      const option = (title) => page.locator('.rp-option').filter({ hasText: title }).getByRole('checkbox')
      const status = async (message) => {
        await page.locator('.rp-status').filter({ hasText: message }).waitFor()
      }
      const layout = async (screen) => {
        for (const width of [320, 1366]) {
          await page.setViewportSize({ width, height: 900 })
          await page.waitForTimeout(150)
          assert.ok(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
            screen + ' overflows at ' + width,
          )
          if (process.env.ZENTAURI_SCREENSHOTS)
            await page.screenshot({
              path: process.env.ZENTAURI_SCREENSHOTS + '/backup-' + screen + '-' + width + '.png',
              fullPage: true,
            })
        }
      }
      try {
        await page.goto(origin + '/#/backups')
        await button('New backup').click()
        await page.getByLabel('Backup name', { exact: true }).fill('Integration test')
        await option(name).check()
        await option('Settings, accounts').check()
        await layout('select')
        await button('Review backup').click()
        await page.getByText('2 selected', { exact: true }).waitFor()
        await button('Create backup').click()
        await status('Saved 2 resources')
        await button('Verify').waitFor()
        await layout('history')
        await button('Verify').click()
        await button('Review verification').click()
        await button('Verify checksums').click()
        await status('checksums verified')
        docker('network', 'rm', network)
        await button('Restore').click()
        await option(name).check()
        await button('Review rollback').click()
        await page.getByLabel('Type RESTORE to confirm').fill('RESTORE')
        await layout('review')
        await button('Restore selected').click()
        await status('Selected resources restored')
        assert.equal(
          docker('network', 'inspect', '--format', '{{index .Labels "io.zentauri.ui-test"}}', name),
          name,
        )
        await button('Restore').click()
        await option('Settings, accounts').check()
        await button('Review rollback').click()
        await page.getByLabel('Type RESTORE to confirm').fill('RESTORE')
        await button('Restore selected').click()
        await status('Controller staged')
        await button('Configuration').click()
        await button('Local snapshots').waitFor()
        assert.deepEqual(errors, [])
        console.log(
          'PASS combo, verify, selected network recovery, controller stage, configuration and responsive layout',
        )
      } catch (error) {
        console.log('Application warning:', await page.locator('.rp .error').allTextContents())
        throw error
      }
    })
  } finally {
    const created = docker('network', 'ls', '--filter', 'label=' + label, '-q')
    if (created) docker('network', 'rm', created)
  }
}
run().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
