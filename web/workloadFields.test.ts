import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountLine, mountRow, portLine, portRow, commandArgs } from './workloadFields.ts'
import { buildArchive } from './archive.ts'
test('port rows keep a host IP, ephemeral ports and protocol', () => {
  for (const sample of [
    '127.0.0.1:8080:80/tcp',
    '[::1]:8053:53/udp',
    '[2001:db8::1]::80/tcp',
    ':8080/tcp',
    '5053:53/udp',
  ]) {
    assert.equal(portLine(portRow(sample)), sample)
  }
  assert.equal(portLine(portRow('8080:80')), '8080:80/tcp')
})
test('mount rows keep mode and detect host binds', () => {
  for (const sample of ['/srv/my stuff:/app:ro', 'named_data:/var/lib/db:rw'])
    assert.equal(mountLine(mountRow(sample)), sample)
  assert.deepEqual(mountRow('named_data:/var/lib/db'), ['Volume', 'named_data', '/var/lib/db', 'rw'])
})
test('command arguments keep whitespace and reject invalid arrays', () => {
  assert.deepEqual(commandArgs('["foo bar","a",""]'), ['foo bar', 'a', ''])
  assert.deepEqual(commandArgs(''), [])
  assert.equal(commandArgs('echo hello'), undefined)
  assert.equal(commandArgs('[123]'), undefined)
})
test('Dockerfile context includes only selected regular files', async () => {
  const file = new File(['hello'], 'original.txt')
  const archive = buildArchive('FROM scratch\nCOPY data/message /message', [{ name: 'data/message', file }])
  const content = new Uint8Array(await archive.arrayBuffer())
  const nameAt = (i: number) => new TextDecoder().decode(content.slice(i, i + 100)).split('\0')[0]
  assert.equal(nameAt(0), 'Dockerfile')
  assert.equal(nameAt(1024), 'data/message')
  assert.equal(archive.size, 3072)
  assert.equal(new TextDecoder().decode(content.slice(1536, 1541)), 'hello')
  for (const name of ['/etc/passwd', '../relative', 'path/../escape', 'Dockerfile', 'a'.repeat(100)]) {
    assert.throws(() => buildArchive('FROM scratch', [{ name, file }]))
  }
  assert.throws(() =>
    buildArchive('FROM scratch', [
      { name: 'a', file },
      { name: 'a', file },
    ]),
  )
})
