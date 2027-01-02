import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from './model.ts'
import { defaults, gameKeys, checkGame } from './gameServers.ts'
import { gameTemplate, loadTemplate } from './gameTemplates.ts'
import { addonIssue } from './gameAddons.ts'
import { propertyFields, updateProperties } from './gameProperties.ts'
test('settings transfer excludes local credentials, user data and storage selections', () => {
  for (const id of gameKeys) {
    const draft = {
      ...defaults(id, blank),
      name: 'host-private',
      folder: '/mnt/private',
      password: 'server-secret',
      adminPassword: 'admin-secret',
      whitelist: 'friend',
      ip: '10.0.0.5',
    }
    const text = gameTemplate(draft)
    assert.doesNotMatch(text, /private|secret|friend|10\.0\.0\.5/)
    const result = loadTemplate(text, id, blank)
    assert.equal(result.memory, draft.memory)
    assert.equal(result.name, defaults(id, blank).name)
    assert.throws(() => loadTemplate(text, id === 'java' ? 'bedrock' : 'java', blank))
    const data = JSON.parse(text)
    data.settings.folder = '/tmp/shared'
    assert.throws(() => loadTemplate(JSON.stringify(data), id, blank))
  }
  const ark = { ...defaults('ark', blank), pack: '12345,67890' }
  assert.equal(loadTemplate(gameTemplate(ark), 'ark', blank).pack, ark.pack)
  assert.match(checkGame(defaults('dst', blank), blank, 'world_0123456789ab'), /Klei/)
})
test('dependency checks require matching project versions and detect declared incompatibility', () => {
  const dep = {
    provider: 'modrinth',
    project: 'Lib',
    release: 'A',
    slug: 'library',
    version: '1.21.1',
    loader: 'fabric',
  }
  const issue = (kind: string, extras: object[]) =>
    addonIssue({
      ...defaults('java', blank),
      server: 'Fabric',
      version: dep.version,
      addons: JSON.stringify([
        { ...dep, project: 'Base', slug: 'base', dependencies: [{ kind, project: 'Lib', release: 'A' }] },
        ...extras,
      ]),
    })
  assert.match(issue('required', []), /requires/)
  assert.match(issue('required', [{ ...dep, release: 'B' }]), /requires/)
  assert.equal(issue('required', [dep]), '')
  assert.match(issue('incompatible', [dep]), /conflicts/)
  assert.equal(issue('incompatible', [{ ...dep, release: 'B' }]), '')
})
test('unfamiliar plain properties remain editable without exposing secrets or rewriting adjacent lines', () => {
  const file =
    'custom-greeting=Welcome\ncustom-feature=true\nplugin.token=secret\nmanagement-server-secret=abc\n'
  assert.deepEqual(
    propertyFields(file, true).map((f) => f.key),
    ['custom-greeting', 'custom-feature'],
  )
  assert.equal(updateProperties(file, true, { 'custom-greeting': 'Hello' }), file.replace('Welcome', 'Hello'))
  assert.throws(() => updateProperties(file, true, { 'custom-greeting': 'Hello\npvp=true' }))
})
