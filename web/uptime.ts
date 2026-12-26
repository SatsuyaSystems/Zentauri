type Running = { state: string; startedAt?: string; name: string }
export function compareUptime(a: Running, b: Running, descending = false) {
  const start = (c: Running) => (c.state === 'running' && c.startedAt ? Date.parse(c.startedAt) : NaN)
  const x = start(a),
    y = start(b)
  if (!Number.isFinite(x) || !Number.isFinite(y))
    return Number.isFinite(x) ? -1 : Number.isFinite(y) ? 1 : a.name.localeCompare(b.name)
  return (descending ? x - y : y - x) || a.name.localeCompare(b.name)
}
