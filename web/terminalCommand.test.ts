import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachLine, commandArgs } from './terminalCommand.ts'

test('Attach accepts exactly one printable line up to 4096 bytes', () => {
  for (const input of ['', 'a\nfoo', 'a\r', '\x03', 'a\u2028b', 'ü'.repeat(2049)]) {
    assert.ok(!attachLine(input))
  }
  assert.ok(attachLine('status'))
  assert.ok(attachLine('ü'.repeat(2048)))
})

test('Console keeps quoted args and shell punctuation literal', () => {
  assert.deepEqual(commandArgs('  id -u  '), ['id', '-u'])
  assert.deepEqual(commandArgs(`sh -c 'echo "$HOME"'`), ['sh', '-c', 'echo "$HOME"'])
  assert.deepEqual(commandArgs(`printf "" "a b" c\\ d $HOME | cmd`), [
    'printf',
    '',
    'a b',
    'c d',
    '$HOME',
    '|',
    'cmd',
  ])
  for (const input of ['', '  ', '""', 'foo "bar', '-i', 'a '.repeat(65)]) {
    assert.throws(() => commandArgs(input))
  }
})
