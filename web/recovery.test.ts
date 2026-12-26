import test from 'node:test'
import assert from 'node:assert/strict'
import { choose } from './recovery.ts'

const rows = [
  ['stack:a', 'container:a', 'network:n'],
  ['container:a', 'network:n', 'volume:v', 'folder:absent'],
  ['volume:v'],
  ['network:n'],
  ['container:b', 'volume:v'],
].map(([key, ...deps]) => ({ key, kind: key.split(':')[0], name: key, detail: '', warnings: [], deps }))

test('Stack selection adds saved dependencies once, without unrelated consumers', () => {
  assert.deepEqual(choose(rows, [], ['stack:a'], true, true), [
    'stack:a',
    'container:a',
    'network:n',
    'volume:v',
  ])
  assert.deepEqual(choose(rows, [], ['stack:a'], true, false), ['stack:a', 'container:a'])
})
test('Data-only rollback and manual exclusions stay selective', () => {
  assert.deepEqual(choose(rows, [], ['volume:v'], true, true), ['volume:v'])
  assert.deepEqual(choose(rows, ['container:a', 'volume:v'], ['volume:v'], false, true), ['container:a'])
})
