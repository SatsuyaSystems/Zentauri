import type { Container, Directory, Role, Session, User } from './model'
import { canCommit, editable } from './resourceRoutes.ts'

export type ResolvedDirectory = Directory & { effective?: User[] }
export const roleNames: Record<Role, string> = {
  viewer: 'Viewer',
  helpdesk: 'Helpdesk',
  operator: 'Operator',
  admin: 'Admin',
}
export const priorities: Record<Role, number> = { viewer: 1, helpdesk: 2, operator: 3, admin: 4 }

// Compute display hints from the server-resolved grants. The server authorizes
// each actual request again. Never infer a grant from the name of a container.
export function canManage(user: User, context: string, c: Container) {
  if (c.protected) return false
  if (user.admin) return true
  const space = user.resources?.[context]
  if (
    space?.grants?.some(
      (g) =>
        g.level !== 'view' && ['stack', 'container'].includes(g.target.kind) && g.target.ids.includes(c.id),
    )
  )
    return true
  return (
    !space?.limited &&
    ['operator', 'admin'].includes(user.grants[context]) &&
    (user.limits?.[context]?.includes(c.id) ?? true)
  )
}
export function canManageStack(user: User, context: string, name: string) {
  if (user.admin) return true
  const space = user.resources?.[context]
  return (
    !!space?.grants?.some((g) => g.target.kind === 'stack' && g.target.name === name && g.level !== 'view') ||
    (!space?.limited && ['operator', 'admin'].includes(user.grants[context]))
  )
}
export function rights(user: User, context: string, session?: Session, target?: Container) {
  const role = user.admin ? 'admin' : Object.hasOwn(user.grants, context) ? user.grants[context] : undefined
  const limits =
    !user.admin && user.limits && Object.hasOwn(user.limits, context) ? user.limits[context] : undefined
  const space = user.resources?.[context]
  const share =
    !!target &&
    !!space?.grants?.some(
      (g) => ['stack', 'container'].includes(g.target.kind) && g.target.ids.includes(target.id),
    )
  const scope =
    (!space?.limited || (target ? share : !!space.grants.length)) &&
    (limits === undefined || (target ? limits.includes(target.id) : !!limits.length))
  const read = !!role && scope && !!context
  const admin = read && role === 'admin' && !limits
  const owner = read && user.admin
  const changes = read && !session?.maintenance && !target?.protected
  const unrestricted =
    !!session &&
    !session.gitOnly &&
    !session.limits &&
    !session.restricted &&
    !session.registries &&
    !session.changeControl
  const advanced = owner && changes && unrestricted && session?.editing !== false
  const interactive =
    owner &&
    changes &&
    !!session &&
    !session.gitOnly &&
    !session.restricted &&
    (!target || target.state === 'running')
  const exec = interactive && (session.exec ?? unrestricted),
    attach = interactive && (session.attach ?? unrestricted)
  return {
    role,
    limits,
    read,
    diagnose: read && (share || role !== 'viewer'),
    lifecycle:
      changes && (target ? canManage(user, context, target) : role === 'operator' || role === 'admin'),
    create: changes && admin && !session?.gitOnly,
    remove: changes && admin,
    exportCompose: owner && !target?.protected,
    edit: advanced && (!target || editable(target)),
    commit: advanced && (!target || canCommit(target)),
    exec,
    attach,
    terminal: exec || attach,
    storage: owner && changes && !session?.gitOnly && !session?.restricted,
  }
}

export function sources(directory: Directory, user: User, context: string) {
  if (user.admin) return ['Global admin']
  const result: string[] = user.resources?.[context]?.limited ? ['Resource grants only'] : []
  const direct = directory.users.find((u) => u.name === user.name)?.grants
  if (direct && Object.hasOwn(direct, context)) result.push('Direct')
  const teams = directory.teams.filter((t) => t.members.includes(user.name))
  for (const team of teams) {
    if (Object.hasOwn(team.grants, context)) result.push('Team · ' + team.name)
  }
  for (const g of directory.groups || []) {
    if (!g.contexts.includes(context)) continue
    if (Object.hasOwn(g.users, user.name)) result.push('Group · ' + g.name)
    for (const t of teams) {
      if (Object.hasOwn(g.teams, t.name)) result.push(t.name + ' via ' + g.name)
    }
  }
  return result
}
