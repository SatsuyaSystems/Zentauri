// Packaged controller only. Archives remain in the disposable controller's tmpfs.
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const { withController } = require('./browser_controller.cjs')

assert.match(process.argv[2] || '', /^zentauri:[a-z0-9.-]+$/)
withController(null, async ({ ctx, origin }) => {
  const page = await ctx.newPage()
  const errors = []
  page.setDefaultTimeout(30000)
  page.on('pageerror', (e) => errors.push(e.message))
  const panel = page.locator('.archive-center')
  const button = (name) => panel.getByRole('button', { name, exact: true })
  const status = (text) => panel.locator('[role=status]').filter({ hasText: text }).waitFor()
  const secret = randomBytes(18).toString('hex')
  const layout = async () => {
    for (const width of [320, 1366]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => document.fonts.ready)
      const overflow = await panel.evaluate((el) =>
        Math.max(
          document.documentElement.scrollWidth - window.innerWidth,
          ...[el, ...el.querySelectorAll('.panel')].map((e) => e.scrollWidth - e.clientWidth),
        ),
      )
      assert.ok(overflow <= 1, 'Archive panel overflowed by ' + overflow + ' at ' + width)
    }
  }
  try {
    await page.goto(origin + '/#/backups')
    await page.getByRole('button', { name: 'Incremental archives' }).click()
    const replica = randomBytes(18).toString('hex')
    await button('Create new repository').click()
    await panel.getByLabel('Repository name').fill('replica')
    await panel.getByLabel('Passphrase', { exact: true }).fill(replica)
    await panel.getByLabel('Repeat passphrase').fill(replica)
    await button('Initialize repository').click()
    await status('Encrypted repository initialized')
    await button('Close repository').click()
    await button('Create new repository').click()
    await panel.getByLabel('Repository name').fill('primary')
    await panel.getByLabel('Passphrase', { exact: true }).fill(secret)
    await panel.getByLabel('Repeat passphrase').fill(secret)
    await layout()
    await button('Initialize repository').click()
    await status('Encrypted repository initialized')
    await button('Save snapshot').waitFor()
    assert.ok(await button('Save snapshot').isDisabled())
    await panel.getByLabel(/Automatically test this snapshot/).check()
    await panel.getByLabel(/Include the installation key/).check()
    await button('Save snapshot').click()
    await status('Automatic restore test passed')
    await panel.locator('summary').filter({ hasText: 'Copy to another encrypted repository' }).click()
    await panel.getByLabel('Destination passphrase').fill(replica)
    await button('Copy snapshot').click()
    await status('Snapshot copied into the second encrypted repository')
    assert.equal(await panel.getByLabel('Destination passphrase').inputValue(), '')
    await panel.locator('summary').filter({ hasText: 'Snapshot retention' }).click()
    await button('Preview retention').click()
    await panel.getByText('Keep 1 · Remove 0').waitFor()
    await layout()
    await button('Test restore').click()
    await status('Isolated controller state check passed')
    await panel.getByLabel('Find a single file').fill('access.json')
    await button('Browse files').click()
    await panel.getByText('/controller/access.json', { exact: true }).waitFor()
    assert.ok(await button('Extract').isDisabled())
    await panel.getByLabel(/I understand extracted files/).check()
    await button('Extract').click()
    await status('File extracted to a private folder')
    await layout()
    await panel.getByLabel(/I understand extracted files/).check()
    await button('Stage full recovery').click()
    await status('Recovery files staged')
    await button('Close repository').click()
    assert.equal(await panel.getByLabel('Passphrase', { exact: true }).inputValue(), '')
    assert.deepEqual(errors, [])
    console.log(
      'PASS packaged encrypted archive UI, replica, retention preview, timeline, isolated probe, file and full recovery, responsive layout.',
    )
  } catch (error) {
    console.error(await panel.locator('[role=status],[role=alert]').allTextContents())
    throw error
  }
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
