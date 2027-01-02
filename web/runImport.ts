// Deliberately parse only a single literal command. No shell is invoked.
export function words(input: string) {
  if (input.length > 65536) throw Error('Use a command shorter than 64 KiB.')
  const tokens: string[] = []
  let quote = '',
    value = '',
    started = false
  const flush = () => {
    if (started) tokens.push(value)
    value = ''
    started = false
  }
  const text = input.trim().replace(/\r\n/g, '\n')
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\' && quote !== "'") {
      const next = text[++i]
      if (!next) throw Error('Finish the escaped value.')
      if (next === '\n') continue
      if (quote === '"' && !['"', '\\', '$', '\x60'].includes(next)) value += '\\'
      value += next
      started = true
      continue
    }
    if ((!quote && /[;&|<>\n()]/.test(c)) || (quote !== "'" && (c === '\x60' || c === '$')))
      throw Error('Use one command with literal values. Remove shell operators, substitutions and variables.')
    if (!quote && /\s/.test(c)) {
      flush()
      continue
    }
    started = true
    if (quote === c) quote = ''
    else if (!quote && (c === "'" || c === '"')) quote = c
    else value += c
  }
  if (quote) throw Error('Close the quoted string.')
  flush()
  return tokens
}
const flags: Record<string, string> = {
  p: 'publish',
  v: 'volume',
  e: 'env',
  u: 'user',
  w: 'workdir',
  h: 'hostname',
  l: 'label',
  m: 'memory',
  d: 'detach',
  t: 'tty',
  i: 'interactive',
  P: 'publish-all',
}
const lists: Record<string, string> = {
  publish: 'ports',
  volume: 'volumes',
  device: 'devices',
  'cap-add': 'cap_add',
  'cap-drop': 'cap_drop',
  'security-opt': 'security_opt',
  'add-host': 'extra_hosts',
  dns: 'dns',
  tmpfs: 'tmpfs',
  expose: 'expose',
  'dns-search': 'dns_search',
  'env-file': 'env_file',
  'group-add': 'group_add',
}
const strings: Record<string, string> = {
  user: 'user',
  workdir: 'working_dir',
  hostname: 'hostname',
  memory: 'mem_limit',
  'memory-swap': 'memswap_limit',
  'shm-size': 'shm_size',
  restart: 'restart',
  platform: 'platform',
  runtime: 'runtime',
  pull: 'pull_policy',
  entrypoint: 'entrypoint',
  ipc: 'ipc',
  pid: 'pid',
  stop_signal: 'stop_signal',
}
export function runImport(input: string) {
  const args = words(input)
  if (args[0] === 'sudo') args.shift()
  if (args.shift() !== 'docker') throw Error('Start with docker run.')
  if (args[0] === 'container') args.shift()
  if (args.shift() !== 'run') throw Error('Paste a single docker run command.')
  const svc: Record<string, unknown> = {},
    networks: Record<string, unknown> = Object.create(null),
    volumes: Record<string, unknown> = Object.create(null)
  const warnings: string[] = []
  const list = (key: string, value: unknown) => {
    const a = (svc[key] ??= []) as unknown[]
    a.push(value)
  }
  const mount = (s: string) => {
    if (!s || s.startsWith('/')) return
    if (!/^[a-zA-Z0-9][\w.-]*$/.test(s)) throw Error('Use absolute bind paths or valid volume names.')
    volumes[s] = { external: true }
  }
  let name = ''
  for (; args[0]?.startsWith('-');) {
    const option = args.shift()!
    if (option === '--') break
    if (/^-[ditP]{2,}$/.test(option)) {
      args.unshift(...[...option.slice(1)].map((f) => '-' + f))
      continue
    }
    const long = option.startsWith('--'),
      i = option.indexOf('=')
    const key = long ? option.slice(2, i < 0 ? undefined : i) : flags[option[1]]
    const inline = long
      ? i >= 0
        ? option.slice(i + 1)
        : undefined
      : option.length > 2
        ? option.slice(option[2] === '=' ? 3 : 2)
        : undefined
    const bool: Record<string, string> = {
      tty: 'tty',
      interactive: 'stdin_open',
      'read-only': 'read_only',
      init: 'init',
      privileged: 'privileged',
    }
    if (Object.hasOwn(bool, key)) {
      if (inline != null && !['true', 'false'].includes(inline))
        throw Error('Use true or false for ' + option)
      svc[bool[key]] = inline !== 'false'
      if (key === 'privileged') warnings.push('Privileged mode gives the service broad host access.')
      continue
    }
    if (key === 'detach') continue
    if (key === 'rm') {
      warnings.push('Compose manages container removal. --rm was omitted.')
      continue
    }
    if (key === 'no-healthcheck') {
      svc.healthcheck = { disable: true }
      continue
    }
    const v = inline ?? args.shift()
    if (!key || !v) throw Error('Missing or unsupported option ' + option)
    if (key === 'name') {
      name = v
      svc.container_name = v
    } else if (key === 'network' || key === 'net') {
      if (['host', 'none', 'bridge'].includes(v) || v.startsWith('container:')) svc.network_mode = v
      else {
        list('networks', v)
        networks[v] = { external: true }
      }
    } else if (key === 'env' || key === 'label') {
      if (!v.includes('='))
        throw Error('Use an explicit key=value for ' + key + '. Host environment values cannot be inferred.')
      list(key === 'env' ? 'environment' : 'labels', v)
    } else if (key === 'cpus' || key === 'pids-limit') {
      if (!Number.isFinite(+v) || +v <= 0) throw Error('Invalid numeric limit.')
      svc[key.replace('-', '_')] = +v
    } else if (key === 'gpus' && v === 'all') svc.gpus = 'all'
    else if (key === 'mount') {
      const m: Record<string, unknown> = { type: 'volume' }
      for (const field of v.split(',')) {
        const [k, s] = field.split('=')
        if (k === 'type') m.type = s
        else if (['dst', 'destination', 'target'].includes(k)) m.target = s
        else if (['src', 'source'].includes(k)) m.source = s
        else if (k === 'ro' || k === 'readonly') m.read_only = s !== 'false'
        else throw Error('Unsupported mount field ' + k)
      }
      if (!m.target || !['volume', 'bind', 'tmpfs'].includes(String(m.type)))
        throw Error('Invalid --mount definition.')
      if (m.type === 'volume') mount(String(m.source || ''))
      list('volumes', m)
    } else if (Object.hasOwn(lists, key)) {
      if (key === 'volume' && v.includes(':')) mount(v.split(':')[0])
      if (key === 'env-file')
        warnings.push('Supply the referenced environment file in the project before deployment.')
      list(lists[key], v)
    } else if (Object.hasOwn(strings, key)) svc[strings[key]] = v
    else throw Error('Unsupported option ' + option + '. Edit the command or use Compose directly.')
  }
  const image = args.shift()
  if (!image || image.startsWith('-')) throw Error('Specify an image.')
  svc.image = image
  if (args.length) svc.command = args
  if (svc.network_mode && svc.networks) throw Error('Choose a single network mode or named networks.')
  const service =
    (name || image.split('/').pop()!.split(/[:@]/)[0])
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '') || 'app'
  const model: Record<string, unknown> = { services: { [service]: svc } }
  if (Object.keys(networks).length) model.networks = networks
  if (Object.keys(volumes).length) model.volumes = volumes
  return {
    name: service,
    yaml: JSON.stringify(model, (_, v) => (typeof v === 'string' ? v.replaceAll('$', '$$$$') : v), 2) + '\n',
    warnings,
  }
}
