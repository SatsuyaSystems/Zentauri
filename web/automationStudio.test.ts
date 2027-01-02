import { test } from 'node:test'
import assert from 'node:assert/strict'
import { template, reference, move } from './automationStudio.ts'
test('drag and keyboard ordering preserve steps and reject foreign drops', () => {
  const steps = reference().steps
  assert.deepEqual(
    move(steps, 0, 2).map((s) => s.action),
    ['stopEmpty', 'discord', 'checkpoint'],
  )
  assert.deepEqual(move(steps, NaN, 0), steps)
  assert.deepEqual(move(steps, 0, steps.length), steps)
})
test('workflow templates round trip without targets or embedded configuration', () => {
  const p = reference()
  assert.deepEqual(template(JSON.parse(JSON.stringify(p))), p)
  for (const bad of [
    { ...p, id: 'hidden' },
    { ...p, condition: { kind: 'all', children: [] } },
    { ...p, steps: [{ ...p.steps[0], webhook: 'hidden' }] },
    { ...p, steps: [{ ...p.steps[0], action: 'shell' }] },
    { ...p, trigger: 'constructor' },
  ]) {
    assert.throws(() => template(bad))
  }
})
