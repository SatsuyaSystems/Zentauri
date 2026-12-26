import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { mountLine, mountRow, portLine, portRow, commandArgs } from './workloadFields'
import type { Snapshot } from './model'
import './workload-rows.css'

type Props = {
  field: 'ports' | 'mounts' | 'entrypoint' | 'command'
  spec: Record<string, string | boolean>
  change: (k: string, v: string) => void
  data?: Snapshot
}
export function Rows({ field, spec, change, data }: Props) {
  const [manual, toggle] = useState(false)
  const raw = String(spec[field] ?? '')
  const update = (s: string) => change(field, s)
  const port = field === 'ports'
  const mount = field === 'mounts'
  const args = !port && !mount
  const lines = args ? commandArgs(raw) : raw.split('\n').filter(Boolean)
  const title = {
    ports: 'Published ports',
    mounts: 'Volumes and bind mounts',
    command: 'Command',
    entrypoint: 'Entrypoint',
  }[field]
  const labels = port
    ? ['Host IP', 'Host port', 'Container port', 'Protocol']
    : mount
      ? ['Type', 'Source', 'Container path', 'Mode']
      : ['Argument']
  const hints = port
    ? ['All interfaces', 'Automatic', '80']
    : mount
      ? ['', 'Source', '/data']
      : [field === 'entrypoint' ? '/usr/bin/node' : 'server.js']
  const save = (rows: string[]) => update(args ? (rows.length ? JSON.stringify(rows) : '') : rows.join('\n'))
  const blank = port ? '::/tcp' : mount ? '::rw' : ''
  return (
    <section className="wl-group">
      <div className="row spread">
        <h3>{title}</h3>
        <button type="button" className="link" onClick={() => toggle(!manual)}>
          {manual ? 'Use rows' : args ? 'Edit JSON' : 'Edit text'}
        </button>
      </div>
      {manual || !lines ? (
        <label>
          {args ? 'JSON array' : 'One mapping per line'}
          <textarea
            aria-label={title}
            value={raw}
            onChange={(e) => update(e.target.value)}
            spellCheck={false}
            rows={3}
          />
        </label>
      ) : (
        <>
          {lines.map((line, i) => {
            const row = port ? portRow(line) : mount ? mountRow(line) : [line]
            function set(j: number, value: string) {
              const next = [...row]
              next[j] = value
              if (mount && j === 0) next[1] = value === 'Bind' ? '/' : ''
              const item = port ? portLine(next) : mount ? mountLine(next) : value
              save(lines!.map((s, k) => (k === i ? item : s)))
            }
            return (
              <div key={i} className={'wl-entry ' + (args ? 'wl-arg' : '')}>
                {row.map((value, j) => {
                  const choices =
                    port && j === 3
                      ? ['tcp', 'udp']
                      : mount && j === 0
                        ? ['Volume', 'Bind']
                        : mount && j === 3
                          ? ['rw', 'ro']
                          : undefined
                  const volume = mount && j === 1 && row[0] === 'Volume'
                  const label = volume
                    ? 'Volume name'
                    : mount && j === 1
                      ? 'Host path'
                      : args
                        ? labels[0] + ' ' + (i + 1)
                        : labels[j]
                  return (
                    <label key={j}>
                      {label}
                      {choices ? (
                        <select value={value} onChange={(e) => set(j, e.target.value)}>
                          {Array.from(new Set([...choices, value])).map((s) => (
                            <option key={s}>{s}</option>
                          ))}
                        </select>
                      ) : (
                        <input
                          list={volume ? 'wl-volumes' : undefined}
                          autoComplete="off"
                          spellCheck={false}
                          value={value}
                          placeholder={volume ? 'Select volume' : hints[j]}
                          onChange={(e) => set(j, e.target.value)}
                        />
                      )}
                    </label>
                  )
                })}
                <button
                  type="button"
                  aria-label={'Remove ' + title + ' row ' + (i + 1)}
                  onClick={() => save(lines.filter((_, k) => k !== i))}
                >
                  <Trash2 />
                </button>
              </div>
            )
          })}
          {mount && (
            <datalist id="wl-volumes">
              {data?.volumes
                .filter((v) => !v.protected)
                .map((v) => (
                  <option key={v.name}>{v.name}</option>
                ))}
            </datalist>
          )}
          <div className="wl-buttons">
            <button type="button" onClick={() => save([...lines, blank])}>
              <Plus />
              {args ? 'Add argument' : mount ? 'Add mount' : 'Add port'}
            </button>
            {args && (
              <button type="button" className="link" onClick={() => update(raw === '[]' ? '' : '[]')}>
                {raw === '[]' ? 'Keep original' : 'Clear inherited value'}
              </button>
            )}
          </div>
        </>
      )}
      {args && (
        <small>
          {!lines
            ? 'Enter a JSON array of strings.'
            : raw === '[]'
              ? 'The inherited value will be cleared.'
              : !raw
                ? 'Keep the existing value or image default. Each argument goes in its own row.'
                : 'Arguments replace the inherited value. Spaces stay inside each argument.'}
        </small>
      )}
    </section>
  )
}
