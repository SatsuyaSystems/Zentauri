import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gpuOption } from './gpuOption.ts'
test('GPU CLI options preserve comma groups, suppress invalid selectors and limit direct access', () => {
  assert.equal(
    gpuOption('device=GPU-A,GPU-B', 'compute,utility'),
    `--gpus '"device=GPU-A,GPU-B","capabilities=compute,utility"'`,
  )
  assert.equal(gpuOption('all', ''), "--gpus 'all'")
  assert.equal(gpuOption('device=0;bad', ''), '')
  assert.equal(gpuOption('1', 'not-a-capability'), '')
  const direct = gpuOption('nvidia-direct', '')
  assert.equal(direct.match(/,readonly/g)?.length, 4)
  assert.ok(!direct.includes('--privileged'))
})
