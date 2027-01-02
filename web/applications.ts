import type { Container, Snapshot } from './model.ts'
export type Application = {
  key: string
  name: string
  stack: boolean
  members: Container[]
  managed: boolean
  tracked: boolean
}
export function applicationGroups(data: Snapshot) {
  const projects = new Map(data.deployments.map((d) => [d.name, d]))
  const groups = new Map<string, Application>()
  for (const c of data.containers) {
    if (c.oneOff || c.swarmService) continue
    const key = c.stack ? 'project:' + c.stack : 'container:' + c.id
    const row = groups.get(key) || {
      key,
      name: c.stack || c.name,
      stack: !!c.stack,
      members: [] as Container[],
      managed: c.stack ? projects.has(c.stack) : !!c.zentauri,
      tracked: false,
    }
    row.members.push(c)
    row.tracked ||= !!(c.stack ? c.stackEnrolled : c.enrolled)
    groups.set(key, row)
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name))
}
export function appPage(key: string) {
  return '#/applications?app=' + encodeURIComponent(key)
}
export const databaseImage = (image: string) =>
  /(^|\/)(?:postgres|mariadb|mysql|mongo|redis|valkey|influxdb|couchdb|timescaledb|percona|cockroachdb)(?:$|[:@])/i.test(
    image,
  )
