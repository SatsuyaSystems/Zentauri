import { useEffect, useState } from 'react'
import { History, Undo2, X } from 'lucide-react'
import type { Snapshot } from './model'
import { recentResource } from './everyday'
import { tr } from './locale'
import './five.css'

export function Recent({ scope, hash, data }: { scope: string; hash: string; data: Snapshot }) {
  const key = 'zentauri:ui:' + scope + ':recent5'
  const [paths, save] = useState<string[]>(() => {
    try {
      const p = JSON.parse(localStorage.getItem(key) || '[]')
      return Array.isArray(p) ? p.filter((s) => typeof s === 'string').slice(0, 6) : []
    } catch {
      return []
    }
  })
  const current = recentResource(hash, data)?.path
  useEffect(() => {
    if (!current) return
    save((old) => {
      const next = [current, ...old.filter((p) => p !== current)].slice(0, 6)
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {}
      return next
    })
  }, [key, current])
  const rows = paths.map((p) => recentResource(p, data)).filter((x) => !!x)
  return rows.length ? (
    <details className="z-recent">
      <summary>
        <History />
        Recently viewed
      </summary>
      {rows.map((r) => (
        <a href={r.path} key={r.path} title={r.group + ' / ' + r.label}>
          <span>{r.label}</span>
          <small>{r.group}</small>
        </a>
      ))}
      <button
        className="link"
        onClick={() => {
          save([])
          localStorage.removeItem(key)
        }}
      >
        Clear recent
      </button>
    </details>
  ) : null
}
type Change = { key: string; before: string | null; after: string | null; label: string }
export function Undo({ scope }: { scope: string }) {
  const [job, set] = useState<Change>(),
    [warning, say] = useState(false)
  useEffect(() => {
    const listen = (e: Event) => {
      const job = (e as CustomEvent<Change>).detail
      if (job.key.startsWith('zentauri:ui:' + scope + ':')) {
        say(false)
        set(job)
      }
    }
    window.addEventListener('z-undo', listen)
    return () => window.removeEventListener('z-undo', listen)
  }, [scope])
  useEffect(() => {
    if (!job) return
    const t = setTimeout(() => set(undefined), 12000)
    return () => clearTimeout(t)
  }, [job])
  if (!job) return null
  return (
    <aside className="z-undo" role="status">
      {warning ? (
        tr('Settings have changed again. Nothing was overwritten.')
      ) : (
        <>
          {' '}
          {tr(job.label)}
          <button
            onClick={() => {
              try {
                if (localStorage.getItem(job.key) !== job.after) return say(true)
                if (job.before === null) localStorage.removeItem(job.key)
                else localStorage.setItem(job.key, job.before)
                window.dispatchEvent(new CustomEvent('z-preference', { detail: job.key }))
                set(undefined)
              } catch {
                say(true)
              }
            }}
          >
            <Undo2 />
            Undo
          </button>
        </>
      )}
      <button aria-label="Dismiss undo" className="icon-btn" onClick={() => set(undefined)}>
        <X />
      </button>
    </aside>
  )
}
