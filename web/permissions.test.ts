import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rights, sources } from './permissions.ts'
import type { Container, Session, User } from './model'

const admin: User = { name: 'owner', admin: true, grants: {} }
const session: Session = { setup: false, contexts: ['local'], user: admin }
const c = { id: 'a'.repeat(64), state: 'running', name: 'app' } as Container

test('Read-only roles, protected targets and restricted container IDs', () => {
  const sam: User = { name: 'sam', grants: { local: 'helpdesk' }, admin: false }
  const help = rights(sam, 'local', session, c)
  assert.ok(help.read && help.diagnose && !help.lifecycle && !help.terminal)
  assert.equal(rights(sam, 'other', session, c).read, false)
  const limited: User = { ...sam, grants: { local: 'operator' }, limits: { local: [c.id] } }
  assert.ok(rights(limited, 'local', session, c).lifecycle)
  assert.ok(!rights(limited, 'local', session, { ...c, id: 'b'.repeat(64) }).read)
  assert.ok(!rights(limited, 'local', session, { ...c, protected: true }).lifecycle)
  assert.ok(!rights({ ...sam, grants: { local: 'viewer' } }, 'local', session, c).diagnose)
  assert.deepEqual(
    sources(
      { users: [sam], teams: [{ name: 'Ops', members: ['sam'], grants: { local: 'operator' } }] },
      sam,
      'local',
    ),
    ['Direct', 'Team · Ops'],
  )
})

test('Policies separately gate diagnostics, standard creation, advanced editing and terminal', () => {
  const limits = rights(admin, 'local', { ...session, limits: true }, c)
  assert.ok(
    limits.read &&
      limits.diagnose &&
      limits.create &&
      limits.lifecycle &&
      !limits.edit &&
      !limits.terminal &&
      limits.exportCompose,
  )
  const git = rights(admin, 'local', { ...session, gitOnly: true }, c)
  assert.ok(git.read && git.lifecycle && git.exportCompose && !git.create && !git.edit && !git.terminal)
  const maintenance = rights(admin, 'local', { ...session, maintenance: true }, c)
  assert.ok(maintenance.diagnose && !maintenance.lifecycle && !maintenance.remove && !maintenance.terminal)
  assert.ok(!rights(admin, 'local', session, { ...c, state: 'exited' }).terminal)
  assert.ok(rights(admin, 'local', session, c).commit)
  const swarm = rights(admin, 'local', session, { ...c, swarmStack: 'front' })
  assert.ok(!swarm.commit && !swarm.edit)
  assert.ok(!rights(admin, 'local', session, { ...c, oneOff: true }).edit)
})

test('Actual session switches separate Exec, Attach and advanced writes', () => {
  const attachOnly = { ...session, exec: false, attach: true, editing: false, limits: true }
  const access = rights(admin, 'local', attachOnly, c)
  assert.ok(access.attach && !access.exec && !access.edit && !access.commit)
  assert.equal(rights(admin, 'local', { ...attachOnly, restricted: true }, c).attach, false)
  assert.equal(rights(admin, 'local', { ...attachOnly, maintenance: true }, c).attach, false)
  assert.equal(rights(admin, 'local', attachOnly, { ...c, protected: true }).attach, false)
  const exec = rights(admin, 'local', { ...session, exec: true, attach: false }, c)
  assert.ok(exec.exec && !exec.attach && exec.edit)
})
test('Resource-only operator can have mixed View and Owner grants', () => {
  const allowed = { kind: 'stack' as const, name: 'site', ids: [c.id], created: 0 }
  const other = { kind: 'container' as const, name: 'db', ids: ['b'.repeat(64)], created: 0 }
  const mixed: User = {
    name: 'Alex',
    admin: false,
    grants: { local: 'operator' },
    resources: {
      local: {
        limited: true,
        grants: [
          { target: allowed, level: 'view', version: 'a' },
          { target: other, level: 'owner', version: 'b' },
        ],
      },
    },
  }
  const view = rights(mixed, 'local', session, c)
  assert.ok(view.read && view.diagnose && !view.lifecycle && !view.terminal)
  const op = rights(mixed, 'local', session, { ...c, id: other.ids[0] })
  assert.ok(op.read && op.diagnose && op.lifecycle && !op.remove && !op.exec && !op.attach)
  const replacement = rights(mixed, 'local', session, { ...c, id: 'c'.repeat(64) })
  assert.ok(!replacement.read && !replacement.lifecycle)
})
