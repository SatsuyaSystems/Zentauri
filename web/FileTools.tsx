import { useEffect, useState } from 'react'
import { bytes, formatDate } from './model'
import type { Call } from './Resources'
export type Entry = {
  name: string
  kind: string
  revision: string
  size: number
  owner: string
  mode: string
  modified: number
}
export type Page = { entries: Entry[]; next: string }
function decode(data: string) {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
}
export function decodeText(data: string) {
  const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(decode(data))
  if (content.includes('\0')) throw new Error('Only UTF-8 text files can be edited.')
  return content
}
function download(parts: BlobPart[], name: string) {
  const url = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
export async function receive(
  call: Call,
  volume: string | undefined,
  path: string,
  entry: Pick<Entry,'name'|'size'|'revision'>,
  progress: (s: string) => void,
  op: 'storage.chunk' | 'studio.host' = 'storage.chunk',
) {
  const raw: BlobPart[] = []
  const picker = (
    window as Window & {
      showSaveFilePicker?: (opts: { suggestedName: string }) => Promise<FileSystemFileHandle>
    }
  ).showSaveFilePicker
  if (!picker && entry.size > 128 * 1024 ** 2)
    throw new Error('Use a browser with a file save picker for downloads above 128 MiB.')
  const writer =
    picker && entry.size > 1024 ** 2
      ? await (await picker({ suggestedName: entry.name })).createWritable()
      : null
  let offset = 0
  try {
    do {
      const { data } = await call<{ data: string }>(op, {
        name: volume,
        task: 'chunk',
        path,
        revision: entry.revision,
        offset,
      })
      const chunk = decode(data)
      if (offset + chunk.length > entry.size || (!chunk.length && offset < entry.size))
        throw new Error('Incomplete file.')
      if (writer) await writer.write(chunk)
      else raw.push(chunk)
      offset += chunk.length
      progress(bytes(offset) + ' / ' + bytes(entry.size))
    } while (offset < entry.size)
    if (writer) await writer.close()
    else download(raw, entry.name)
  } catch (e) {
    if (writer) await writer.abort().catch(() => {})
    throw e
  }
}
export function ProjectFiles({ call }: { call: Call }) {
  const [dir, jump] = useState(''),
    [cursor, more] = useState(''),
    [page, set] = useState<Page>()
  const [error, warn] = useState(''),
    [view, show] = useState(''),
    [busy, lock] = useState(false),
    [note, report] = useState('')
  function change(path: string) {
    jump(path)
    more('')
  }
  useEffect(() => {
    let stale = false
    warn('')
    show('')
    set(undefined)
    call<Page>('studio.host', { task: 'list', path: dir, cursor }).then(
      (d) => {
        if (!stale) set(d)
      },
      (e) => {
        if (!stale) warn(e.message)
      },
    )
    return () => {
      stale = true
    }
  }, [dir, cursor, call])
  async function open(entry: Entry, save = false) {
    const path = [dir, entry.name].filter(Boolean).join('/')
    lock(true)
    warn('')
    show('')
    try {
      if (entry.kind === 'folder') change(path)
      else if (save) await receive(call, '', path, entry, report, 'studio.host')
      else {
        const response = await call<{ data: string }>('studio.host', {
          task: 'read',
          path,
          revision: entry.revision,
        })
        show(new TextDecoder('utf-8', { fatal: true }).decode(decode(response.data)))
      }
    } catch (e) {
      warn((e as Error).message)
    } finally {
      lock(false)
      report('')
    }
  }
  return (
    <>
      <p>
        Read-only access to one explicitly mounted project directory. Links and devices are blocked.{' '}
        <a href="#/docs">Setup guide</a>
      </p>
      {error && <p className="error">{error}</p>}
      <div className="zflex">
        <button disabled={busy || !dir} onClick={() => change(dir.split('/').slice(0, -1).join('/'))}>
          Up
        </button>
        <code>/{dir}</code>
        {note}
      </div>
      {view && (
        <>
          <button onClick={() => show('')}>Close preview</button>
          <pre>{view}</pre>
        </>
      )}
      {page?.entries.map((f) => (
        <div className="zline" key={f.name}>
          <b>{f.name}</b>
          <span>
            {bytes(f.size)} · {f.mode}
            <small>{formatDate(f.modified)}</small>
          </span>
          <div className="zflex">
            {f.kind === 'folder' || (f.kind === 'file' && f.size <= 1048576) ? (
              <button disabled={busy} onClick={() => open(f)}>
                {f.kind === 'file' ? 'Preview' : 'Open'}
              </button>
            ) : null}
            {f.kind === 'file' && (
              <button disabled={busy} onClick={() => open(f, true)}>
                Download
              </button>
            )}
          </div>
        </div>
      ))}
      {!!page?.next && <button onClick={() => more(page.next)}>Next page</button>}
      {cursor && <button onClick={() => more('')}>First page</button>}
    </>
  )
}
import { useStackNavigation } from './stackNavigation'
const unit = 1024 ** 2
export function encode(bytes: Uint8Array) {
  let out = ''
  for (let i = 0; i < bytes.length; i += 32768) out += String.fromCharCode(...bytes.subarray(i, i + 32768))
  return btoa(out)
}
export async function uploadFiles(
  call: Call,
  name: string | undefined,
  files: File[],
  path: (n: string) => string,
  report: (s: string) => void,
) {
  const dirs = new Set<string>()
  if (files.length > 2000) throw new Error('Select up to 2,000 files.')
  for (const file of files) {
    const rel = file.webkitRelativePath || file.name
    if (file.size > 8 * 1024 ** 3) throw new Error('Upload files up to 8 GiB each.')
    const parents = rel.split('/').slice(0, -1)
    let parent = ''
    for (const folder of parents) {
      parent = [parent, folder].filter(Boolean).join('/')
      if (!dirs.has(parent)) {
        await call('storage.mkdir', { name, path: path(parent) })
        dirs.add(parent)
      }
    }
    let state: { partial?: string; revision?: string } = {}
    for (let offset = 0; offset < file.size || !offset; offset += unit) {
      report(rel + ' · ' + bytes(offset) + ' of ' + bytes(file.size))
      const data = encode(new Uint8Array(await file.slice(offset, offset + unit).arrayBuffer()))
      if (file.size <= unit) await call('storage.upload', { name, path: path(rel), data })
      else
        state = await call('storage.writePart', {
          name,
          path: path(rel),
          size: file.size,
          offset,
          data,
          ...state,
        })
    }
  }
}
type Props = { call: Call; name: string; dir: string; items: Entry[]; done: () => void; cancel: () => void }
function syntax(text: string) {
  return text
    .split(/(#[^\n]*|"[^"\n]*"|\b(?:true|false|null|\d+)\b|[\w.-]+(?=\s*[:=]))/g)
    .slice(0, 2000)
    .map((token, i) =>
      i % 2 ? (
        <span
          key={i}
          style={{ color: token.startsWith('#') ? '#8d8ca1' : token.startsWith('"') ? '#79e5c4' : '#c6a9ff' }}
        >
          {token}
        </span>
      ) : (
        token
      ),
    )
}
export function FileActions({ call, name, dir, items, done, cancel }: Props) {
  const one = items.length === 1 ? items[0] : undefined
  const canEdit = one?.kind === 'file' && one.size <= unit
  const [op, select] = useState(canEdit ? 'edit' : 'move')
  const [original, initial] = useState<string>(),
    [text, edit] = useState('')
  const [confirm, approve] = useState(''),
    [target, destination] = useState('')
  const [error, warn] = useState(''),
    [busy, lock] = useState(false)
  const dirty = text !== original && original !== undefined
  const navigation = useStackNavigation(busy || dirty, busy)
  const path = (n: string) => [dir, n].filter(Boolean).join('/')
  useEffect(() => {
    if (!one || op !== 'edit' || original !== undefined) return
    let live = true
    call<{ data: string }>('storage.read', { name, path: path(one.name), revision: one.revision })
      .then((data) => {
        if (!live) return
        const content = decodeText(data.data)
        initial(content)
        edit(content)
      })
      .catch((e) => {
        if (live) warn('Cannot edit this file. ' + e.message)
      })
    return () => {
      live = false
    }
  }, [op])
  async function apply(form: FormData) {
    lock(true)
    warn('')
    try {
      for (const f of items) {
        const args = { name, path: path(f.name), revision: f.revision, confirm }
        if (op === 'edit') {
          const data = new TextEncoder().encode(text)
          if (data.byteLength > unit) throw new Error('Keep edited files below 1 MiB.')
          await call('storage.save', { ...args, data: encode(data) })
        } else if (op === 'metadata')
          await call('storage.metadata', { ...args, mode: form.get('mode'), owner: form.get('owner') })
        else
          await call('storage.' + op, {
            ...args,
            target: one ? target : [target.replace(/\/$/, ''), f.name].filter(Boolean).join('/'),
          })
      }
      done()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      lock(false)
    }
  }
  return (
    <form
      className="panel ztool"
      onSubmit={(e) => {
        e.preventDefault()
        apply(new FormData(e.currentTarget))
      }}
    >
      {navigation.confirmation}
      <div className="zflex">
        <h2>{one?.name || items.length + ' entries selected'}</h2>
        <button type="button" disabled={busy} onClick={() => navigation.leave(cancel)}>
          Cancel
        </button>
      </div>
      <select
        aria-label="File operation"
        value={op}
        disabled={busy || dirty}
        onChange={(e) => {
          warn('')
          select(e.target.value)
          approve('')
          destination('')
        }}
      >
        {canEdit && <option value="edit">Edit text</option>}
        {items.every((f) => f.kind === 'file') && <option value="copy">Copy files</option>}
        <option value="move">Move</option>
        {one && <option value="metadata">Permissions and ownership</option>}
        {one?.kind === 'file' && /\.zip$/i.test(one.name) && <option value="extract">Extract ZIP</option>}
      </select>
      {op === 'edit' ? (
        <>
          <textarea
            disabled={busy || original === undefined}
            rows={14}
            spellCheck={false}
            aria-label="File contents"
            value={text}
            onChange={(e) => edit(e.target.value)}
          />
          {text.length < 32768 && (
            <details>
              <summary>Syntax preview</summary>
              <pre>{syntax(text)}</pre>
            </details>
          )}
          <small>
            Replaces this UTF-8 file. Preserves basic permissions and owner. Extended attributes and special
            mode bits are lost.
          </small>
        </>
      ) : op === 'metadata' ? (
        <div className="zflex">
          <label>
            Mode in octal
            <input name="mode" pattern="[0-7]{3}" required placeholder="640" />
          </label>
          <label>
            UID:GID
            <input name="owner" defaultValue={one?.owner} required pattern="[0-9]+:[0-9]+" />
          </label>
        </div>
      ) : (
        <label>
          {op === 'extract'
            ? 'New folder'
            : one
              ? 'New path including file name'
              : 'Existing destination folder'}{' '}
          relative to the volume root
          <input
            placeholder={one ? 'archive/' + one.name : 'archive'}
            required
            value={target}
            onChange={(e) => destination(e.target.value)}
          />
        </label>
      )}
      {one && ['metadata', 'edit'].includes(op) && (
        <label>
          Type {one.name} to confirm
          <input value={confirm} autoComplete="off" required onChange={(e) => approve(e.target.value)} />
        </label>
      )}
      {!one && <small>Operations run in order. Completed changes remain if a later entry fails.</small>}
      {error && <p className="error">{error}</p>}
      <button
        className="primary"
        disabled={
          busy ||
          (op === 'edit' && !dirty) ||
          (!!one && ['edit', 'metadata'].includes(op) && confirm !== one.name)
        }
      >
        {busy ? 'Applying…' : 'Apply changes'}
      </button>
    </form>
  )
}
