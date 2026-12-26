import { receive, FileActions, uploadFiles } from './FileTools'
import { useEffect, useRef, useState } from 'react'
import {
  Archive,
  ArrowUp,
  CalendarClock,
  ChevronRight,
  Cloud,
  Download,
  File,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  History,
  Info,
  KeyRound,
  LoaderCircle,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react'
import type { Call } from './Resources'
import { bytes, formatDate, type Volume } from './model'
import { Empty, IconButton } from './ui'
import { ResourcePage } from './ResourcePage'
import './storage.css'

type Props = { volumes: Volume[]; call: Call; refresh: () => void; demo: boolean; route?: string }
type Screen = Pick<Props, 'call' | 'refresh' | 'demo'> & { name: string; close: () => void }
type Tool = 'files' | 'backups'
export function storageRoute(tool: Tool, name: string) {
  return '#/volumes/' + tool + (name ? '?name=' + encodeURIComponent(name) : '')
}

function useOperation() {
  const [busy, working] = useState(false)
  const [error, warn] = useState('')
  const [note, notify] = useState('')
  const pending = useRef(false)
  function clear() {
    warn('')
    notify('')
  }
  async function run(task: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    working(true)
    clear()
    try {
      await task()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      pending.current = false
      working(false)
    }
  }
  return {
    busy,
    run,
    clear,
    notify,
    feedback: (
      <>
        {busy && (
          <span className="row muted" role="status">
            <LoaderCircle className="spin" />
            Working…
          </span>
        )}
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        {note && (
          <div className="notice" role="status">
            {note}
          </div>
        )}
      </>
    ),
  }
}

export function StoragePanel({ volumes, call, refresh, demo, route }: Props) {
  const available = volumes.filter((v) => !v.protected && v.driver === 'local')
  if (route && route !== '#/volumes') {
    const [path, ...search] = route.split('?')
    const names = new URLSearchParams(search.join('?')).getAll('name')
    const name = names[0] || ''
    const volume = available.find((v) => v.name === name)
    const close = () => {
      if (location.hash === route) location.hash = '#/volumes'
    }
    const screen = { name, call, refresh, close, demo }
    if (path === '#/volumes/new-network') return <Share {...screen} />
    // Never substitute the first available volume when a deep link is stale.
    if (names.length <= 1 && path === '#/volumes/files' && volume)
      return <Files key={name + ':' + volume.created} {...screen} />
    if (names.length <= 1 && path === '#/volumes/backups' && (!name || volume))
      return <Backups key={name + ':' + volume?.created} {...screen} />
    return (
      <ResourcePage title="Volume unavailable" onClose={close}>
        <section className="panel storage-block col">
          <p>Choose an unprotected volume with the local driver in this environment.</p>
          <div className="storage-actions">
            <button onClick={close}>Choose volume</button>
            <button onClick={() => (location.hash = storageRoute('backups', ''))}>
              <Archive /> All backups
            </button>
          </div>
        </section>
      </ResourcePage>
    )
  }
  return (
    <section className="panel storage-toolbar" aria-label="Volume tools">
      <button onClick={() => (location.hash = storageRoute('backups', ''))}>
        <Archive /> All backups
      </button>
      <button onClick={() => (location.hash = '#/volumes/new-network')}>
        <Cloud /> Network volume
      </button>
    </section>
  )
}

function VolumeTools({ name, active, busy }: { name: string; active: Tool; busy: boolean }) {
  if (!name) return null
  return (
    <div className="resource-sections">
      <nav aria-label="Volume tools">
        {(['files', 'backups'] as const).map((tool) => (
          <a
            key={tool}
            href={storageRoute(tool, name)}
            aria-current={active === tool ? 'page' : undefined}
            aria-disabled={busy}
            onClick={(e) => {
              if (busy || active === tool) e.preventDefault()
            }}
          >
            {tool === 'files' ? (
              <>
                <FolderOpen /> Files
              </>
            ) : (
              <>
                <Archive /> Backups
              </>
            )}
          </a>
        ))}
      </nav>
    </div>
  )
}

function DemoNotice() {
  return (
    <div className="notice">
      Connect a Docker host to use volume tools. The demo has no access to files, backups or network shares.
    </div>
  )
}

type Entry = {
  name: string
  kind: 'file' | 'folder' | 'link' | 'special'
  mode: string
  owner: string
  size: number
  modified: number
  revision: string
}
type Page = { entries: Entry[]; next: string }
type Edit = { op: 'rename' | 'remove'; entry: Entry } | { op: 'mkdir' }

function Files({ name, call, close, demo }: Screen) {
  const { busy, run, feedback, clear } = useOperation()
  const [page, setPage] = useState<Page>()
  const [dir, change] = useState('')
  const [cursors, at] = useState<string[]>([])
  const folderBar = useRef<HTMLDivElement>(null)
  const [edit, show] = useState<Edit>()
  const [input, type] = useState('')
  const upload = useRef<HTMLInputElement>(null)
  function path(child: string) {
    return dir ? dir + '/' + child : child
  }
  function prompt(edit?: Edit) {
    clear()
    show(edit)
    type(edit?.op === 'rename' ? edit.entry.name : '')
  }
  async function list(path = dir, pages: string[] = []) {
    if (demo) return
    const result = await call<Page>('storage.list', { name, path, cursor: pages.at(-1) || '' })
    pick([])
    setPage(result)
    change(path)
    at(pages)
    prompt()
    const bar = folderBar.current
    if (page && bar && bar.getBoundingClientRect().top < 0) bar.scrollIntoView()
  }
  useEffect(() => {
    if (!demo) void run(() => list())
  }, [demo])
  const [picked, pick] = useState<string[]>([]),
    [managing, manage] = useState(false)
  const [progress, report] = useState('')
  const folder = useRef<HTMLInputElement>(null)
  function download(entry: Entry) {
    void run(async () => {
      try {
        await receive(call, name, path(entry.name), entry, report)
      } finally {
        report('')
      }
    })
  }
  function send(files: File[]) {
    if (demo || busy || !page || !files.length) return
    void run(async () => {
      try {
        await uploadFiles(call, name, files, path, report)
      } finally {
        report('')
        await list()
      }
    })
  }
  if (managing && page)
    return (
      <FileActions
        call={call}
        name={name}
        dir={dir}
        items={page.entries.filter((e) => picked.includes(e.name))}
        done={() => {
          manage(false)
          pick([])
          void run(() => list(dir, cursors))
        }}
        cancel={() => manage(false)}
      />
    )
  function submit(edit: Edit) {
    if (demo || !page) return
    void run(async () => {
      const args =
        edit.op === 'mkdir'
          ? { path: path(input) }
          : {
              path: path(edit.entry.name),
              revision: edit.entry.revision,
              ...(edit.op === 'remove' ? { confirm: input } : { target: input }),
            }
      await call('storage.' + edit.op, { name, ...args })
      prompt()
      await list()
    })
  }
  const segments = dir ? dir.split('/') : []
  return (
    <ResourcePage
      title="Volume files"
      icon={
        <span className="app-icon storage-symbol">
          <FolderOpen />
        </span>
      }
      subtitle={<code>{name}</code>}
      onClose={() => !busy && close()}
      actions={
        <>
          <button disabled={busy || !page} onClick={() => prompt({ op: 'mkdir' })}>
            <FolderPlus /> New folder
          </button>
          <button className="primary" disabled={busy || !page} onClick={() => upload.current?.click()}>
            <Upload /> Upload
          </button>
        </>
      }
    >
      <div className="col storage-body">
        <VolumeTools {...{ name, busy }} active="files" />
        {demo && <DemoNotice />}
        <section className="panel">
          <div className="panel-head storage-path" ref={folderBar}>
            <IconButton
              label="Up one folder"
              disabled={!dir || busy}
              onClick={() => run(() => list(segments.slice(0, -1).join('/')))}
            >
              <ArrowUp />
            </IconButton>
            <nav aria-label="Folder path">
              <button disabled={busy || !dir} onClick={() => run(() => list(''))}>
                <HardDrive /> Root
              </button>
              {segments.map((part, i) => (
                <span key={i}>
                  <ChevronRight />
                  <button
                    disabled={busy || i === segments.length - 1}
                    onClick={() => run(() => list(segments.slice(0, i + 1).join('/')))}
                  >
                    <bdi>{part}</bdi>
                  </button>
                </span>
              ))}
            </nav>
            <IconButton
              label="Reload folder"
              disabled={busy || demo}
              onClick={() => run(() => list(dir, cursors))}
            >
              <RefreshCw />
            </IconButton>
          </div>
          {[upload, folder].map((r, i) => (
            <input
              key={i}
              ref={r}
              type="file"
              multiple
              hidden
              {...(i ? { webkitdirectory: '' } : {})}
              disabled={demo || busy || !page}
              onChange={(e) => {
                send(Array.from(e.target.files || []))
                e.target.value = ''
              }}
            />
          ))}
          <div
            className="zflex filedrop"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              send(Array.from(e.dataTransfer.files))
            }}
          >
            <button disabled={busy || !page} onClick={() => folder.current?.click()}>
              <Folder /> Upload folder
            </button>
            <span>{progress || 'Drop files here · new names only'}</span>
            {picked.length > 0 && (
              <>
                <button disabled={busy} onClick={() => manage(true)}>
                  Manage selected ({picked.length})
                </button>
                <button onClick={() => pick([])}>Clear</button>
              </>
            )}
          </div>
          {edit && (
            <form
              className="storage-edit"
              onSubmit={(e) => {
                e.preventDefault()
                submit(edit)
              }}
            >
              <label>
                {edit.op === 'mkdir'
                  ? 'Folder name'
                  : edit.op === 'rename'
                    ? 'Rename ' + edit.entry.name
                    : 'Type ' + edit.entry.name + ' to permanently remove this ' + edit.entry.kind}
                <input
                  required
                  autoFocus
                  autoComplete="off"
                  value={input}
                  onChange={(e) => type(e.target.value)}
                  disabled={busy}
                />
              </label>
              <div className="storage-actions">
                <button type="button" onClick={() => prompt()} disabled={busy}>
                  Cancel
                </button>
                <button
                  className={edit.op === 'remove' ? 'danger' : 'primary'}
                  disabled={
                    busy ||
                    !input ||
                    input === '.' ||
                    input === '..' ||
                    input.includes('/') ||
                    (edit.op === 'remove' && input !== edit.entry.name)
                  }
                >
                  {edit.op === 'remove' ? 'Remove' : edit.op === 'rename' ? 'Rename' : 'Create folder'}
                </button>
              </div>
            </form>
          )}

          <div className="storage-feedback">{feedback}</div>
          {page && (
            <>
              <div className="storage-row storage-columns" aria-hidden="true">
                <span>Name</span>
                <span>Size</span>
                <span>Permissions · Owner</span>
                <span>Modified</span>
                <span>Actions</span>
              </div>
              {page.entries.map((entry) => {
                const file = entry.kind === 'file'
                const folder = entry.kind === 'folder'
                return (
                  <div key={entry.name} className="storage-row">
                    <div className="storage-file">
                      {(file || folder) && (
                        <input
                          type="checkbox"
                          aria-label={'Select ' + entry.name}
                          checked={picked.includes(entry.name)}
                          onChange={(e) =>
                            pick(
                              e.target.checked
                                ? [...picked, entry.name]
                                : picked.filter((n) => n !== entry.name),
                            )
                          }
                        />
                      )}
                      {folder ? <Folder /> : <File />}
                      <div>
                        {folder ? (
                          <button
                            className="name-cell"
                            disabled={busy}
                            onClick={() => run(() => list(path(entry.name)))}
                          >
                            <bdi>{entry.name}</bdi>
                          </button>
                        ) : (
                          <b>
                            <bdi>{entry.name}</bdi>
                          </b>
                        )}
                        <small className="storage-compact">
                          {file ? bytes(entry.size) : entry.kind} · {entry.mode} · {entry.owner} ·{' '}
                          {formatDate(entry.modified)}
                        </small>
                      </div>
                    </div>
                    <span>{file ? bytes(entry.size) : entry.kind}</span>
                    <code>
                      {entry.mode} · {entry.owner}
                    </code>
                    <span>{formatDate(entry.modified)}</span>
                    {(file || folder) && (
                      <div className="storage-actions">
                        {file && (
                          <IconButton
                            label={'Download ' + entry.name}
                            disabled={busy}
                            onClick={() => download(entry)}
                          >
                            <Download />
                          </IconButton>
                        )}
                        <IconButton
                          label={'Manage ' + entry.name}
                          disabled={busy}
                          onClick={() => {
                            pick([entry.name])
                            manage(true)
                          }}
                        >
                          <FolderOpen />
                        </IconButton>
                        <IconButton
                          label={'Rename ' + entry.name}
                          disabled={busy}
                          onClick={() => prompt({ op: 'rename', entry })}
                        >
                          <Pencil />
                        </IconButton>
                        <IconButton
                          label={'Remove ' + entry.name}
                          disabled={busy}
                          onClick={() => prompt({ op: 'remove', entry })}
                        >
                          <Trash2 />
                        </IconButton>
                      </div>
                    )}
                  </div>
                )
              })}
              {!page.entries.length && (
                <Empty>{cursors.length ? 'No more entries.' : 'This folder is empty.'}</Empty>
              )}
              <footer className="storage-actions storage-footer">
                <small>
                  Page {cursors.length + 1} · {page.entries.length}{' '}
                  {page.entries.length === 1 ? 'entry' : 'entries'}
                </small>
                {cursors.length > 1 && (
                  <button disabled={busy} onClick={() => run(() => list())}>
                    First page
                  </button>
                )}
                {cursors.length > 0 && (
                  <button disabled={busy} onClick={() => run(() => list(dir, cursors.slice(0, -1)))}>
                    Previous page
                  </button>
                )}
                {page.next && (
                  <button disabled={busy} onClick={() => run(() => list(dir, [...cursors, page.next]))}>
                    Next page
                  </button>
                )}
              </footer>
            </>
          )}
          {demo && <Empty>Live files are unavailable in demo mode.</Empty>}
        </section>
        <div className="storage-hint muted">
          <Info />
          <p>
            Changes affect the live volume. New uploads up to 8 GiB each. Select a file to edit, copy or move
            it. Only empty folders can be deleted. Links and special files are shown without opening them.
          </p>
        </div>
      </div>
    </ResourcePage>
  )
}

type Snapshot = { id: string; name: string; time: number; size: number; scheduled: boolean }
type Schedule = {
  name: string
  hours: number
  keep: number
  last: number | null
  next: number
  error: string | null
}
type Status = { schedules: Schedule[]; archives: Snapshot[] }

function Backups({ name, call, close, refresh, demo }: Screen) {
  const { busy, run, notify, feedback, clear } = useOperation()
  const [status, set] = useState<Status>()
  const [hours, interval] = useState('24')
  const [keep, retain] = useState('7')
  const [selected, choose] = useState<{ snapshot: Snapshot; restore: boolean }>()
  const [target, destination] = useState('')
  const [confirm, sign] = useState('')
  const [all, showAll] = useState(!name)
  async function load(sync = true) {
    const result = await call<Status>('storage.status')
    set(result)
    const schedule = result.schedules.find((j) => j.name === name)
    if (schedule && sync) {
      interval(String(schedule.hours))
      retain(String(schedule.keep))
    }
  }
  useEffect(() => {
    if (!demo) void run(load)
  }, [demo])
  const jobs = status?.schedules.filter((j) => all || j.name === name) || []
  const archives = status?.archives.filter((a) => all || a.name === name) || []
  const active = status?.schedules.some((j) => j.name === name)
  function submit() {
    if (!selected || demo || !confirm || confirm !== (selected.restore ? target : selected.snapshot.name))
      return
    const { snapshot, restore } = selected
    void run(async () => {
      const args = { name: snapshot.name, id: snapshot.id, confirm }
      if (restore) {
        await call('storage.restore', { ...args, target })
        refresh()
        notify('Restored into ' + target + '. Attach the new volume when ready.')
      } else {
        await call('storage.forget', args)
        notify('Archive removed.')
      }
      choose(undefined)
      await load(false)
    })
  }
  const total = archives.reduce((sum, archive) => sum + archive.size, 0)
  return (
    <ResourcePage
      title="Volume backups"
      subtitle={name ? <code>{name}</code> : 'All volumes in this environment'}
      icon={
        <span className="app-icon storage-symbol">
          <Archive />
        </span>
      }
      onClose={() => !busy && close()}
      actions={
        !selected && (
          <>
            <IconButton label="Refresh backups" disabled={busy || demo} onClick={() => run(load)}>
              <RefreshCw />
            </IconButton>
            {name && (
              <button
                type="button"
                className="primary"
                disabled={busy || !status}
                onClick={() =>
                  run(async () => {
                    await call('storage.backup', { name })
                    notify('Manual backup saved.')
                    await load(false)
                  })
                }
              >
                <Archive /> Back up now
              </button>
            )}
          </>
        )
      }
    >
      <div className="col storage-body">
        {!selected && <VolumeTools {...{ name, busy }} active="backups" />}
        {demo && <DemoNotice />}
        {selected ? (
          <form
            className="panel storage-block storage-confirm"
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            <h2>{selected.restore ? 'Restore archive' : 'Delete archive'}</h2>
            <p className="muted">
              {selected.snapshot.name} · {formatDate(selected.snapshot.time)} ·{' '}
              {bytes(selected.snapshot.size)}
            </p>
            {selected.restore ? (
              <>
                <p>Restore into a new local volume. The original volume and its containers stay unchanged.</p>
                <label>
                  New volume name
                  <input
                    required
                    disabled={busy}
                    autoFocus
                    autoComplete="off"
                    maxLength={255}
                    value={target}
                    onChange={(e) => destination(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <p className="notice">This permanently deletes the selected backup from the Zentauri server.</p>
            )}
            <label>
              {selected.restore ? 'Repeat the new name' : 'Type ' + selected.snapshot.name + ' to confirm'}
              <input
                required
                autoFocus={!selected.restore}
                disabled={busy}
                autoComplete="off"
                value={confirm}
                onChange={(e) => sign(e.target.value)}
              />
            </label>
            {feedback}
            <div className="storage-actions storage-end">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  clear()
                  choose(undefined)
                }}
              >
                Cancel
              </button>
              <button
                className={selected.restore ? 'primary' : 'danger'}
                disabled={
                  busy || !confirm || confirm !== (selected.restore ? target : selected.snapshot.name)
                }
              >
                {selected.restore ? 'Restore' : 'Delete backup'}
              </button>
            </div>
          </form>
        ) : (
          <>
            {feedback}
            <div className="storage-layout">
              <div className="col">
                <section className="panel">
                  <div className="panel-head storage-actions">
                    <h2>
                      <History /> History {status && <span className="pill">{archives.length}</span>}
                    </h2>
                    {name && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={all}
                          disabled={busy || demo}
                          onChange={() => showAll(!all)}
                        />
                        All volumes
                      </label>
                    )}
                  </div>
                  {archives.map((a) => (
                    <div className="storage-item" key={a.id}>
                      <div className="storage-file">
                        <Archive />
                        <div>
                          <b>{a.name}</b>
                          <small>
                            {formatDate(a.time)} · {a.scheduled ? 'Scheduled' : 'Manual'} · {bytes(a.size)}
                          </small>
                        </div>
                      </div>
                      <div className="storage-actions">
                        <button
                          disabled={busy}
                          onClick={() => {
                            clear()
                            choose({ snapshot: a, restore: true })
                            destination('')
                            sign('')
                          }}
                        >
                          <RotateCcw />
                          Restore
                        </button>
                        <IconButton
                          label={'Delete backup of ' + a.name}
                          disabled={busy}
                          onClick={() => {
                            clear()
                            choose({ snapshot: a, restore: false })
                            sign('')
                          }}
                        >
                          <Trash2 />
                        </IconButton>
                      </div>
                    </div>
                  ))}

                  {status && !archives.length && <Empty>No backups yet.</Empty>}
                  {demo && <Empty>Backup history is unavailable in demo mode.</Empty>}
                  {!!archives.length && (
                    <footer className="storage-actions storage-footer">
                      <small>{bytes(total)} stored on the Zentauri server</small>
                    </footer>
                  )}
                </section>
                <div className="storage-hint muted">
                  <Info />
                  <p>
                    Pause writes before a backup for consistent data. Use a database dump for live databases.
                    Restores create a new local volume.
                  </p>
                </div>
              </div>
              <aside className="col">
                {name && (
                  <form
                    className="panel storage-block"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (demo || !status) return
                      void run(async () => {
                        await call('storage.schedule', { name, hours: Number(hours), keep: Number(keep) })
                        notify('Schedule saved. The first run is due on the next scheduler check.')
                        await load()
                      })
                    }}
                  >
                    <h2>
                      <CalendarClock /> Backup schedule
                    </h2>
                    <div className="storage-schedule">
                      <label>
                        Every (hours)
                        <input
                          type="number"
                          disabled={busy || !status}
                          min={1}
                          max={168}
                          value={hours}
                          onChange={(e) => interval(e.target.value)}
                          required
                        />
                      </label>
                      <label>
                        Keep (backups)
                        <input
                          type="number"
                          disabled={busy || !status}
                          min={1}
                          max={30}
                          value={keep}
                          onChange={(e) => retain(e.target.value)}
                          required
                        />
                      </label>
                    </div>
                    <button disabled={busy || !status}>
                      <CalendarClock />
                      {active ? 'Update schedule' : 'Schedule'}
                    </button>
                    <small>
                      Old scheduled archives are removed after the next successful run. Manual backups stay
                      until deleted.
                    </small>
                  </form>
                )}
                {(!!jobs.length || (!name && !demo)) && (
                  <section className="panel">
                    <div className="panel-head">
                      <h2>
                        <CalendarClock /> Active schedules
                      </h2>
                    </div>
                    {jobs.map((j) => (
                      <div key={j.name} className="storage-item storage-job">
                        <div>
                          <b>{j.name}</b>
                          <small>
                            Every {j.hours}h · Keep {j.keep}
                          </small>
                          <small>
                            Next run {formatDate(j.next)}
                            {j.last ? ' · Last run ' + formatDate(j.last) : ''}
                          </small>
                          {j.error && <p className="error">{j.error}</p>}
                        </div>
                        <button
                          disabled={busy}
                          aria-label={'Disable schedule for ' + j.name}
                          onClick={() =>
                            run(async () => {
                              await call('storage.schedule', { name: j.name, hours: 0 })
                              notify('Schedule disabled. Existing backups are kept.')
                              await load()
                            })
                          }
                        >
                          Disable
                        </button>
                      </div>
                    ))}

                    {status && !jobs.length && <Empty>No active schedules.</Empty>}
                  </section>
                )}
              </aside>
            </div>
          </>
        )}
      </div>
    </ResourcePage>
  )
}

function Share({ call, close, refresh, demo }: Screen) {
  const { busy, run, feedback } = useOperation()
  const [protocol, choose] = useState('nfs')
  const [readonly, protect] = useState(true)
  const smb = protocol === 'cifs'
  const disabled = busy || demo
  return (
    <ResourcePage
      title="Create network volume"
      subtitle="Mount an existing NFS export or SMB share with Docker’s local driver."
      icon={
        <span className="app-icon storage-symbol">
          <Cloud />
        </span>
      }
      onClose={() => !busy && close()}
    >
      <form
        className="storage-body"
        method="post"
        onSubmit={(e) => {
          e.preventDefault()
          if (disabled) return
          const fields = new FormData(e.currentTarget)
          void run(async () => {
            await call('storage.create', {
              ...Object.fromEntries(fields.entries()),
              protocol,
              readonly: fields.has('readonly'),
              acknowledge: fields.has('acknowledge'),
            })
            refresh()
            close()
          })
        }}
      >
        {demo && <DemoNotice />}
        <div className="storage-layout">
          <div className="col">
            <section className="panel storage-block col">
              <h2>
                <HardDrive /> Connection
              </h2>
              <div className="form-grid">
                <label>
                  Volume name
                  <input
                    name="name"
                    disabled={disabled}
                    required
                    maxLength={255}
                    placeholder="shared-media"
                    autoComplete="off"
                  />
                </label>
                <label>
                  Protocol
                  <select value={protocol} disabled={busy} onChange={(e) => choose(e.target.value)}>
                    <option value="nfs">NFS v4</option>
                    <option value="cifs">SMB 3.0</option>
                  </select>
                </label>
                <label>
                  Server IPv4 address
                  <input
                    name="address"
                    disabled={disabled}
                    placeholder="192.0.2.1"
                    maxLength={15}
                    required
                    autoComplete="off"
                  />
                </label>
                <label>
                  {smb ? 'Share name' : 'Export path'}
                  <input
                    name="share"
                    disabled={disabled}
                    key={protocol}
                    maxLength={1024}
                    required
                    placeholder={smb ? 'Media' : '/exports/media'}
                    autoComplete="off"
                  />
                </label>
              </div>
              <p className="muted">
                {smb
                  ? 'Enter the share name without the server address or slashes.'
                  : 'Enter an absolute export path starting with a slash.'}
              </p>
            </section>
            {smb && (
              <section className="panel storage-block col">
                <h2>
                  <KeyRound /> SMB credentials
                </h2>
                <div className="form-grid">
                  <label>
                    Username
                    <input name="username" required maxLength={255} disabled={disabled} autoComplete="off" />
                  </label>
                  <label>
                    Domain (optional)
                    <input name="domain" maxLength={255} disabled={disabled} autoComplete="off" />
                  </label>
                  <label className="wide">
                    Password
                    <input
                      name="password"
                      type="password"
                      maxLength={255}
                      disabled={disabled}
                      required
                      autoComplete="new-password"
                    />
                  </label>
                </div>
                <small>Use a dedicated account. Commas in credentials are unsupported.</small>
                <label className="check notice">
                  <input type="checkbox" name="acknowledge" disabled={disabled} required />I understand Docker
                  stores SMB credentials in plain text in its volume options.
                </label>
              </section>
            )}
          </div>
          <aside className="panel storage-block col">
            <h2>
              <ShieldCheck /> Mount access
            </h2>
            <label className="check">
              <input
                type="checkbox"
                name="readonly"
                disabled={disabled}
                checked={readonly}
                onChange={(event) => protect(event.target.checked)}
              />
              Read-only on the host
            </label>
            {!readonly && (
              <div className="notice">
                Containers with write access can change or delete files on the remote share.
              </div>
            )}
            <p className="muted">
              Docker registers these settings now and mounts the share on first use. Check network access and{' '}
              {smb ? 'SMB' : 'NFS'} support on the Docker host.
            </p>
            {feedback}
            <div className="storage-actions storage-end">
              <button type="button" disabled={busy} onClick={close}>
                Cancel
              </button>
              <button disabled={disabled} className="primary">
                <Cloud />
                Create volume
              </button>
            </div>
          </aside>
        </div>
      </form>
    </ResourcePage>
  )
}
