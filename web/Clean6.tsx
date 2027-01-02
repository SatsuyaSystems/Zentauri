import { useState, useEffect } from 'react'
import { HardDrive, Pin, RefreshCw, Shield, Trash2 } from 'lucide-react'
import type { Call } from './Resources'
import { bytes } from './model'
import './workspace6.css'
type Item = {
  id: string
  names: string[]
  size: number
  unique: number | null
  repository: string | null
  newer: number | null
  dangling: boolean
  eligible: boolean
  pinned: boolean
  due: number | null
}
type Policy = {
  revision: string
  enabled: boolean
  pinned: string[]
  repositories: string[]
  days: number
  threshold: number
  keep: number
  result: string
}
type Report = { items: Item[]; policy: Policy; disk: { total: number; free: number } }
type Row = {
  id: string
  name: string
  writable: number | null
  mounts: { kind: string; source: string; target: string; size: number | null }[]
}
type Block = { name: string; value: number }
function Tree({
  items,
  level = 0,
  choose,
}: {
  items: Block[]
  level?: number
  choose: (item: Block) => void
}) {
  if (!items.length) return null
  if (items.length === 1)
    return (
      <button
        type="button"
        className="six-tile"
        style={{
          background:
            'hsl(' + (244 + ((items[0].name.length * 7) % 54)) + ' 42% ' + (26 + (level % 4) * 5) + '%)',
        }}
        onClick={() => choose(items[0])}
        title={items[0].name + ' · ' + bytes(items[0].value)}
      >
        {items[0].name}
        <small>{bytes(items[0].value)}</small>
      </button>
    )
  const total = items.reduce((a, b) => a + b.value, 0)
  let n = 1,
    part = items[0].value
  while (n < items.length - 1 && part < total / 2) part += items[n++].value
  return (
    <div className="six-tree" style={{ flexDirection: level % 2 ? 'column' : 'row' }}>
      {[items.slice(0, n), items.slice(n)].map((chunk, i) => (
        <div key={i} style={{ flex: i ? total - part : part, minWidth: 0, minHeight: 0 }}>
          <Tree items={chunk} level={level + 1} choose={choose} />
        </div>
      ))}
    </div>
  )
}
function sizes(rows: Row[]) {
  const blocks = new Map<string, number>()
  for (const row of rows) {
    if (row.writable) blocks.set(row.name + ' · writable layer', row.writable)
    row.mounts.forEach((m) => {
      if (m.size) blocks.set(m.source || row.name + ':' + m.target, m.size)
    })
  }
  return [...blocks].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value)
}
function change(list: string[], id: string) {
  return list.includes(id) ? list.filter((s) => s !== id) : [...list, id]
}
export function Cleaner({ call }: { call: Call }) {
  const [report, set] = useState<Report>(),
    [form, edit] = useState<Policy>(),
    [terms, update] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [note, say] = useState(''),
    [selected, select] = useState<string[]>([]),
    [query, filter] = useState(''),
    [verify, confirm] = useState(''),
    [remove, input] = useState(''),
    [map, show] = useState<Block[]>(),
    [active, choose] = useState<Block>()
  const items = (report?.items || []).filter((r) => selected.includes(r.id))
  async function run(op = '') {
    wait(true)
    fail('')
    say('')
    try {
      if (op === 'measure') {
        const rows = await call<{ rows: Row[] }>('inspector.measure', { inventory: false })
        const next = sizes(rows.rows)
        show(next)
        choose(next[0])
        return
      }
      const revision = report?.policy.revision
      if (op === 'save') {
        await call('clean6.save', {
          revision,
          policy: { ...form, repositories: terms.split(/[\s,]+/).filter(Boolean) },
          confirm: verify,
        })
        say('Policy saved. Observation starts again.')
      }
      if (op === 'remove') {
        await call('clean6.apply', {
          revision,
          items: items.map(({ id, names }) => ({ id, names })),
          confirm: remove,
        })
        say('Selected images removed.')
      }
      const next = await call<Report>('clean6.status')
      set(next)
      edit(next.policy)
      update(next.policy.repositories.join(', '))
      select([])
      confirm('')
      input('')
    } catch (e) {
      fail(String(e))
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void run()
  }, [call])
  const dirty = report?.policy !== form || terms !== report?.policy.repositories.join(', ')
  const low = !!report && report.disk.free < report.policy.threshold * 2 ** 30
  const estimate = items.reduce((a, b) => a + (b.unique ?? b.size), 0)
  return (
    <div className="six-page">
      <div className="six-bar">
        <a href="#/images/cleanup">Docker cleanup</a>
        <a href="#/recovery?tab=storage">Orphaned storage</a>
        <button type="button" disabled={busy} onClick={() => run()}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      {busy && <div role="status">Reading Docker storage…</div>}
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {note && <div role="status">{note}</div>}
      {report && form && (
        <>
          <section className="panel pad six-page">
            <div className="six-bar">
              <h2>
                <HardDrive />
                Data filesystem
              </h2>
              <strong>
                {bytes(report.disk.free)} free of {bytes(report.disk.total)}
              </strong>
              <button disabled={busy} onClick={() => run('measure')}>
                Measure folders
              </button>
            </div>
            <progress
              aria-label="Used disk space"
              max={report.disk.total || 1}
              value={report.disk.total - report.disk.free}
            />
            {low && <div className="notice">Low free space on the Zentauri data filesystem.</div>}
            {map && (
              <>
                {map.length ? (
                  <>
                    <div className="six-map">
                      <Tree items={map.slice(0, 40)} choose={choose} />
                    </div>
                    <b>
                      {active?.name} · {bytes(active?.value || 0)}
                    </b>
                  </>
                ) : (
                  <small>No measurable folders found.</small>
                )}
              </>
            )}
            <small>
              Measure the 40 largest mounted folders and writable layers on demand. Nested paths can overlap.
              A scan may increase disk activity.
            </small>
          </section>
          <section className="panel pad six-page">
            <div className="six-bar">
              <h2>
                <Shield />
                Version retention
              </h2>
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => edit({ ...form, enabled: e.target.checked })}
                />
                Automatic removal
              </label>
            </div>
            <label>
              Exact repositories
              <input
                placeholder="example/web, example/api"
                value={terms}
                onChange={(e) => update(e.target.value)}
              />
            </label>
            <div className="six-fields">
              {(
                [
                  ['keep', 'Versions to keep', 1, 100],
                  ['days', 'Days observed unused', 1, 3650],
                  ['threshold', 'Free space warning (GiB)', 0, 4096],
                ] as const
              ).map(([key, title, min, max]) => (
                <label key={key}>
                  {title}
                  <input
                    type="number"
                    min={min}
                    max={max}
                    value={form[key]}
                    onChange={(e) => edit({ ...form, [key]: Number(e.target.value) })}
                  />
                </label>
              ))}
            </div>
            <small>
              Hourly checks cover single numeric version tags such as 1.4.2 and v2.0. Running and stopped
              containers protect their images. Pin additional images below. Saving restarts the waiting
              period.
            </small>
            {form.pinned.length > 0 && (
              <details>
                <summary>Pinned images · {form.pinned.length}</summary>
                {form.pinned.map((id) => (
                  <div key={id} className="six-bar">
                    <code>{id}</code>
                    <button onClick={() => edit({ ...form, pinned: change(form.pinned, id) })}>Unpin</button>
                  </div>
                ))}
              </details>
            )}
            <div className="six-bar">
              {form.enabled && (
                <label>
                  Type ENABLE to allow automatic removal
                  <input autoComplete="off" value={verify} onChange={(e) => confirm(e.target.value)} />
                </label>
              )}
              <button
                disabled={busy || !dirty || (form.enabled && verify !== 'ENABLE')}
                onClick={() => run('save')}
              >
                Save policy
              </button>
              <small>{report.policy.result}</small>
            </div>
          </section>
          <section className="panel pad six-page">
            <div className="six-bar">
              <h2>Unused images · {report.items.length}</h2>
              <input placeholder="Filter images" value={query} onChange={(e) => filter(e.target.value)} />
            </div>
            <small>
              Only single tags and dangling images can be removed here. Docker rechecks each image. Shared
              layers can reduce actual savings.
            </small>
            {!report.items.length && <p>No unused images found.</p>}
            {report.items
              .filter((r) => (r.names.join(' ') + r.id).toLowerCase().includes(query.toLowerCase()))
              .map((r) => (
                <div className="six-image" key={r.id}>
                  <input
                    type="checkbox"
                    aria-label={'Remove ' + r.names.join(', ')}
                    checked={selected.includes(r.id)}
                    disabled={
                      busy ||
                      dirty ||
                      r.pinned ||
                      r.names.length !== 1 ||
                      (!r.dangling && r.names[0].includes('@')) ||
                      (selected.length >= 50 && !selected.includes(r.id))
                    }
                    onChange={() => select(change(selected, r.id))}
                  />
                  <div>
                    <strong>{r.names.join(', ')}</strong>
                    <small>
                      {r.id.slice(7, 19)} ·{' '}
                      {r.pinned
                        ? 'Pinned'
                        : r.due
                          ? 'Earliest removal ' + new Date(r.due * 1000).toLocaleString()
                          : r.newer === null
                            ? 'Manual review'
                            : r.newer + ' newer versions'}
                    </small>
                  </div>
                  <div>
                    {bytes(r.size)}
                    <small>{r.unique == null ? 'Total size' : bytes(r.unique) + ' unique'}</small>
                  </div>
                  <button
                    aria-pressed={form.pinned.includes(r.id)}
                    disabled={busy}
                    onClick={() => {
                      edit({ ...form, pinned: change(form.pinned, r.id) })
                      select([])
                    }}
                  >
                    <Pin />
                    {form.pinned.includes(r.id) ? 'Unpin' : 'Pin'}
                  </button>
                </div>
              ))}
            {!!items.length && (
              <>
                <small>{items.map((i) => i.names[0]).join(', ')}</small>
                <div className="six-bar">
                  <b>
                    {items.length} selected · up to {bytes(estimate)}
                  </b>
                  <label>
                    Type REMOVE
                    <input value={remove} onChange={(e) => input(e.target.value)} />
                  </label>
                  <button
                    className="danger"
                    disabled={busy || dirty || remove !== 'REMOVE'}
                    onClick={() => run('remove')}
                  >
                    <Trash2 />
                    Remove selected
                  </button>
                </div>
              </>
            )}
          </section>
        </>
      )}
    </div>
  )
}
