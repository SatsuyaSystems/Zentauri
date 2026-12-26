import { Fragment, useEffect, useRef, useState } from 'react'
import {
  ArchiveRestore,
  ArrowLeft,
  ArrowUp,
  ChevronRight,
  Copy,
  Download,
  Ellipsis,
  File,
  FileCode2,
  FilePlus2,
  FileWarning,
  Folder,
  FolderInput,
  FolderPlus,
  FolderUp,
  HardDrive,
  KeyRound,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react'
import { decodeText, encode, receive, uploadFiles, type Entry, type Page } from './FileTools'
import { bytes, formatDate } from './model'
import type { Call } from './Resources'
import { useStackNavigation } from './stackNavigation'
import { Drop, Empty, IconButton, SearchBox } from './ui'
import './storage.css'
import './game-files.css'

type Props = { call: Call; readOnly: boolean }
type Draft = { entry?: Entry; original: string }
type Action =
  { op: 'mkdir' } | { op: 'rename' | 'remove' | 'move' | 'copy' | 'extract' | 'metadata'; entry: Entry }

const MiB = 1024 ** 2
const fileOrder = new Intl.Collator('en', { numeric: true })
const path = (dir: string, name: string) => (dir ? dir + '/' + name : name)
const validName = (s: string) => !!s && !['.', '..'].includes(s) && !s.includes('/') && !s.includes('\0')

function TransferGuard() {
  const { confirmation } = useStackNavigation(true, true, {
    title: 'File operation in progress',
    message: 'Wait for the file operation to finish before leaving.',
    action: 'Please wait',
  })
  return confirmation
}

function guidance(name: string, text: string) {
  if (/\.json$/i.test(name)) {
    try {
      JSON.parse(text.replace(/^\uFEFF/, ''))
      return 'Valid JSON'
    } catch {
      return 'Check JSON syntax before saving. Use double quotes and remove trailing commas.'
    }
  }
  if (/\.ya?ml$/i.test(name)) return 'YAML uses spaces for indentation. Keep nested settings aligned.'
  if (/\.properties$/i.test(name))
    return 'Use one key=value per line. Settings from the container environment can override this file on startup.'
  if (/\.ini$/i.test(name)) return 'Keep each key=value under its [section] heading.'
  return 'UTF-8 text up to 1 MiB'
}

function FileEditor({
  call,
  readOnly,
  dir,
  draft,
  close,
}: Props & {
  dir: string
  draft: Draft
  close: (saved?: string) => void
}) {
  const { entry, original } = draft
  const [name, rename] = useState(entry?.name || '')
  const initial = original.replace(/\r\n?/g, '\n')
  const [text, edit] = useState(initial)
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const [discard, ask] = useState(false)
  const dirty = text !== initial || (!entry && !!name)
  const navigation = useStackNavigation(dirty || busy, busy, {
    message: 'Leaving the editor discards your unsaved file changes.',
  })
  const crlf = original.includes('\r\n') && !original.replaceAll('\r\n', '').includes('\n')
  const raw = new TextEncoder().encode(crlf ? text.replaceAll('\n', '\r\n') : text)
  const canSave = !readOnly && !busy && dirty && validName(name) && raw.byteLength <= MiB
  async function save() {
    if (!canSave) return
    lock(true)
    warn('')
    try {
      const file = { path: path(dir, name), data: encode(raw) }
      if (entry) await call('storage.save', { ...file, revision: entry.revision, confirm: entry.name })
      else await call('storage.upload', file)
      navigation.leave(() => close(name))
    } catch (e) {
      warn((e as Error).message)
      lock(false)
    }
  }
  return (
    <form
      className="game-file-editor"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <header className="panel-head">
        <button type="button" disabled={busy} onClick={() => (dirty ? ask(true) : close())}>
          <ArrowLeft /> Back to files
        </button>
        <h2>
          <FileCode2 />
          <bdi>/{path(dir, entry?.name || 'New file')}</bdi>
        </h2>
        {!readOnly && (
          <button className="primary" disabled={!canSave}>
            <Save /> {busy ? 'Saving…' : entry ? 'Save changes' : 'Create file'}
          </button>
        )}
      </header>
      <div className="col pad">
        {discard && (
          <div role="alert" className="game-file-bar notice">
            <span>Discard unsaved changes?</span>
            <button type="button" onClick={() => ask(false)}>
              Keep editing
            </button>
            <button type="button" className="danger" onClick={() => navigation.leave(() => close())}>
              Discard
            </button>
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {!entry && (
          <label>
            File name
            <input
              required
              autoFocus
              autoComplete="off"
              disabled={busy || readOnly}
              value={name}
              placeholder="server.properties"
              onChange={(e) => rename(e.target.value)}
            />
            {name && !validName(name) && <small>Enter a file name without a path.</small>}
          </label>
        )}
        <div className="game-file-bar">
          <small>{guidance(name, text)}</small>
          <small className={raw.byteLength > MiB ? 'game-file-limit' : ''}>
            {readOnly ? 'Read only · ' : dirty ? 'Unsaved · ' : ''}
            {crlf ? 'CRLF' : 'LF'} · {bytes(raw.byteLength)}
          </small>
        </div>
        <textarea
          aria-label="File contents"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="none"
          readOnly={busy || readOnly}
          autoFocus={!!entry}
          value={text}
          onChange={(e) => edit(e.target.value)}
        />
        {raw.byteLength > MiB && (
          <div role="alert" className="error">
            Keep the file at or below 1 MiB.
          </div>
        )}
        {entry && !readOnly && (
          <small>
            Saving preserves the owner and basic permissions. Extended attributes and special mode bits are
            removed.
          </small>
        )}
      </div>
    </form>
  )
}

const labels = {
  mkdir: 'Create folder',
  rename: 'Rename',
  remove: 'Delete',
  copy: 'Copy file',
  move: 'Move',
  extract: 'Extract ZIP',
  metadata: 'Apply permissions',
}

function basicMode(mode?: string) {
  if (!mode || mode.length !== 10) return ''
  const bits = mode
    .slice(1)
    .replace(/[-ST]/g, '0')
    .replace(/[rwxst]/g, '1')
  return parseInt(bits, 2).toString(8).padStart(3, '0')
}

function FileAction({
  action,
  dir,
  busy,
  error,
  submit,
  cancel,
}: {
  action: Action
  dir: string
  busy: boolean
  error: string
  submit: (args: Record<string, string>) => void
  cancel: () => void
}) {
  const { op } = action
  const entry = action.op === 'mkdir' ? undefined : action.entry
  const name = entry?.name || ''
  const source = path(dir, name)
  const confirm = op === 'remove' || op === 'metadata'
  const destination = op === 'copy' || op === 'move' || op === 'extract'
  const [value, change] = useState(
    op === 'rename' ? name : destination ? (op === 'extract' ? source.replace(/\.zip$/i, '') : source) : '',
  )
  const ready = confirm
    ? value === name
    : destination
      ? value !== source && value.split('/').every(validName)
      : validName(value) && value !== name
  const label = confirm
    ? 'Type ' + name + ' to confirm'
    : op === 'mkdir'
      ? 'Folder name'
      : op === 'rename'
        ? 'New name'
        : op === 'extract'
          ? 'New folder path from root'
          : 'Destination path from root, including name'
  return (
    <form
      className="storage-edit"
      onSubmit={(e) => {
        e.preventDefault()
        if (busy || !ready) return
        const form = new FormData(e.currentTarget)
        if (!entry) submit({ path: path(dir, value) })
        else {
          const args: Record<string, string> = { path: source, revision: entry.revision }
          if (confirm) args.confirm = value
          else args.target = value
          if (op === 'metadata') {
            args.mode = String(form.get('mode'))
            args.owner = String(form.get('owner'))
          }
          submit(args)
        }
      }}
    >
      {op === 'metadata' && (
        <>
          <label>
            Mode in octal
            <input
              name="mode"
              pattern="[0-7]{3}"
              required
              defaultValue={basicMode(entry?.mode)}
              disabled={busy}
            />
          </label>
          <label>
            UID:GID
            <input
              name="owner"
              defaultValue={entry?.owner}
              required
              pattern="[0-9]+:[0-9]+"
              disabled={busy}
            />
          </label>
        </>
      )}
      <label>
        {label}
        <input
          aria-label={label}
          autoFocus
          required
          autoComplete="off"
          disabled={busy}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
        {op === 'remove' && (
          <small>
            {entry?.kind === 'folder'
              ? 'Only empty folders can be deleted.'
              : 'This permanently deletes the file.'}
          </small>
        )}
      </label>
      <div className="storage-actions">
        <button type="button" disabled={busy} onClick={cancel}>
          Cancel
        </button>
        <button className={op === 'remove' ? 'danger' : 'primary'} disabled={busy || !ready}>
          {labels[op]}
        </button>
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
    </form>
  )
}

function FileRow({
  item,
  active,
  readOnly,
  view,
  download,
  prompt,
}: {
  item: Entry
  active: boolean
  readOnly: boolean
  view: (entry: Entry) => void
  download: (entry: Entry) => void
  prompt: (action: Action) => void
}) {
  const { name, kind, size, mode, owner, modified } = item
  const isFile = kind === 'file'
  const isFolder = kind === 'folder'
  const preview = isFile && size <= MiB
  const icon = isFolder ? (
    <Folder />
  ) : !isFile ? (
    <FileWarning />
  ) : /\.(json|properties|toml|ini|cfg|conf|ya?ml|xml|env)$/i.test(name) ? (
    <FileCode2 />
  ) : (
    <File />
  )
  return (
    <div className="storage-row">
      <div className="storage-file">
        {icon}
        <div>
          {isFolder || preview ? (
            <button
              className="name-cell"
              title={isFolder ? 'Open folder' : readOnly ? 'View text' : 'Edit text'}
              disabled={active}
              onClick={() => view(item)}
            >
              <bdi>{name}</bdi>
            </button>
          ) : (
            <b>
              <bdi>{name}</bdi>
            </b>
          )}
          <small className="storage-compact">
            {isFile ? bytes(size) : kind} · {mode} · {owner} · {formatDate(modified)}
          </small>
        </div>
      </div>
      <span>{isFile ? bytes(size) : kind}</span>
      <code>
        {mode} · {owner}
      </code>
      <span>{formatDate(modified)}</span>
      {(isFolder || isFile) && (
        <div className="storage-actions">
          {isFile && (
            <IconButton label={'Download ' + name} disabled={active} onClick={() => download(item)}>
              <Download />
            </IconButton>
          )}
          {!readOnly && (
            <>
              <IconButton
                label={'Rename ' + name}
                disabled={active}
                onClick={() => prompt({ op: 'rename', entry: item })}
              >
                <Pencil />
              </IconButton>
              <IconButton
                label={'Delete ' + name}
                disabled={active}
                onClick={() => prompt({ op: 'remove', entry: item })}
              >
                <Trash2 />
              </IconButton>
              <Drop label={'More actions for ' + name} trigger={<Ellipsis />} className="icon-btn">
                <button disabled={active} onClick={() => prompt({ op: 'move', entry: item })}>
                  <FolderInput /> Move
                </button>
                {isFile && size <= 256 * MiB && (
                  <button disabled={active} onClick={() => prompt({ op: 'copy', entry: item })}>
                    <Copy /> Copy file
                  </button>
                )}
                {isFile && size <= 64 * MiB && /\.zip$/i.test(name) && (
                  <button disabled={active} onClick={() => prompt({ op: 'extract', entry: item })}>
                    <ArchiveRestore /> Extract ZIP
                  </button>
                )}
                <button disabled={active} onClick={() => prompt({ op: 'metadata', entry: item })}>
                  <KeyRound /> Permissions
                </button>
              </Drop>
            </>
          )}
        </div>
      )}
    </div>
  )
}

const root = { dir: '', filter: '', cursors: [] as string[] }

export function GameFiles({ call, readOnly }: Props) {
  const [location, go] = useState(root)
  const { dir, filter, cursors } = location
  const [query, search] = useState('')
  const [page, show] = useState<Page>()
  const [action, choose] = useState<Action>()
  const [draft, open] = useState<Draft>()
  const [loading, load] = useState(true)
  const [busy, lock] = useState(false)
  const [progress, report] = useState('')
  const [error, warn] = useState('')
  const [notice, notify] = useState('')
  const [dragging, drag] = useState(false)
  const files = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLElement>(null)
  const segments = dir ? dir.split('/') : []
  const active = query !== filter || busy || loading
  const writable = !readOnly && !!page && !active

  function visit(next: typeof root, message = '') {
    search(next.filter)
    notify(message)
    choose(undefined)
    warn('')
    load(true)
    go(next)
    if (panel.current && panel.current.getBoundingClientRect().top < 0) panel.current.scrollIntoView()
  }

  useEffect(() => {
    if (query === filter) return
    const timer = setTimeout(() => visit({ ...root, dir, filter: query }), 400)
    return () => clearTimeout(timer)
  }, [query, filter, dir])

  useEffect(() => {
    let live = true
    load(true)
    show(undefined)
    call<Page>('storage.list', { path: dir, filter, cursor: cursors.at(-1) || '' })
      .then((result) => {
        if (live) show(result)
      })
      .catch((e) => {
        if (live) warn(e.message)
      })
      .finally(() => {
        if (live) load(false)
      })
    return () => {
      live = false
    }
  }, [call, location])

  useEffect(() => {
    if (readOnly) choose(undefined)
  }, [readOnly])

  function prompt(next?: Action) {
    warn('')
    notify('')
    choose(next)
  }

  async function run(task: () => Promise<void>) {
    if (active) return
    warn('')
    notify('')
    lock(true)
    try {
      await task()
    } catch (e) {
      if ((e as Error).name !== 'AbortError') warn((e as Error).message)
    } finally {
      lock(false)
      report('')
    }
  }

  function send(selected: File[]) {
    if (!writable || !selected.length) return
    void run(async () => {
      try {
        await uploadFiles(call, undefined, selected, (n) => path(dir, n), report)
      } finally {
        visit({ ...root, dir })
      }
      notify(selected.length === 1 ? 'File uploaded.' : selected.length + ' files uploaded.')
    })
  }

  function view(entry: Entry) {
    if (entry.kind === 'folder') {
      visit({ ...root, dir: path(dir, entry.name) })
      return
    }
    prompt()
    void run(async () => {
      const result = await call<{ data: string }>('storage.read', {
        path: path(dir, entry.name),
        revision: entry.revision,
      })
      try {
        open({ entry, original: decodeText(result.data) })
      } catch {
        throw new Error('This file is not UTF-8 text. Use Download to open it on your computer.')
      }
    })
  }

  function form(item: Action) {
    return (
      <FileAction
        key={item.op}
        action={item}
        dir={dir}
        busy={active}
        error={error}
        cancel={() => prompt()}
        submit={(args) => {
          if (writable)
            void run(async () => {
              await call('storage.' + item.op, args)
              visit({ ...root, dir }, 'Folder updated.')
            })
        }}
      />
    )
  }

  const entries = page?.entries
    .slice()
    .sort(
      (a, b) =>
        Number(b.kind === 'folder') - Number(a.kind === 'folder') || fileOrder.compare(a.name, b.name),
    )

  return (
    <section className="storage-body game-files panel" aria-label="Server files" ref={panel}>
      {busy && <TransferGuard />}
      {draft ? (
        <FileEditor
          {...{ call, readOnly, dir, draft }}
          close={(saved) => {
            open(undefined)
            if (saved) visit({ ...root, dir }, saved + ' saved.')
          }}
        />
      ) : (
        <>
          <header className="panel-head storage-path">
            <IconButton
              label="Up one folder"
              disabled={!dir || busy}
              onClick={() => visit({ ...root, dir: segments.slice(0, -1).join('/') })}
            >
              <ArrowUp />
            </IconButton>
            <nav aria-label="Folder path">
              <button disabled={busy || !dir} onClick={() => visit({ ...root })}>
                <HardDrive /> Root
              </button>
              {segments.map((part, i) => (
                <span key={i}>
                  <ChevronRight />
                  <button
                    disabled={busy || i === segments.length - 1}
                    onClick={() => visit({ ...root, dir: segments.slice(0, i + 1).join('/') })}
                  >
                    <bdi>{part}</bdi>
                  </button>
                </span>
              ))}
            </nav>
            <SearchBox
              placeholder="Search files"
              value={query}
              change={(v) => {
                if (!busy) {
                  prompt()
                  search(v)
                }
              }}
            />
            <IconButton label="Reload folder" disabled={active} onClick={() => visit({ ...location })}>
              <RefreshCw />
            </IconButton>
          </header>
          <div
            className={dragging ? 'game-file-drop' : ''}
            onDragOver={(e) => {
              e.preventDefault()
              if (writable && e.dataTransfer.types.includes('Files')) drag(true)
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) drag(false)
            }}
            onDrop={(e) => {
              e.preventDefault()
              drag(false)
              if (!writable) return
              prompt()
              if (Array.from(e.dataTransfer.items).some((item) => item.webkitGetAsEntry?.()?.isDirectory))
                warn('Use Upload folder to keep all nested files in place.')
              else send(Array.from(e.dataTransfer.files))
            }}
          >
            {!readOnly && (
              <div className="game-file-bar game-file-tools">
                <button
                  disabled={!writable}
                  onClick={() => {
                    prompt()
                    open({ original: '' })
                  }}
                >
                  <FilePlus2 /> New file
                </button>
                <button disabled={!writable} onClick={() => prompt({ op: 'mkdir' })}>
                  <FolderPlus /> New folder
                </button>
                <small>Drop files here · 8 GiB each · New names only</small>
                {[files, folder].map((ref, i) => (
                  <input
                    key={i}
                    ref={ref}
                    aria-label={i ? 'Upload folder' : 'Upload files'}
                    type="file"
                    multiple
                    hidden
                    {...(i ? { webkitdirectory: '' } : {})}
                    disabled={!writable}
                    onChange={(e) => {
                      send(Array.from(e.target.files || []))
                      e.target.value = ''
                    }}
                  />
                ))}
                <button disabled={!writable} onClick={() => folder.current?.click()}>
                  <FolderUp /> Upload folder
                </button>
                <button disabled={!writable} className="primary" onClick={() => files.current?.click()}>
                  <Upload /> Upload files
                </button>
              </div>
            )}
            {!readOnly && action?.op === 'mkdir' && form(action)}
            {error && (!action || !page) && (
              <div role="alert" className="error">
                {error}
              </div>
            )}
            {notice && (
              <div role="status" className="notice">
                {notice}
              </div>
            )}
            {(busy || loading) && (
              <div role="status" className="game-file-status row muted">
                <LoaderCircle className="spin" />
                {progress || (loading ? 'Loading files…' : 'Working…')}
              </div>
            )}
            {entries && (
              <>
                <div className="storage-row storage-columns" aria-hidden="true">
                  <span>Name</span>
                  <span>Size</span>
                  <span>Permissions · Owner</span>
                  <span>Modified</span>
                  <span>Actions</span>
                </div>
                {entries.map((item) => (
                  <Fragment key={item.name}>
                    <FileRow
                      {...{ item, active, readOnly, view, prompt }}
                      download={(entry) => {
                        prompt()
                        void run(() => receive(call, undefined, path(dir, entry.name), entry, report))
                      }}
                    />
                    {!readOnly && action && action.op !== 'mkdir' && action.entry === item && form(action)}
                  </Fragment>
                ))}
                {!entries.length && (
                  <Empty>{filter ? 'No matching names in this folder.' : 'This folder is empty.'}</Empty>
                )}
                <footer className="storage-actions storage-footer">
                  <small>
                    Page {cursors.length + 1} · {entries.length} {entries.length === 1 ? 'entry' : 'entries'}{' '}
                    · Select a file name to {readOnly ? 'view' : 'edit'} UTF-8 text up to 1 MiB.
                  </small>
                  {!!cursors.length && (
                    <button
                      disabled={active}
                      onClick={() => visit({ ...location, cursors: cursors.slice(0, -1) })}
                    >
                      Previous page
                    </button>
                  )}
                  {page?.next && (
                    <button
                      disabled={active}
                      onClick={() => visit({ ...location, cursors: [...cursors, page.next] })}
                    >
                      Next page
                    </button>
                  )}
                </footer>
              </>
            )}
          </div>
        </>
      )}
    </section>
  )
}
