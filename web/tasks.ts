import { useSyncExternalStore } from 'react'
export type Task = { id: string; scope: string; op: string; start: number; end?: number; status: string }
const callbacks = new Set<() => void>()
let sequence = 0
let rows: Task[] = []
function publish(next: Task[]) {
  rows = next
  callbacks.forEach((f) => f())
}
const subscribe = (fn: () => void) => {
  callbacks.add(fn)
  return () => {
    callbacks.delete(fn)
  }
}
export function useTasks(scope: string) {
  return useSyncExternalStore(subscribe, () => rows).filter((t) => t.scope === scope)
}
export const scopes = new WeakMap<object, string>()
export function clearTasks(scope: string) {
  publish(rows.filter((t) => t.scope !== scope || !t.end))
}
export async function track<T>(
  scope: string,
  op: string,
  run: (progress: (text: string) => void) => Promise<T>,
) {
  if (
    !/\.(?:load|save|build|remoteBuild|push|pull|scan|check|backup|restore|schedule|deploy|publish|create|start|stop|pause|unpause|restart|remove|update|rollback|recreate|duplicate|commit|apply|edit|automate|checkNow|export|upload|extract|copy|move|cleanup|prune|import|addContainer|addStack|transfer)$/.test(
      op,
    )
  )
    return run(() => {})
  const id = globalThis.crypto?.randomUUID?.() || String(++sequence)
  const set = (status: string, done = false) =>
    publish(rows.map((t) => (t.id === id ? { ...t, status, end: done ? Date.now() : undefined } : t)))
  publish([
    { id, op, scope, start: Date.now(), status: 'Running' },
    ...rows.filter((t, i) => !t.end || i < 99),
  ])
  try {
    const result = await run((status) => set(status))
    set('Completed', true)
    return result
  } catch (error) {
    set('Failed', true)
    throw error
  }
}
