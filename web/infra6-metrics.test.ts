import assert from 'node:assert/strict'
import test from 'node:test'
import { diagnose, deltas, logLines, percentile, type Point } from './infra6-metrics.ts'
const sample: Point = {
  time: 1,
  cpu: 1,
  memory: 5000,
  rx: 600,
  tx: 1200,
  restarts: 0,
  unhealthy: false,
  running: true,
}
test('Monitoring Pro ignores counter resets and missing samples', () => {
  const rows = [
    sample,
    { ...sample, time: 11, rx: 1600 },
    { ...sample, time: 21 },
    { ...sample, time: 31, rx: null },
  ]
  assert.deepEqual(deltas(rows, 'rx'), [null, 100, null, null])
  assert.equal(percentile([null, null], 0.95), null)
  assert.equal(diagnose(rows, 0).cores, null)
})
test('Monitoring Pro groups pressure episodes and parses timestamped logs', () => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ ...sample, time: i + 1 }))
  rows.push(
    ...[9, 10].map((time) => ({ ...sample, time, cpu: 55, memory: 9900, restarts: 2, unhealthy: true })),
  )
  const advice = diagnose(rows, 10000)
  assert.equal(advice.alerts.length, 4)
  assert.equal(advice.cores, 0.7)
  assert.deepEqual(
    logLines('2024-01-01T00:00:00.123456789Z hello\ninvalid').map((r) => r.op),
    ['hello'],
  )
})
