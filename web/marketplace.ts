import type { EditorDraft } from './quickInstall.ts'
export type Recipe = {
  name: string
  image: string
  target: number
  port: number
  storage: string
  description: string
  screenshot?: string
}
export type Catalog = { version: number; publisher: string; apps: Recipe[] }
export function checkRecipe(r: Recipe) {
  if (
    !r ||
    typeof r.name !== 'string' ||
    !/^[a-z0-9][a-z0-9_-]{0,40}$/.test(r.name) ||
    ['constructor', 'prototype'].includes(r.name) ||
    typeof r.image !== 'string' ||
    !/^[a-z0-9][a-z0-9._/-]*:[\w.-]+$/.test(r.image) ||
    typeof r.storage !== 'string' ||
    (r.storage && (!/^\/[a-zA-Z0-9/_-]+$/.test(r.storage) || r.storage.startsWith('//'))) ||
    typeof r.description !== 'string' ||
    r.description.length > 2000 ||
    [r.port, r.target].some((p) => !Number.isInteger(p) || p < 1 || p > 65535) ||
    (r.screenshot !== undefined &&
      (typeof r.screenshot !== 'string' ||
        !/^data:image\/(?:jpeg|png);base64,[a-zA-Z0-9+/=]+$/.test(r.screenshot)))
  )
    throw Error('Use a lowercase service name, a tagged image, valid ports and an absolute mount target.')
}
const raw = (s: string) => Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0))
export async function verifyCatalog(file: ArrayBuffer, signature: string, key: string) {
  if (file.byteLength > 3000000 || !crypto.subtle)
    throw Error('Use a catalog up to 3 MB on localhost or HTTPS.')
  const signer = await crypto.subtle.importKey('raw', raw(key), 'Ed25519', false, ['verify'])
  if (!(await crypto.subtle.verify('Ed25519', signer, raw(signature), file)))
    throw Error('The signature does not match the catalog and key.')
  const c: Catalog = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file))
  if (
    typeof c.publisher !== 'string' ||
    !c.publisher.trim() ||
    c.publisher.length > 120 ||
    !Number.isSafeInteger(c.version) ||
    c.version < 1 ||
    !Array.isArray(c.apps) ||
    !c.apps.length ||
    c.apps.length > 64
  )
    throw Error('Invalid publisher, version or app count.')
  c.apps.forEach(checkRecipe)
  if (new Set(c.apps.map((r) => r.name)).size !== c.apps.length) throw Error('Duplicate template name.')
  return c
}
type Service = {
  image: string
  ports?: string[]
  depends_on?: string[]
  environment?: Record<string, string>
  volumes?: string[]
  command?: string[]
  devices?: string[]
  user?: string
}
type Services = Record<string, Service>
type Bundle = { title: string; guide: string; services: Services }
const service = (image: string, path: string, port?: number, host = port, depends?: string[]): Service => ({
  image,
  ...(path ? { volumes: [path] } : {}),
  ...(port ? { ports: ['127.0.0.1:' + host + ':' + port] } : {}),
  ...(depends ? { depends_on: depends } : {}),
})
const required = (key: string) => '${' + key + ':?Set ' + key + ' in the environment editor}'
const redis = service('redis:7-alpine', '/data')
const dbPass = required('DB_PASSWORD')
export const bundles: Bundle[] = [
  {
    title: 'Media Center',
    guide:
      'Create a shared media directory, grant access to the service users and finish setup in Jellyfin. Connect Sonarr, Radarr and Seerr using service names. Configure your own download client separately.',
    services: {
      jellyfin: {
        ...service('jellyfin/jellyfin:latest', '/config', 8096),
        volumes: ['/config', '/cache', '@media:/media:ro'],
      },
      sonarr: {
        ...service('lscr.io/linuxserver/sonarr:latest', '/config', 8989),
        volumes: ['/config', '@media:/media'],
      },
      radarr: {
        ...service('lscr.io/linuxserver/radarr:latest', '/config', 7878, 7879),
        volumes: ['/config', '@media:/media'],
      },
      seerr: service('ghcr.io/seerr-team/seerr:latest', '/app/config', 5055, 5055, [
        'jellyfin',
        'sonarr',
        'radarr',
      ]),
    },
  },
  {
    title: 'Development',
    guide:
      'Set DB_PASSWORD, start PostgreSQL and complete the Gitea wizard. Redis is available to development services as redis:6379.',
    services: {
      gitea: {
        ...service('docker.gitea.com/gitea:latest', '/data', 3000, 3001, ['postgres', 'redis']),
        environment: {
          GITEA__database__DB_TYPE: 'postgres',
          GITEA__database__HOST: 'postgres:5432',
          GITEA__database__NAME: 'gitea',
          GITEA__database__USER: 'gitea',
          GITEA__database__PASSWD: dbPass,
        },
      },
      postgres: {
        ...service('postgres:16-alpine', '/var/lib/postgresql/data'),
        environment: { POSTGRES_USER: 'gitea', POSTGRES_PASSWORD: dbPass, POSTGRES_DB: 'gitea' },
      },
      redis,
    },
  },
  {
    title: 'Monitoring',
    guide:
      'Make the Grafana and Prometheus folders writable by their image users. Add http://prometheus:9090 as a Grafana data source. Configure scrape jobs and Kuma monitors separately.',
    services: {
      grafana: {
        ...service('grafana/grafana:latest', '/var/lib/grafana', 3000, 3002, ['prometheus']),
        environment: { GF_SECURITY_ADMIN_PASSWORD: required('ADMIN_PASSWORD') },
      },
      prometheus: service('prom/prometheus:latest', '/prometheus', 9090),
      kuma: service('louislam/uptime-kuma:1', '/app/data', 3001, 3003),
    },
  },
  {
    title: 'Personal Cloud',
    guide:
      'Set two independent database passwords. Complete the Nextcloud administrator setup at the published address. Include both database and app files in backups.',
    services: {
      nextcloud: {
        ...service('nextcloud:apache', '/var/www/html', 80, 8088, ['mariadb', 'redis']),
        environment: {
          MYSQL_HOST: 'mariadb',
          MYSQL_DATABASE: 'cloud',
          MYSQL_USER: 'cloud',
          MYSQL_PASSWORD: dbPass,
          REDIS_HOST: 'redis',
        },
      },
      mariadb: {
        ...service('mariadb:11', '/var/lib/mysql'),
        environment: {
          MARIADB_DATABASE: 'cloud',
          MARIADB_USER: 'cloud',
          MARIADB_PASSWORD: dbPass,
          MARIADB_ROOT_PASSWORD: required('DB_ROOT_PASSWORD'),
        },
      },
      redis,
    },
  },
  {
    title: 'Smart Home',
    guide:
      'Set RADIO_DEVICE to a serial device path. Provide a Mosquitto config with a private authenticated listener and a password file in mosquitto/config. Configure the coordinator and MQTT credentials in Zigbee2MQTT, then connect Home Assistant.',
    services: {
      assistant: service('ghcr.io/home-assistant/home-assistant:stable', '/config', 8123, 8123, [
        'mosquitto',
      ]),
      mosquitto: { image: 'eclipse-mosquitto:2', volumes: ['/mosquitto/config', '/mosquitto/data'] },
      zigbee: {
        ...service('ghcr.io/koenkk/zigbee2mqtt:latest', '/app/data', 8080, 8099, ['mosquitto']),
        devices: [required('RADIO_DEVICE') + ':/dev/ttyACM0'],
        environment: { ZIGBEE2MQTT_CONFIG_MQTT_SERVER: 'mqtt://mosquitto:1883' },
      },
    },
  },
  {
    title: 'AI Workspace',
    guide:
      'Set WEBUI_SECRET_KEY. Create the first Open WebUI account locally. Download a model separately and configure Qdrant at http://qdrant:6333 if needed. No accelerator is required by this template.',
    services: {
      ollama: service('ollama/ollama:latest', '/root/.ollama'),
      qdrant: service('qdrant/qdrant:latest', '/qdrant/storage'),
      webui: {
        ...service('ghcr.io/open-webui/open-webui:main', '/app/backend/data', 8080, 3080, [
          'ollama',
          'qdrant',
        ]),
        environment: {
          OLLAMA_BASE_URL: 'http://ollama:11434',
          WEBUI_SECRET_KEY: required('WEBUI_SECRET_KEY'),
        },
      },
    },
  },
]
export function customRecipe(r: Recipe): Bundle {
  checkRecipe(r)
  return {
    title: r.name,
    guide: r.description,
    services: { [r.name]: service(r.image, r.storage, r.target, r.port) },
  }
}
export function composeBundle(bundle: Bundle, name: string, root: string): EditorDraft {
  if (!/^[a-z0-9][a-z0-9_-]{0,60}$/.test(name) || !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(root))
    throw Error('Check the stack name and absolute storage folder.')
  const services = Object.fromEntries(
    Object.entries(bundle.services).map(([id, s]) => [
      id,
      {
        ...s,
        restart: 'unless-stopped',
        volumes: s.volumes?.map(
          (p) => root + '/' + name + '/' + (p.startsWith('@') ? p.slice(1) : id + p + ':' + p),
        ),
      },
    ]),
  )
  const yaml = JSON.stringify({ services }, null, 2)
  const keys = new Set(Array.from(yaml.matchAll(/\$\{(\w+):\?/g), (m) => m[1]))
  return { name, yaml, env: [...keys].map((key) => key + '=').join('\n') }
}
