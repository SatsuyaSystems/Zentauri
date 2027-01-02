import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, type Args, type Container, type Session, type Snapshot } from './model.ts'
import { appStores, catalog, generateTemplate, type BuiltIn } from './stackCatalog.ts'
import {
  appTemplate,
  readAppTemplate,
  availablePort,
  installedState,
  versionChoices,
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
    assert.equal(compose['x-zentauri-app'], app.name)
    const service = compose.services[app.service]
    assert.equal(request.createOnly, true)
    assert.equal(request.expectedRevision, '')
    assert.equal(service.image, app.image)
    assert.deepEqual(service.ports, ['127.0.0.1:' + app.port + ':' + app.target])
    assert.equal(settings.cpus, '')
    assert.equal(settings.memory, '')
    assert.ok(!('cpus' in service) && !('mem_limit' in service))
    if (!app.path) {
      assert.equal(service.volumes, undefined)
      assert.equal(compose.volumes, undefined)
      assert.deepEqual(result.volumes, [])
      continue
    }
    assert.equal(service.volumes[0].target, app.path)
    assert.equal(service.volumes.length, appStores(app).filter((m) => m.service === app.service).length)
    assert.equal(compose.volumes, undefined)
    assert.equal(service.volumes[0].source, '/srv/zentauri/apps/' + settings.name + '/data')
    assert.ok(service.volumes.every((mount: { type: string }) => mount.type === 'bind'))
    assert.deepEqual(result.volumes, [])
    const next = prepareInstall(app, { ...settings, storage: 'volume' }, blank)
    const named = JSON.parse(next.request.yaml)
    for (const mount of named.services[app.service].volumes) {
      assert.equal(mount.type, 'volume')
      assert.deepEqual(named.volumes[mount.source], {})
      assert.ok(next.result.volumes.includes(settings.name + '_' + mount.source))
    }
    if (profiles[app.name].account || 'secret' in app) {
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
  assert.equal(db.volumes[1].source, '/srv/zentauri/apps/mongodb/config')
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
    prepareInstall(
      mongo,
      { ...settings, memory: '1024' },
      { ...data, host: { ...data.host, memory: 512 * 2 ** 20 } },
    ),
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
        mounts: [
          '/srv/zentauri/apps/' +
            quickDefaults(app, blank).name +
            '/data (' +
            (app.name === 'Nginx' ? 'read only' : 'writable') +
            ')',
        ],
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

test('CPU and memory are independent and host policy can require both', () => {
  const base = quickDefaults(mongo, blank)
  const service = (extra: Partial<typeof base>) =>
    JSON.parse(prepareInstall(mongo, { ...base, ...extra }, blank).request.yaml).services.db
  assert.equal(service({ cpus: '0.25' }).cpus, '0.25')
  assert.equal(service({ cpus: '0.25' }).mem_limit, undefined)
  assert.equal(service({ memory: '256' }).mem_limit, '256m')
  assert.equal(service({ memory: '256' }).cpus, undefined)
  assert.ok(installIssue(mongo, base, blank, true))
  const required = quickDefaults(mongo, blank, true)
  assert.equal(installIssue(mongo, required, blank, true), '')
  assert.ok(required.cpus && required.memory)
})

test('custom app settings carry through to an editable stack with private variables', async () => {
  const settings = {
    ...quickDefaults(mongo, blank),
    name: 'custom-db',
    tag: '8.0.1',
    address: '0.0.0.0',
    restart: 'on-failure',
    storage: 'custom' as const,
    path: '/srv/app-data/db',
    environment: 'TZ=UTC\nDEMO=example=value',
  }
  const { request } = prepareInstall(mongo, settings, blank)
  const yaml = JSON.parse(request.yaml)
  const db = yaml.services.db
  assert.equal(request.name, settings.name)
  assert.equal(db.image, 'mongo:8.0.1')
  assert.equal(db.restart, 'on-failure')
  assert.deepEqual(db.ports, ['0.0.0.0:27017:27017'])
  assert.deepEqual(db.volumes[0], {
    type: 'bind',
    source: settings.path + '/data',
    target: '/data/db',
    read_only: false,
    bind: { create_host_path: false },
  })
  assert.equal(yaml.volumes, undefined)
  assert.equal(db.volumes[1].source, settings.path + '/config')
  assert.equal(db.environment.DEMO, '${DEMO?required}')
  assert.ok(request.env.includes("DEMO='example=value'") && !request.yaml.includes('example=value'))
  await assert.rejects(
    installApp(
      async () => {
        throw Error('unexpected deployment')
      },
      mongo,
      settings,
      blank,
      () => {},
    ),
    /stack editor/,
  )
  for (const patch of [
    { environment: 'A=B\nA=C' },
    { environment: 'MONGO_INITDB_ROOT_PASSWORD=bad' },
    { environment: 'COMPOSE_FILE=bad' },
    { tag: 'bad/other' },
    { path: '/srv/zentauri/private' },
    { path: '/srv/../data' },
    { address: 'bad' },
    { restart: 'invalid' },
  ])
    assert.throws(() => prepareInstall(mongo, { ...settings, ...patch }, blank))
})

test('multi-service apps keep internal TCP ports private and require each reviewed service', async () => {
  for (const name of ['Nextcloud', 'Immich']) {
    const app = quickApps.find((a) => a.name === name)!
    const s = quickDefaults(app, blank)
    const { request } = prepareInstall(app, { ...s, memory: '512', cpus: '1' }, blank)
    const model = JSON.parse(request.yaml)
    if (name === 'Nextcloud') {
      const root = request.env.match(/MARIADB_ROOT_PASSWORD='([a-f0-9]{48})'/)?.[1]
      assert.ok(root)
      assert.ok(!request.yaml.includes(root))
      assert.equal(model.services.app.environment.MARIADB_ROOT_PASSWORD, undefined)
      assert.equal(
        model.services.database.environment.MARIADB_ROOT_PASSWORD,
        '${MARIADB_ROOT_PASSWORD:?required}',
      )
      assert.throws(() => prepareInstall(app, { ...s, environment: 'MARIADB_ROOT_PASSWORD=bad' }, blank))
    }
    const services = Object.keys(model.services)
    assert.equal(services.length, name === 'Immich' ? 4 : 3)
    const p = {
      ...plan(app),
      services: services.map((service) => ({
        service,
        action: 'Create',
        current: 0,
        desired: 1,
        before: [],
        after: model.services[service].volumes.map((m: { target: string }) => m.target),
      })),
      access: services.map((service) => ({
        service,
        ports: service === app.service ? plan(app).access[0].ports : [],
        devices: [],
        permissions: [],
        mounts: model.services[service].volumes.map((m: { source: string }) => m.source + ' (writable)'),
      })),
    }
    for (const key of services) {
      const service = model.services[key]
      assert.equal(service.mem_limit, '512m')
      assert.equal(service.cpus, '1')
      if (key !== app.service) assert.equal(service.ports, undefined)
    }
    assert.equal(model.services[app.service].depends_on.database.condition, 'service_healthy')
    assert.ok(model.services.database.healthcheck.test.length)
    const calls: string[] = []
    const run = () =>
      installApp(
        async <T>(op: string) => {
          calls.push(op)
          return p as T
        },
        app,
        s,
        blank,
        () => {},
      )
    await run()
    assert.deepEqual(calls, ['deploy.preview', 'deploy.save'])
    p.access[1].ports = ['127.0.0.1:8000 → 80/tcp']
    await assert.rejects(run(), /unexpected/)
    p.access[1].ports = []
    p.services.pop()
    await assert.rejects(run(), /empty/)
    assert.equal(calls.filter((c) => c === 'deploy.save').length, 1)
  }
})

test('reusable app templates regenerate secrets, ports and paths without trusting embedded YAML', () => {
  const base = quickDefaults(mongo, blank)
  const yaml = appTemplate(
    mongo,
    {
      ...base,
      tag: '8.1',
      name: 'private-name',
      address: '0.0.0.0',
      path: '/mnt/secret',
      storage: 'custom',
      environment: 'TOKEN=personal',
    },
    blank,
  )
  assert.ok(!/TOKEN|personal|private-name|mnt|secret|0\.0\.0\.0/.test(yaml))
  const model = JSON.parse(yaml)
  model.services.db.privileged = true
  model['x-zentauri-preset'].address = '0.0.0.0'
  const data = { ...blank, containers: [occupant] }
  const selected = readAppTemplate(JSON.stringify(model), data)!
  assert.equal(selected.settings.tag, '8.1')
  assert.equal(selected.settings.storage, 'folder')
  assert.equal(selected.settings.address, '127.0.0.1')
  assert.equal(selected.settings.port, '27018')
  const install = prepareInstall(selected.app, selected.settings, data)
  assert.ok(!install.request.yaml.includes('privileged'))
  assert.ok(!yaml.includes(install.result.password))
  assert.equal(readAppTemplate('services: {}', data), undefined)
})

test('free TCP port includes stopped mappings and host listeners, versions use only the selected repo', () => {
  const data = {
    ...blank,
    containers: [occupant],
    images: [
      { name: 'mongo:8.1' },
      { name: 'mongo:8.0' },
      { name: 'postgres:13' },
      { name: 'mongo:bad@tag' },
    ],
  } as Snapshot
  assert.equal(availablePort(data, 27017, [27018]), 27019)
  assert.equal(availablePort(data, 65535, [65535]), 1024)
  assert.deepEqual(versionChoices(mongo, data), ['8.0', '8.1', 'latest'])
})

test('open-app links require verified running web services and respect host context and loopback', () => {
  const entry = { app: 'Nginx', name: 'site', image: 'nginx:stable-alpine' }
  const c = {
    name: 'site-web-1',
    stack: 'site',
    service: 'web',
    state: 'running',
    image: entry.image,
    published: { '80/tcp': [{ HostPort: '8123', HostIp: '127.0.0.1' }] },
  } as Container
  const data = { ...blank, containers: [c] }
  assert.equal(installedState(entry, data, 'default', 'localhost').url, 'http://127.0.0.1:8123')
  assert.equal(installedState(entry, data, 'remote', 'localhost').url, '')
  assert.equal(installedState(entry, data, 'default', 'host.lan').url, '')
  c.published!['80/tcp']![0].HostIp = '0.0.0.0'
  assert.equal(installedState(entry, data, 'default', 'host.lan').url, 'http://host.lan:8123')
  c.state = 'exited'
  assert.equal(installedState(entry, data, 'default', 'localhost').url, '')
  c.state = 'running'
  c.image = 'other:1'
  assert.equal(installedState(entry, data, 'default', 'localhost').member, undefined)
})

import { appSlug, installedTemplate, needsReview } from './quickInstall.ts'
import { databaseTargets, proxyPlan, type ProxyState } from './quickConnections.ts'

test('catalog has distinct deployable names and no hidden privileges or public dependency ports', () => {
  assert.ok(quickApps.length > 50)
  assert.equal(new Set(quickApps.map(appSlug)).size, quickApps.length)
  for (const app of quickApps) {
    const settings = quickDefaults(app, blank)
    const result = prepareInstall(app, settings, blank)
    const compose = JSON.parse(result.request.yaml)
    for (const [name, service] of Object.entries(compose.services) as [string, any][]) {
      assert.ok(service.image.includes(':'))
      assert.ok(!service.privileged && !service.devices && !service.network_mode)
      if (name !== app.service) assert.equal(service.ports, undefined)
      for (const volume of service.volumes || [])
        assert.ok(volume.source.startsWith('/srv/zentauri/apps/' + settings.name + '/'))
    }
    const made = readAppTemplate(
      installedTemplate(
        {
          name: 'one',
          app: app.name,
          image: app.image,
          preset: { cpus: 1.5, memory: 1024, restart: 'always', volume: false },
        },
        blank,
      ),
      blank,
    )!
    assert.equal(made.settings.cpus, '1.5')
    assert.equal(made.settings.memory, '1024')
    assert.equal(made.settings.restart, 'always')
    assert.equal(made.app.name, app.name)
  }
})
test('selected shared databases require a running compatible network, fresh credentials and explicit review', () => {
  for (const name of ['WordPress', 'Nextcloud', 'Grafana', 'Gitea']) {
    const app = quickApps.find((item) => item.name === name)!
    const postgres = ['Grafana', 'Gitea'].includes(name)
    const data = {
      ...blank,
      containers: [
        {
          id: 'one',
          name: 'db-local',
          image: postgres ? 'postgres:16' : 'mariadb:11',
          state: 'running',
          networks: ['bridge', 'testdb'],
        } as Container,
      ],
    }
    assert.equal(databaseTargets(app, data).length, 1)
    const database = { target: 'one:testdb', name: 'demo', user: 'demo', password: 'only-in-env' }
    const settings = { ...quickDefaults(app, data), database, storage: 'volume' as const }
    assert.equal(needsReview(app, settings), true)
    const { request } = prepareInstall(app, settings, data)
    const compose = JSON.parse(request.yaml)
    assert.equal(compose.services.database, undefined)
    assert.equal(compose['x-zentauri-shared-database'], true)
    assert.equal(compose.networks.shared_db.external, true)
    assert.equal(compose.networks.shared_db.name, 'testdb')
    assert.ok(!request.yaml.includes(database.password) && request.env.includes(database.password))
    assert.ok(!request.env.includes('MARIADB_ROOT_PASSWORD'))
    assert.ok(!Object.keys(compose.volumes).some((v) => v.startsWith('database_')))
    assert.ok(!appTemplate(app, settings, data).includes('only-in-env'))
    assert.ok(!appTemplate(app, settings, data).includes('testdb'))
    assert.throws(() =>
      prepareInstall(app, { ...settings, database: { ...database, user: 'not valid' } }, data),
    )
    assert.throws(() => prepareInstall(app, settings, blank))
    data.containers[0].state = 'exited'
    assert.throws(() => prepareInstall(app, settings, data))
  }
})

test('proxy review appends a live target without overwriting existing credentials or enabling disabled routes', () => {
  const existing = { label: 'first', target: 'original', user: 'admin' }
  const state = {
    available: true,
    enabled: true,
    revision: 'r',
    networkRevision: 'n',
    port: 9443,
    dns: true,
    dnsPort: 5354,
    routes: [existing],
    targets: [{ id: 'new' }],
  } as ProxyState
  const draft = (input: ProxyState, label = 'second') =>
    proxyPlan(input, 'new', label, 'viewer', 'long-password')
  const args = draft(state)
  assert.equal(args.networkRevision, 'n')
  assert.equal(args.revision, 'r')
  assert.deepEqual(args.routes[0], { ...existing, password: '' })
  assert.equal(args.routes[1].target, 'new')
  assert.throws(() => draft({ ...state, enabled: false }))
  assert.throws(() => draft({ ...state, targets: [] }))
  assert.throws(() => draft(state, 'first'))
  assert.throws(() => draft(state, '../other'))
})
