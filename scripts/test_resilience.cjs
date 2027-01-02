// Paths and all mutable Docker resources belong only to this run.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { randomBytes } = require('node:crypto')
const { withController, docker } = require('./browser_controller.cjs')
const image = process.argv[2]
assert.match(image || '', /^zentauri:[a-z0-9.-]+$/)

withController(null, async ({ ctx, origin }) => {
  const page = await ctx.newPage()
  const errors = []
  page.setDefaultTimeout(20000)
  page.on('pageerror', (e) => errors.push(e.message))
  const root = fs.mkdtempSync('/tmp/zt-drive-')
  const folder = root + '/drive'
  fs.mkdirSync(folder)
  fs.writeFileSync(folder + '/a', 'sample')
  fs.writeFileSync(folder + '/b', 'sample')
  const name = 'zt-check-' + randomBytes(8).toString('hex')
  const request = async (op, args, success = true) => {
    const res = await ctx.request.post(origin + '/api/action', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { op, args, context: 'default' },
    })
    const result = await res.json()
    if (success) assert.equal(res.status(), 200, result.error)
    else assert.ok(!res.ok(), 'Expected rejected request')
    return result
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const layout = async () => {
    for (const width of [360, 1366]) {
      await page.setViewportSize({ width, height: 900 })
      await page.evaluate(() => document.fonts.ready)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      assert.ok(overflow <= 1, 'Layout overflow of ' + overflow + ' at ' + width)
    }
  }
  let id
  try {
    id = docker(
      'run',
      '--name',
      name,
      '--label',
      'io.zentauri.protected=false',
      '--network=none',
      '--init',
      '-d',
      '--pull=never',
      '--cpus=0.25',
      '--memory=128m',
      '--mount',
      'type=bind,src=' + folder + ',dst=/files,readonly',
      '--entrypoint=sleep',
      image,
      '3600',
    )
    await page.goto(origin + '/#/recovery?tab=storage&app=' + name)
    await page.getByLabel('Host folder', { exact: true }).fill(folder)
    await button('Check folder').click()
    await page.getByLabel('Type ' + folder + ' to confirm').fill(folder)
    await button('Protect location').click()
    await button('Verify').waitFor()
    await page.getByLabel('Compare duplicate files').check()
    await button('Measure folder').click()
    await page.getByText('Duplicate groups · 1', { exact: true }).waitFor()
    await layout()
    fs.renameSync(folder, root + '/original')
    await request('container.stop', { id })
    fs.mkdirSync(folder)
    const blocked = await request('container.start', { id }, false)
    assert.match(blocked.error, /storage identity|storage location/i)
    assert.equal(docker('inspect', '--format', '{{.State.Status}}', id), 'exited')
    fs.rmdirSync(folder)
    fs.renameSync(root + '/original', folder)
    await request('container.start', { id })
    assert.equal(docker('inspect', '--format', '{{.State.Status}}', id), 'running')
    await button('Applications').click()
    await button('Review application backup').click()
    await page.getByText('Backup plan', { exact: true }).waitFor()
    await layout()
    await button('Drills').click()
    await page.getByText('Drill history', { exact: true }).waitFor()
    await layout()
    await button('Repairs').click()
    await page.getByRole('combobox', { name: 'Container', exact: true }).selectOption(id)
    await page.getByLabel('Type ' + name + ' to confirm').fill(name)
    await button('Approve repair').click()
    await button('Review rule').waitFor()
    await layout()
    await button('Review rule').click()
    await page.getByLabel('Type ' + name + ' to confirm').fill(name)
    await button('Remove rule').click()
    await button('Review rule').waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
    console.log(
      'PASS Recovery coverage and review, drive registration, blocked start on changed identity, stop, recovery, opt-in rules, desktop and mobile layouts',
    )
  } finally {
    if (id) docker('rm', '-f', id)
    fs.rmSync(root, { recursive: true, force: true })
  }
}).catch((e) => {
  console.error(e)
  process.exitCode = 1
})
