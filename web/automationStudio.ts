export const triggers = {
  idle: 'Game server empty',
  weekly: 'Weekly',
  daily: 'Daily',
  unhealthy: 'Unhealthy',
  restart: 'Restart count increased',
  started: 'Process started',
  exited: 'Process exited',
}
export const conditions = {
  all: 'AND · all',
  any: 'OR · any',
  always: 'Always',
  running: 'Running',
  stopped: 'Stopped',
  healthy: 'Healthy',
  unhealthy: 'Unhealthy',
  empty: 'No players',
  occupied: 'Players online',
}
export const actions = {
  checkpoint: 'Save and verify game backup',
  stopEmpty: 'Recheck players and stop if empty',
  restart: 'Restart container',
  health: 'Require healthy status',
  discord: 'Send Discord outcome',
}
export type Condition = { kind: keyof typeof conditions; children: Condition[] }
export type Step = {
  action: keyof typeof actions
  timeout: number
  retries: number
  when: 'success' | 'failure' | 'always'
}
export type Plan = {
  trigger: keyof typeof triggers
  hour: number
  weekday: number
  minutes: number
  condition: Condition
  steps: Step[]
}
export function step(action: Step['action']): Step {
  return {
    action,
    timeout: action === 'checkpoint' ? 900 : action === 'discord' ? 30 : 90,
    retries: 0,
    when: action === 'discord' ? 'always' : 'success',
  }
}
export function reference(): Plan {
  return {
    trigger: 'idle',
    minutes: 30,
    hour: 3,
    weekday: 0,
    condition: {
      kind: 'all',
      children: [
        { kind: 'running', children: [] },
        { kind: 'empty', children: [] },
      ],
    },
    steps: [step('checkpoint'), step('stopEmpty'), step('discord')],
  }
}
export function move<T>(items: T[], from: number, to: number) {
  if (
    from < 0 ||
    to < 0 ||
    from >= items.length ||
    to >= items.length ||
    !Number.isInteger(from) ||
    !Number.isInteger(to)
  )
    return items
  const copy = items.slice()
  copy.splice(to, 0, copy.splice(from, 1)[0])
  return copy
}
export function template(input: unknown): Plan {
  const fail = () => {
    throw Error('Use a valid Automation Studio template without targets, secrets or unknown fields.')
  }
  function shape(value: unknown, keys: string): asserts value is Record<string, unknown> {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.keys(value).sort().join(' ') !== keys
    )
      fail()
  }
  function known<T extends object>(list: T, key: unknown) {
    if (typeof key !== 'string' || !Object.hasOwn(list, key)) fail()
    return key as keyof T
  }
  function integer(v: unknown, lo: number, hi: number) {
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < lo || v > hi) return fail()
    return v
  }
  let nodes = 0
  function read(v: unknown, depth: number): Condition {
    shape(v, 'children kind')
    const kind = known(conditions, v.kind)
    if (
      ++nodes > 24 ||
      depth > 4 ||
      !Array.isArray(v.children) ||
      !!v.children.length !== (kind === 'all' || kind === 'any')
    )
      return fail()
    return { kind, children: v.children.map((c) => read(c, depth + 1)) }
  }
  shape(input, 'condition hour minutes steps trigger weekday')
  const trigger = known(triggers, input.trigger)
  if (!Array.isArray(input.steps) || input.steps.length < 1 || input.steps.length > 8) return fail()
  const steps = input.steps.map((v) => {
    shape(v, 'action retries timeout when')
    const action = known(actions, v.action)
    const when = known({ success: 1, always: 1, failure: 1 }, v.when)
    if (action !== 'discord' && when !== 'success') fail()
    return { action, when, timeout: integer(v.timeout, 5, 1800), retries: integer(v.retries, 0, 2) }
  })
  return {
    trigger,
    minutes: integer(input.minutes, 1, 1440),
    hour: integer(input.hour, 0, 23),
    weekday: integer(input.weekday, 0, 6),
    condition: read(input.condition, 0),
    steps,
  }
}
