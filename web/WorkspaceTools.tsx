import { useEffect, useState } from 'react'
import { ArrowUp, ArrowDown, RefreshCw, SlidersHorizontal } from 'lucide-react'
import type { Container, Snapshot } from './model'
import type { Call } from './Resources'
import { tr } from './locale'
import { bytes } from './model'
import './workspace4.css'
export type Layout = { group: Record<string, string>; hidden: string[]; order: string[] }
export const emptyLayout: Layout = { group: {}, hidden: [], order: [] }
export function organize(
  groups: Record<string, string[]>,
  prefs: Layout,
  allowed: string[],
): { order: string[]; visible: Record<string, string[]> } {
  const source = Object.values(groups)
    .flat()
    .filter((p) => allowed.includes(p))
  const order = Array.from(new Set([...prefs.order, ...source])).filter((p) => source.includes(p))
  return {
    order,
    visible: Object.fromEntries(
      Object.keys(groups)
        .map((key) => [
          key,
          order.filter(
            (p) =>
              (prefs.group[p] || Object.keys(groups).find((k) => groups[k].includes(p))) === key &&
              (!prefs.hidden.includes(p) || p === 'Settings'),
          ),
        ])
        .filter(([, items]) => items.length),
    ),
  }
}
export function SidebarEditor({
  prefs,
  save,
  groups,
  allowed,
}: {
  prefs: Layout
  save: (v: Layout) => void
  groups: Record<string, string[]>
  allowed: string[]
}) {
  const { order } = organize(groups, prefs, allowed)
  const category = (p: string) => prefs.group[p] || Object.keys(groups).find((k) => groups[k].includes(p))!
  const move = (p: string, delta: number) => {
    const siblings = order.filter((x) => category(p) === category(x)),
      q = siblings[siblings.indexOf(p) + delta]
    if (q) save({ ...prefs, order: order.map((x) => (x === p ? q : x === q ? p : x)) })
  }
  return (
    <details className="panel pad w4-sidebar">
      <summary>
        <SlidersHorizontal /> Sidebar layout
      </summary>
      {Object.keys(groups).map((k) => (
        <div key={k}>
          {order
            .filter((p) => category(p) === k)
            .map((p) => (
              <div className="w4-setting" key={p}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!prefs.hidden.includes(p)}
                    disabled={p === 'Settings'}
                    onChange={(e) =>
                      save({
                        ...prefs,
                        hidden: e.target.checked ? prefs.hidden.filter((x) => x !== p) : [...prefs.hidden, p],
                      })
                    }
                  />
                  {tr(p)}
                </label>
                <select
                  aria-label={tr('Group') + ' ' + tr(p)}
                  value={k}
                  onChange={(e) => save({ ...prefs, group: { ...prefs.group, [p]: e.target.value } })}
                >
                  {Object.keys(groups).map((g) => (
                    <option value={g} key={g}>
                      {tr(g)}
                    </option>
                  ))}
                </select>
                <button className="icon-btn" title="Move up" onClick={() => move(p, -1)}>
                  <ArrowUp />
                </button>
                <button className="icon-btn" title="Move down" onClick={() => move(p, 1)}>
                  <ArrowDown />
                </button>
              </div>
            ))}
        </div>
      ))}
      <button onClick={() => save(emptyLayout)}>Reset layout</button>
    </details>
  )
}
type Props = { data: Snapshot; call: Call; hash: string; advanced: boolean; refresh: () => void }
export function Tail({ c, call }: { c: Container; call: Call }) {
  const [text, show] = useState(''),
    [pause, hold] = useState(false),
    [filter, set] = useState('')
  useEffect(() => {
    if (pause) return
    let active = true,
      t = 0
    const load = async () => {
      try {
        const r = await call<{ text: string }>('container.logs', { id: c.id, tail: 300 })
        if (active) show(r.text)
      } catch (e) {
        if (active) show((e as Error).message)
      } finally {
        if (active) t = window.setTimeout(load, 4000)
      }
    }
    void load()
    return () => {
      active = false
      clearTimeout(t)
    }
  }, [call, c.id, pause])
  return (
    <div className="w4-tail col">
      <div className="row">
        <input
          type="search"
          placeholder="Filter log lines"
          value={filter}
          onChange={(e) => set(e.target.value)}
        />
        <button onClick={() => hold(!pause)}>{pause ? 'Resume' : 'Pause'}</button>
      </div>
      <pre
        ref={(el) => {
          if (el && !pause) el.scrollTop = el.scrollHeight
        }}
      >
        {text
          .split('\n')
          .filter((l) => l.toLowerCase().includes(filter.toLowerCase()))
          .join('\n') || '—'}
      </pre>
    </div>
  )
}
type Spec = { name: string; proof: string; spec: Record<string, string> }
function Compare({
  container: c,
  call,
  mode,
  advanced,
}: {
  container: Container
  mode: string
  call: Call
  advanced: boolean
}) {
  const [spec, set] = useState<Record<string, string>>({})
  useEffect(() => {
    let active = true
    if (mode === 'Configuration' && advanced)
      call<Spec>('workload.inspect', { id: c.id })
        .then((r) => {
          if (active) set(r.spec)
        })
        .catch((e) => {
          if (active) set({ error: e.message })
        })
    return () => {
      active = false
    }
  }, [call, c.id, mode, advanced])
  const fields =
    mode === 'Configuration'
      ? Object.entries(spec).filter(([k]) =>
          [
            'image',
            'restart',
            'cpus',
            'memory',
            'user',
            'workdir',
            'ports',
            'network',
            'mounts',
            'hostname',
            'readOnly',
            'privileged',
            'error',
          ].includes(k),
        )
      : Object.entries({
          Image: c.image,
          State: c.state,
          CPU: c.cpu + '%',
          Memory: bytes(c.memory),
          Ports: c.ports,
          Stack: c.stack,
          Networks: c.networks?.join(', '),
          Volumes: c.volumes?.join(', '),
        })
  return mode === 'Logs' ? (
    <Tail c={c} call={call} />
  ) : (
    <div>
      {fields.map(([k, v]) => (
        <div className="w4-key" key={k}>
          <small>{tr(k)}</small>
          <span>{String(v ?? '') || '—'}</span>
        </div>
      ))}
    </div>
  )
}
function Bulk({ list, call, refresh }: { list: Container[]; call: Call; refresh: () => void }) {
  const [spec, update] = useState<Record<string, string>>({}),
    [plan, set] = useState<Spec[]>([]),
    [busy, wait] = useState(false),
    [message, say] = useState(''),
    [confirm, type] = useState('')
  const change = (k: string, v: string) => {
    update({ ...spec, [k]: v })
    set([])
    type('')
    say('')
  }
  const patch = Object.fromEntries(Object.entries(spec).filter(([, v]) => v))
  const preview = async () => {
    wait(true)
    say('')
    try {
      const rows = await Promise.all(list.map((c) => call<Spec>('workload.inspect', { id: c.id })))
      set(rows)
    } catch (e) {
      say((e as Error).message)
    } finally {
      wait(false)
    }
  }
  const run = async () => {
    wait(true)
    let n = 0
    try {
      for (const r of plan) {
        const c = list[n]
        if (!c || r.name !== c.name) throw Error('Target changed.')
        await call('workload.live', { id: c.id, name: r.name, proof: r.proof, confirm: r.name, spec: patch })
        n++
      }
      say(n + ' updated in place.')
    } catch (e) {
      say(n + ' updated. ' + (e as Error).message)
    } finally {
      wait(false)
      set([])
      type('')
      refresh()
    }
  }
  return (
    <section className="panel pad col">
      <h2>Bulk edit</h2>
      <p className="muted">
        Live settings only. Leave a field blank to keep its current value. Changes run in order and stop on
        the first failure. Earlier changes stay applied.
      </p>
      <div>{list.map((c) => c.name).join(' · ')}</div>
      <fieldset disabled={busy} className="col">
        <div className="w4-grid">
          {['cpus', 'memory'].map((k, i) => (
            <label key={k}>
              {i ? 'Memory limit (MiB)' : 'CPU limit (cores)'}
              <input
                type="number"
                step={i ? 1 : 0.01}
                min={i ? 6 : 0.01}
                onChange={(e) => change(k, e.target.value)}
              />
            </label>
          ))}
          <label>
            Restart policy
            <select onChange={(e) => change('restart', e.target.value)}>
              {['', 'no', 'always', 'unless-stopped', 'on-failure'].map((v) => (
                <option value={v} key={v}>
                  {v || '—'}
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          disabled={
            !Object.keys(patch).length ||
            list.length < 1 ||
            list.length > 8 ||
            list.some((c) => !!(c.stack || c.protected || c.swarmService))
          }
          onClick={preview}
        >
          Review changes
        </button>
        {plan.length > 0 && (
          <>
            {plan.map((r) => (
              <div className="w4-key" key={r.name}>
                <b>{r.name}</b>
                <span>
                  {Object.entries(patch)
                    .map(([k, v]) => k + ' ' + (r.spec[k] || '—') + ' → ' + v)
                    .join(' · ')}
                </span>
              </div>
            ))}
            <label>
              Type UPDATE to apply
              <input value={confirm} onChange={(e) => type(e.target.value)} />
            </label>
            <button className="primary" disabled={confirm !== 'UPDATE'} onClick={run}>
              Apply changes
            </button>
          </>
        )}
      </fieldset>
      <div role="status">{message}</div>
    </section>
  )
}
export function Split({ data, call, hash, advanced, refresh }: Props) {
  const params = new URLSearchParams(hash.split('?')[1])
  const [mode, pick] = useState('Overview')
  const ids = params.getAll('id')
  const list = ids.map((id) => data.containers.find((c) => c.id === id)).filter((c): c is Container => !!c)
  if (advanced && params.has('bulk'))
    return list.length === ids.length && new Set(ids).size === ids.length ? (
      <Bulk key={hash} list={list} call={call} refresh={refresh} />
    ) : (
      <p>Container selection changed. Select the containers again.</p>
    )
  return (
    <>
      <div className="row tools">
        {(advanced ? ['Overview', 'Configuration', 'Logs'] : ['Overview', 'Logs']).map((m) => (
          <button key={m} className={m === mode ? 'primary' : ''} onClick={() => pick(m)}>
            {tr(m)}
          </button>
        ))}
        <button onClick={refresh} title="Refresh">
          <RefreshCw />
        </button>
      </div>
      <div className="w4-split">
        {[0, 1].map((i) => {
          const c = data.containers.find((row) => row.id === ids[i]) || data.containers[i]
          return (
            <section className="panel pad col" key={i}>
              <select
                aria-label={'Container ' + (i + 1)}
                value={c?.id || ''}
                onChange={(e) => {
                  const selected = [0, 1].map((j) =>
                    i === j ? e.target.value : ids[j] || data.containers[j]?.id || '',
                  )
                  location.hash = '#/compare?id=' + selected.join('&id=')
                }}
              >
                <option value="">Select a container</option>
                {data.containers.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              {c && <Compare key={c.id} {...{ mode, advanced, call }} container={c} />}
            </section>
          )
        })}
      </div>
    </>
  )
}
