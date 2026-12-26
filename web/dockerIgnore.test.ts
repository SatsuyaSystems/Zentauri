import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dockerIgnore, sensitiveFile } from './dockerIgnore.ts'
test('Docker context exclusions preserve rooted paths, directory rules, pattern order and explicit includes', () => {
  const ignore = dockerIgnore(
    '# comment\n./build/\n**/node_modules\n**/*.log\n!test/keep.log\nfile[0-9].?\n/*.md',
  )
  for (const name of [
    'build/app.js',
    'node_modules/one',
    'src/node_modules/dep',
    'test/main.log',
    'a.log',
    'file4.a',
    'README.md',
  ])
    assert.ok(ignore(name), name)
  for (const name of ['src/build/app.js', 'test/keep.log', 'test/index.js', 'file4.abc', 'src/README.md'])
    assert.ok(!ignore(name), name)
  assert.ok(dockerIgnore('**/private/**')('a/private/k'))
  assert.throws(() => dockerIgnore('!'))
  assert.throws(() => dockerIgnore('bad**escape'))
})
test('risk-sensitive paths are omitted from directory previews', () => {
  for (const name of [
    '.git/config',
    'a/.ssh/id_rsa',
    'sub/.env.dev',
    'cert.pem',
    '.kube/config',
    '.docker/config.json',
  ])
    assert.ok(sensitiveFile(name))
  assert.ok(!sensitiveFile('src/main.ts'))
})
