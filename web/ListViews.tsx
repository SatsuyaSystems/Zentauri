import { ColumnRow, MoveHint, useRange } from './Workspace6'
import { tr } from './locale'
import { useEffect, useState, type ReactNode } from 'react'
import { Star, SlidersHorizontal } from 'lucide-react'
import type { Snapshot } from './model'
import type { Call } from './Resources'
import { resourceHash } from './resourceRoutes'
export function usePreference<T>(name: string, fallback: T) {
  const key = 'zentauri:ui:' + name
  const load = () => {
    try {
      return JSON.parse(localStorage.getItem(key)!) ?? fallback
    } catch {
      return fallback
    }
  }
  const [value, set] = useState<T>(load)
  useEffect(() => {
    set(load())
    const sync = (e: Event) => {
      if ((e as CustomEvent).detail === key) set(load())
    }
    window.addEventListener('z-preference', sync)
    return () => window.removeEventListener('z-preference', sync)
  }, [key])
  return [
    value,
    (v: T) => {
      set(v)
      try {
        const before = localStorage.getItem(key)
        const after = JSON.stringify(v)
        localStorage.setItem(key, after)
        const label = name.endsWith(':nav4')
          ? 'Restore the previous sidebar layout'
          : name.endsWith(':dashboard:widgets')
            ? 'Restore the previous dashboard layout'
            : name.endsWith(':favorites')
              ? 'Restore previous favorites'
              : ''
        if (label && before !== after)
          window.dispatchEvent(new CustomEvent('z-undo', { detail: { key, before, after, label } }))
      } catch {}
    },
  ] as const
}
export function Favorite({ label, active, click }: { label: string; active: boolean; click: () => void }) {
  return (
    <button
      className="pin-row"
      aria-label={'Pin ' + label}
      aria-pressed={active}
      title={active ? 'Remove favorite' : 'Add favorite'}
      onClick={(e) => {
        e.stopPropagation()
        click()
      }}
    >
      <Star fill={active ? 'currentColor' : 'none'} />
    </button>
  )
}
export function toggle(values: string[], name: string) {
  return values.includes(name) ? values.filter((s) => s !== name) : [...values, name]
}
export function Preferences({
  columns,
  hidden,
  change,
  dense,
  compact,
  children,
}: {
  columns: string[]
  hidden: string[]
  change: (v: string[]) => void
  dense: boolean
  compact: (v: boolean) => void
  children?: ReactNode
}) {
  return (
    <details className="view-options">
      <summary>
        <SlidersHorizontal /> View options
      </summary>
      <div className="row tools">
        <label>
          <input type="checkbox" checked={dense} onChange={() => compact(!dense)} /> Compact rows
        </label>
        {columns.map((k) => (
          <label key={k}>
            <input type="checkbox" checked={!hidden.includes(k)} onChange={() => change(toggle(hidden, k))} />
            {tr(k)}
          </label>
        ))}
        <button
          onClick={() => {
            change([])
            compact(false)
          }}
        >
          Reset columns
        </button>
      </div>
      {children}
    </details>
  )
}
type Row = { name: string; cells: ReactNode[] }
export function ResourceList({
  head,
  page,
  rows,
  data,
  admin,
  call,
  refresh,
  prefs,
}: {
  head: string[]
  page: string
  rows: Row[]
  data: Snapshot
  admin: boolean
  call: Call
  refresh: () => void
  prefs: string
}) {
  const [sort, setSortColumn] = usePreference(prefs + 'sort', 0),
    [desc, reverse] = usePreference(prefs + 'desc', false)
  const [dense, setDense] = usePreference(prefs + 'compact', false),
    [hidden, hide] = usePreference<string[]>(prefs + 'columns', [])
  const [pins, pin] = usePreference<string[]>(prefs + 'pins', [])
  const [only, unused] = usePreference(prefs + 'unused', false)
  const [order, setOrder] = usePreference<number[]>(prefs + 'column-order', [])
  const range = useRange()
  const arrange = { order, setOrder, fixed: 1 }
  const [picked, pick] = useState<string[]>([]),
    [review, ask] = useState(false),
    [word, enter] = useState('')
  const [summary, report] = useState(''),
    [busy, wait] = useState(false)
  const [pageNo, paginate] = useState(0),
    [size, resize] = usePreference(prefs + 'size', 50)
  const images = page === 'Images',
    volumes = page === 'Volumes',
    networks = page === 'Networks'
  const multi = admin && (images || volumes || networks)
  const index = new Map(
    (images ? data.images : volumes ? data.volumes : networks ? data.networks : []).map(
      (r) => [r.name, r] as const,
    ),
  )
  const ready =
    !!data.host.name &&
    !data.warnings?.length &&
    data.containers.every((c) => (images ? !!c.imageId : volumes ? !!c.volumes : !!c.networks))
  const used = new Set(
    data.containers.flatMap((c) => (images ? [c.imageId] : volumes ? c.volumes || [] : c.networks || [])),
  )
  const prepared = rows
    .map(({ name, cells }) => {
      const item = index.get(name)
      const identity = item && ('id' in item ? item.id : String(item.created))
      const key = JSON.stringify([name, identity])
      const inUse = used.has(images ? identity : name)
      const removable =
        multi &&
        ready &&
        identity &&
        identity !== '0' &&
        !inUse &&
        !(item && 'protected' in item && item.protected) &&
        !(networks && ['host', 'bridge', 'none'].includes(name))
      const field =
        ['Name', 'Image', 'Registry'].includes(head[sort]) || !head[sort]
          ? name
          : head[sort] === 'Size' && item && 'size' in item
            ? item.size
            : head[sort] === 'Created' && item && 'created' in item
              ? item.created
              : head[sort] === 'Image ID'
                ? identity
                : head[sort] === 'Mount point' && item && 'mountpoint' in item
                  ? item.mountpoint
                  : typeof cells[sort] === 'string'
                    ? cells[sort]
                    : name
      return { name, cells, field, key, identity, removable, inUse }
    })
    .filter((r) => !only || !multi || !ready || !r.inUse)
    .sort(
      (a, b) =>
        Number(pins.includes(b.name)) - Number(pins.includes(a.name)) ||
        (desc ? -1 : 1) *
          (typeof a.field === 'number' && typeof b.field === 'number'
            ? a.field - b.field
            : String(a.field).localeCompare(String(b.field), undefined, { numeric: true })),
    )
  const start = Math.min(pageNo, Math.max(0, Math.ceil(prepared.length / size) - 1)) * size
  const shown = prepared.slice(start, start + size)
  const selected = prepared.filter((r) => picked.includes(r.key) && r.removable)
  const col = (s: string) => !hidden.includes(s) || s === head[0] || s === 'Actions'
  async function remove() {
    if (word !== 'REMOVE' || busy || !selected.length || selected.length !== picked.length) return
    wait(true)
    const failed = []
    let message = ''
    for (const r of selected)
      try {
        await call((images ? 'image' : volumes ? 'volume' : 'network') + '.remove', {
          name: r.name,
          identity: r.identity,
        })
      } catch (e) {
        failed.push(r.key)
        message = (e as Error).message
      }
    pick(failed)
    report(selected.length - failed.length + ' removed · ' + failed.length + ' failed. ' + message)
    ask(false)
    enter('')
    wait(false)
    refresh()
  }
  return (
    <>
      <Preferences columns={head.slice(1, -1)} hidden={hidden} change={hide} dense={dense} compact={setDense}>
        <MoveHint reset={() => setOrder([])} />
        <div className="row tools">
          {multi && (
            <label>
              <input
                type="checkbox"
                checked={only && ready}
                disabled={!ready}
                onChange={() => {
                  unused(!only)
                  pick([])
                }}
              />{' '}
              Unused only
            </label>
          )}
          {multi && !ready && <small>Usage unknown. Check the inventory warnings before cleanup.</small>}
          <label>
            Rows per page{' '}
            <select
              value={size}
              onChange={(e) => {
                resize(+e.target.value)
                paginate(0)
              }}
            >
              {[25, 50, 100, 250].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          {multi && (
            <button onClick={() => pick(shown.filter((r) => r.removable).map((r) => r.key))}>
              Select unused on page
            </button>
          )}
        </div>
      </Preferences>
      {picked.length > 0 && (
        <div className="selection-review col">
          <div className="row">
            <strong>{picked.length} selected</strong>
            <button
              disabled={busy}
              onClick={() => {
                pick([])
                ask(false)
                enter('')
              }}
            >
              Clear
            </button>
            <button disabled={busy || selected.length !== picked.length} onClick={() => ask(true)}>
              Review removal
            </button>
          </div>
          {selected.length !== picked.length && (
            <p role="alert">
              Some items are hidden, in use or have changed. Clear the selection and review again.
            </p>
          )}
          {review && (
            <>
              <p>
                Removing {tr(page.toLowerCase())} is permanent.{' '}
                {volumes ? 'All files in these volumes will be lost.' : ''}
              </p>
              <ul>
                {selected.map((i) => (
                  <li key={i.key}>
                    <code>{i.name}</code>
                  </li>
                ))}
              </ul>
              <label>
                Type REMOVE to confirm
                <input value={word} onChange={(e) => enter(e.target.value)} />
              </label>
              <div className="row">
                <button
                  disabled={busy}
                  onClick={() => {
                    ask(false)
                    enter('')
                  }}
                >
                  Cancel
                </button>
                <button
                  className="danger"
                  disabled={busy || word !== 'REMOVE' || selected.length !== picked.length}
                  onClick={remove}
                >
                  Remove selected
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {summary && (
        <p role="status" className="pad">
          {summary}
        </p>
      )}
      <div className="table-wrap">
        <table
          className={
            'inventory ' +
            (page === 'Stacks' ? 'stacks-list' : 'inventory-resources') +
            (dense ? ' compact-table' : '')
          }
        >
          <thead>
            <ColumnRow header {...arrange}>
              {head.map(
                (h, i) =>
                  col(h) && (
                    <th key={h} aria-sort={sort === i ? (desc ? 'descending' : 'ascending') : 'none'}>
                      {h === 'Actions' || (page === 'Stacks' && i > 0) ? (
                        tr(h)
                      ) : (
                        <button
                          className="sort"
                          onClick={() => {
                            reverse(sort === i && !desc)
                            setSortColumn(i)
                            paginate(0)
                          }}
                        >
                          {tr(h)}
                          {i === sort ? (desc ? ' ↓' : ' ↑') : ''}
                        </button>
                      )}
                    </th>
                  ),
              )}
            </ColumnRow>
          </thead>
          <tbody>
            {shown.map(({ name, cells, key, removable, inUse }) => (
              <ColumnRow
                {...arrange}
                key={key}
                onContextMenu={(e) => {
                  const action = e.currentTarget.querySelector<HTMLButtonElement>('button[popovertarget]')
                  if (action) {
                    e.preventDefault()
                    action.click()
                  }
                }}
              >
                {cells.map(
                  (v, j) =>
                    col(head[j]) && (
                      <td key={j} data-label={tr(head[j])}>
                        {!j ? (
                          <div className="list-name">
                            {multi && (
                              <input
                                type="checkbox"
                                aria-label={tr('Select') + ' ' + name}
                                title={
                                  removable
                                    ? 'Select for removal'
                                    : inUse
                                      ? 'In use'
                                      : 'Protected or unavailable'
                                }
                                disabled={!removable || busy || review}
                                checked={picked.includes(key)}
                                onChange={(e) =>
                                  pick(
                                    range(
                                      e.nativeEvent,
                                      key,
                                      shown.filter((r) => r.removable).map((r) => r.key),
                                      picked,
                                    ),
                                  )
                                }
                              />
                            )}
                            <Favorite
                              label={name}
                              active={pins.includes(name)}
                              click={() => pin(toggle(pins, name))}
                            />
                            {page !== 'Stacks' ? (
                              <a
                                className="inventory-link"
                                href={resourceHash({ op: 'resource.' + page.toLowerCase(), name })}
                              >
                                {v}
                              </a>
                            ) : (
                              v
                            )}
                          </div>
                        ) : (
                          v
                        )}
                      </td>
                    ),
                )}
              </ColumnRow>
            ))}
          </tbody>
        </table>
        {!shown.length && <p className="pad muted">No matching {tr(page.toLowerCase())}.</p>}
      </div>
      {prepared.length > size && (
        <div className="row tools pad">
          <button disabled={!start} onClick={() => paginate(start / size - 1)}>
            Previous
          </button>
          {start + 1}–{start + shown.length} of {prepared.length}
          <button disabled={start + size >= prepared.length} onClick={() => paginate(start / size + 1)}>
            Next
          </button>
        </div>
      )}
    </>
  )
}
