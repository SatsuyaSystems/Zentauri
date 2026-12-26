export type Resource = {
  key: string
  kind: string
  name: string
  detail: string
  deps: string[]
  warnings: string[]
}

// Never add a live dependency that was outside the saved point.
export function choose(
  rows: Resource[],
  current: string[],
  keys: string[],
  checked: boolean,
  related: boolean,
) {
  const available = new Map(rows.map((row) => [row.key, row]))
  const selected = new Set(current.filter((k) => available.has(k)))
  const seen = new Set<string>()
  function visit(key: string) {
    const row = available.get(key)
    if (!row || seen.has(key)) return
    seen.add(key)
    if (!checked) return void selected.delete(key)
    selected.add(key)
    for (const dep of row.deps)
      if (related || (row.kind === 'stack' && dep.startsWith('container:'))) visit(dep)
  }
  keys.forEach(visit)
  // Removing a group leaves independently useful resources available for explicit deselection.
  return [...selected]
}
