import { defaults, type Draft, type Game } from './gameServers.ts'
import type { Snapshot } from './model.ts'
import { readAddons } from './gameAddons.ts'

// Positive list only. A shared file cannot carry passwords, ports, bind
// locations, addresses, player lists, installation credentials or raw YAML.
const fields = [
  'server',
  'version',
  'runtime',
  'mode',
  'difficulty',
  'players',
  'memory',
  'cpus',
  'worldSize',
  'spaceAge',
  'autoPause',
  'pauseOnJoin',
  'autosaveInterval',
  'autosaveSlots',
  'backups',
  'backupDays',
  'autoUpdate',
  'language',
  'experimental',
  'tickRate',
  'seasonalEvents',
  'deathPenalty',
  'xpRate',
  'catchRate',
  'daySpeed',
  'nightSpeed',
  'gatherRate',
  'workSpeed',
  'pvp',
  'viewDistance',
  'simulationDistance',
  'forceMode',
  'allowFlight',
  'allowCheats',
  'spawnProtection',
  'idleTimeout',
  'pack',
  'packVersion',
  'sleep',
  'npcStream',
  'startupBackups',
  'playerLogging',
] as const
export function gameTemplate(d: Draft) {
  const settings = Object.fromEntries(fields.map((k) => [k, d[k]]))
  const addons = readAddons(d.addons).map(
    ({ provider, slug, project, release, version, loader, dependencies }) => ({
      provider,
      slug,
      project,
      release,
      version,
      loader,
      dependencies,
    }),
  )
  return JSON.stringify({ format: 'zentauri-game-1', game: d.game, settings, addons }, null, 2)
}
export function loadTemplate(text: string, game: Game, data: Snapshot, restricted = false) {
  const fail = () => {
    throw Error('Choose a Zentauri settings template for this game.')
  }
  if (text.length > 65536) fail()
  let input
  try {
    input = JSON.parse(text)
  } catch {
    return fail()
  }
  if (
    !input ||
    input.format !== 'zentauri-game-1' ||
    input.game !== game ||
    !input.settings ||
    Array.isArray(input.settings) ||
    typeof input.settings !== 'object' ||
    !Array.isArray(input.addons)
  )
    fail()
  const draft = defaults(game, data, restricted)
  for (const [key, value] of Object.entries(input.settings)) {
    const k = key as (typeof fields)[number]
    if (
      !fields.includes(k) ||
      typeof value !== typeof draft[k] ||
      (typeof value === 'string' &&
        !(
          game === 'ark' && k === 'pack' ? /^(?:\d{1,15}(,\d{1,15}){0,49})?$/ : /^[a-zA-Z0-9._+ -]{0,100}$/
        ).test(value))
    )
      fail()
    Object.assign(draft, { [key]: value })
  }
  if (input.addons.length) {
    if (game !== 'java') fail()
    draft.addons = JSON.stringify(readAddons(JSON.stringify(input.addons)))
  }
  return draft
}
