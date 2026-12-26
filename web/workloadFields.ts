export function portRow(line: string) {
  const values = line.split(':')
  const [target, protocol] = (values.pop() || '').split('/')
  const port = values.pop() || ''
  const ip = values.join(':').replace(/^\[(.*)\]$/, '$1')
  return [ip, port, target, protocol || 'tcp']
}
export function portLine([ip, port, target, protocol]: string[]) {
  return (ip ? (ip.includes(':') ? '[' + ip + ']' : ip) + ':' : '') + port + ':' + target + '/' + protocol
}
export function mountRow(line: string) {
  const [source, target, mode] = line.split(':')
  return [source.startsWith('/') ? 'Bind' : 'Volume', source, target || '', mode || 'rw']
}
export function mountLine([, source, target, mode]: string[]) {
  return source + ':' + target + ':' + mode
}
export function commandArgs(raw: string): string[] | undefined {
  if (!raw) return []
  try {
    const rows = JSON.parse(raw)
    if (Array.isArray(rows) && rows.every((item) => typeof item === 'string')) return rows
  } catch {
    /* The raw editor can contain incomplete JSON. */
  }
}
