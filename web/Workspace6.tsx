import {
  Children,
  cloneElement,
  isValidElement,
  useRef,
  type ComponentProps,
  type MouseEvent,
  type HTMLAttributes,
} from 'react'
import { ArrowLeft, ArrowRight, GripVertical, Keyboard } from 'lucide-react'
import { tr } from './locale'
import './workspace6.css'

export const defaults6 = {
  simple: false,
  highContrast: false,
  keys: {
    Dashboard: 'd',
    Containers: 'c',
    Stacks: 's',
    Applications: 'a',
    Settings: 'i',
    'Game servers': 'g',
    'Command palette': 'k',
  },
}
export type Preferences6 = typeof defaults6
export const simplePages = [
  'Dashboard',
  'Home',
  'Launcher',
  'Applications',
  'Containers',
  'Stacks',
  'Images',
  'Volumes',
  'Networks',
  'Host',
  'Activity',
  'App Store',
  'Game servers',
  'Operations',
  'Backups',
  'Update Center',
  'Settings',
  'Docs',
]
export function WorkspaceSettings({
  settings,
  save,
  pages,
}: {
  settings: Preferences6
  save: (s: Preferences6) => void
  pages: string[]
}) {
  return (
    <section className="panel pad col">
      <h2>
        <Keyboard />
        Workspace preferences
      </h2>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.simple}
          onChange={(e) => save({ ...settings, simple: e.target.checked })}
        />
        Simple sidebar
      </label>
      <small>
        Keep everyday pages visible. Search still opens advanced tools. Turn this off for the expert view.
      </small>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.highContrast}
          onChange={(e) => save({ ...settings, highContrast: e.target.checked })}
        />
        Higher contrast
      </label>
      <details>
        <summary>Keyboard shortcuts</summary>
        <p>
          Use Alt and a letter outside text fields. Your browser may reserve some combinations. Ctrl + K
          always opens search.
        </p>
        <div className="v5-grid">
          {Object.entries(settings.keys)
            .filter(([p]) => pages.includes(p) || p === 'Command palette')
            .map(([page, value]) => (
              <label key={page}>
                {tr(page)}
                <select
                  value={value}
                  onChange={(e) => save({ ...settings, keys: { ...settings.keys, [page]: e.target.value } })}
                >
                  <option value="">Disabled</option>
                  {Array.from('abcdefghijklmnopqrstuvwxyz', (c) => (
                    <option
                      key={c}
                      value={c}
                      disabled={value !== c && Object.values(settings.keys).includes(c)}
                    >
                      Alt + {c.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
            ))}
        </div>
        <button onClick={() => save({ ...settings, keys: defaults6.keys })}>Reset shortcuts</button>
      </details>
    </section>
  )
}

export function useRange() {
  const anchor = useRef<string>('')
  return (event: Event, key: string, keys: string[], picked: string[]) => {
    const start = keys.indexOf(anchor.current),
      end = keys.indexOf(key)
    const span =
      (event as MouseEvent['nativeEvent']).shiftKey && start >= 0 && end >= 0
        ? keys.slice(Math.min(start, end), Math.max(start, end) + 1)
        : [key]
    anchor.current = key
    const next = new Set(picked),
      remove = next.has(key)
    for (const item of span)
      if (remove) next.delete(item)
      else next.add(item)
    return Array.from(next)
  }
}

type Order = {
  order: number[]
  setOrder: (items: number[]) => void
  fixed: number
  header?: boolean
  skip?: boolean
}
export function ColumnRow({
  children,
  order,
  setOrder,
  fixed,
  header,
  skip,
  ...rest
}: ComponentProps<'tr'> & Order) {
  if (skip) return <tr {...rest}>{children}</tr>
  const cells: { i: number; node: React.ReactNode }[] = []
  Children.forEach(children, (node, i) => {
    if (isValidElement(node))
      cells.push({ i, node: node.key === null ? cloneElement(node, { key: 'column-' + i }) : node })
  })
  const first = cells.splice(0, fixed),
    last = cells.pop()
  const items = cells.map((c) => c.i)
  const ids = Array.isArray(order)
    ? Array.from(new Set([...order.filter((i) => items.includes(i)), ...items]))
    : items
  const move = (source: number, to: number) => {
    const at = ids.indexOf(source)
    if (at < 0 || to < 0 || to >= ids.length || at === to) return
    const next = ids.slice()
    next.splice(at, 1)
    next.splice(to, 0, source)
    setOrder(next)
  }
  return (
    <tr {...rest}>
      {first.map((c) => c.node)}
      {ids.map((i, index) => {
        const node = cells.find((c) => c.i === i)!.node
        if (!header || !isValidElement<HTMLAttributes<HTMLElement>>(node)) return node
        return cloneElement(
          node,
          {
            draggable: true,
            title: tr('Drag to reorder columns'),
            onDragStart: (e) => e.dataTransfer.setData('application/zentauri-column', String(i)),
            onDragOver: (e) => {
              if (e.dataTransfer.types.includes('application/zentauri-column')) e.preventDefault()
            },
            onDrop: (e) => {
              const data = e.dataTransfer.getData('application/zentauri-column')
              if (data) {
                e.preventDefault()
                move(Number(data), index)
              }
            },
          },
          <span className="six-heading">
            {node.props.children}
            <button
              type="button"
              className="six-drag"
              aria-label={tr('Move column') + ' ' + (index + 1)}
              title={tr('Move left or right with arrow keys')}
              onClick={() => move(i, index === ids.length - 1 ? 0 : index + 1)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  e.preventDefault()
                  move(i, index + (e.key === 'ArrowLeft' ? -1 : 1))
                }
              }}
            >
              <GripVertical />
            </button>
          </span>,
        )
      })}
      {last?.node}
    </tr>
  )
}
export function MoveHint({ reset }: { reset: () => void }) {
  return (
    <div className="six-hint">
      <ArrowLeft /> <ArrowRight /> Drag column headings or focus a grip and use the arrow keys.{' '}
      <button className="link" onClick={reset}>
        Reset order
      </button>
    </div>
  )
}
