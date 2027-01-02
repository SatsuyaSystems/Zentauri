import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planGroup, checkUpdate, portableTemplate } from './AppPro.ts'
import { blank } from './model.ts'

test('group plans avoid listeners, refuse duplicate or unknown recipes, and honor host policy', () => {
  const rows = planGroup(['Nginx', 'Redis'], blank, false, [8181, 8182, 6380])
  assert.deepEqual(
    rows.map((r) => r.settings.port),
    ['8183', '6381'],
  )
  assert(
    rows.every(
      ({ settings }) =>
        settings.address === '127.0.0.1' &&
        settings.storage === 'folder' &&
        !settings.memory &&
        !settings.cpus,
    ),
  )
  assert(planGroup(['Nginx', 'Redis'], blank, true).every(({ settings }) => settings.memory && settings.cpus))
  for (const names of [['Redis'], ['Redis', 'Redis'], ['Missing', 'Nginx']])
    assert.throws(() => planGroup(names, blank))
})
test('compatibility report flags unsupported assumptions and checks companion services', () => {
  const p = { name: 'pg', app: 'PostgreSQL', image: 'postgres:16-alpine' }
  assert.match(checkUpdate(p, '17').join(' '), /Major version change.*Database format/)
  assert.match(checkUpdate(p, '15').join(' '), /downgrade/)
  assert.match(checkUpdate(p, 'latest').join(' '), /unknown/)
  assert.deepEqual(checkUpdate(p, '16.5'), [])
  assert.match(
    checkUpdate(
      { name: 'gallery', app: 'Immich', image: 'ghcr.io/immich-app/immich-server:v4' },
      'v4.3',
    ).join(' '),
    /immich-machine-learning:v4.3/,
  )
  assert.match(
    checkUpdate({ name: 'cloud', app: 'Nextcloud', image: 'nextcloud:30', shared: true }, '33').join(' '),
    /intermediate.*external database/,
  )
})
test('templates keep placeholder values only and discard host identity and elevated privileges', () => {
  const yaml = [
    '# export',
    'services:',
    '  "private-name":',
    '    image: "example/app:2"',
    '    environment: {"DB_TOKEN":"${ZENTAURI_1_ENV_DB_TOKEN:?Provide ENV for service 1}"}',
    '    privileged: true',
    '    volumes: [{"source":"/private/path"}]',
    '    devices: ["/private/gpu"]',
    '    networks: {"private":{}}',
    '    ports: [{"host_ip":"127.0.0.1","published":"1234","target":80,"protocol":"tcp"}]',
    'networks:',
    '  "private":',
    '    external: true',
  ].join('\n')
  const safe = portableTemplate(yaml)
  assert.doesNotMatch(safe, /private|privileged|127\.0|1234/)
  assert.deepEqual(JSON.parse(safe).services.app.expose, ['80/tcp'])
  assert.match(safe, /ZENTAURI_1_ENV_DB_TOKEN/)
  assert.throws(() => portableTemplate(yaml.replace(/\$\{.*?\}/, 'plain-text-secret')))
  assert.throws(() => portableTemplate('invalid yaml'))
})
