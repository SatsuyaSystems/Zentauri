import test from 'node:test'
import assert from 'node:assert/strict'
import { startAgent, type Link } from './agent.ts'
const link: Link = {
  id: 'one',
  name: 'test',
  state: 'pending',
  client: 'public',
  image: 'zentauri-agent:1.7.0',
  peer: 'YWJj',
  host: '192.0.2.10',
  port: 9001,
}
test('Agent command publishes one interface and persists the pin on the host', () => {
  const command = startAgent(link)
  assert.ok(command.includes('-p 192.0.2.10:9001:9001'))
  assert.ok(command.includes('/srv/zentauri/agent:/state'))
  assert.ok(command.includes('ZENTAURI_PEER=YWJj'))
  assert.ok(command.endsWith('docker exec zentauri-agent zentauri-agent code'))
  assert.ok(!command.includes('--privileged'))
})
test('Download builds pull the matching official agent only', () => {
  const image = 'ghcr.io/satsuyasystems/' + link.image
  assert.ok(startAgent({ ...link, image }).includes('--pull=missing'))
  assert.ok(startAgent(link).includes('--pull=never'))
  assert.equal(startAgent({ ...link, image: 'untrusted/' + image }), '')
})
test('No shell command for a malformed public identity, image or endpoint', () => {
  for (const patch of [
    { peer: '' },
    { peer: 'a b' },
    { host: 'example.test' },
    { image: 'unknown:1' },
    { port: 0 },
  ]) {
    assert.equal(startAgent({ ...link, ...patch }), '')
  }
})
