import extraRecipes from '../src/storage/app_recipes.json' with { type: 'json' }
type ExtraRecipe = {
  name: string
  category: string
  image: string
  summary: string
  port: number
  target: number
  paths: string[]
  project: string
  account?: string
  secret?: string
  hint?: string
  environment?: Record<string, string>
  web?: boolean
  memory?: number
  readOnly?: string[]
  command?: string[]
  hostname?: string
  changelog?: string
}
export const recipes = extraRecipes as ExtraRecipe[]
export const extendedRecipe = (name: string) => recipes.find((a) => a.name === name)
type ExtraApp = Pick<ExtraRecipe, 'name' | 'image' | 'port' | 'target' | 'category' | 'summary'> & {
  path: string
  service: 'app'
}
const moreApps = recipes.map((item): ExtraApp | (ExtraApp & { secret: string }) => {
  const app: ExtraApp = {
    name: item.name,
    image: item.image,
    port: item.port,
    target: item.target,
    category: item.category,
    summary: item.summary,
    service: 'app',
    path: item.paths[0] || '',
  }
  return item.secret ? { ...app, secret: item.secret } : app
})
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
  {
    name: 'Jellyfin',
    category: 'Media',
    service: 'jellyfin',
    image: 'jellyfin/jellyfin:latest',
    port: 8096,
    target: 8096,
    path: '/config',
    summary: 'Media streaming · separate configuration, cache and read-only media library',
  },
  {
    name: 'Immich',
    category: 'Media',
    service: 'immich-server',
    image: 'ghcr.io/immich-app/immich-server:v4.0.1',
    port: 2283,
    target: 2283,
    path: '/data',
    summary: 'Photo and video library · machine learning, PostgreSQL and Valkey',
    secret: 'DB_PASSWORD',
  },
  {
    name: 'Nextcloud',
    category: 'Files',
    service: 'app',
    image: 'nextcloud:apache',
    port: 8080,
    target: 80,
    path: '/var/www/html',
    summary: 'File sync and collaboration · MariaDB and Redis',
    secret: 'MYSQL_PASSWORD',
  },
  {
    name: 'Vaultwarden',
    category: 'Security',
    service: 'vault',
    image: 'vaultwarden/server:latest',
    port: 8081,
    target: 80,
    path: '/data',
    summary: 'Password vault · use localhost or a trusted HTTPS proxy',
  },
  {
    name: 'Home Assistant',
    category: 'Home',
    service: 'homeassistant',
    image: 'ghcr.io/home-assistant/home-assistant:stable',
    port: 8123,
    target: 8123,
    path: '/config',
    summary: 'Home automation · bridge networking with manual device setup',
  },
  ...moreApps,
] as const
export const appDirectory = (name: string) => '/srv/zentauri/apps/' + name
export const catalog = apps
export type BuiltIn = (typeof apps)[number]

export function appStores(app: BuiltIn) {
  const recipe = extendedRecipe(app.name)
  if (recipe) {
    const paths = recipe.paths.map((target, i) => ({
      service: app.service as string,
      leaf: ['data', 'config', 'media', 'cache'][i],
      target,
      readOnly: recipe.readOnly?.includes(target) ?? false,
    }))
    if (app.name === 'WordPress')
      paths.push({ service: 'database', leaf: 'database', target: '/var/lib/mysql', readOnly: false })
    return paths
  }
  const stores = [
    {
      service: app.service as string,
      leaf: 'data',
      target: app.path as string,
      readOnly: app.name === 'Nginx',
    },
  ]
  function add(service: string, leaf: string, target: string, readOnly = false) {
    stores.push({ service, leaf, target, readOnly })
  }
  if (app.name === 'MongoDB') add(app.service, 'config', '/data/configdb')
  if (app.name === 'Jellyfin') {
    add(app.service, 'cache', '/cache')
    add(app.service, 'media', '/media', true)
  }
  if (app.name === 'Nextcloud' || app.name === 'Immich') {
    add('database', 'database', app.name === 'Immich' ? '/var/lib/postgresql' : '/var/lib/mysql')
    add('redis', 'queue', '/data')
  }
  if (app.name === 'Immich') {
    add(app.service, 'cache', '/cache')
    add('immich-machine-learning', 'models', '/cache')
  }
  return stores
}

export function companionImages(app: BuiltIn, tag: string): Record<string, string> {
  if (app.name === 'Immich')
    return {
      'immich-machine-learning': 'ghcr.io/immich-app/immich-machine-learning:' + tag,
      database: 'ghcr.io/immich-app/postgres:19-vectorchord1.5.0',
      redis: 'valkey/valkey:9',
    }
  if (app.name === 'WordPress') return { database: 'mariadb:11.4' }
  if (app.name === 'Nextcloud') return { database: 'mariadb:11.4', redis: 'redis:7-alpine' }
  return {}
}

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
  const stores = appStores(app).filter(({ leaf }) => {
    if (web && !path && !install) return false
    return !(app.name === 'MongoDB' && leaf === 'config' && !install && !path.endsWith('/data'))
  })
  const volumeName = (leaf: string) => (install ? leaf + '_' + install.volumeId : leaf)
  const mounts = (service: string) =>
    stores
      .filter((m) => m.service === service)
      .map(({ leaf, target, readOnly }) => {
        if (!path)
          return {
            type: 'volume',
            source: volumeName(leaf),
            target,
            ...(readOnly ? { read_only: true } : {}),
          }
        const source =
          leaf === 'data' ? path : path.endsWith('/data') ? path.slice(0, -4) + leaf : path + '-' + leaf
        return { type: 'bind', source, target, read_only: readOnly, bind: { create_host_path: false } }
      })
  const cache = app.name === 'Redis' || app.name === 'Valkey' ? app.name.toLowerCase() : ''
  const extra = extendedRecipe(app.name)
  let command: string[] | undefined = extra?.command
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
  for (const [key, val] of Object.entries(extra?.environment || {}))
    if (!names.has(key)) environment[key] = val
  if (app.name === 'MongoDB' && !names.has('MONGO_INITDB_ROOT_USERNAME'))
    environment.MONGO_INITDB_ROOT_USERNAME = 'root'
  const runtime = {
    restart,
    ...(cpus !== undefined ? { cpus: String(cpus) } : {}),
    ...(memory !== undefined ? { mem_limit: memory + 'm' } : {}),
  }
  const health = (test: string[]) => ({
    test,
    interval: '10s',
    timeout: '5s',
    retries: 12,
    start_period: '30s',
  })
  const deps = companionImages(app, tag || app.image.split(':')[1])
  const companions: Record<string, object> = {}
  if (app.name === 'Nextcloud' || app.name === 'Immich') {
    const pictures = app.name === 'Immich'
    const db = pictures
      ? {
          environment: {
            POSTGRES_USER: 'postgres',
            POSTGRES_PASSWORD: environment.DB_PASSWORD,
            POSTGRES_DB: 'immich',
            POSTGRES_INITDB_ARGS: '--data-checksums',
          },
          shm_size: '128mb',
          healthcheck: health(['CMD', 'pg_isready', '-U', 'postgres', '-d', 'immich']),
        }
      : {
          environment: {
            MARIADB_DATABASE: 'nextcloud',
            MARIADB_USER: 'nextcloud',
            MARIADB_PASSWORD: environment.MYSQL_PASSWORD,
            ...(install
              ? { MARIADB_ROOT_PASSWORD: '${MARIADB_ROOT_PASSWORD:?required}' }
              : { MARIADB_RANDOM_ROOT_PASSWORD: '1' }),
          },
          command: ['--transaction-isolation=READ-COMMITTED'],
          healthcheck: health(['CMD', 'healthcheck.sh', '--connect', '--innodb_initialized']),
        }
    Object.assign(
      environment,
      pictures
        ? {
            DB_HOSTNAME: 'database',
            DB_USERNAME: 'postgres',
            DB_DATABASE_NAME: 'immich',
            REDIS_HOSTNAME: 'redis',
          }
        : {
            MYSQL_HOST: 'database',
            MYSQL_DATABASE: 'nextcloud',
            MYSQL_USER: 'nextcloud',
            REDIS_HOST: 'redis',
          },
    )
    companions.database = { image: deps.database, ...runtime, volumes: mounts('database'), ...db }
    companions.redis = {
      image: deps.redis,
      ...runtime,
      volumes: mounts('redis'),
      healthcheck: health(['CMD', pictures ? 'valkey-cli' : 'redis-cli', 'ping']),
    }
    if (pictures) {
      const ml = 'immich-machine-learning'
      companions[ml] = { image: deps[ml], ...runtime, volumes: mounts(ml) }
    }
  }
  if (app.name === 'WordPress') {
    Object.assign(environment, {
      WORDPRESS_DB_HOST: 'database',
      WORDPRESS_DB_USER: 'wordpress',
      WORDPRESS_DB_NAME: 'wordpress',
    })
    companions.database = {
      image: deps.database,
      ...runtime,
      volumes: mounts('database'),
      environment: {
        MARIADB_DATABASE: 'wordpress',
        MARIADB_USER: 'wordpress',
        MARIADB_PASSWORD: environment.WORDPRESS_DB_PASSWORD,
        ...(install
          ? { MARIADB_ROOT_PASSWORD: '${MARIADB_ROOT_PASSWORD:?required}' }
          : { MARIADB_RANDOM_ROOT_PASSWORD: '1' }),
      },
      healthcheck: health(['CMD', 'healthcheck.sh', '--connect', '--innodb_initialized']),
    }
  }
  const mainMounts = mounts(app.service)
  const service = {
    image: tag ? app.image.split(':')[0] + ':' + tag : app.image,
    ...runtime,
    ports: [address + ':' + port + ':' + app.target],
    ...(mainMounts.length ? { volumes: mainMounts } : {}),
    ...(command ? { command } : {}),
    ...(Object.keys(environment).length ? { environment } : {}),
    ...(extra?.hostname ? { hostname: extra.hostname } : {}),
    ...(Object.keys(companions).length
      ? {
          depends_on: {
            database: { condition: 'service_healthy' },
            ...(companions.redis ? { redis: { condition: 'service_healthy' } } : {}),
          },
        }
      : {}),
  }
  return {
    name: app.name.toLowerCase().replace(/[ .]/g, '-'),
    yaml: JSON.stringify(
      {
        ...(install ? { 'x-zentauri-app': app.name } : {}),
        services: { [app.service]: service, ...companions },
        ...(!path && stores.length
          ? { volumes: Object.fromEntries(stores.map((m) => [volumeName(m.leaf), {}])) }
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
