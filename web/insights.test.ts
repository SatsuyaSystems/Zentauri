import test from 'node:test'
import assert from 'node:assert/strict'
import { portBindings, diagnostics } from './insights.ts'
import type { Container } from './model.ts'

const c = {
  name: 'service',
  id: 'a'.repeat(64),
  state: 'running',
  status: 'Up 3 days (healthy)',
  restartCount: 0,
} as Container
test('live ephemeral bindings take precedence and keep TCP, UDP, IPv6 and inactive ports', () => {
  const tcp = { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '' }] }
  const active = portBindings([
    {
      ...c,
      bindings: tcp,
      published: {
        '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '52140' }],
        '53/udp': [
          { HostIp: '::', HostPort: '53' },
          { HostIp: '::1', HostPort: '5053' },
        ],
      },
    },
  ])
  assert.deepEqual(
    active.map((p) => [p.host, p.protocol, p.active, p.external]),
    [
      [53, 'udp', true, true],
      [5053, 'udp', true, false],
      [52140, 'tcp', true, false],
    ],
  )
  const inactive = portBindings([{ ...c, state: 'exited', bindings: tcp, published: {} }])
  assert.equal(inactive[0].active, false)
  assert.equal(inactive[0].host, 0)
})
test('a clean exit is distinct from a failed exit, restarting service or absent health signal', () => {
  const rows = diagnostics([
    { ...c, state: 'exited', status: 'Exited (0) 3 days ago' },
    c,
    { ...c, state: 'exited', status: 'Exited (137) 2 minutes ago' },
    { ...c, status: 'Up 3 days (unhealthy)' },
    { ...c, status: 'Up 1 day', restartCount: 4 },
  ])
  assert.deepEqual(
    rows.filter((v) => v.alert).map((v) => v.issue),
    ['Non-zero exit', 'Unhealthy'],
  )
  assert.deepEqual(
    rows.filter((v) => !v.alert).map((v) => v.tab),
    ['Stats', 'Inspect'],
  )
})
