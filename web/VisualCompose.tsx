import { useState, useMemo } from 'react'
import { Boxes, Plus, Undo2, X } from 'lucide-react'
import type { Container } from './model'
import { graph, updateYaml, type Change } from './visualCompose'
import './workspace6.css'
const palette = [
  ['web', 'nginx:stable-alpine'],
  ['cache', 'redis:7-alpine'],
  ['api', 'node:24-alpine'],
  ['db', 'postgres:16-alpine'],
]
type Props = {
  yaml: string
  stack: string
  disabled: boolean
  write: (value: string) => void
  containers: Container[]
}
export default function VisualCompose({ yaml, stack, disabled, write, containers }: Props) {
  const result = useMemo(() => {
    try {
      return { ...graph(yaml, containers, stack), error: '' }
    } catch (e) {
      return { error: String(e), nodes: [], problems: [] as string[] }
    }
  }, [yaml, containers, stack])
  const { nodes, problems } = result
  const [error, setError] = useState(''),
    [id, pick] = useState(''),
    [name, setName] = useState(''),
    [image, setImage] = useState(''),
    [peer, link] = useState(''),
    [mode, connect] = useState<'network' | 'dependency'>('dependency'),
    [undo, store] = useState<{ before: string; after: string }>(),
    [host, setHost] = useState(''),
    [port, setPort] = useState(''),
    [target, mount] = useState(''),
    [path, folder] = useState(''),
    [entry, change] = useState<string>()
  const node = nodes.find((n) => n.name === id) || nodes[0]
  function focus(key: string) {
    pick(key)
    link('')
    change(undefined)
    folder('')
    mount('')
    setHost('')
    setPort('')
    setError('')
  }
  function update(c: Change) {
    try {
      const after = updateYaml(yaml, c)
      store({ before: yaml, after })
      write(after)
      setError('')
      if (c.op === 'add') {
        focus(c.name)
        setName('')
        setImage('')
      }
      if (c.op === 'remove') focus('')
    } catch (e) {
      setError(String(e))
    }
  }
  function add(index: number) {
    const [base, img] = palette[index]
    let n = base,
      i = 1
    while (nodes.some((v) => v.name === n)) n = base + ++i
    update({ op: 'add', name: n, image: img })
  }
  if (result.error)
    return (
      <div role="alert" className="notice">
        {result.error}
      </div>
    )
  const dir = '/srv/zentauri/apps/' + (stack || 'my-app') + '/' + (node?.name || 'service')
  return (
    <fieldset
      className="six-page six-builder"
      disabled={disabled}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault()
      }}
    >
      <div className="six-bar">
        <b>
          <Boxes />
          Visual builder
        </b>
        <button
          type="button"
          disabled={!undo || undo.after !== yaml}
          onClick={() => {
            if (undo) write(undo.before)
            store(undefined)
            focus('')
          }}
        >
          <Undo2 />
          Undo diagram change
        </button>
      </div>
      <small>
        Click or drag a starter image onto the canvas. Drag a service onto another to connect them. Changes
        update the draft below. Configure credentials and commands before deployment.
      </small>
      <div className="six-bar">
        {palette.map(([base, img], i) => (
          <button
            type="button"
            draggable
            key={base}
            onDragStart={(e) => e.dataTransfer.setData('application/x-z-image', String(i))}
            onClick={() => add(i)}
          >
            <Plus />
            {img}
          </button>
        ))}
      </div>
      <div className="six-fields">
        <label>
          New service
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Image reference
          <input value={image} onChange={(e) => setImage(e.target.value)} />
        </label>
        <button type="button" disabled={!name || !image} onClick={() => update({ op: 'add', name, image })}>
          Add service
        </button>
      </div>
      <div
        className="six-board"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          const ix = e.dataTransfer.getData('application/x-z-image')
          if (ix && palette[Number(ix)]) add(Number(ix))
        }}
      >
        {!nodes.length && <small>Drop a starter image here</small>}
        <div style={{ height: 96 * Math.ceil(nodes.length / 2), position: 'relative' }}>
          <svg aria-hidden="true" width="100%" height="100%">
            <defs>
              <marker id="six-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto">
                <path fill="#bf99ff" d="M0 0 L6 3 L0 6Z" />
              </marker>
            </defs>
            {nodes.flatMap((n, i) =>
              n.dependencies.map((dep) => {
                const j = nodes.findIndex((t) => t.name === dep)
                if (j < 0) return null
                const y = Math.floor(i / 2) * 96 + 48,
                  to = Math.floor(j / 2) * 96 + 48
                return (
                  <svg
                    key={n.name + '/' + dep}
                    x="39%"
                    width="22%"
                    height="100%"
                    viewBox={'0 0 100 ' + 96 * Math.ceil(nodes.length / 2)}
                    preserveAspectRatio="none"
                  >
                    <path
                      d={
                        'M ' +
                        (i % 2 ? 100 : 0) +
                        ' ' +
                        y +
                        ' C 50 ' +
                        y +
                        ' 50 ' +
                        to +
                        ' ' +
                        (j % 2 ? 100 : 0) +
                        ' ' +
                        to
                      }
                      stroke="#bf99ff"
                      strokeWidth="2"
                      fill="none"
                      markerEnd="url(#six-arrow)"
                    />
                  </svg>
                )
              }),
            )}
          </svg>
          {nodes.map((n, i) => (
            <button
              type="button"
              key={n.name}
              draggable
              onDragStart={(e) => e.dataTransfer.setData('application/x-z-service', n.name)}
              onDrop={(e) => {
                const src = e.dataTransfer.getData('application/x-z-service')
                if (src) {
                  e.preventDefault()
                  e.stopPropagation()
                  update({ op: mode, name: src, peer: n.name })
                }
              }}
              className="six-node"
              aria-pressed={node?.name === n.name}
              style={{ left: i % 2 ? '61%' : '0%', top: Math.floor(i / 2) * 96 + 10 }}
              onClick={() => focus(n.name)}
            >
              <b>{n.name}</b>
              <small>{n.image || 'Build'}</small>
              <small>{n.nets.join(', ') || 'Network mode'}</small>
            </button>
          ))}
        </div>
      </div>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {problems.map((p) => (
        <div key={p} className="notice">
          {p}
        </div>
      ))}
      {node && (
        <>
          <div className="six-bar">
            <b>{node.name}</b>
            <button type="button" onClick={() => update({ op: 'remove', name: node.name })}>
              <X />
              Remove from draft
            </button>
          </div>
          <div className="six-bar">
            <label>
              Service image
              <input value={entry ?? node.image} onChange={(e) => change(e.target.value)} />
            </label>
            <button
              type="button"
              onClick={() => update({ op: 'image', name: node.name, image: entry || '' })}
              disabled={!entry}
            >
              Set image
            </button>
          </div>
          {nodes.length > 1 && (
            <div className="six-fields">
              <label>
                Connection
                <select
                  value={mode}
                  onChange={(e) => connect(e.target.value === 'network' ? 'network' : 'dependency')}
                >
                  <option value="dependency">Depends on</option>
                  <option value="network">Join first network of</option>
                </select>
              </label>
              <label>
                Other service
                <select value={peer} onChange={(e) => link(e.target.value)}>
                  <option value="">Choose service</option>
                  {nodes
                    .filter((n) => n !== node)
                    .map((n) => (
                      <option key={n.name}>{n.name}</option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                disabled={!peer}
                onClick={() => update({ op: mode, name: node.name, peer })}
              >
                Connect services
              </button>
            </div>
          )}
          <div className="six-fields">
            <label>
              Local TCP port
              <input inputMode="numeric" value={host} onChange={(e) => setHost(e.target.value)} />
            </label>
            <label>
              Container port
              <input inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={!host || !port}
              onClick={() => update({ op: 'port', name: node.name, port: host, target: port })}
            >
              Publish locally
            </button>
          </div>
          <div className="six-fields">
            <label>
              Host folder
              <input value={path || dir} onChange={(e) => folder(e.target.value)} />
            </label>
            <label>
              Container folder
              <input value={target} placeholder="/data" onChange={(e) => mount(e.target.value)} />
            </label>
            <button
              type="button"
              disabled={!target || (!stack && !path)}
              onClick={() => update({ op: 'mount', name: node.name, path: path || dir, target })}
            >
              Bind folder
            </button>
          </div>
          {(['ports', 'volumes', 'depends_on'] as const).map((field) =>
            (field === 'depends_on' ? node.dependencies : node[field]).map((v, index) => (
              <div className="six-bar" key={field + index}>
                <code>
                  {field} · {typeof v === 'string' ? v : JSON.stringify(v)}
                </code>
                <button type="button" onClick={() => update({ op: 'detach', name: node.name, field, index })}>
                  Detach
                </button>
              </div>
            )),
          )}
        </>
      )}
    </fieldset>
  )
}
