import test from 'node:test'
import assert from 'node:assert/strict'
import { compareUptime } from './uptime.ts'
test('numeric uptime across units, with unknown and stopped last in both directions', () => {
  const rows = [
    { name: 'ten', state: 'running', startedAt: '2026-03-05T00:00:00.123456Z' },
    { name: 'two', state: 'running', startedAt: '2026-03-05T08:00:00Z' },
    { name: 'old', state: 'exited', startedAt: '2025-02-01T04:00:00Z' },
    { name: 'unknown', state: 'running' },
  ]
  assert.deepEqual(
    rows.sort((a, b) => compareUptime(a, b)).map((c) => c.name),
    ['two', 'ten', 'old', 'unknown'],
  )
  assert.deepEqual(
    rows.sort((a, b) => compareUptime(a, b, true)).map((c) => c.name),
    ['ten', 'two', 'old', 'unknown'],
  )
})
