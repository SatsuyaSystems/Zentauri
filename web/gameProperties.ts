// Modify simple, known, unambiguous fields in place. Keep credentials, escaping,
// comments, unsupported values, line endings and custom extensions intact.
type Property = { title: string; text?: boolean; options?: string[]; min?: number; max?: number }
function toggle(title: string): Property {
  return { title, options: ['true', 'false'] }
}
function number(title: string, min: number, max: number): Property {
  return { title, min, max }
}

const common: Record<string, Property> = {
  'max-players': number('Max players', 1, 1000),
  'view-distance': number('View distance', 3, 32),
  'player-idle-timeout': number('Idle timeout (minutes)', 0, 1440),
  difficulty: { title: 'Difficulty', options: ['peaceful', 'easy', 'normal', 'hard'] },
  gamemode: { title: 'Game mode', options: ['survival', 'adventure', 'creative', 'spectator'] },
  'force-gamemode': toggle('Force game mode'),
}
const java: Record<string, Property> = {
  pvp: toggle('PvP'),
  'allow-flight': toggle('Allow flight'),
  'allow-nether': toggle('Allow the Nether'),
  'spawn-monsters': toggle('Spawn monsters'),
  'spawn-animals': toggle('Spawn animals'),
  'spawn-npcs': toggle('Spawn NPCs'),
  'enable-command-block': toggle('Command blocks'),
  'generate-structures': toggle('Generate structures'),
  'announce-player-achievements': toggle('Announce achievements'),
  'hide-online-players': toggle('Hide online players'),
  'require-resource-pack': toggle('Require resource pack'),
  'simulation-distance': number('Simulation distance', 3, 32),
  'spawn-protection': number('Spawn protection', 0, 1024),
  'max-world-size': number('Max world radius', 1, 29999984),
  'entity-broadcast-range-percentage': number('Entity broadcast range (%)', 10, 1000),
  'rate-limit': number('Packet rate limit', 0, 100000),
  'pause-when-empty-seconds': number('Pause when empty (seconds)', -1, 86400),
}
const bedrock: Record<string, Property> = {
  'allow-cheats': toggle('Allow cheats'),
  'allow-list': toggle('Require allowlist'),
  'show-coordinate': toggle('Show coordinates'),
  'tick-distance': number('Tick distance', 4, 12),
  'max-threads': number('Max threads', 0, 128),
  'default-player-permission-level': {
    title: 'Default player permissions',
    options: ['visitor', 'member', 'operator'],
  },
  'texturepack-required': toggle('Require texture pack'),
  'disable-persona': toggle('Disable persona'),
  'disable-custom-skins': toggle('Disable custom skins'),
}
export type PropertyField = Property & {
  key: string
  value: string
  line: number
  prefix: string
  suffix: string
}
export function validValue(spec: Property, value: string) {
  if (spec.text)
    return value.length <= 2048 && !/[\u0000-\u001f\u007f\\]/.test(value) && value === value.trim()
  return spec.options
    ? spec.options.includes(value)
    : /^-?\d+$/.test(value) && Number(value) >= spec.min! && Number(value) <= spec.max!
}
export function propertyFields(text: string, isJava: boolean) {
  const keys = { ...common, ...(isJava ? java : bedrock) }
  const counts = new Map<string, number>()
  const fields: PropertyField[] = []
  let continuation = false
  for (const [line, raw] of text.split('\n').entries()) {
    const skip = continuation
    continuation = (raw.replace(/\r$/, '').match(/\\+$/)?.[0].length || 0) % 2 === 1
    if (skip) continue
    const key = raw.match(/^\s*([\w.-]+)(?=[\s=:])/)?.[1]
    if (
      !key ||
      !/^[a-zA-Z0-9][\w.-]{0,127}$/.test(key) ||
      /password|secret|token|key|credential|rcon|management-server|keystore|passphrase/i.test(key)
    )
      continue
    if (!Object.hasOwn(keys, key) && (Object.hasOwn(java, key) || Object.hasOwn(bedrock, key))) continue
    counts.set(key, (counts.get(key) || 0) + 1)
    const match = raw.match(/^([ \t]*[\w.-]+[ \t]*[:=][ \t]*)(.*?)([ \t]*\r?)$/)
    if (!match || continuation) continue
    const title = key.replace(/[-_.]/g, ' ').replace(/^./, (c) => c.toUpperCase())
    const spec = Object.hasOwn(keys, key)
      ? keys[key]
      : /^(true|false)$/.test(match[2])
        ? toggle(title)
        : { title, text: true }
    if (validValue(spec, match[2]))
      fields.push({ ...spec, key, line, value: match[2], prefix: match[1], suffix: match[3] })
  }
  return fields.filter((f) => counts.get(f.key) === 1)
}
export function updateProperties(text: string, isJava: boolean, edits: Record<string, string>) {
  const lines = text.split('\n')
  const fields = propertyFields(text, isJava)
  for (const [key, value] of Object.entries(edits)) {
    const field = fields.find((f) => f.key === key)
    if (!field || !validValue(field, value)) throw Error('Check the value for ' + key + '.')
    lines[field.line] = field.prefix + value + field.suffix
  }
  return lines.join('\n')
}
