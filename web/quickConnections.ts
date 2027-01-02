import type { Snapshot } from './model.ts'
import type { BuiltIn } from './stackCatalog.ts'
import { templateEnv } from './stackCatalog.ts'

export const sharedApps = ['Nextcloud', 'WordPress', 'Grafana', 'Gitea']
export type DatabaseSettings = { target: string; name: string; user: string; password: string }
export function databaseTargets(app: BuiltIn, data: Snapshot) {
  if (!sharedApps.includes(app.name)) return []
  const postgres = ['Grafana', 'Gitea'].includes(app.name)
  return data.containers.flatMap((c) => {
    const image = (c.imageRef || c.image).split('@')[0].split('/').at(-1)?.split(':')[0]
    if (
      c.state !== 'running' ||
      c.oneOff ||
      !image ||
      !(postgres ? image === 'postgres' : ['mariadb', 'mysql'].includes(image))
    )
      return []
    return (c.networks || [])
      .filter((n) => !['bridge', 'host', 'none'].includes(n) && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(n))
      .map((network) => ({ id: c.id + ':' + network, host: c.name, network, image, postgres }))
  })
}
export function databaseIssue(app: BuiltIn, settings: DatabaseSettings, data: Snapshot) {
  if (!databaseTargets(app, data).some((item) => item.id === settings.target))
    return 'Choose a running database on a user-defined network.'
  if (![settings.user, settings.name].every((v) => /^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/.test(v)))
    return 'Enter a database and user name with letters, digits, underscores or hyphens.'
  if (!settings.password || /['\\\r\n\x00]/.test(settings.password))
    return 'Enter a non-empty, single-line database password without apostrophes or backslashes.'
  return ''
}
export function connectDatabase(
  app: BuiltIn,
  settings: DatabaseSettings,
  data: Snapshot,
  request: { yaml: string; env: string },
) {
  const target = databaseTargets(app, data).find((t) => t.id === settings.target)
  const error = databaseIssue(app, settings, data)
  if (!target || error) throw Error(error || 'Database unavailable.')
  const model = JSON.parse(request.yaml)
  const main = model.services[app.service]
  const database = model.services.database
  if (database) {
    for (const mount of database.volumes || [])
      if (mount.type === 'volume') delete model.volumes[mount.source]
    delete model.services.database
    delete main.depends_on.database
    if (!Object.keys(main.depends_on).length) delete main.depends_on
  }
  const keys: Record<string, [string, string, string, string]> = {
    WordPress: ['WORDPRESS_DB_HOST', 'WORDPRESS_DB_NAME', 'WORDPRESS_DB_USER', 'WORDPRESS_DB_PASSWORD'],
    Nextcloud: ['MYSQL_HOST', 'MYSQL_DATABASE', 'MYSQL_USER', 'MYSQL_PASSWORD'],
    Grafana: ['GF_DATABASE_HOST', 'GF_DATABASE_NAME', 'GF_DATABASE_USER', 'GF_DATABASE_PASSWORD'],
    Gitea: [
      'GITEA__database__HOST',
      'GITEA__database__NAME',
      'GITEA__database__USER',
      'GITEA__database__PASSWD',
    ],
  }
  const [host, name, user, password] = keys[app.name]
  const environment = (main.environment ||= {})
  if (app.name === 'Grafana') environment.GF_DATABASE_TYPE = 'postgres'
  if (app.name === 'Gitea') environment.GITEA__database__DB_TYPE = 'postgres'
  environment[host] = target.host + (target.postgres ? ':5432' : '')
  environment[name] = settings.name
  environment[user] = settings.user
  environment[password] = '${' + password + ':?required}'
  main.networks = ['default', 'shared_db']
  model.networks = { default: {}, shared_db: { external: true, name: target.network } }
  model['x-zentauri-shared-database'] = true
  request.yaml = JSON.stringify(model, null, 2)
  request.env = [
    ...request.env
      .split('\n')
      .filter(
        (line) => line && !line.startsWith(password + '=') && !line.startsWith('MARIADB_ROOT_PASSWORD='),
      ),
    templateEnv({ [password]: settings.password }),
  ].join('\n')
}

type ProxyRoute = { label: string; user: string; target: string }
export type ProxyState = {
  available: boolean
  message?: string
  enabled: boolean
  revision: string
  networkRevision: string
  port: number
  dns: boolean
  dnsPort: number
  routes: ProxyRoute[]
  targets: { id: string; name: string; port: number; internal: number }[]
  state: string
}
export function proxyPlan(state: ProxyState, target: string, label: string, user: string, password: string) {
  if (!state.available || !state.targets.some((t) => t.id === target))
    throw Error('Refresh the running app and enable network access before adding an HTTPS route.')
  if (!state.enabled && state.routes.length)
    throw Error('There are disabled routes. Review them under App proxy before enabling this route.')
  if (!/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(label) || state.routes.some((r) => r.label === label))
    throw Error('Use an unused app label with 2–32 lowercase letters, digits or hyphens.')
  if (state.routes.some((r) => r.target === target))
    throw Error('A proxy route already points to this service. Manage it under App proxy.')
  if (!/^[a-zA-Z0-9_.-]{1,48}$/.test(user) || password.length < 12)
    throw Error('Enter a login and a password of at least 12 characters.')
  return {
    enabled: true,
    revision: state.revision,
    networkRevision: state.networkRevision,
    port: state.port,
    dns: state.dns,
    dnsPort: state.dnsPort,
    routes: [
      ...state.routes.map((r) => ({ label: r.label, target: r.target, user: r.user, password: '' })),
      { label, user, password, target },
    ],
  }
}
