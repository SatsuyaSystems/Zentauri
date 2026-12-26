// Match path segments without compiling a user-supplied regular expression.
// Memoized globs bound the work of repeated stars to the input dimensions.
type Part = (name: string) => boolean
function segment(raw: string): Part {
  const tokens: Array<'*' | Part> = []
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === '*') {
      if (tokens.at(-1) !== '*') tokens.push('*')
    } else if (c === '?') tokens.push(() => true)
    else if (c === '[') {
      const end = raw.indexOf(']', i + 1)
      if (end === -1 || end === i + 1)
        throw new Error('Review the incomplete character class in .dockerignore.')
      const body = raw.slice(i + 1, end)
      if (!/^[a-zA-Z0-9_^. -]+$/.test(body))
        throw new Error('Unsupported .dockerignore character class. Select files manually.')
      const regex = new RegExp('^[' + body + ']$')
      tokens.push((v) => regex.test(v))
      i = end
    } else if (c === '\\') {
      const literal = raw[++i]
      if (!literal) throw new Error('Incomplete escape in .dockerignore.')
      tokens.push((v) => v === literal)
    } else tokens.push((v) => v === c)
  }
  return (value) => {
    let star = -1,
      retry = 0,
      t = 0,
      i = 0
    while (i < value.length) {
      const part = tokens[t]
      if (part === '*') {
        star = t++
        retry = i
      } else if (part?.(value[i])) {
        t++
        i++
      } else if (star !== -1) {
        t = star + 1
        i = ++retry
      } else return false
    }
    while (tokens[t] === '*') t++
    return t === tokens.length
  }
}
function rule(line: string) {
  const pattern = line
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter((p) => p && p !== '.')
  if (pattern.includes('..') || pattern.length > 128 || pattern.some((p) => p.includes('**') && p !== '**'))
    throw new Error(
      'Unsupported .dockerignore path pattern. Use ** as a whole segment or select files manually.',
    )
  const test = pattern.map((p) => (p === '**' ? null : segment(p)))
  return (parts: string[]) => {
    const memo = new Map<number, boolean>()
    function match(i: number, j: number): boolean {
      if (j === test.length) return true // A matched parent directory excludes its descendants too.
      if (i === parts.length) return false
      const key = i * (test.length + 1) + j
      if (memo.has(key)) return memo.get(key)!
      const check = test[j]
      const ok = check ? check(parts[i]) && match(i + 1, j + 1) : match(i, j + 1) || match(i + 1, j)
      memo.set(key, ok)
      return ok
    }
    return test.length > 0 && match(0, 0)
  }
}
export function dockerIgnore(raw: string) {
  const rows = raw
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && s !== '.' && !s.startsWith('#'))
  if (rows.length > 512 || rows.some((l) => l.length > 512 || l === '!'))
    throw new Error('Invalid or oversized .dockerignore. Review patterns or select files manually.')
  const rules = rows
    .map((line) => ({ exclude: !line.startsWith('!'), match: rule(line.replace(/^!\s*/, '')) }))
    .reverse()
  return (path: string) => {
    const parts = path.split('/')
    return rules.find((r) => r.match(parts))?.exclude ?? false
  }
}
export function sensitiveFile(path: string) {
  return /(?:^|\/)(?:\.git|\.ssh|\.aws|\.docker|\.config|\.kube|\.env(?:\..*)?|\.npmrc|\.netrc|id_rsa|id_ed25519|credentials|[^/]*\.(?:pem|p12|pfx|key))(?:\/|$)/i.test(
    path,
  )
}
