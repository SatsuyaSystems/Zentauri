import { useEffect, useState, useSyncExternalStore } from 'react'

export type Task = {
  id: string
  scope: string
  op: string
  start: number
  end?: number
  status: string
  deployment?: { stack: string; preview: boolean; dismissed?: boolean }
}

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

export function taskSnapshot(scope: string, snapshot = rows) {
  return snapshot.filter((t) => t.scope === scope)
}

export function useTasks(scope: string) {
  return taskSnapshot(
    scope,
    useSyncExternalStore(subscribe, () => rows),
  )
}

export function useTaskClock(running: boolean) {
  const [time, setTime] = useState(Date.now)
  useEffect(() => {
    if (!running) return
    setTime(Date.now())
    const timer = setInterval(() => setTime(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  return time
}

export const scopes = new WeakMap<object, string>()
export function clearTasks(scope: string) {
  publish(rows.filter((t) => t.scope !== scope || !t.end))
}

export function dismissDeployment(id: string) {
  publish(
    rows.map((t) =>
      t.id === id && t.deployment ? { ...t, deployment: { ...t.deployment, dismissed: true } } : t,
    ),
  )
}

async function tracked<T>(task: Task, run: (progress: (text: string) => void) => Promise<T>) {
  const update = (status: string, done = false) => {
    publish(
      rows.map((t) => {
        if (t.id !== task.id || t.end) return t
        // Hiding a running task only hides its progress. Still announce the outcome.
        if (done) return { ...task, status, end: Date.now() }
        return { ...t, status }
      }),
    )
  }
  publish([task, ...rows.filter((t, i) => !t.end || i < 99)])
  try {
    const result = await run((text) => update(text))
    update('Completed', true)
    return result
  } catch (error) {
    update('Failed', true)
    throw error
  }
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
  return tracked({ id, op, scope, start: Date.now(), status: 'Running' }, run)
}

/** The request outlives the initiating screen. Keep only display metadata in this tab. */
export function trackDeployment<T>(
  scope: string,
  op: string,
  name: string,
  run: (request: string) => Promise<T>,
  poll: (request: string) => Promise<{ phase: string }>,
): Promise<T> {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, '0'),
  ).join('')
  const stack = /^[a-z0-9][a-z0-9_-]{0,62}$/.test(name) ? name : ''
  const preview = op === 'deploy.preview' || op === 'deploy.movePreview'
  const status = preview ? 'Reviewing stack configuration' : 'Waiting for the deployment lock'
  return tracked(
    { id, op, scope, start: Date.now(), status, deployment: { stack, preview } },
    async (progress) => {
      let running = true
      let previous = status
      async function check() {
        try {
          const { phase } = await poll(id)
          if (!running) return
          // The progress endpoint returns short phase labels, never logs or exception text.
          if (phase && phase !== previous && /^[A-Za-z][A-Za-z0-9 ,.()…-]{0,119}$/.test(phase)) {
            previous = phase
            progress(phase)
          }
        } catch {
          // A missing progress sample must not fail the underlying operation.
        }
        if (running) timer = setTimeout(check, 1000)
      }
      let timer = setTimeout(check, 1000)
      try {
        return await run(id)
      } finally {
        running = false
        clearTimeout(timer)
      }
    },
  )
}
