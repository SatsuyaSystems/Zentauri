import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, type Args, type Container, type Session, type Snapshot } from './model.ts'
import { catalog, generateTemplate, type BuiltIn } from './stackCatalog.ts'
import {
  installApp,
  installBlock,
  installIssue,
  prepareInstall,
  profiles,
  quickApps,
  quickDefaults,
} from './quickInstall.ts'

const mongo = quickApps.find((a) => a.name === 'MongoDB')!
const nginx = quickApps.find((a) => a.name === 'Nginx')!
const database = quickApps.find((a) => a.name === 'PostgreSQL')!
const occupant = {
  name: 'internal',
  stack: 'mongodb',
  state: 'exited',
  bindings: {
    '27017/tcp': [{ HostPort: '27017', HostIp: '127.0.0.1' }],
    '27018/udp': [{ HostPort: '27018', HostIp: '0.0.0.0' }],
  },
} as Container

test('quick install uses shared images, persistent isolated storage and loopback on every preset', () => {
  assert.equal(quickApps.length, catalog.length)
  for (const app of quickApps) {
    const settings = quickDefaults(app, blank)
    const { request, result } = prepareInstall(app, settings, blank)
    const compose = JSON.parse(request.yaml)
    const service = compose.services[app.service]
    assert.equal(request.createOnly, true)
    assert.equal(request.expectedRevision, '')
    assert.equal(service.image, app.image)
    assert.deepEqual(service.ports, ['127.0.0.1:' + app.port + ':' + app.target])
    assert.equal(service.cpus, settings.cpus)
    assert.equal(service.mem_limit, settings.memory + 'm')
    assert.equal(service.volumes[0].target, app.path)
    assert.equal(service.volumes.length, app.name === 'MongoDB' ? 2 : 1)
    assert.match(service.volumes[0].source, /^data_[a-f0-9]{16}$/)
    assert.deepEqual(
      service.volumes.map((m: { source: string }) => request.name + '_' + m.source),
      result.volumes,
    )
    for (const mount of service.volumes) {
      assert.equal(mount.type, 'volume')
      assert.deepEqual(compose.volumes[mount.source], {})
    }
    const next = prepareInstall(app, settings, blank)
    assert.notEqual(result.volumes[0], next.result.volumes[0])
    if (profiles[app.name].account) {
      assert.match(result.password, /^[a-f0-9]{48}$/)
      assert.ok(!request.yaml.includes(result.password))
      assert.ok(request.env.includes(result.password))
      assert.notEqual(result.password, next.result.password)
      const key = request.env.split('=')[0]
      assert.equal(service.environment[key], '${' + key + '?required}')
    } else {
      assert.equal(result.password, '')
      assert.equal(request.env, '')
    }
  }
})

test('MongoDB initializes both credentials and configuration storage, Nginx keeps a read-only site', () => {
  const { request } = prepareInstall(mongo, quickDefaults(mongo, blank), blank)
  const db = JSON.parse(request.yaml).services.db
  assert.equal(db.environment.MONGO_INITDB_ROOT_USERNAME, 'root')
  assert.equal(db.environment.MONGO_INITDB_ROOT_PASSWORD, '${MONGO_INITDB_ROOT_PASSWORD?required}')
  assert.equal(db.volumes[1].target, '/data/configdb')
  assert.equal(db.volumes[1].source, db.volumes[0].source.replace('data_', 'config_'))
  const web = JSON.parse(prepareInstall(nginx, quickDefaults(nginx, blank), blank).request.yaml).services.web
  assert.equal(web.volumes[0].read_only, true)
  assert.ok(!JSON.parse(generateTemplate(nginx, 8123, '', []).yaml).services.web.volumes)
  assert.throws(() =>
    generateTemplate(nginx, 8123, '/srv/site', [], undefined, { volumeId: '0000000011111111' }),
  )
})

test('quick caches use stdin for credentials and preserve ordinary template commands', () => {
  for (const app of quickApps.filter((a) => a.name === 'Redis' || a.name === 'Valkey')) {
    const { request } = prepareInstall(app, quickDefaults(app, blank), blank)
    const cmd = JSON.parse(request.yaml).services.cache.command
    assert.deepEqual(cmd.slice(0, 2), ['sh', '-ec'])
    assert.ok(
      cmd[2].includes(
        'appendonly yes\nrequirepass $${' + app.name.toUpperCase() + '_PASSWORD:?required}\nCONFIG',
      ),
    )
    assert.deepEqual(JSON.parse(generateTemplate(app, app.port, '', []).yaml).services.cache.command, [
      app.name.toLowerCase() + '-server',
      '--appendonly',
      'yes',
    ])
  }
})

test('project names and TCP ports avoid local, external and stopped resources', () => {
  const data = {
    ...blank,
    containers: [occupant, { ...occupant, name: 'mongodb-2-db-1' }],
    networks: [{ name: 'mongodb-3_default' }],
    deployments: [{ name: 'mongodb-4' }],
  } as Snapshot
  const settings = quickDefaults(mongo, data)
  assert.equal(settings.name, 'mongodb-5')
  assert.equal(settings.port, '27018')
  for (const name of [
    'mongodb',
    'internal',
    'mongodb-2',
    'mongodb-3',
    'mongodb-4',
    '../',
    'A',
    'a'.repeat(64),
  ])
    assert.throws(() => prepareInstall(mongo, { ...settings, name }, data))
  assert.match(installIssue(mongo, { ...settings, port: '27017' }, data), /assigned/)
  for (const patch of [
    { port: '0' },
    { port: '65536' },
    { port: '1e2' },
    { memory: '31' },
    { memory: '65537' },
    { cpus: '0.001' },
    { cpus: '65' },
  ])
    assert.throws(() => prepareInstall(mongo, { ...settings, ...patch }, data))
  assert.throws(() =>
    prepareInstall(mongo, settings, { ...data, host: { ...data.host, memory: 512 * 2 ** 20 } }),
  )
  assert.throws(() =>
    prepareInstall(mongo, { ...settings, cpus: '3' }, { ...data, host: { ...data.host, cpus: 2 } }),
  )
})

test('offline, maintenance, Git-only and busy hosts block installation', () => {
  const session = {} as Session
  assert.equal(installBlock(session, true, blank), '')
  assert.ok(installBlock(session, false, blank))
  assert.ok(installBlock(session, true, { ...blank, deploymentBusy: true }))
  for (const flag of ['maintenance', 'gitOnly', 'changeControl'])
    assert.ok(installBlock({ ...session, [flag]: true }, true, blank))
})

function plan(app: BuiltIn) {
  return {
    review: 'verified',
    orphans: 0,
    jobs: 0,
    services: [
      { service: app.service, current: 0, desired: 1, action: 'Create', before: [], after: [app.path] },
    ],
    files: [{ file: 'compose.yaml', change: 'Added' }],
    access: [
      {
        service: app.service,
        permissions: [],
        mounts: [],
        devices: [],
        ports: ['127.0.0.1:' + app.port + ' → ' + app.target + '/tcp'],
      },
    ],
  }
}

test('one click previews then saves identical inputs once with an explicit creation-only review', async () => {
  const events: string[] = []
  let proposed: Args = {}
  const response = await installApp(
    async <T>(op: string, args: Args = {}) => {
      events.push(op)
      if (op === 'deploy.preview') {
        assert.equal(args.action, 'save')
        proposed = args
        return plan(database) as T
      }
      assert.equal(args.createOnly, true)
      assert.equal(args.removeOrphans, false)
      assert.equal(args.review, 'verified')
      assert.equal(args.env, proposed.env)
      assert.equal(args.yaml, proposed.yaml)
      return {} as T
    },
    database,
    quickDefaults(database, blank),
    blank,
    () => events.push('checked'),
  )
  assert.deepEqual(events, ['deploy.preview', 'checked', 'deploy.save'])
  assert.equal(proposed.env, "POSTGRES_PASSWORD='" + response.password + "'")
})

test('unexpected access, replacement or changed host aborts before saving', async () => {
  const p = plan(nginx)
  const access = p.access[0]
  for (const change of [
    { review: '' },
    { conflict: true },
    { jobs: 1 },
    { orphans: 1 },
    { previousUnavailable: true },
    { services: [{ ...p.services[0], action: 'May replace', current: 1 }] },
    { services: [{ ...p.services[0], after: ['/etc'] }] },
    { files: [{ change: 'Changed' }] },
    { access: [] },
    { access: [{ ...access, ports: ['all interfaces:8181 → 80/tcp'] }] },
    { access: [{ ...access, permissions: ['Privileged'] }] },
    { access: [{ ...access, mounts: ['/srv'] }] },
    { access: [{ ...access, devices: ['NVIDIA'] }] },
    {},
  ]) {
    const calls: string[] = []
    await assert.rejects(
      installApp(
        async <T>(op: string) => {
          calls.push(op)
          return { ...p, ...change } as T
        },
        nginx,
        quickDefaults(nginx, blank),
        blank,
        () => {
          if (!Object.keys(change).length) throw Error('Host changed')
        },
      ),
    )
    assert.deepEqual(calls, ['deploy.preview'])
  }
})

test('leaving during preview keeps the install bound to the original host', async () => {
  const requests: string[] = []
  let active = true
  let finishPreview!: () => void
  const pause = new Promise<void>((resolve) => {
    finishPreview = resolve
  })
  const host =
    (name: string) =>
    async <T>(op: string) => {
      requests.push(name + ' ' + op)
      if (op === 'deploy.preview') await pause
      return plan(nginx) as T
    }
  let call = host('first')
  const install = installApp(call, nginx, quickDefaults(nginx, blank), blank, () => {
    if (!active) return
    requests.push('updated page')
  })
  call = host('second')
  active = false
  finishPreview()
  await install
  assert.deepEqual(requests, ['first deploy.preview', 'first deploy.save'])
})
