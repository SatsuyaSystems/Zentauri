import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  certificateDer,
  connectionOptions,
  networkDraft,
  refreshedDraft,
  reviewSettings,
  type NetworkStatus,
} from './networkAccess.ts'

const wifi = {
  name: 'wlan0',
  address: '192.168.10.2',
  subnet: '192.168.10.0/24',
  gateway: '192.168.10.1',
  networkId: 'b'.repeat(32),
  wireless: true,
}
const active: NetworkStatus = {
  available: true,
  enabled: true,
  interface: wifi.name,
  networkId: wifi.networkId,
  revision: 'a'.repeat(32),
  hostname: 'zentauri.local',
  port: 8443,
  interfaces: [wifi],
  state: 'active',
  message: '',
  url: 'https://zentauri.local:8443/',
  ipUrl: 'https://192.168.10.2:8443/',
  mdns: true,
  qr: 'hostname-image',
  ipQr: 'ip-image',
}
const disabled: NetworkStatus = { ...active, enabled: false, state: 'disabled', interface: '', networkId: '' }

test('enabling requires selecting a network and confirming its exact identity', () => {
  const draft = { ...networkDraft(disabled), enabled: true }
  assert.equal(reviewSettings(disabled, draft).payload, undefined)
  const selected = { ...draft, interface: wifi.name, networkId: wifi.networkId }
  assert.equal(reviewSettings(disabled, selected).payload, undefined)
  const trusted = { ...selected, trustedId: wifi.networkId }
  assert.deepEqual(reviewSettings(disabled, trusted).payload, {
    enabled: true,
    interface: wifi.name,
    networkId: wifi.networkId,
    hostname: 'zentauri.local',
    port: 8443,
    revision: active.revision,
  })
  const other = { ...wifi, networkId: 'c'.repeat(32) }
  const changed = { ...disabled, interfaces: [other] }
  assert.equal(reviewSettings(changed, { ...trusted, networkId: other.networkId }).payload, undefined)
  assert.equal(reviewSettings(changed, trusted).selected, undefined)
  assert.equal(reviewSettings(active, networkDraft(active)).payload, undefined)
})

test('polling preserves edits, drops stale consent and blocks conflicting revisions', () => {
  const draft = { ...networkDraft(active), hostname: 'new.local', trustedId: wifi.networkId }
  assert.equal(refreshedDraft(active, draft), draft)
  assert.deepEqual(refreshedDraft({ ...active, interfaces: [] }, draft), { ...draft, trustedId: '' })
  assert.deepEqual(refreshedDraft({ available: false }, draft), { ...draft, trustedId: '' })
  const external = { ...active, revision: 'd'.repeat(32) }
  const current = refreshedDraft(external, draft)!
  assert.equal(current.hostname, 'new.local')
  assert.equal(current.trustedId, '')
  assert.ok(reviewSettings(external, current).conflict)
  assert.equal(reviewSettings(external, current).payload, undefined)
})

test('disabling offline only uses the persisted settings', () => {
  const offline = { ...active, interfaces: [] }
  const draft = { ...networkDraft(disabled), hostname: 'edited.local', port: '7878' }
  assert.deepEqual(reviewSettings(offline, draft).payload, {
    enabled: false,
    interface: wifi.name,
    networkId: wifi.networkId,
    hostname: active.hostname,
    port: active.port,
    revision: active.revision,
  })
})

test('hostname and HTTPS port match controller restrictions', () => {
  const draft = networkDraft(active)
  for (const hostname of [
    'net',
    '.local',
    'a.b.local',
    'A.local',
    '-a.local',
    'a-.local',
    'z'.repeat(64) + '.local',
  ])
    assert.equal(reviewSettings(active, { ...draft, hostname }).payload, undefined)
  for (const hostname of ['z.local', 'my-1.local', 'z'.repeat(63) + '.local'])
    assert.ok(reviewSettings(active, { ...draft, hostname }).payload)
  for (const port of ['', '1023', '65536', '7878', '8444.3', '1e4'])
    assert.equal(reviewSettings(active, { ...draft, port }).payload, undefined)
  for (const port of ['1024', '65535'])
    assert.equal(reviewSettings(active, { ...draft, port }).payload?.port, Number(port))
})

test('each HTTPS address retains its own QR and offline addresses are hidden', () => {
  assert.deepEqual(connectionOptions(active), [
    { label: 'Hostname', url: active.url, qr: active.qr },
    { label: 'IP address', url: active.ipUrl, qr: active.ipQr },
  ])
  assert.equal(connectionOptions({ ...active, mdns: false, url: '' })[0].qr, active.ipQr)
  assert.deepEqual(
    connectionOptions({ ...active, url: 'javascript:alert(1)', ipUrl: 'http://example.test' }),
    [],
  )
  assert.deepEqual(connectionOptions({ ...active, state: 'waiting' }), [])
})

test('certificate download decodes a single PEM block, rejecting invalid or bundled input', () => {
  const pem = '-----BEGIN CERTIFICATE-----\r\nMAID\r\nBA==\r\n-----END CERTIFICATE-----\r\n'
  assert.deepEqual(certificateDer(pem), new Uint8Array([48, 2, 3, 4]))
  for (const body of [pem + pem, pem.replace('MAID', '=?'), pem.replace('MAID', 'M'), 'invalid'])
    assert.equal(certificateDer(body), undefined)
})
