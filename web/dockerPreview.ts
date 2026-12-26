import { gpuOption } from './gpuOption.ts'

// Keep preview code separate from execution. The server independently validates
// Docker settings. Do not copy free-form command text, credentials, labels,
// host paths, Dockerfile contents or environment values into a shell preview.
export function quoteArgument(s: string) {
  return "'" + s.replaceAll("'", "'\"'\"'") + "'"
}
const reference = (s: string) =>
  /^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]*$/.test(s) &&
  (!s.includes('@') || /@sha256:[a-f0-9]{64}$/.test(s)) &&
  s.length <= 512
export function buildPreview(tag: string, source: string, url: string, file: string) {
  if (!reference(tag)) return ''
  const base = 'docker build --tag ' + quoteArgument(tag)
  if (source !== 'url') return base + " - < 'context.tar'"
  if (
    !/^https:\/\/[a-zA-Z0-9.-]+\/[a-zA-Z0-9+._/\-]+(?:#[a-zA-Z0-9+._/:\-]+)?$/.test(url) ||
    !/^[a-zA-Z0-9_.][a-zA-Z0-9+._/-]*$/.test(file) ||
    file.split('/').includes('..')
  )
    return ''
  return base + ' --file ' + quoteArgument(file) + ' ' + quoteArgument(url)
}
export function containerPreview(
  name: string,
  spec: Record<string, string | boolean>,
  start: boolean,
  pull: boolean,
) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name) || !reference(String(spec.image || ''))) return ''
  const words = [
    'docker',
    start ? 'run --detach' : 'create',
    '--name',
    quoteArgument(name),
    '--pull',
    pull ? 'always' : 'never',
  ]
  for (const [key, flag] of [
    ['network', 'network'],
    ['restart', 'restart'],
    ['runtime', 'runtime'],
    ['cpus', 'cpus'],
    ['memory', 'memory'],
    ['memoryReservation', 'memory-reservation'],
    ['shmSize', 'shm-size'],
  ]) {
    const value = String(spec[key] || '')
    if (/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(value))
      words.push(
        '--' + flag,
        quoteArgument(value + (['memory', 'memoryReservation', 'shmSize'].includes(key) ? 'm' : '')),
      )
  }
  for (const [key, flag] of [
    ['readOnly', 'read-only'],
    ['privileged', 'privileged'],
    ['tty', 'tty'],
    ['interactive', 'interactive'],
    ['init', 'init'],
  ])
    if (spec[key] === true) words.push('--' + flag)
  if (spec.noNewPrivileges) words.push('--security-opt', 'no-new-privileges')
  const gpu = gpuOption(String(spec.gpu || ''), String(spec.gpuCapabilities || ''))
  if (gpu) words.push(gpu)
  words.push(quoteArgument(String(spec.image)))
  return words.join(' ')
}
