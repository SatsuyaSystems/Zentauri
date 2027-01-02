import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Download,
  FileCode2,
  GitBranch,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import type { Call } from './Resources'
import { formatDate } from './model'
import { externalApp, type AppDraft, type ExternalApp } from './stackExternal'
import { templateEnv, templateKeys } from './stackCatalog'

type Snapshot = {
  templates: unknown[]
  digest?: string
  pinned?: boolean
  revision?: string
  updated?: number
  url?: string
}
type Props = {
  call: Call
  busy: boolean
  setBusy: (value: boolean) => void
  apply: (data: AppDraft) => void
  gitOnly?: boolean
  search: string
}
function Configure({
  app,
  apply,
  back,
  busy,
  gitOnly,
}: {
  app: ExternalApp
  apply: Props['apply']
  back: () => void
  busy: boolean
  gitOnly?: boolean
}) {
  const [values, set] = useState<Record<string, string>>({})
  const [error, warn] = useState('')
  const [accepted, agree] = useState(false)
  const draft = app.draft!
  const variables = [...new Set([...app.inputs, ...templateKeys([draft.yaml, ...draft.overrides])])]
  return (
    <section className="stack-builder col">
      <h2>
        {draft.source === 'git' ? <GitBranch /> : <FileCode2 />} {app.title}
      </h2>
      <p>{app.description}</p>
      <h2>
        <ShieldCheck /> Template access
      </h2>
      {app.notes.map((note, index) => (
        <p key={index} className="muted">
          {note}
        </p>
      ))}
      {draft.yaml && (
        <details>
          <summary>Inspect Compose definition</summary>
          {[draft.yaml, ...draft.overrides].map((text, index) => (
            <textarea
              className="stack-editor"
              key={index}
              aria-label={'Template file ' + (index + 1)}
              readOnly
              rows={8}
              value={text}
            />
          ))}
        </details>
      )}
      {!!variables.length && !gitOnly && (
        <>
          <h2>Variables</h2>
          <p className="muted">
            Override defaults in a separate .env file. Empty values are omitted. Use a secret manager for
            credentials.
          </p>
          <div className="form-grid">
            {variables.map((key) => (
              <label key={key}>
                {key}
                <input
                  type="password"
                  autoComplete="new-password"
                  value={Object.hasOwn(values, key) ? values[key] : ''}
                  onChange={(event) => set({ ...values, [key]: event.target.value })}
                />
              </label>
            ))}
          </div>
        </>
      )}
      <label className="check">
        <input type="checkbox" checked={accepted} onChange={(e) => agree(e.target.checked)} /> I trust this
        source and will review the resolved permissions before deployment.
      </label>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <div className="stack-buttons">
        <button onClick={back}>Back</button>
        <button
          className="primary"
          disabled={!accepted || busy}
          onClick={() => {
            try {
              apply({ ...draft, env: templateEnv(values) })
            } catch (e) {
              warn((e as Error).message)
            }
          }}
        >
          Review configuration <ArrowRight />
        </button>
      </div>
    </section>
  )
}

export function TemplateCatalog({ call, busy, setBusy, apply, gitOnly, search }: Props) {
  const [state, save] = useState<Snapshot>()
  const [selected, choose] = useState<ExternalApp>()
  const [error, warn] = useState('')
  const [checksum, pin] = useState('')
  const [url, setUrl] = useState('')
  const [confirm, ask] = useState<'remove' | 'url' | 'file'>()
  const [file, pick] = useState<File>()
  const [refresh, check] = useState(0)
  const [category, filter] = useState('')
  const remote = useRef(call)
  remote.current = call
  useEffect(() => {
    let active = true
    remote
      .current<Snapshot>('deploy.catalog', { action: 'get' })
      .then((snapshot) => {
        if (!active) return
        save(snapshot)
        setUrl(snapshot.url || '')
        pin(snapshot.pinned ? snapshot.digest || '' : '')
      })
      .catch((e) => {
        if (active) warn((e as Error).message)
      })
    return () => {
      active = false
    }
  }, [refresh])
  const entries = useMemo(() => state?.templates.map(externalApp) || [], [state])
  const categories = Array.from(new Set(entries.map((t) => t.category))).sort()
  const filtered = entries.filter(
    (item) =>
      (!category || item.category === category) &&
      [item.title, item.category, item.description].join(' ').toLowerCase().includes(search),
  )
  async function commit() {
    if (!confirm || busy) return
    setBusy(true)
    warn('')
    try {
      const payload =
        confirm === 'remove'
          ? { action: 'remove' }
          : confirm === 'file'
            ? {
                action: 'save',
                text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
                  await file!.arrayBuffer(),
                ),
              }
            : { action: 'save', url: url.trim() }
      const result = await call<Snapshot>('deploy.catalog', {
        ...payload,
        revision: state?.revision,
        sha256: checksum.trim(),
      })
      save(result)
      pin(result.pinned ? result.digest || '' : '')
      filter('')
      setUrl(result.url || '')
      pick(undefined)
    } catch (error) {
      warn(error instanceof SyntaxError ? 'The selected file is not valid JSON.' : (error as Error).message)
    } finally {
      ask(undefined)
      setBusy(false)
    }
  }
  if (selected)
    return (
      <Configure app={selected} busy={busy} back={() => choose(undefined)} apply={apply} gitOnly={gitOnly} />
    )
  return (
    <div className="col stack-external">
      <div className="row spread stack-wrap">
        <h2>
          <BookOpen /> External catalog <span className="pill">{entries.length}</span>
        </h2>
        {state?.updated && <small>Saved {formatDate(state.updated)}</small>}
      </div>
      {state?.digest && (
        <div className="qa-provenance">
          <strong>{state.pinned ? 'Checksum verified' : 'Unpinned snapshot'}</strong>
          <span>{state.url || 'Local JSON file'}</span>
          <code>SHA-256 · {state.digest}</code>
        </div>
      )}
      {confirm ? (
        <section className="stack-builder col">
          <h2>{confirm === 'remove' ? 'Remove the shared catalog?' : 'Import shared catalog?'}</h2>
          {confirm !== 'remove' && <strong>{confirm === 'file' ? file?.name : url}</strong>}
          {confirm !== 'remove' && (
            <>
              <label>
                Publisher SHA-256
                <input
                  autoComplete="off"
                  placeholder={state?.pinned ? 'Required' : 'Optional'}
                  value={checksum}
                  onChange={(e) => pin(e.target.value)}
                />
              </label>
              <small>
                Compare the exact JSON file with a checksum from a separate trusted source. A match verifies
                the file, not its safety.
              </small>
            </>
          )}
          <p>
            This changes the catalog for all deployment administrators. Existing stacks and saved templates
            stay unchanged. Review sources separately before deploying.
          </p>
          <div className="stack-buttons">
            <button disabled={busy} onClick={() => ask(undefined)}>
              Cancel
            </button>
            <button
              className={confirm === 'remove' ? 'danger' : 'primary'}
              disabled={
                busy ||
                (confirm !== 'remove' &&
                  !!(state?.pinned || checksum.trim()) &&
                  !/^[a-f0-9]{64}$/i.test(checksum.trim()))
              }
              onClick={commit}
            >
              {busy ? 'Working…' : confirm === 'remove' ? 'Remove' : 'Import JSON'}
            </button>
          </div>
        </section>
      ) : (
        <details open={!!state && !entries.length}>
          <summary>Manage external source</summary>
          <div className="col">
            <p className="muted">
              Import a shared snapshot from a trusted public HTTPS URL or upload JSON. The catalog does not
              update automatically. Credentials and remote logos are unsupported. Maximum 1 MiB and 300
              entries.
            </p>
            <label>
              Public catalog URL
              <input
                type="url"
                value={url}
                placeholder="https://example.org/apps.json"
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
            <div className="row stack-wrap">
              <button type="button" disabled={busy || !state || !url.trim()} onClick={() => ask('url')}>
                {state?.url === url ? <RefreshCw /> : <Download />}
                {state?.url === url ? 'Refresh snapshot' : 'Import from URL'}
              </button>
              {state?.revision && (
                <button disabled={busy} onClick={() => ask('remove')}>
                  <Trash2 /> Remove catalog
                </button>
              )}
            </div>
            <label>
              Or upload a local catalog
              <input
                type="file"
                accept=".json,application/json"
                disabled={busy || !state}
                onChange={(e) => {
                  const input = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  if (!input) return
                  if (input.size > 1048576) {
                    warn('Choose a JSON file no larger than 1 MiB.')
                    return
                  }
                  warn('')
                  pick(input)
                  ask('file')
                }}
              />
            </label>
          </div>
        </details>
      )}
      {error && (
        <div className="error" role="alert">
          {error}{' '}
          <button
            onClick={() => {
              warn('')
              check((n) => n + 1)
            }}
          >
            Reload
          </button>
        </div>
      )}
      {!!entries.length && !confirm && (
        <>
          <label>
            Category
            <select value={category} onChange={(e) => filter(e.target.value)}>
              <option value="">All categories</option>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <ul className="stack-library">
            {filtered.map((app, i) => (
              <li className="row stack-wrap" key={i}>
                <div className="stack-library-name">
                  <strong>{app.title}</strong>
                  <small>
                    {app.category} · {app.draft?.source === 'git' ? 'Git' : 'Compose'}
                  </small>
                  {app.description && <p className="muted">{app.description}</p>}
                  {app.error && <small>Unavailable · {app.error}</small>}
                  {app.draft && gitOnly && app.draft.source !== 'git' && <small>Git-only policy</small>}
                </div>
                {app.draft && (!gitOnly || app.draft.source === 'git') && (
                  <button disabled={busy} onClick={() => choose(app)}>
                    Configure
                  </button>
                )}
              </li>
            ))}
          </ul>
          {!filtered.length && <p className="muted">No matching catalog entries.</p>}
        </>
      )}
    </div>
  )
}
