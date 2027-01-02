import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileGuides, groups, sources } from './docs-content.ts'
import { address, findTopics, linkTarget, parseMarkdown, parts } from './docs-model.ts'
import { defaults, gameKeys, games, summary, worldFolder } from './gameServers.ts'
import { blank } from './model.ts'
import { registryCatalog } from './registryCatalog.ts'

const load = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8')
const topics = compileGuides(
  load('docs-guides.md'),
  load('../README.md'),
  Object.fromEntries(sources.map((k) => [k, load('../docs/' + k + '.md')])),
)
const routeIds = new Set(topics.map((t) => t.id))
test('published topics are complete and all generated routes have stable anchors', () => {
  assert.ok(topics.length >= 45)
  assert.equal(routeIds.size, topics.length)
  assert.deepEqual(new Set(topics.map((t) => t.group)), new Set(groups))
  const template = load('Docs.tsx')
  for (const source of sources) assert.ok(template.includes(source), source)
  for (const topic of topics) {
    assert.ok(topic.blocks.length >= 2, topic.id)
    assert.match(topic.id, /^[a-z0-9-]+$/)
    assert.equal(new Set(topic.index.map((i) => i.anchor)).size, topic.index.length)
    const check = (text: string) => {
      for (const p of parts(text)) {
        if (p.kind === 'bold') check(p.text)
        if (p.kind !== 'link') continue
        const target = linkTarget(p.href, topic.id)
        if (!target) {
          assert.match(p.href, /^\.\.\/ops\/providers\//)
          continue
        }
        if (!target.startsWith('#/docs/')) continue
        const [, , id, anchor] = target.split('/')
        const current = topics.find((t) => t.id === id)
        assert.ok(current, topic.id + ' links to ' + target)
        if (anchor)
          assert.ok(
            current.index.some((i) => i.anchor === anchor),
            topic.id + ' links to ' + target,
          )
      }
    }
    for (const block of topic.blocks) {
      if (block.kind === 'table') {
        for (const row of block.rows) {
          assert.equal(row.length, block.rows[0].length, topic.id + ' ' + row)
          row.forEach(check)
        }
      } else if (block.kind === 'list') block.items.forEach(check)
      else if (block.kind !== 'code') check(block.text)
      else if (block.language === 'json') assert.doesNotThrow(() => JSON.parse(block.text), topic.id)
    }
  }
})

test('game and registry reference tables match the available presets', () => {
  const rows = (id: string) =>
    topics.find((t) => t.id === id)!.blocks.flatMap((b) => (b.kind === 'table' ? b.rows : []))
  const presets = rows('game-servers')
  const local = defaults('java', blank)
  assert.equal(local.storage, 'folder')
  assert.equal(defaults('java', blank, true).storage, 'volume')
  const example = worldFolder({ ...local, name: 'friends-world' })
  assert.ok(topics.find((t) => t.id === 'game-servers')!.index.some((s) => s.text.includes(example)))
  for (const id of gameKeys) {
    const game = games[id]
    const { image } = summary(defaults(id, blank))
    const row = presets.find(([label]) => label === game.title)
    assert.ok(row, game.title)
    assert.equal(row[1], '`' + image + '`')
    assert.ok(row[2].includes(game.port + '/' + game.protocol), game.title)
    assert.equal(row[3], '`' + game.path + '`')
  }
  const registries = rows('registry')
  for (const { name } of registryCatalog([])) {
    assert.ok(
      registries.some(([, host]) => host === '`' + name + '`'),
      name,
    )
  }
})

test('links stay in the app or use explicit web URLs', () => {
  assert.equal(linkTarget('backup.md#verify-recovery', 'api'), address('backup', 'verify-recovery'))
  assert.equal(linkTarget('#install', 'api'), address('api', 'install'))
  for (const url of [
    'javascript:alert(1)',
    'file:///etc/hosts',
    '//untrusted.example',
    'data:text/plain,value',
    '../.env',
  ])
    assert.equal(linkTarget(url, 'api'), '')
})
test('example code remains literal and Markdown tables render independently', () => {
  const parsed = parseMarkdown(
    '## Title\n```sh\n# example\n**secret**\n```\n| A | B |\n| --- | --- |\n| 1 | 2 |\n## Title',
  )
  assert.deepEqual(
    parsed.map((b) => b.kind),
    ['heading', 'code', 'table', 'heading'],
  )
  assert.deepEqual(parsed[1], { kind: 'code', language: 'sh', text: '# example\n**secret**' })
  assert.ok(parsed[3].kind === 'heading' && parsed[3].anchor === 'title-2')
})
test('full text, short names and settings lead to the relevant guides', () => {
  for (const [query, id] of [
    ['attach', 'attach'],
    ['GPU', 'gpu'],
    ['Logs', 'logs'],
    ['Stats', 'stats'],
    ['API', 'api'],
    ['Registry permissions', 'registry-permissions'],
    ['ZENTAURI_BACKUP_FILE', 'config-backup'],
    ['stdin PID 1', 'attach'],
    ['one-off import', 'external'],
    ['Minecraft Java', 'game-servers'],
    ['Bedrock NetherNet', 'game-servers'],
    ['Factorio', 'game-servers'],
    ['itzg', 'game-servers'],
    ['game data host folder', 'game-servers'],
    ['SQLite', 'operations'],
    ['public registries', 'registry'],
    ['GHCR', 'registry'],
    ['clear view', 'logs'],
    ['audit clear logs', 'audit'],
  ]) {
    assert.ok(
      findTopics(topics, query)
        .slice(0, 4)
        .some((v) => v.topic.id === id),
      query,
    )
  }
  assert.deepEqual(findTopics(topics, '     '), [])
  assert.deepEqual(findTopics(topics, '[+(*?!'), [])
})

test('release guide version and current 6.0 manual follow the controller package', () => {
  const version = JSON.parse(load('../package.json')).version
  assert.equal(topics.find((t) => t.id === 'release')?.title, 'Version ' + version)
  assert.ok(load('docs-guides.md').includes('## What to explore in ' + version))
  for (const topic of [
    'workspace-6',
    'cleaner',
    'visual-compose',
    'runtime6',
    'data6',
    'infra6',
    'assistant',
    'applications',
    'home-5',
    'resilience',
    'security-5',
    'host-manager',
    'network-center',
    'players',
    'automation-studio',
    'marketplace',
    'state-lab',
    'workspace-4',
    'files',
    'security-center',
    'game-center',
    'store-pro',
    'update-lab',
  ])
    assert.ok(routeIds.has(topic))
})
