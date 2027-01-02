import { checkRecipe, type Recipe, composeBundle, customRecipe } from './marketplace.ts'
export const kinds = {
  health: ['Container state', 'Read current container counts', 'containers'],
  usage: ['Storage inventory', 'Read image, volume and network counts', 'storage-cleaner'],
  games: ['Game lab', 'Open the game lab', 'game-lab'],
  backups: ['Backup center', 'Open the backup page', 'backups'],
  apps: ['Application Center', 'Open the app list', 'applications'],
  updates: ['Update lab', 'Open update tools', 'update-lab'],
  database: ['Database Center', 'Open database tools', 'database-center'],
  template: ['Compose starter', 'Create a local editor draft', 'stacks'],
} as const
export type Card = { title: string; kind: keyof typeof kinds; enabled: boolean; recipe: Recipe | null }
export function recipeDraft(recipe: Recipe) {
  checkRecipe(recipe)
  if (Object.keys(recipe).sort().join(',') !== 'description,image,name,port,storage,target')
    throw Error('Use exactly six recipe fields.')
  return composeBundle(customRecipe(recipe), recipe.name, '/srv/zentauri/apps')
}
export function readCard(json: string): Card {
  if (json.length > 16384) throw Error('Use a card up to 16 KiB.')
  const v = JSON.parse(json)
  if (
    !v ||
    typeof v !== 'object' ||
    !Object.hasOwn(kinds, v.kind) ||
    typeof v.title !== 'string' ||
    !v.title.trim() ||
    v.title.length > 80 ||
    Object.keys(v).some((k) => !['title', 'kind', 'recipe'].includes(k))
  )
    throw Error('Use a card title and a supported kind. Scripts and extra fields are blocked.')
  if (v.kind === 'template') recipeDraft(v.recipe)
  else if (v.recipe != null) throw Error('Only template cards accept recipes.')
  return { title: v.title.trim(), kind: v.kind, recipe: v.recipe ?? null, enabled: false }
}
import { step, template, type Step } from './automationStudio.ts'
export function workflowDraft(value: unknown) {
  const a = value as Record<string, unknown>
  if (
    !a ||
    !Array.isArray(a.steps) ||
    !a.steps.length ||
    a.steps.length > 5 ||
    a.steps.some((v) => !['checkpoint', 'stopEmpty', 'restart', 'health'].includes(v)) ||
    new Set(a.steps).size !== a.steps.length
  )
    throw Error('Unsupported automation steps. Review the text suggestion.')
  if (
    a.steps.includes('stopEmpty') &&
    (a.trigger !== 'idle' ||
      a.condition !== 'empty' ||
      a.steps[0] !== 'checkpoint' ||
      a.steps[1] !== 'stopEmpty' ||
      a.steps.length !== 2)
  )
    throw Error('Only idle games with a verified checkpoint may use automatic stop.')
  return template({
    trigger: a.trigger,
    hour: a.hour ?? 3,
    weekday: a.weekday ?? 0,
    minutes: a.minutes ?? 30,
    condition: { kind: a.condition, children: [] },
    steps: a.steps.map((v: Step['action']) => step(v)),
  })
}
