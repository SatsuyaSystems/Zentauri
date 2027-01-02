import { useEffect, useState } from 'react'
import { FileSliders, Save, RefreshCw } from 'lucide-react'
import { decodeText, encode, type Page } from './FileTools'
import { propertyFields, updateProperties, validValue } from './gameProperties.ts'
import { useStackNavigation } from './stackNavigation'
import type { Call } from './Resources'

const path = 'server.properties'
export function GameProperties({
  call,
  java,
  readOnly,
  base,
}: {
  call: Call
  java: boolean
  readOnly: boolean
  base: string
}) {
  const [file, setFile] = useState<{ revision: string; text: string }>()
  const [edits, edit] = useState<Record<string, string>>({})
  const [epoch, refresh] = useState(0)
  const [busy, work] = useState(false)
  const [issue, warn] = useState('')
  const [message, report] = useState('')
  const [query, filter] = useState('')
  const dirty = Object.keys(edits).length > 0
  const guard = useStackNavigation(dirty, busy, {
    title: 'Discard property changes?',
    message: 'Your edits to server.properties have not been saved.',
  })
  useEffect(() => {
    let active = true
    warn('')
    setFile(undefined)
    async function load() {
      const page = await call<Page>('storage.list', { path: '', filter: path })
      const entry = page.entries.find((e) => e.name === path && e.kind === 'file')
      if (!entry) throw Error('No server.properties file found. Start the server once to generate it.')
      const { data } = await call<{ data: string }>('storage.read', { path, revision: entry.revision })
      const text = decodeText(data)
      if (active) setFile({ text, revision: entry.revision })
    }
    load().catch((e) => {
      if (active) warn(e.message)
    })
    return () => {
      active = false
    }
  }, [epoch, call])
  const fields = file ? propertyFields(file.text, java) : []
  const visible = fields.filter((f) =>
    (f.key + ' ' + f.title).toLowerCase().includes(query.trim().toLowerCase()),
  )
  async function save() {
    if (readOnly || !file || busy || !dirty) return
    warn('')
    report('')
    work(true)
    try {
      const text = updateProperties(file.text, java, edits)
      const { revision } = await call<{ revision: string }>('storage.save', {
        path,
        revision: file.revision,
        data: encode(new TextEncoder().encode(text)),
        confirm: path,
      })
      edit({})
      setFile({ text, revision })
      report('Saved. Start the server to apply the updated file.')
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  return (
    <form
      className="game-body panel gm-tools"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {guard.confirmation}
      <div className="gm-confirm">
        <h3>
          <FileSliders />
          server.properties
        </h3>
        <div className="gm-actions">
          <button
            type="button"
            disabled={busy || dirty}
            onClick={() => {
              report('')
              refresh((i) => i + 1)
            }}
          >
            <RefreshCw />
            Refresh
          </button>
          <a className="action-link" href={base + '/files'}>
            All files
          </a>
        </div>
      </div>
      <p>
        All simple settings in the file are detected automatically. Credentials, escaped values, duplicate
        keys and continued lines are excluded. The image may override them on startup. For shared options such
        as difficulty and player limits, use <a href={base + '/settings'}>Settings</a> first.
      </p>
      {readOnly && (
        <div className="notice">Stop the server and use a writable mount to edit these values.</div>
      )}
      {issue && (
        <div role="alert" className="error">
          {issue}
        </div>
      )}
      {message && (
        <div role="status" className="notice">
          {message}
        </div>
      )}
      {!file && !issue && <small>Reading server.properties…</small>}
      {file && !fields.length && (
        <p>No supported properties were found. Use Files to view the original file.</p>
      )}
      {fields.length > 0 && (
        <label>
          Search properties · {visible.length} / {fields.length}
          <input
            type="search"
            value={query}
            onChange={(e) => filter(e.target.value)}
            placeholder="Search by name or key…"
          />
        </label>
      )}
      <div className="gm-fields gm-property-fields">
        {visible.map((field) => {
          const value = edits[field.key] ?? field.value
          const props = {
            value,
            disabled: busy || readOnly,
            onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
              const next = { ...edits, [field.key]: event.target.value }
              if (event.target.value === field.value) delete next[field.key]
              edit(next)
              report('')
            },
          }
          return (
            <label key={field.key}>
              {field.title}
              {field.options ? (
                <select {...props}>
                  {field.options.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              ) : (
                <input
                  {...props}
                  type={field.text ? 'text' : 'number'}
                  min={field.min}
                  max={field.max}
                  required={!field.text}
                  maxLength={2048}
                  aria-invalid={!validValue(field, value)}
                />
              )}
              <small>
                <code>{field.key}</code>
              </small>
            </label>
          )
        })}
      </div>
      {dirty && (
        <div className="gm-actions">
          <button
            type="submit"
            className="primary"
            disabled={busy || readOnly || fields.some((f) => !validValue(f, edits[f.key] ?? f.value))}
          >
            <Save />
            Save changes · {Object.keys(edits).length}
          </button>
          <button type="button" disabled={busy} onClick={() => edit({})}>
            Discard edits
          </button>
        </div>
      )}
    </form>
  )
}
