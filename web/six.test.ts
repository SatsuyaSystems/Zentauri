import test from 'node:test'
import assert from 'node:assert/strict'
import { graph, updateYaml } from './visualCompose.ts'
import { readCard, recipeDraft } from './assistCards.ts'
import type { Container } from './model.ts'
const start =
  '# keep me\nservices:\n  web:\n    image: nginx:stable-alpine\n    environment:\n      KEY: ${SOURCE:?required}\n  db:\n    image: redis:7-alpine\n    networks: [private]\nnetworks:\n  private: {}\n'
test('visual changes preserve unrelated YAML, detect dependency cycles and share a network', () => {
  const a = updateYaml(start, { op: 'dependency', name: 'web', peer: 'db' })
  const b = updateYaml(a, { op: 'network', name: 'web', peer: 'db' })
  assert.match(b, /# keep me/)
  assert.ok(b.includes('${SOURCE:?required}'))
  assert.deepEqual(graph(b).nodes[0].nets, ['default', 'private'])
  assert.throws(() => updateYaml(a, { op: 'dependency', name: 'db', peer: 'web' }), /circular/)
  assert.throws(() => updateYaml(a, { op: 'remove', name: 'db' }), /Detach/)
  assert.deepEqual(
    graph(updateYaml(a, { op: 'detach', name: 'web', field: 'depends_on', index: 0 })).nodes[0].dependencies,
    [],
  )
})
test('visual changes build from an empty draft, detect collisions and disallow path traversal', () => {
  const a = updateYaml('', { op: 'add', name: 'web', image: 'nginx:stable-alpine' })
  const b = updateYaml(a, { op: 'port', name: 'web', port: '1222', target: '80' })
  assert.deepEqual(graph(b).nodes[0].ports, ['127.0.0.1:1222:80'])
  const c = { name: 'live', bindings: { '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '1222' }] } } as Container
  assert.equal(graph(b, [c]).problems.length, 1)
  assert.throws(() => updateYaml(a, { op: 'mount', path: '/path/../etc', target: '/data', name: 'web' }))
  assert.throws(() => graph('services: {bad: !custom foo}'))
  assert.throws(() => graph('services: {a: {}, a: {}}'))
  assert.throws(() => graph('services: {a: &self {ports: [*self]}}'))
})
test('declarative card permissions never enable scripts or auto-activate templates', () => {
  assert.throws(() => readCard('{"kind":"apps","title":"bad","script":"x"}'))
  assert.throws(() => readCard('{"kind":"constructor","title":"bad"}'))
  const r = {
    name: 'test',
    image: 'nginx:stable-alpine',
    port: 8080,
    target: 80,
    storage: '/data',
    description: 'demo',
  }
  const c = readCard(JSON.stringify({ kind: 'template', title: 'demo', recipe: r }))
  assert.equal(c.enabled, false)
  const draft = recipeDraft(c.recipe!)
  assert.match(draft.yaml, /127\.0\.0\.1:8080:80/)
  assert.ok(draft.yaml.includes('/srv/zentauri/apps/test/'))
  assert.throws(() => recipeDraft({ ...r, storage: '/../other' }))
})
import { workflowDraft } from './assistCards.ts'
test('model workflows are target-free templates and reject arbitrary commands and unsafe stop', () => {
  const a = {
    trigger: 'idle',
    condition: 'empty',
    steps: ['checkpoint', 'stopEmpty'],
    target: 'private',
    token: 'ignored',
  }
  const p = workflowDraft(a)
  assert.ok(!('target' in p) && !('token' in p))
  assert.throws(() => workflowDraft({ ...a, steps: ['stopEmpty'] }))
  assert.throws(() => workflowDraft({ ...a, steps: ['exec'] }))
  assert.throws(() => workflowDraft({ ...a, minutes: -1 }))
})
