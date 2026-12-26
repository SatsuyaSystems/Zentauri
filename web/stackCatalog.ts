const apps = [
  {
    name: 'Nginx',
    category: 'Web',
    service: 'web',
    image: 'nginx:stable-alpine',
    port: 8181,
    target: 80,
    path: '/usr/share/nginx/html',
    summary: 'Static web server · optional read-only document root',
  },
  {
    name: 'Redis',
    category: 'Data',
    service: 'cache',
    image: 'redis:7-alpine',
    port: 6380,
    target: 6379,
    path: '/data',
    summary: 'Persistent key-value store · append-only storage',
  },
  {
    name: 'Ollama',
    category: 'AI',
    service: 'inference',
    image: 'ollama/ollama:latest',
    port: 11434,
    target: 11434,
    path: '/root/.ollama',
    summary: 'Local model server · persistent models and optional GPU',
  },
  {
    name: 'PostgreSQL',
    category: 'Data',
    service: 'db',
    image: 'postgres:16-alpine',
    port: 5432,
    target: 5432,
    path: '/var/lib/postgresql/data',
    summary: 'Relational database · persistent data and a new administrator password',
    secret: 'POSTGRES_PASSWORD',
  },
  {
    name: 'MongoDB',
    category: 'Data',
    service: 'db',
    image: 'mongo:8.0',
    port: 27017,
    target: 27017,
    path: '/data/db',
    summary: 'Document database · persistent data and a new root password',
    secret: 'MONGO_INITDB_ROOT_PASSWORD',
  },
  {
    name: 'MariaDB',
    category: 'Data',
    service: 'db',
    image: 'mariadb:11',
    port: 3306,
    target: 3306,
    path: '/var/lib/mysql',
    summary: 'SQL database · persistent data and a new root password',
    secret: 'MARIADB_ROOT_PASSWORD',
  },
  {
    name: 'Valkey',
    category: 'Data',
    service: 'cache',
    image: 'valkey/valkey:8-alpine',
    port: 6381,
    target: 6379,
    path: '/data',
    summary: 'In-memory data store · append-only persistence',
  },
  {
    name: 'Grafana',
    category: 'Monitoring',
    service: 'dashboard',
    image: 'grafana/grafana:12.4.16',
    port: 3000,
    target: 3000,
    path: '/var/lib/grafana',
    summary: 'Local dashboards · persistent settings and a new administrator password',
    secret: 'GF_SECURITY_ADMIN_PASSWORD',
  },
  {
    name: 'Uptime Kuma',
    category: 'Monitoring',
    service: 'monitor',
    image: 'louislam/uptime-kuma:1',
    port: 3001,
    target: 3001,
    path: '/app/data',
    summary: 'Service monitoring · finish account setup at first launch',
  },
] as const
export const appDirectory = (name: string) => '/srv/zentauri/apps/' + name
export const catalog = apps
export type BuiltIn = (typeof apps)[number]

/** Keep values out of the generated YAML and shared template. Use literal .env values. */
export function generateTemplate(
  app: BuiltIn,
  port: number,
  path: string,
  variables: { key: string; value: string }[],
  settings?: { cpus?: number; memory?: number; tag?: string; address?: string; restart?: string },
  install?: { volumeId: string; bind?: boolean },
) {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Choose a host port between 1 and 65535.')
  if (
    path &&
    (!/^\/[A-Za-z0-9._ -]+(?:\/[A-Za-z0-9._ -]+)*$/.test(path) ||
      path.split('/').some((s) => s === '.' || s === '..') ||
      path.length > 512)
  )
    throw new Error('Enter an absolute data directory without trailing slashes or special characters.')
  const names = new Set<string>()
  const env: string[] = []
  for (const { key, value } of variables) {
    if (!key && !value) continue
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || names.has(key) || /['\\\r\n\x00]/.test(value))
      throw new Error(
        'Use distinct environment names and single-line values without apostrophes or backslashes.',
      )
    names.add(key)
    env.push(key + "='" + value + "'")
  }
  const { cpus, memory, tag, address = '127.0.0.1', restart = 'unless-stopped' } = settings || {}
  if (cpus !== undefined && (!Number.isFinite(cpus) || cpus < 0.01 || cpus > 64))
    throw new Error('Choose a CPU limit between 0.01 and 64.')
  if (memory !== undefined && (!Number.isInteger(memory) || memory < 32 || memory > 65536))
    throw new Error('Choose a memory limit between 32 and 65536 MiB.')
  if (tag !== undefined && !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(tag))
    throw new Error('Choose a valid image tag.')
  if (
    !['127.0.0.1', '0.0.0.0'].includes(address) ||
    !['unless-stopped', 'always', 'on-failure', 'no'].includes(restart)
  )
    throw new Error('Choose a valid bind address and restart policy.')
  if ('secret' in app) names.add(app.secret)
  if (install && (!!path !== !!install.bind || !/^[a-f0-9]{16}$/.test(install.volumeId)))
    throw new Error('Select a new Docker volume or an existing host directory.')
  const web = app.name === 'Nginx'
  const data = install ? 'data_' + install.volumeId : 'data'
  const config = install && app.name === 'MongoDB' ? 'config_' + install.volumeId : ''
  const mount: {
    type: string
    source: string
    target: string
    read_only?: boolean
    bind?: { create_host_path: boolean }
  } = path
    ? { type: 'bind', source: path, target: app.path, read_only: web, bind: { create_host_path: false } }
    : { type: 'volume', source: data, target: app.path, ...(web ? { read_only: true } : {}) }
  const mounts = web && !path && !install ? [] : [mount]
  if (app.name === 'MongoDB' && path && path.endsWith('/data')) {
    mounts.push({
      type: 'bind',
      source: path.slice(0, -4) + 'config',
      target: '/data/configdb',
      bind: { create_host_path: false },
    })
  } else if (config) mounts.push({ type: 'volume', source: config, target: '/data/configdb' })
  const cache = app.name === 'Redis' || app.name === 'Valkey' ? app.name.toLowerCase() : ''
  let command: string[] | undefined
  if (cache) {
    const server = cache + '-server'
    if (install) {
      // Hand the password to the server through stdin, leaving it out of the
      // command line. The official entrypoint still drops privileges.
      const password = cache.toUpperCase() + '_PASSWORD'
      names.add(password)
      command = [
        'sh',
        '-ec',
        'exec docker-entrypoint.sh ' +
          server +
          ' - <<CONFIG\nappendonly yes\nrequirepass $${' +
          password +
          ':?required}\nCONFIG',
      ]
    } else command = [server, '--appendonly', 'yes']
  }
  const environment = Object.fromEntries([...names].map((key) => [key, '${' + key + '?required}']))
  if (app.name === 'MongoDB' && !names.has('MONGO_INITDB_ROOT_USERNAME'))
    environment.MONGO_INITDB_ROOT_USERNAME = 'root'
  const service = {
    image: tag ? app.image.split(':')[0] + ':' + tag : app.image,
    restart,
    ports: [address + ':' + port + ':' + app.target],
    ...(mounts.length ? { volumes: mounts } : {}),
    ...(command ? { command } : {}),
    ...(cpus !== undefined ? { cpus: String(cpus) } : {}),
    ...(memory !== undefined ? { mem_limit: memory + 'm' } : {}),
    ...(names.size ? { environment } : {}),
  }
  return {
    name: app.name.toLowerCase().replaceAll(' ', '-'),
    yaml: JSON.stringify(
      {
        ...(install ? { 'x-zentauri-app': app.name } : {}),
        services: { [app.service]: service },
        ...(mounts.some((m) => m.type === 'volume')
          ? { volumes: { ...(!path ? { [data]: {} } : {}), ...(config ? { [config]: {} } : {}) } }
          : {}),
      },
      null,
      2,
    ),
    env: env.join('\n'),
  }
}

export function templateKeys(files: string[]) {
  const keys = new Set<string>()
  for (const text of files) {
    // A convenience list, never a substitute for Compose validation. Do not copy
    // interpolation defaults or arbitrary YAML values into the catalog.
    for (const match of text.matchAll(/(?<!\$)\$\{([A-Za-z_][A-Za-z_0-9]{0,127})(?=[:?+}\-])/g)) {
      keys.add(match[1])
      if (keys.size === 64) return [...keys]
    }
  }
  return [...keys]
}

export function templateEnv(entries: Record<string, string>) {
  return Object.entries(entries)
    .filter(([, v]) => v !== '')
    .map(([key, value]) => {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key) || /['\\\r\n\x00]/.test(value))
        throw new Error('Use single-line values without apostrophes or backslashes.')
      return key + "='" + value + "'"
    })
    .join('\n')
}
