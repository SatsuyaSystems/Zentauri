import {
  now,
  usage,
  type Args,
  type Container,
  type Details,
  type Directory,
  type EnvironmentGroup,
  type Log,
  type Sample,
  type Snapshot,
  type User,
  type Team,
} from './model.ts'

const MiB = 1024 ** 2
const id = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => n.toString(16).padStart(2, '0')).join('')
const seed = [
  ['nginx-proxy', 'nginx:1.27-alpine', '80:80, 443:443', 'gateway', 2.4, 86],
  ['postgres-db', 'postgres:16.3', '5432:5432', 'backend', 8.2, 940],
  ['redis-cache', 'redis:7.2-alpine', '6379:6379', 'backend', 1.8, 128],
  ['api-server', 'node:22-alpine', '3000:3000', 'backend', 12.6, 524],
  ['grafana', 'grafana/grafana:11.2.0', '3001:3000', 'monitoring', 4.6, 380],
  ['prometheus', 'prom/prometheus:latest', '9090:9090', 'monitoring', 9, 552],
  ['mongo', 'mongo:7', '27017:27017', 'analytics', 15, 906],
  ['job-worker', 'node:22-alpine', '', 'backend', 18, 143],
  ['dashboard', 'nginx:1.27-alpine', '8080:80', 'frontend', 6, 128],
  ['vault', 'hashicorp/vault:1.17', '8200:8200', 'gateway', 2, 94],
  ['loki', 'grafana/loki:3.0.0', '3100:3100', 'monitoring', 24, 756],
  ['queue', 'rabbitmq:management', '5672:5672', 'backend', 6, 411],
  ['app-web', 'node:22-alpine', '3002:3000', 'frontend', 7, 350],
  ['influxdb', 'influxdb:2', '8086:8086', 'analytics', 26, 910],
  ['traefik', 'traefik:v3.0', '81:80', 'gateway', 4, 64],
  ['minio', 'minio/minio:latest', '9000:9000', 'storage', 16, 280],
  ['adminer', 'adminer:4', '8081:8080', 'storage', 2, 96],
  ['whoami', 'traefik/whoami:latest', '8082:80', 'frontend', 1, 32],
  ['analytics-api', 'python:3.12-slim', '4000:4000', 'analytics', 27, 775],
  ['vector', 'timberio/vector:latest', '', 'monitoring', 13, 184],
  ['worker-02', 'node:22-alpine', '', 'backend', 15, 198],
  ['backup-job', 'postgres:16.3', '', 'storage', 0, 0],
  ['test-runner', 'node:22-alpine', '', '', 0, 0],
  ['web-staging', 'nginx:1.27-alpine', '9080:80', '', 0, 0],
] as const
const sampleEvents: [string, string, number][] = [
  ['container.start', 'api-server', 2],
  ['image.pull', 'nginx:1.27-alpine', 8],
  ['deploy.save', 'monitoring', 16],
  ['container.stop', 'backup-job', 32],
  ['container.restart', 'redis-cache', 54],
  ['network.create', 'backend_net', 96],
  ['volume.create', 'postgres_data', 144],
  ['container.create', 'nginx-proxy', 195],
]
export function sampleHistory(data: Snapshot): Sample[] {
  const { cpu, ram, time } = usage(data)
  return Array.from({ length: 1441 }, (_, i) => {
    const x = 1440 - i
    const spike = (p: number, w: number) => Math.exp(-((x - p) ** 2) / w)
    return {
      time: time - x * 60,
      cpu: Math.min(
        96,
        Math.max(
          0,
          cpu +
            7.5 * Math.sin(x * 0.48) +
            5.5 * Math.sin(x * 0.22) +
            4 * Math.sin(x * 1.45) +
            2 * Math.sin(x * 2.7) +
            18 * spike(29, 6) +
            27 * spike(11, 3) +
            19 * spike(43, 3) -
            9 * spike(53, 8),
        ),
      ),
      ram: Math.min(
        96,
        Math.max(
          0,
          ram +
            4 * Math.sin(x * 0.68) +
            3.8 * Math.sin(x * 0.32) +
            2 * Math.sin(x * 1.72) +
            9 * spike(45, 4) +
            11 * spike(14, 3) -
            6 * spike(52, 12),
        ),
      ),
    }
  })
}
export const demoSession = {
  setup: false,
  user: { name: 'Alex Morgan', admin: true, grants: {} },
  contexts: ['production', 'staging'],
}
export function playground(context: string) {
  const time = now()
  const staging = context === 'staging'
  const containers: Container[] = seed
    .slice(0, staging ? 5 : 24)
    .map(([name, image, ports, stack, cpu, memory], i) => ({
      name,
      image,
      ports,
      stack,
      service: stack ? name.replace(/-0[12]$/, '') : '',
      cpu,
      memory: memory * MiB,
      rx: 121 * MiB,
      tx: 32 * MiB,
      id: id(),
      created: time - 86400 * (i + 3),
      state: memory ? 'running' : 'exited',
      status: memory
        ? ['Up 3 days', 'Up 12 days', 'Up 54 minutes', 'Up 2 minutes', 'Up 6 days'][i % 5]
        : 'Exited (0) 32 minutes ago',
    }))
  const events: Log[] = sampleEvents.slice(0, staging ? 2 : 8).map(([op, target, min]) => ({
    op,
    target,
    time: time - min * 60,
    context,
    user: 'Alex Morgan',
    ip: '127.0.0.1',
    success: true,
  }))
  const data: Snapshot = {
    containers,
    events,
    host: {
      name: context + '-01',
      os: 'Ubuntu 24.04 LTS',
      version: '27.5.1',
      arch: 'x86_64',
      cpus: staging ? 2 : 4,
      memory: (staging ? 6 : 24) * 1024 * MiB,
    },
    images: [
      ...new Set([
        ...containers.map((c) => c.image),
        ...[
          'ubuntu:24.04',
          'alpine:3.20',
          'mysql:8',
          'nginx:latest',
          'redis:latest',
          'busybox:latest',
          'python:3.11',
          'docker:27',
          'mariadb:11',
          'caddy:2',
          'debian:12',
          'traefik:v2.9',
          'gitea/gitea:latest',
          'traefik/whoami:v1.10',
        ].slice(0, staging ? 1 : 14),
      ]),
    ].map((name, i) => ({ name, id: id(), size: MiB * (42 + i * 16), created: time - 86400 * i - 480 })),
    volumes: [
      'postgres_data',
      'redis_data',
      'grafana_data',
      'prometheus_data',
      'nginx_config',
      'mongodb_data',
      'loki_data',
      'influxdb_data',
      'minio_data',
      'app_cache',
      'backup',
      'certs',
    ]
      .slice(0, staging ? 3 : 12)
      .map((name) => ({
        name,
        driver: 'local',
        mountpoint: '/var/lib/docker/volumes/' + name + '/_data',
        created: time - 2345678,
      })),
    networks: [
      'bridge',
      'host',
      'none',
      'backend_net',
      'gateway_net',
      'frontend_net',
      'metrics',
      'storage_net',
    ]
      .slice(0, staging ? 4 : 8)
      .map((name, i) => ({
        name,
        driver: i === 1 ? 'host' : i === 2 ? 'null' : 'bridge',
        id: id(),
        scope: 'local',
        subnet: i === 1 || i === 2 ? '' : '172.' + (17 + i) + '.0.0/16',
      })),
    registries: [{ name: 'docker.io' }, { name: 'ghcr.io' }],
    deployments: [],
  }
  const projects = new Map<string, Details>()
  for (const name of new Set(containers.map((c) => c.stack).filter(Boolean))) {
    if (['gateway', 'storage'].includes(name)) continue
    const yaml =
      'services:\n' +
      containers
        .filter((c) => c.stack === name)
        .map((c) => '  ' + c.name + ':\n    image: ' + c.image)
        .join('\n')
    projects.set(name, {
      name,
      source: 'editor',
      yaml,
      repository: '',
      branch: 'main',
      file: 'compose.yaml',
      interval: 0,
      window: '',
      history: [],
      updated: time - 960,
      status: 'deployed',
      message: '',
      revision: id(),
    })
  }
  data.deployments = [...projects.values()]
  return { data, projects }
}
export function createDemo() {
  const envs = new Map(demoSession.contexts.map((context) => [context, playground(context)]))
  const directory: Directory = {
    users: [demoSession.user, { name: 'sam', admin: false, grants: { staging: 'operator' } }],
    teams: [{ name: 'Platform', grants: {}, members: ['sam'] }],
    groups: [
      {
        name: 'Web services',
        description: 'Application hosts',
        tags: ['web'],
        contexts: ['production', 'staging'],
        users: {},
        teams: { Platform: 'viewer' },
      },
    ],
  }
  const revisions = new Map<string, Details>()
  return function simulate(context: string, op: string, args: Args = {}): unknown {
    const { data, projects } = envs.get(context)!
    const name = String(args.name || '').trim()
    const c = data.containers.find((row) => row.id === args.id)
    const target = c?.name || name
    const [entity, verb] = op.split('.')
    const project = projects.get(name)
    if (op === 'snapshot') return structuredClone(data)
    if (op === 'user.list') return structuredClone(directory)
    if (op === 'audit.list')
      return { events: [...envs.values()].flatMap((e) => e.data.events).sort((a, b) => b.time - a.time) }
    if (op === 'image.check') return { update: false, local: 'Demo image', remote: 'Demo image' }
    if (op === 'deploy.details') return structuredClone(project)
    if (op === 'container.logs' && c)
      return {
        text: [0, 1, 2, 3]
          .map(
            (n) =>
              new Date(Math.min(now(), c.created + 20 * n) * 1000).toISOString() +
              '   ' +
              c.name +
              '   ' +
              ['Initializing…', 'Configuration loaded', 'Service ready', 'Health check passed'][n],
          )
          .join('\n'),
      }
    if (op === 'container.inspect' && c) return { text: JSON.stringify(c, null, 2) }
    if (!target) throw new Error('Enter a valid name.')
    const list =
      entity === 'container'
        ? data.containers
        : entity === 'network'
          ? data.networks
          : entity === 'volume'
            ? data.volumes
            : data.registries
    if (['create', 'login'].includes(verb) && list.some((item) => item.name === name))
      throw new Error('This name is already in use.')
    const pull = (image: string) => {
      if (!data.images.some((i) => i.name === image))
        data.images.unshift({ id: id(), name: image, size: 125 * MiB, created: now() })
    }
    if (op === 'container.create') {
      const image = String(args.image)
      pull(image)
      data.containers.unshift({
        name,
        id: id(),
        image,
        ports: String(args.ports || '').replaceAll('\n', ', '),
        zentauri: true,
        stack: '',
        state: 'running',
        status: 'Up a few seconds',
        cpu: 0,
        memory: 0,
        created: now(),
        rx: 0,
        tx: 0,
      })
    } else if (op === 'container.remove') {
      if (c?.state === 'running' || c?.state === 'paused')
        throw new Error('Stop this container before removing it.')
      data.containers = data.containers.filter((row) => row !== c)
    } else if (entity === 'enrollment') {
      const add = verb.startsWith('add')
      if (c) c.enrolled = add
      else for (const row of data.containers.filter((row) => row.stack === name)) row.stackEnrolled = add
    } else if (entity === 'container' || entity === 'stack') {
      for (const row of data.containers.filter((row) => (c ? row === c : row.stack === name))) {
        if (
          entity === 'stack' &&
          (row.oneOff ||
            row.state === 'paused' ||
            (args.service && row.service !== args.service) ||
            (verb === 'restart' && row.state !== 'running') ||
            (verb === 'start' && !['exited', 'created'].includes(row.state)) ||
            (verb === 'stop' && !['running', 'restarting'].includes(row.state)))
        )
          continue
        row.state = verb === 'stop' ? 'exited' : verb === 'pause' ? 'paused' : 'running'
        row.status = verb === 'stop' ? 'Exited (0)' : verb === 'pause' ? 'Paused' : 'Up a few seconds'
        if (verb === 'stop') {
          row.cpu = 0
          row.memory = 0
        }
      }
    } else if (op === 'image.pull') pull(name)
    else if (op === 'image.remove') {
      if (data.containers.some((c) => c.image === name))
        throw new Error('This image is in use by a container.')
      data.images = data.images.filter((i) => i.name !== name)
    } else if (op === 'network.create')
      data.networks.unshift({
        name,
        id: id(),
        scope: 'local',
        driver: String(args.driver),
        subnet: '172.30.0.0/16',
      })
    else if (op === 'volume.create')
      data.volumes.unshift({
        name,
        driver: 'local',
        created: now(),
        mountpoint: '/var/lib/docker/volumes/' + name + '/_data',
      })
    else if (op === 'registry.login') data.registries.unshift({ name })
    else if (verb === 'remove' && entity === 'volume')
      data.volumes = data.volumes.filter((i) => i.name !== name)
    else if (verb === 'remove' && entity === 'network')
      data.networks = data.networks.filter((i) => i.name !== name)
    else if (op === 'registry.logout') data.registries = data.registries.filter((i) => i.name !== name)
    else if (entity === 'deploy') {
      if (args.createOnly && (project || data.containers.some((c) => c.stack === name)))
        throw new Error('A stack with this name already exists.')
      if (verb === 'token') return { token: 'demo-' + id() }
      if (verb === 'remove') {
        projects.delete(name)
        data.containers = data.containers.filter((c) => c.stack !== name)
      } else {
        const prev = verb === 'rollback' ? revisions.get(String(args.revision)) : project
        if (project) revisions.set(project.revision, project)
        const history = project
          ? [{ revision: project.revision, time: project.updated }, ...project.history]
          : []
        projects.set(name, {
          ...prev,
          ...args,
          name,
          history,
          updated: now(),
          status: 'deployed',
          revision: id(),
          interval: verb === 'rollback' ? 0 : (args.interval ?? prev?.interval),
        } as Details)
      }
      data.deployments = [...projects.values()]
    } else if (entity === 'user') {
      if (name === demoSession.user.name) throw new Error('The active demo account cannot be edited.')
      directory.users = directory.users.filter((u) => u.name !== name)
      if (verb === 'save') directory.users.push({ name, admin: !!args.admin, grants: args.grants } as User)
      else {
        directory.teams.forEach((t) => (t.members = t.members.filter((m) => m !== name)))
        directory.groups?.forEach((group) => delete group.users[name])
      }
    } else if (entity === 'team') {
      directory.teams = directory.teams.filter((t) => t.name !== name)
      if (verb === 'save') directory.teams.push({ name, grants: args.grants, members: args.members } as Team)
      else directory.groups?.forEach((group) => delete group.teams[name])
    } else if (op === 'group.save' || op === 'group.remove') {
      const groups = directory.groups ?? []
      const existing = groups.find((g) => g.name.toLowerCase() === name.toLowerCase())
      if (existing && (existing.name !== name || args.createOnly))
        throw new Error('Group name already exists.')
      if (!existing && verb === 'remove') throw new Error('Environment group not found.')
      const remaining = groups.filter((g) => g.name !== name)
      if (verb === 'save') {
        const group = structuredClone({
          name,
          description: args.description ?? '',
          tags: args.tags ?? [],
          contexts: args.contexts,
          users: args.users,
          teams: args.teams,
        }) as EnvironmentGroup
        if (
          Object.keys(group.users).some((name) => !directory.users.some((u) => u.name === name)) ||
          Object.keys(group.teams).some((name) => !directory.teams.some((t) => t.name === name))
        )
          throw new Error('Unknown group member.')
        remaining.push(group)
      }
      directory.groups = remaining
    } else throw new Error('Action unavailable in demo mode.')
    data.events.unshift({
      time: now(),
      context,
      user: 'Alex Morgan',
      ip: '127.0.0.1',
      op,
      target,
      success: true,
    })
    return {}
  }
}
