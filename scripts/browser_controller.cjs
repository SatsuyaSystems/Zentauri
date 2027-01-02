const assert = require('node:assert/strict')
const { spawn, execFileSync } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const dgram = require('node:dgram')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const docker = (...args) =>
  execFileSync('docker', ['--context', 'default', ...args], { encoding: 'utf8', timeout: 30000 }).trim()

async function freePort(udp = false) {
  const socket = udp ? dgram.createSocket('udp4') : net.createServer()
  if (udp) socket.bind(0, '127.0.0.1')
  else socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  await new Promise((resolve) => socket.close(resolve))
  assert.ok(port > 1023)
  return port
}

// Isolated controller and Chromium session, shared by opt-in live Docker tests.
async function withController(
  data,
  run,
  { appStorage = false, recovery = false, projectFixture = false, modelFixture = false } = {},
) {
  let browser, server, packaged
  try {
    let origin, code
    const target = process.argv[2] || 'target/debug/zentauri'
    if (/^zentauri:[a-z0-9.-]+$/.test(target)) {
      if (projectFixture) assert.match(data, /^\/tmp\/zentauri-projects-[a-zA-Z0-9]{6}$/)
      packaged = docker(
        'run',
        '--rm',
        '--pull=never',
        '--cpus=2',
        '--memory=1g',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges:true',
        '--read-only',
        '--tmpfs',
        recovery ? '/data:rw,noexec,nosuid,nodev,size=384m' : '/data:rw,noexec,nosuid,nodev,size=32m',
        ...(appStorage ? ['-v', '/srv/zentauri/apps:/data/apps'] : []),
        ...(projectFixture
          ? [
              '--mount',
              'type=bind,src=' + data + ',dst=/projects,readonly',
              '-e',
              'ZENTAURI_BROWSE_ROOT=/projects',
            ]
          : []),
        '--tmpfs',
        '/tmp:rw,noexec,nosuid,nodev,size=32m',
        '--mount',
        'type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock',
        '--publish',
        '127.0.0.1::7878',
        '-e',
        'ZENTAURI_LOCAL_VAULT=1',
        '-e',
        'ZENTAURI_MONITOR_CONTEXTS=',
        ...(modelFixture ? ['-e', 'ZENTAURI_OLLAMA_URL=http://127.0.0.1:11434'] : []),
        '-d',
        target,
      )
      const address = docker('port', packaged, '7878/tcp')
      assert.match(address, /^127\.0\.0\.1:\d+$/)
      origin = 'http://' + address
      code = docker(
        'exec',
        packaged,
        'sh',
        '-ec',
        'for i in 1 2 3 4 5; do test -s /data/setup-token && break; sleep 1; done; cat /data/setup-token',
      )
    } else {
      const cli = 'cli-plugins/docker-compose'
      const plugin = path.join(
        process.env.DOCKER_CONFIG || path.join(require('node:os').homedir(), '.docker'),
        cli,
      )
      if (fs.existsSync(plugin)) {
        fs.mkdirSync(path.join(data, '.docker/cli-plugins'), { recursive: true })
        fs.symlinkSync(plugin, path.join(data, '.docker', cli))
      }
      const address = '127.0.0.1:' + (await freePort())
      origin = 'http://' + address
      server = spawn(path.resolve(target), [], {
        env: {
          PATH: process.env.PATH,
          HOME: data,
          ZENTAURI_DATA: path.join(data, 'private'),
          ZENTAURI_LOCAL_VAULT: '1',
          ZENTAURI_BIND: address,
          ZENTAURI_MONITOR_CONTEXTS: '',
        },
        stdio: 'ignore',
      })
      const token = path.join(data, 'private', 'setup-token')
      for (let i = 0; i < 80 && !fs.existsSync(token); i++) await sleep(100)
      code = fs.readFileSync(token, 'utf8').trim()
    }
    browser = await chromium.launch({ headless: true })
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 } })
    const password = randomBytes(24).toString('hex')
    const auth = await ctx.request.post(origin + '/api/auth', {
      headers: { Origin: origin, 'X-Zentauri': '1' },
      data: { method: 'setup', username: 'owner', password, code },
    })
    assert.equal(auth.status(), 200)
    await ctx.addInitScript(() => {
      if (location.protocol === 'http:') localStorage.setItem('zentauri-poll', '0')
    })
    await run({ ctx, origin, packaged, password })
  } finally {
    try {
      if (browser) await browser.close()
    } finally {
      if (packaged) docker('rm', '-f', packaged)
      if (server && server.exitCode === null) {
        server.kill()
        await Promise.race([once(server, 'exit'), sleep(2000)])
      }
    }
  }
}
module.exports = { withController, docker, freePort, sleep }
