// Deliberately small reader for bundled, reviewed guides. No HTML, embeds or executable examples.
export type Block =
  | { kind: 'heading'; level: number; text: string; anchor: string }
  | { kind: 'code'; language: string; text: string }
  | { kind: 'paragraph' | 'note'; text: string }
  | { kind: 'list'; numbered: boolean; items: string[] }
  | { kind: 'table'; rows: string[][] }
export type Part =
  | { kind: 'code'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; href: string }
export type Meta = { id: string; group: string; title: string; description: string; keywords: string }
export type Topic = Meta & { blocks: Block[]; index: { anchor: string; title: string; text: string }[] }

export const address = (id: string, anchor = '') =>
  '#/docs' + (id ? '/' + id : '') + (anchor ? '/' + anchor : '')
export function slug(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
}

export function parseMarkdown(value: string): Block[] {
  const lines = value.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  const used = new Set<string>()
  const marker = /^(\d+\.|-)\s+/
  for (let i = 0; i < lines.length;) {
    const line = lines[i++].trimEnd()
    if (!line || /^#\s/.test(line)) continue
    if (line.startsWith('```')) {
      const start = i
      while (i < lines.length && !lines[i].startsWith('```')) i++
      blocks.push({ kind: 'code', language: line.slice(3).trim(), text: lines.slice(start, i).join('\n') })
      i++
    } else if (/^#{2,4}\s/.test(line)) {
      const level = line.indexOf(' '),
        text = line.slice(level + 1)
      const base = slug(text) || 'section'
      let anchor = base
      for (let suffix = 2; used.has(anchor); suffix++) anchor = base + '-' + suffix
      used.add(anchor)
      blocks.push({ kind: 'heading', level, text, anchor })
    } else if (line.startsWith('|') && /^\|\s*:?-+/.test(lines[i] || '')) {
      const row = (s: string) =>
        s
          .trim()
          .slice(1, -1)
          .split('|')
          .map((v) => v.trim())
      const rows = [row(line)]
      i++
      while (lines[i]?.startsWith('|')) rows.push(row(lines[i++]))
      blocks.push({ kind: 'table', rows })
    } else if (marker.test(line)) {
      const numbered = line[0] !== '-'
      const items = [line.replace(marker, '')]
      while (i < lines.length && marker.test(lines[i]) && numbered === (lines[i][0] !== '-'))
        items.push(lines[i++].replace(marker, ''))
      blocks.push({ kind: 'list', items, numbered })
    } else if (line.startsWith('> ')) blocks.push({ kind: 'note', text: line.slice(2) })
    else {
      const group = [line]
      while (lines[i]?.trim() && !/^(#|> |\||```)/.test(lines[i]) && !marker.test(lines[i]))
        group.push(lines[i++])
      blocks.push({ kind: 'paragraph', text: group.join(' ') })
    }
  }
  return blocks
}

export function parts(text: string): Part[] {
  const result: Part[] = []
  let from = 0
  for (const m of text.matchAll(/`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^()\s]+)\)/g)) {
    if (m.index > from) result.push({ kind: 'text', text: text.slice(from, m.index) })
    if (m[1]) result.push({ kind: 'code', text: m[1] })
    else if (m[2]) result.push({ kind: 'bold', text: m[2] })
    else result.push({ kind: 'link', text: m[3], href: m[4] })
    from = m.index + m[0].length
  }
  if (from < text.length) result.push({ kind: 'text', text: text.slice(from) })
  return result
}

export function linkTarget(href: string, current: string) {
  if (/^https:\/\/[^/]+(?:\/|$)/.test(href) || href === 'http://127.0.0.1:7878') return href
  if (/^#\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/.test(href)) return href
  if (href === '../README.md#access-and-identity') return address('accounts')
  if (href === '../README.md') return address('installation')
  const match = /^(?:docs\/)?([a-z0-9-]+\.md)?(?:#([a-z0-9-]+))?$/.exec(href)
  if (!match || !href) return ''
  const id = match[1]?.slice(0, -3) || current
  return address(id, match[2])
}

const filtered = (text: string) =>
  parts(text)
    .map((p) => p.text)
    .join('')
export function makeTopic(meta: Meta, source: string): Topic {
  const blocks = parseMarkdown(source)
  const index = [{ anchor: '', title: meta.title, text: meta.description }]
  for (const block of blocks) {
    if (block.kind === 'heading') {
      index.push({ anchor: block.anchor, title: block.text, text: '' })
      continue
    }
    const value =
      block.kind === 'table'
        ? block.rows.flat().map(filtered).join(' · ')
        : block.kind === 'list'
          ? block.items.map(filtered).join(' ')
          : block.kind === 'code'
            ? block.text
            : filtered(block.text)
    index[index.length - 1].text += ' ' + value
  }
  return { ...meta, blocks, index }
}
export function findTopics(topics: Topic[], term: string) {
  const query = term.toLowerCase().trim().slice(0, 128)
  const words = [...new Set(query.split(/\s+/))].filter(Boolean)
  if (!words.length) return []
  return topics
    .flatMap((topic) => {
      const heading = topic.title.toLowerCase()
      const labels = [topic.id, topic.keywords, topic.description].join(' ').toLowerCase()
      const text = topic.index
        .map((s) => s.title + ' ' + s.text)
        .join(' ')
        .toLowerCase()
      if (!words.every((w) => heading.includes(w) || labels.includes(w) || text.includes(w))) return []
      const weight = (value: string) => words.reduce((n, w) => n + Number(value.includes(w)), 0)
      let score =
        weight(heading) * 18 +
        weight(labels) * 6 +
        (heading.includes(query) ? 25 : 0) +
        (topic.id === query ? 45 : 0)
      let best = -1,
        found = topic.index[0]
      for (const section of topic.index) {
        const code = section.text.toLowerCase()
        const rank =
          weight(section.title.toLowerCase()) * 8 + weight(code) * 2 + (code.includes(query) ? 3 : 0)
        if (rank > best) {
          best = rank
          found = section
        }
      }
      score += best
      const body = found.text.replace(/\s+/g, ' ').trim() || topic.description
      const start = Math.max(0, Math.max(...words.map((w) => body.toLowerCase().indexOf(w))) - 52)
      const excerpt =
        (start ? '…' : '') + body.slice(start, start + 188) + (start + 188 < body.length ? '…' : '')
      return [{ topic, score, anchor: found.anchor, section: found.title, excerpt }]
    })
    .sort((a, b) => b.score - a.score)
}
