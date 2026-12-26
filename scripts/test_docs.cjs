// Opt-in check of every published guide in the packaged app's demo workspace.
// No access to Docker or persistent host state inside the temporary server.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const docker = (...args) =>
  execFileSync('docker', ['--context', 'default', ...args], { encoding: 'utf8', timeout: 45000 }).trim()
async function test() {
  const image = process.argv[2]
  assert.match(image || '', /^zentauri:[a-z0-9.-]+$/)
  const server = docker(
    'run',
    '--rm',
    '--pull=never',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--read-only',
    '--tmpfs',
    '/data:rw,noexec,nosuid,nodev,size=16m',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,nodev,size=16m',
    '--publish',
    '127.0.0.1::7878',
    '-d',
    image,
  )
  let browser
  try {
    const address = docker('port', server, '7878/tcp')
    assert.match(address, /^127\.0\.0\.1:\d+$/)
    const origin = 'http://' + address
    const errors = []
    browser = await chromium.launch({ headless: true })
    const page = await browser.newPage()
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(r.status() + ' ' + r.url())
    })
    page.setDefaultTimeout(6000)
    await page.goto(origin + '/#/docs')
    const guides = page.locator('#zd-topics a[href^="#/docs/"]')
    await guides.first().waitFor({ state: 'attached' })
    if (/^zentauri:\d+\.\d+\.\d+$/.test(image))
      assert.equal((await page.locator('.zd-version').textContent()).trim(), 'v' + image.split(':')[1])
    const topics = await guides.evaluateAll((links) => links.map((a) => [a.hash, a.innerText.trim()]))
    assert(topics.length >= 48)
    for (const width of [1366, 320]) {
      await page.setViewportSize({ width, height: 830 })
      for (const [hash, title] of topics) {
        await page.evaluate((h) => (location.hash = h), hash)
        await page.locator('.zd article h1').filter({ hasText: title }).waitFor()
        const result = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          sections: document.querySelectorAll('.zd article h2, .zd article h3').length,
          article: document.querySelector('.zd article').innerText.length,
        }))
        if (result.overflow > 0 || !result.sections || result.article < 220)
          errors.push([width, hash, result])
      }
      console.log('Checked', topics.length, 'guides at', width + 'px')
    }
    assert.deepEqual(errors, [])
    console.log('PASS  packaged English articles, section headings and viewport fit')
  } finally {
    if (browser) await browser.close().catch(() => {})
    docker('rm', '-f', server)
  }
}
test().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
