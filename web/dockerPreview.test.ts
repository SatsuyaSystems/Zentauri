import test from 'node:test'
import assert from 'node:assert/strict'
import { buildPreview, containerPreview, quoteArgument } from './dockerPreview.ts'
test('CLI previews quote individual arguments and omit sensitive values', () => {
  assert.equal(quoteArgument("a'b"), "'a'\"'\"'b'")
  const preview = containerPreview(
    'app',
    {
      image: 'app:v1',
      memory: '32',
      command: 'private',
      env: 'TOKEN=private',
      labels: 'owner=private',
      mounts: '/private:/etc',
    },
    true,
    false,
  )
  assert.ok(preview.includes("--memory '32m'"))
  assert.ok(!preview.includes('private'))
  assert.equal(containerPreview('app', { image: 'a;untrusted' }, true, false), '')
  assert.equal(buildPreview('demo:1', 'url', 'https://user:token@host/repo.git', 'Dockerfile'), '')
  assert.equal(buildPreview('demo:1', 'url', 'https://host/project.git?q=secret', 'Dockerfile'), '')
  assert.equal(buildPreview('repo:1', 'editor', '', ''), "docker build --tag 'repo:1' - < 'context.tar'")
})
