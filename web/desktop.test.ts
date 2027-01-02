import test from 'node:test'
import assert from 'node:assert/strict'
import { webAddress, launcherLinks, matchApp } from './desktop.ts'
import type { Container } from './model.ts'

test('launcher remembers only explicit web addresses without embedded secrets', () => {
  assert.equal(webAddress('https://host.local/app'), 'https://host.local/app')
  for (const value of [
    'javascript:1',
    '//host',
    'http://name:password@host/',
    'file:///etc/',
    'https://host/?code=1',
    'https://host/#token',
    'data:text/html,test',
  ])
    assert.equal(webAddress(value), '')
})
test('launcher avoids loopback on LAN and agent, non-web ports and inactive bindings', () => {
  const c = {
    state: 'running',
    image: 'docker.io/library/nginx:latest',
    published: {
      '80/tcp': [{ HostIp: '127.0.0.1', HostPort: '8180' }],
      '443/tcp': [
        { HostIp: '::', HostPort: '8443' },
        { HostIp: '0.0.0.0', HostPort: '8443' },
      ],
      '80/udp': [{ HostIp: '0.0.0.0', HostPort: '8180' }],
      '22/tcp': [{ HostIp: '0.0.0.0', HostPort: '2222' }],
    },
  } as Container
  assert.equal(matchApp(c.image)?.name, 'Nginx')
  assert.deepEqual(launcherLinks(c, 'home.local', true), ['https://home.local:8443/'])
  assert.deepEqual(launcherLinks(c, 'localhost', true), ['http://127.0.0.1:8180/', 'https://localhost:8443/'])
  assert.deepEqual(launcherLinks(c, 'localhost', false), [])
  assert.deepEqual(launcherLinks({ ...c, state: 'exited' }, 'localhost', true), [])
})
