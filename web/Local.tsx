import { DockerPreview } from './DockerPreview'
import { buildPreview } from './dockerPreview'
import { track, scopes } from './tasks'
import { useState, useEffect, useRef, type ReactNode, type FormEvent } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Box,
  HardDrive,
  Cable,
  CloudDownload,
  FolderOpen,
  Hammer,
  Layers,
  Network,
  PackageOpen,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react'
import { bytes, type Snapshot, type Args } from './model'
import { AppIcon, Modal, SearchBox, Loading, Empty, CopyText } from './ui'
import type { Call, Open, DialogState } from './Resources'
import './local.css'
import { buildArchive, exportImage, uploadArchive, type ContextFile } from './archive'
import { ResourcePage } from './ResourcePage'
import { BuildDirectory } from './BuildDirectory'
import { useStackNavigation } from './stackNavigation'
import { GpuCenter } from './GpuCenter'
import { ImageExplorer } from './ImageExplorer'
import { LocalCreate } from './LocalCreate'
import { publicRegistry, registryAllowed, registryCatalog } from './registryCatalog'
type Tools = { data: Snapshot; open: Open; call: Call; context: string }
type Dialog = Tools & {
  readOnly?: boolean
  registryPolicy?: string
  dialog: DialogState
  close: () => void
  done: (s: string) => void
}
export function ToolsBar({ page, open, readOnly }: { page: string; open: Open; readOnly?: boolean }) {
  const actions: Record<string, [string, string, ReactNode][]> = {
    Containers: [
      ['history', 'Recovery points', <Layers />],
      ['gpus', 'GPU Center', <HardDrive />],
    ],
    Images: [
      ['explorer', 'Image Explorer', <Layers />],
      ['build', 'Build image', <Hammer />],
      ['load', 'Import archive', <PackageOpen />],
      ['save', 'Export', <CloudDownload />],
      ['tag', 'Tag', <Tag />],
      ['push', 'Push', <Upload />],
      ['cleanup', 'Cleanup', <Trash2 />],
    ],
    Networks: [
      ['map', 'Network map', <Network />],
      ['attach', 'Connect or disconnect', <Cable />],
    ],
    Registries: [['registry', 'Browse registry', <FolderOpen />]],
    Swarm: [['objects', 'Configs & secrets', <Layers />]],
  }
  const visible = actions[page]?.filter(
    ([key]) => !readOnly || ['cleanup', 'map', 'registry', 'explorer', 'gpus'].includes(key),
  )
  if (!visible?.length) return null
  return (
    <div className="row tools">
      {visible.map(([key, title, icon]) => (
        <button
          key={key}
          onClick={() => open({ op: key === 'history' ? 'workload.history' : 'local.' + key })}
        >
          {icon}
          {title}
        </button>
      ))}
    </div>
  )
}

export function LocalDialog(props: Dialog) {
  const {
    dialog: { op, ids },
  } = props
  if (op === 'local.volume' || op === 'local.network')
    return <LocalCreate {...props} volume={op === 'local.volume'} />
  if (op === 'local.explorer') return <ImageExplorer {...props} />
  if (op === 'local.gpus') return <GpuCenter {...props} />
  if (op === 'local.logs') return <MergedLogs {...props} ids={ids || []} />
  if (op === 'local.cleanup') return <Cleanup {...props} />
  if (op === 'local.objects') return <Objects {...props} />
  if (op === 'local.map' || op === 'local.attach') return <Topology {...props} />
  if (op === 'local.registry') return <Registry {...props} />
  return <ImageForm {...props} />
}
function useAction() {
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const run = async (task: () => Promise<void>) => {
    if (busy) return
    wait(true)
    fail('')
    try {
      await task()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return {
    busy,
    run,
    note: error ? (
      <div role="alert" className="error">
        {error}
      </div>
    ) : busy ? (
      <Loading />
    ) : null,
  }
}
function MergedLogs({ data, call, ids, close }: Dialog & { ids: string[] }) {
  const [follow, toggle] = useState(true),
    [q, search] = useState(''),
    [lines, update] = useState<string[]>([]),
    [error, fail] = useState('')
  const [seq, refresh] = useState(0)
  const stream = useRef<HTMLPreElement>(null)
  const [members] = useState(() => data.containers.filter((c) => ids.includes(c.id)).slice(0, 8))
  useEffect(() => {
    let stopped = false,
      timer: number
    async function load() {
      const output = await Promise.all(
        members.map(async (c) => {
          try {
            const res = await call<{ text: string }>('container.logs', { id: c.id, tail: 300 })
            return res.text
              ? res.text
                  .split('\n')
                  .map((l) => l.replace(/^(\S+) /, (_, time) => time + ' [' + c.name + '] '))
              : []
          } catch (e) {
            return ['[' + c.name + '] ' + (e as Error).message]
          }
        }),
      )
      if (stopped) return
      update(output.flat().sort())
      if (follow) timer = window.setTimeout(load, 3000)
    }
    load().catch((e) => fail(e.message))
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [members, call, follow, seq])
  useEffect(() => {
    if (follow && stream.current) stream.current.scrollTop = stream.current.scrollHeight
  }, [lines, follow])
  const text = lines.filter((l) => l.toLowerCase().includes(q.toLowerCase())).join('\n')
  return (
    <ResourcePage title={'Live logs · ' + members.length + ' containers'} onClose={close} wide>
      <div className="panel col local-page">
        <div className="row tools">
          <SearchBox value={q} change={search} placeholder="Filter merged logs…" />
          <button onClick={() => toggle(!follow)}>{follow ? 'Pause' : 'Follow'}</button>
          <button onClick={() => refresh((n) => n + 1)}>
            <RefreshCw />
            Refresh
          </button>
          <CopyText text={text} />
        </div>
        <small>
          {members.map((c) => c.name).join(' · ')} · Last 300 lines per source, refreshed every 3 seconds
        </small>
        <pre className="local-output" ref={stream}>
          {error || text || 'No matching output'}
        </pre>
      </div>
    </ResourcePage>
  )
}

function ImageForm({ dialog, data, close, call, done, context }: Dialog) {
  const task = dialog.op.slice(6)
  const Frame = ResourcePage
  const label: Record<string, string> = {
    save: 'Export image',
    load: 'Import image',
    tag: 'Create tag',
    push: 'Push image',
    build: 'Build image',
  }
  const [reference, ref] = useState(dialog.name || dialog.image || data.images[0]?.name || '')

  const [source, pick] = useState('editor')
  const [tag, newTag] = useState(''),
    [buildUrl, setBuildUrl] = useState(''),
    [filePath, setFilePath] = useState('Dockerfile')
  const [reading, scan] = useState(false)
  const [dirty, mark] = useState(false)
  const [dockerfile, edit] = useState('FROM alpine:latest\nCMD ["echo", "Hello from Zentauri"]\n')
  const [result, show] = useState('')
  const [progress, report] = useState('')
  const [files, selectFiles] = useState<ContextFile[]>([])
  const { run, busy, note } = useAction()
  const file = useRef<HTMLInputElement>(null)
  const navigation = useStackNavigation(busy || reading || (dirty && !result), busy || reading, {
    title: busy ? 'Transfer in progress' : 'Discard image settings?',
    message: busy
      ? 'Wait for Docker to finish before leaving this page.'
      : 'Leaving this page discards this form and its selected files.',
  })
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const args: Args = Object.fromEntries(form.entries())
    args.replace = form.has('replace')
    run(async () => {
      if (task === 'save' || task === 'load' || task === 'build') {
        const name = task === 'build' ? String(args.name) : task === 'save' ? reference : ''
        const endpoint = '/api/archive?' + new URLSearchParams({ context, mode: task, name })
        try {
          if (task === 'build' && source === 'url') {
            report('Building remote context on the Docker host…')
            const out = await call<{ text: string }>('local.remoteBuild', args)
            show(out.text)
            return
          }
          if (task === 'save')
            await track(scopes.get(call) || context, 'image.save', (progress) =>
              exportImage(endpoint, reference, (v) => {
                progress(v)
                report(v)
              }),
            )
          else {
            const archive = task === 'build' ? buildArchive(dockerfile, files) : file.current?.files?.[0]
            if (!archive) throw new Error('Choose a Docker archive.')
            const out = await track(scopes.get(call) || context, 'image.' + task, (progress) =>
              uploadArchive(endpoint, archive, (v) => {
                progress(v)
                report(v)
              }),
            )
            if (task === 'build') {
              show(out.text || 'Image built')
              return
            }
          }
          show(task === 'load' ? 'Archive imported' : 'Image exported')
        } finally {
          report('')
        }
      } else {
        report(task === 'push' ? 'Publishing the selected image…' : 'Creating the local tag…')
        const out = await call<{ text?: string }>(dialog.op, args).finally(() => report(''))
        if (out.text) show(out.text)
        else show(label[task] + ' completed')
      }
    })
  }
  return (
    <Frame
      title={label[task]}
      onClose={() => !busy && !reading && close()}
      wide={task === 'build' || !!result}
    >
      {navigation.confirmation}
      <form className="panel local-page dv-page" onSubmit={submit} onChange={() => mark(true)}>
        <fieldset disabled={busy || reading || !!result} className="col dv-fields">
          {task === 'load' ? (
            <>
              <label>
                Docker archive
                <input type="file" ref={file} required />
              </label>
              <div className="notice">
                Choose a trusted docker save archive up to 8 GiB. Matching tags will be replaced.
              </div>
              <label className="row">
                <input type="checkbox" required />I have reviewed the archive and its tags.
              </label>
            </>
          ) : (
            <>
              {task !== 'build' && (
                <label>
                  Local image
                  <select
                    name={task === 'tag' ? 'source' : 'name'}
                    required
                    value={reference}
                    onChange={(e) => ref(e.target.value)}
                  >
                    {data.images.map((i, n) => (
                      <option key={n}>{i.name}</option>
                    ))}
                  </select>
                </label>
              )}
              {['tag', 'build'].includes(task) && (
                <label>
                  New image tag
                  <input
                    required
                    name="name"
                    placeholder="my-app:1.0"
                    value={tag}
                    onChange={(e) => newTag(e.target.value)}
                  />
                </label>
              )}
              {task === 'tag' && (
                <label className="row">
                  <input type="checkbox" name="replace" />
                  Allow replacing an existing tag
                </label>
              )}
              {task === 'push' && (
                <label>
                  Type {reference} to publish to the registry
                  <input required name="confirm" autoComplete="off" />
                </label>
              )}
              {task === 'build' && (
                <>
                  <label>
                    Build source
                    <select
                      value={source}
                      onChange={(e) => {
                        pick(e.target.value)
                        selectFiles([])
                        edit('')
                      }}
                    >
                      <option value="editor">Dockerfile and selected files</option>
                      <option value="directory">Local folder</option>
                      <option value="url">Public HTTPS repository or archive</option>
                    </select>
                  </label>
                  <small>
                    Docker builds can access the network. The selected tag will be replaced if it already
                    exists.
                  </small>
                  {source === 'directory' && (
                    <BuildDirectory
                      files={files}
                      dockerfile={dockerfile}
                      edit={edit}
                      setFiles={selectFiles}
                      setReading={scan}
                    />
                  )}
                  {source === 'url' && (
                    <>
                      <label>
                        Public build URL
                        <input
                          type="url"
                          required
                          name="url"
                          value={buildUrl}
                          onChange={(e) => setBuildUrl(e.target.value)}
                          placeholder="https://example.org/team/project.git#main"
                        />
                      </label>
                      <small>
                        Use HTTPS and a .git repository with optional #revision:subfolder, or a .tar, .tar.gz,
                        .tgz, .tar.xz or .tar.bz2 archive. Credentials and query strings are blocked.
                      </small>
                      <label>
                        Dockerfile path
                        <input
                          required
                          name="file"
                          value={filePath}
                          onChange={(e) => setFilePath(e.target.value)}
                        />
                      </label>
                      <div className="notice">
                        Trust the source, redirects and all build commands before proceeding. The Docker
                        builder fetches the context. Prefer a commit ID over a moving branch.
                      </div>
                      <label>
                        Type the full new image tag to authorize this build
                        <input required name="confirm" autoComplete="off" />
                      </label>
                    </>
                  )}
                </>
              )}
              {task === 'build' && source === 'editor' && (
                <>
                  <label>
                    Dockerfile
                    <textarea
                      rows={10}
                      name="dockerfile"
                      className="mono"
                      value={dockerfile}
                      onChange={(e) => edit(e.target.value)}
                      required
                    />
                  </label>
                  <label>
                    Load a Dockerfile
                    <input
                      type="file"
                      onChange={(e) => {
                        const f = e.target.files?.[0]
                        if (f)
                          void run(async () => {
                            if (f.size > 1048576) throw new Error('Choose a Dockerfile up to 1 MiB.')
                            edit(await f.text())
                          })
                      }}
                    />
                  </label>
                  <label>
                    Build context · {files.length} files
                    <input
                      type="file"
                      multiple
                      onChange={(e) => {
                        const chosen = Array.from(e.target.files || [])
                        selectFiles([...files, ...chosen.map((file) => ({ name: file.name, file }))])
                        e.target.value = ''
                      }}
                    />
                  </label>
                  {files.map((item, i) => (
                    <div className="row tools" key={i}>
                      <label style={{ flex: 1, minWidth: 160 }}>
                        Path for COPY · {bytes(item.file.size)}
                        <input
                          value={item.name}
                          required
                          onChange={(e) =>
                            selectFiles(
                              files.map((entry, j) => (j === i ? { ...entry, name: e.target.value } : entry)),
                            )
                          }
                        />
                      </label>
                      <button
                        type="button"
                        aria-label={'Remove ' + item.name}
                        onClick={() => selectFiles(files.filter((_, j) => i !== j))}
                      >
                        <Trash2 />
                      </button>
                    </div>
                  ))}
                  <small>
                    Only this Dockerfile and selected files are sent. Use relative paths for COPY. Limit 256
                    files and 1 GiB total. Exclude credentials. An existing tag will be replaced.
                  </small>
                </>
              )}
            </>
          )}
          {task === 'build' && <DockerPreview text={buildPreview(tag, source, buildUrl, filePath)} build />}
          {busy && (
            <div role="status" className="col notice">
              <strong>{progress || 'Preparing transfer…'}</strong>
              <progress
                max={100}
                value={progress.includes('%') ? Number(progress.match(/([0-9]+)%/)?.[1]) : undefined}
              />
              <small>Keep this page open while Docker processes the request.</small>
            </div>
          )}
          {note}
          {result && (
            <pre className="local-output" role="status">
              {result}
            </pre>
          )}
          {!result && (
            <div className="modal-actions">
              <button className="primary" disabled={busy || reading}>
                {label[task]}
              </button>
            </div>
          )}
        </fieldset>
        {result && (
          <div className="modal-actions">
            <button
              type="button"
              className="primary"
              onClick={() => navigation.leave(() => done(label[task] + ' completed'))}
            >
              Done
            </button>
          </div>
        )}
      </form>
    </Frame>
  )
}
type Candidate = {
  id: string
  size: number
  names: string[]
  dangling: boolean
  automatic: boolean
  local: boolean
  created: number
}
type CleanupRule = { kind: string; days: number; exclude: string; keepGib: number }
type Disk = Partial<Record<'images' | 'cache', { size: string; reclaimable: string }>>
type Schedule = { hours: number; next: number; rule: CleanupRule; result: string }
type CleanupStatus = { schedule?: Schedule; disk?: Disk }
type CleanupResult = { removed?: number; text?: string; before?: Disk; after?: Disk }
const emptyRule: CleanupRule = { kind: 'unused', days: 0, exclude: '', keepGib: 0 }
function matchesRule(item: Candidate, rule: CleanupRule, now: number) {
  if (rule.kind === 'dangling' && !item.dangling) return false
  if (rule.days > 0 && (!item.created || item.created > now - rule.days * 86400)) return false
  return !rule.exclude
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
    .some((prefix) => [item.id, ...item.names].some((name) => name.startsWith(prefix)))
}
function Cleanup({ readOnly, call, done, close }: Dialog) {
  const [items, setItems] = useState<Candidate[]>()
  const [rule, configure] = useState<CleanupRule>(emptyRule)
  const [status, record] = useState<CleanupStatus>()
  const [hours, interval] = useState(24)
  const [check, authorize] = useState('')
  const [result, report] = useState<CleanupResult>()
  const [at, stamp] = useState(0)
  const cache = rule.kind === 'cache'
  const kind = cache ? 'cache' : 'images'
  const disk = status?.disk?.[kind]
  const schedule = status?.schedule
  function adjust(changes: Partial<CleanupRule>) {
    configure({ ...rule, ...changes })
    update([])
    authorize('')
    report(undefined)
  }
  const [selected, setSelected] = useState<string[]>([])
  const selectionPanel = useRef<HTMLElement>(null)
  const [confirm, ask] = useState('')
  const [query, search] = useState('')
  const [onlySelected, review] = useState(false)
  const [sort, order] = useState({ key: 'size', desc: true })
  const { busy, run, note } = useAction()
  const update = (ids: string[]) => {
    ask('')
    setSelected(ids)
    if (!ids.length) review(false)
  }
  function load() {
    void run(async () => {
      const result = await call<Candidate[]>('local.unused')
      setItems(result)
      stamp(Date.now() / 1000)
      update([])
      record(await call<CleanupStatus>('local.cleanupStatus'))
    })
  }
  useEffect(load, [call])
  const filtered = items?.filter((item) => matchesRule(item, rule, at))
  const autoCount = filtered?.filter((item) => item.automatic && item.names.length === 1).length || 0
  const chosen = filtered?.filter((item) => selected.includes(item.id)) || []
  async function saveSchedule(disable: boolean) {
    await call('local.cleanupSchedule', { rule, hours: disable ? 0 : hours, confirm: check })
    authorize('')
    record(await call<CleanupStatus>('local.cleanupStatus'))
  }
  async function prune() {
    const outcome = await call<CleanupResult>(cache ? 'local.cleanupCache' : 'local.cleanup', {
      images: chosen,
      confirm,
      rule,
    })
    update([])
    report(outcome)
    setItems(await call<Candidate[]>('local.unused'))
    record({ ...status, disk: outcome.after })
  }
  const estimate = bytes(chosen.reduce((total, item) => total + item.size, 0))
  const q = query.trim().toLowerCase()
  const visible = (onlySelected ? chosen : filtered || [])
    .filter((item) => [item.id, ...item.names].some((s) => s.toLowerCase().includes(q)))
    .sort(
      (a, b) =>
        (sort.desc ? -1 : 1) * (sort.key === 'size' ? a.size - b.size : a.names[0].localeCompare(b.names[0])),
    )
  const marked = visible.filter((item) => selected.includes(item.id)).length
  const all = !!visible.length && marked === visible.length
  const locked = selected.length + visible.length - marked > 100
  const checkVisible = () =>
    update(
      all
        ? selected.filter((id) => !visible.some((item) => item.id === id))
        : [...new Set([...selected, ...visible.map((item) => item.id)])],
    )
  const sortBy = (key: string, title: string) => (
    <button
      className="cleanup-sort"
      onClick={() => order({ key, desc: sort.key === key ? !sort.desc : key === 'size' })}
    >
      {title}
      {sort.key === key && (sort.desc ? <ArrowDown /> : <ArrowUp />)}
    </button>
  )
  return (
    <ResourcePage
      title="Docker cleanup"
      onClose={() => !busy && close()}
      subtitle="Only images unused by both running and stopped containers are listed. Volumes stay untouched."
      actions={
        <button disabled={busy} onClick={load}>
          <RefreshCw />
          Refresh list
        </button>
      }
    >
      <section className="panel pad col">
        <div className="tool-grid">
          <label>
            Cleanup target
            <select
              value={rule.kind}
              onChange={(e) =>
                adjust({
                  kind: e.target.value,
                  keepGib: e.target.value === 'cache' ? rule.keepGib || 10 : 0,
                  days: Math.max(rule.days, e.target.value === 'cache' ? 1 : 0),
                })
              }
            >
              <option value="unused">All unused images</option>
              <option value="dangling">Dangling images only</option>
              <option value="cache">Build cache</option>
            </select>
          </label>
          <label>
            Minimum age in days
            <input
              type="number"
              min={cache ? 1 : 0}
              max={3650}
              value={rule.days}
              onChange={(e) => adjust({ days: Number(e.target.value) })}
            />
          </label>
          {cache ? (
            <label>
              Cache budget (GB, 0 for age only)
              <input
                type="number"
                min="0"
                max="65536"
                value={rule.keepGib}
                onChange={(e) => adjust({ keepGib: Number(e.target.value) })}
              />
            </label>
          ) : (
            <label>
              Exclude image name or ID prefixes
              <textarea
                rows={2}
                placeholder="One prefix per line"
                value={rule.exclude}
                onChange={(e) => adjust({ exclude: e.target.value })}
              />
            </label>
          )}
        </div>
        <small>
          {disk
            ? 'Docker reports ' +
              disk.size +
              ' in total and ' +
              disk.reclaimable +
              ' reclaimable before filters.'
            : 'Docker storage estimates are unavailable.'}{' '}
          {cache
            ? 'Only dangling build cache is pruned. Docker checks the last use when cleanup starts.'
            : 'Images without registry digests are marked as potentially local. Age is measured from the image creation date.'}
        </small>
        {readOnly ? (
          <small>
            Preview only · Automatic cleanup {schedule ? 'configured' : 'off'}. Server policy blocks changes.
          </small>
        ) : (
          <details>
            <summary>Automatic cleanup · {schedule ? 'Enabled' : 'Off'}</summary>
            <div className="col">
              {schedule && (
                <>
                  <span>
                    {schedule.rule.kind} · Every {schedule.hours} hours · Keep {schedule.rule.days} days ·
                    Next run {new Date(schedule.next * 1000).toLocaleString()}
                  </span>
                  <small>{schedule.result}</small>
                  <div className="row tools">
                    <button
                      disabled={busy}
                      onClick={() => {
                        adjust(schedule.rule)
                        interval(schedule.hours)
                      }}
                    >
                      Load saved rule
                    </button>
                    <button disabled={busy || readOnly} onClick={() => run(() => saveSchedule(true))}>
                      Disable schedule
                    </button>
                  </div>
                </>
              )}
              <small>
                One schedule per environment. Saving replaces the previous rule and starts the timer. Keep at
                least one day. The search box and manual selection do not affect scheduled cleanup.
              </small>
              {!cache && (
                <p>
                  Only single-reference images built with <code>io.zentauri.cleanup=true</code> are eligible.
                  Up to 20 per run. Current preview · {autoCount} eligible.
                </p>
              )}
              {cache && (
                <p>
                  The schedule{' '}
                  {rule.keepGib > 0
                    ? 'runs only above ' + rule.keepGib + ' GB and targets that budget'
                    : 'uses age only'}
                  . Docker can remove unused cache older than {rule.days} days. Recent and active entries can
                  keep usage above the budget.
                </p>
              )}
              <div className="tool-grid">
                <label>
                  Run every (hours)
                  <input
                    type="number"
                    value={hours}
                    min={1}
                    max={168}
                    onChange={(e) => {
                      interval(Number(e.target.value))
                      authorize('')
                    }}
                  />
                </label>
                <label>
                  Type SCHEDULE to enable automatic removal
                  <input value={check} autoComplete="off" onChange={(e) => authorize(e.target.value)} />
                </label>
              </div>
              <div>
                <button
                  disabled={
                    readOnly || busy || rule.days < 1 || hours < 1 || hours > 168 || check !== 'SCHEDULE'
                  }
                  onClick={() => run(() => saveSchedule(false))}
                >
                  Save schedule
                </button>
              </div>
            </div>
          </details>
        )}
        {result && (
          <div role="status" className="notice">
            {result.text || 'Removed ' + result.removed + ' images.'}{' '}
            {result.before?.[kind] && result.after?.[kind] && (
              <>
                Docker usage · {result.before[kind]?.size} → {result.after[kind]?.size}
              </>
            )}
            <button type="button" className="link" onClick={() => done('Cleanup completed')}>
              Done
            </button>
          </div>
        )}
      </section>
      {cache ? (
        readOnly ? (
          note
        ) : (
          <section className="panel pad col">
            <h2>Review build cache cleanup</h2>
            <p>
              Remove dangling cache last used at least {rule.days} days ago. Docker reports the final
              reclaimed space after it runs. Future builds may take longer.
            </p>
            <label>
              Type CACHE to confirm
              <input value={confirm} onChange={(e) => ask(e.target.value)} autoComplete="off" />
            </label>
            {note}
            <div>
              <button
                className="danger"
                disabled={busy || confirm !== 'CACHE' || rule.days < 1}
                onClick={() => run(prune)}
              >
                Clean build cache
              </button>
            </div>
          </section>
        )
      ) : (
        <div className="cleanup-page">
          <section className="panel cleanup-table">
            <div className="panel-head">
              <h2>
                {onlySelected ? 'Selected images' : 'Unused images'}{' '}
                <span className="count">{visible.length}</span>
              </h2>
              <SearchBox value={query} change={search} placeholder="Search images or IDs…" />
            </div>
            {items && visible.length > 0 ? (
              <table aria-label="Unused Docker images">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        aria-label="Select all visible images"
                        ref={(el) => {
                          if (el) el.indeterminate = marked > 0 && !all
                        }}
                        checked={all}
                        disabled={readOnly || busy || locked}
                        title={locked ? 'Select at most 100 images' : 'Toggle all visible images'}
                        onChange={checkVisible}
                      />
                    </th>
                    <th aria-sort={sort.key !== 'name' ? 'none' : sort.desc ? 'descending' : 'ascending'}>
                      {sortBy('name', 'Image')}
                    </th>
                    <th>Image ID</th>
                    <th aria-sort={sort.key !== 'size' ? 'none' : sort.desc ? 'descending' : 'ascending'}>
                      {sortBy('size', 'Size')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(({ id, names, size, local, created, dangling, automatic }) => {
                    const checked = selected.includes(id)
                    const input = 'remove-' + id
                    const short = id.replace(/^sha256:/, '').slice(0, 12)
                    return (
                      <tr key={id} className={checked ? 'marked' : ''}>
                        <td>
                          <input
                            id={input}
                            type="checkbox"
                            disabled={readOnly || busy || (!checked && chosen.length >= 100)}
                            aria-label={'Select ' + names.join(', ')}
                            checked={checked}
                            onChange={() =>
                              update(checked ? selected.filter((s) => s !== id) : [...selected, id])
                            }
                          />
                        </td>
                        <td>
                          <label htmlFor={input} className="cleanup-name">
                            <AppIcon image={names[0]} />
                            <span>
                              {names.map((name) => (
                                <span title={name} key={name}>
                                  {name}
                                </span>
                              ))}
                              <small>
                                {dangling ? 'Dangling · ' : ''}
                                {local ? 'Potential local build · ' : ''}
                                {created ? new Date(created * 1000).toLocaleDateString() : 'Unknown age'}
                                {automatic ? ' · Automatic cleanup label' : ''}
                              </small>
                              <code>{short}</code>
                            </span>
                          </label>
                        </td>
                        <td>
                          <code title={id}>{short}</code>
                        </td>
                        <td>{bytes(size)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : (
              items && <Empty>{items.length ? 'No matching images' : 'No unused images'}</Empty>
            )}
            {!items && note}
          </section>
          {chosen.length > 0 && (
            <button
              className="cleanup-jump"
              onClick={() => selectionPanel.current?.scrollIntoView({ block: 'nearest' })}
            >
              <HardDrive /> {chosen.length} selected · Up to {estimate} · Review
            </button>
          )}
          {!readOnly && (
            <section ref={selectionPanel} className="panel cleanup-review col" aria-label="Review selection">
              <h2>
                <HardDrive />
                Selection
              </h2>
              <div aria-live="polite">
                <span>
                  {chosen.length} of {items?.length || 0} images selected
                </span>
                <strong>Up to {estimate}</strong>
                <small>Shared layers may reduce the space freed.</small>
              </div>
              {chosen.length > 0 && (
                <>
                  <div className="row spread">
                    <button
                      className="link"
                      onClick={() => {
                        search('')
                        review(!onlySelected)
                      }}
                    >
                      {onlySelected ? 'Show all' : 'Review selected'}
                    </button>
                    <button className="link" disabled={busy} onClick={() => update([])}>
                      Clear
                    </button>
                  </div>
                  <label>
                    Type REMOVE to delete the selected images and their tags
                    <input
                      autoComplete="off"
                      disabled={busy}
                      value={confirm}
                      onChange={(e) => ask(e.target.value)}
                    />
                  </label>
                </>
              )}
              {locked && <small>Select up to 100 images per cleanup.</small>}
              {items && note}
              <button
                className="danger"
                disabled={busy || confirm !== 'REMOVE' || !chosen.length || chosen.length > 100}
                onClick={() => run(prune)}
              >
                <Trash2 />
                Remove selected
              </button>
            </section>
          )}
        </div>
      )}
    </ResourcePage>
  )
}
type Link = { id: string; name: string; ip: string; ipv6: string }
type Net = {
  id: string
  name: string
  driver: string
  internal: boolean
  members: Link[]
  subnet?: { Subnet: string }[]
}
function Topology({ readOnly, call, done, close, data, dialog }: Dialog) {
  const [networks, set] = useState<Net[]>([]),
    [network, pick] = useState(''),
    [id, pin] = useState(dialog.container?.id || ''),
    [ip, setIp] = useState(''),
    [alias, setAlias] = useState('')
  const { busy, run, note } = useAction()
  useEffect(() => {
    void run(async () => {
      const all = await call<Net[]>('local.map')
      set(all)
      const target = dialog.name ? all.find((n) => n.name === dialog.name) : undefined
      if (dialog.name && !target) throw new Error('Selected network no longer exists.')
      if (target) pick(target.id)
      else if (dialog.op === 'local.attach' && !dialog.container)
        pick(all.find((n) => !['none', 'host'].includes(n.name))?.id || '')
    })
  }, [call, dialog.op, dialog.name, dialog.container?.id])
  const selected = networks.find((n) => n.id === network)
  const member = selected?.members.some((m) => m.id === id)
  const eligible = data.containers.filter((c) => !c.protected && c.state === 'running' && !c.swarmService)
  return (
    <ResourcePage title="Network map" wide onClose={() => !busy && close()}>
      <div className="panel col local-page">
        {dialog.container && !eligible.some((c) => c.id === dialog.container?.id) && (
          <div className="notice">The selected container is no longer available for network changes.</div>
        )}
        {id && eligible.some((c) => c.id === id) && (
          <strong>Container · {eligible.find((c) => c.id === id)?.name}</strong>
        )}
        <small>
          {readOnly ? 'Read only · Network changes are disabled.' : 'Choose a network to manage connections.'}{' '}
          Nodes show endpoints reported by Docker.
        </small>
        <div className="tool-list net-map">
          {networks.map((n) => (
            <div key={n.id} className={'net-strip ' + (n.id === network ? 'chosen' : '')}>
              <button
                disabled={readOnly || ['none', 'host'].includes(n.name)}
                onClick={() => {
                  pick(n.id)
                  pin(dialog.container?.id || '')
                  setIp('')
                  setAlias('')
                }}
              >
                <Network />
                <span>
                  {n.name}
                  <small>
                    {n.driver} {n.internal ? '· internal' : ''} · {n.subnet?.[0]?.Subnet || 'Automatic'}
                  </small>
                </span>
              </button>
              <div className="net-links">
                {n.members.map((m) => (
                  <button
                    key={m.id}
                    disabled={
                      readOnly || !eligible.some((c) => c.id === m.id) || ['none', 'host'].includes(n.name)
                    }
                    onClick={() => {
                      pick(n.id)
                      pin(m.id)
                      setIp('')
                      setAlias('')
                    }}
                  >
                    <Box />
                    <span>
                      {m.name}
                      <small>{m.ip || m.ipv6 || 'Endpoint'}</small>
                    </span>
                  </button>
                ))}
                {n.members.length === 0 && <small>No active endpoints</small>}
              </div>
            </div>
          ))}
        </div>
        {!readOnly && selected && (
          <>
            <strong>Manage {selected.name}</strong>
            <label>
              Running container
              <select
                value={id}
                onChange={(e) => {
                  pin(e.target.value)
                  setIp('')
                  setAlias('')
                }}
              >
                <option value="">Select a container</option>
                {eligible.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {selected.members.some((m) => m.id === c.id) ? ' · connected' : ''}
                  </option>
                ))}
              </select>
            </label>
            {!member && selected.name !== 'bridge' && (
              <div className="tool-grid">
                <label>
                  Static IP
                  <input value={ip} onChange={(e) => setIp(e.target.value)} placeholder="Automatic" />
                </label>
                <label>
                  Alias
                  <input value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="Optional" />
                </label>
              </div>
            )}
            {member && (
              <div className="notice">
                Disconnecting can interrupt service. Compose may reset manual changes on redeployment.
              </div>
            )}
            <button
              className={member ? 'danger' : 'primary'}
              disabled={
                !eligible.some((c) => c.id === id) || busy || ['none', 'host'].includes(selected.name)
              }
              onClick={() =>
                run(async () => {
                  await call(member ? 'local.disconnect' : 'local.connect', {
                    network,
                    id,
                    name: selected.name,
                    ip: selected.name === 'bridge' ? '' : ip,
                    alias: selected.name === 'bridge' ? '' : alias,
                  })
                  done(member ? 'Container disconnected' : 'Container connected')
                })
              }
            >
              {member ? 'Disconnect' : 'Connect'}
            </button>
          </>
        )}
        {note}
      </div>
    </ResourcePage>
  )
}
type RemoteAction = { source: string; action: 'rename' | 'remove' }
type RemotePreview = { digest: string; proof: string; expires: number }
function RemoteTag({
  name,
  repo,
  source,
  action,
  call,
  cancel,
  complete,
}: RemoteAction & {
  name: string
  repo: string
  call: Call
  cancel: () => void
  complete: (message: string) => void
}) {
  const [target, setTarget] = useState('')
  const [confirm, type] = useState('')
  const [preview, setPreview] = useState<RemotePreview>()
  const [expired, expire] = useState(false)
  const { run, note, busy } = useAction()
  const original = name + '/' + repo + ':' + source
  const rename = action === 'rename'
  const next = name + '/' + repo + ':' + target
  const request = { name, repo, source, target, action }
  useEffect(() => {
    if (!preview) return
    const id = setTimeout(() => expire(true), Math.max(0, preview.expires * 1000 - Date.now()))
    return () => clearTimeout(id)
  }, [preview])
  function review() {
    run(async () => {
      type('')
      setPreview(undefined)
      expire(false)
      setPreview(await call<RemotePreview>('local.registryReview', request))
    })
  }
  function apply() {
    if (!preview || confirm !== original || expired) return
    run(async () => {
      setPreview(undefined)
      type('')
      await call(rename ? 'local.registryRename' : 'local.registryRemove', {
        ...request,
        proof: preview.proof,
        confirm,
      })
      complete(
        rename
          ? 'Renamed ' + original + ' to ' + next + '. Refresh to view the new tag.'
          : 'Removed remote tag ' + original + '.',
      )
    })
  }
  return (
    <Modal title={rename ? 'Rename remote tag' : 'Remove remote tag'} onClose={() => !busy && cancel()}>
      <div className="col" style={{ overflowWrap: 'anywhere' }}>
        <strong>{original}</strong>
        <small>
          This affects the registry. Deployments that pull this tag may fail. Existing local images stay
          unchanged.
        </small>
        {rename && (
          <>
            <label>
              New tag
              <input
                value={target}
                disabled={busy}
                onChange={(e) => {
                  setTarget(e.target.value)
                  setPreview(undefined)
                  type('')
                }}
                placeholder="release-2"
              />
            </label>
            <small>
              Zentauri copies and verifies the new tag first. If deletion fails, both names may remain.
            </small>
          </>
        )}
        {preview && (
          <>
            <div className="notice">
              {rename ? 'Copy to ' + next + ' and remove ' + original : 'Remove only ' + original}
            </div>
            <small>Verified manifest digest</small>
            <code style={{ whiteSpace: 'normal', wordBreak: 'break-all' }}>{preview.digest}</code>
            {expired ? (
              <small>Preview expired. Check the tag again.</small>
            ) : (
              <>
                <small>Preview valid until {new Date(preview.expires * 1000).toLocaleTimeString()}.</small>
                <label>
                  Type {original} to confirm
                  <input
                    disabled={busy}
                    value={confirm}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => type(e.target.value)}
                  />
                </label>
              </>
            )}
          </>
        )}
        {note}
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={cancel}>
            Cancel
          </button>
          {!preview || expired ? (
            <button
              type="button"
              className="primary"
              disabled={busy || (rename && (!target || target === source))}
              onClick={review}
            >
              Preview change
            </button>
          ) : (
            <button type="button" className="danger" disabled={busy || confirm !== original} onClick={apply}>
              {rename ? 'Rename remote tag' : 'Remove remote tag'}
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}

type RegistryPage = { name: string; repo: string; items: string[]; next: string }
function Registry({ readOnly, data, call, open, close, dialog, registryPolicy }: Dialog) {
  const known = registryCatalog(data.registries, registryPolicy).filter((entry) => entry.allowed)
  const [name, host] = useState(
      dialog.name || known[0]?.name || registryPolicy?.split(',')[0].trim() || 'docker.io',
    ),
    [repo, set] = useState('')
  const provider = publicRegistry(name)
  const allowed = registryAllowed(name, registryPolicy)
  const [results, show] = useState<RegistryPage>()
  const [pages, history] = useState<string[]>([''])
  const [checks, record] = useState<Record<string, { status: string; ok: boolean }>>({})
  const [source, pick] = useState(''),
    [target, setTag] = useState(''),
    [confirm, type] = useState('')
  const [remote, manage] = useState<RemoteAction>()
  const [message, tell] = useState('')
  const { run, note, busy } = useAction()
  const ref = name + '/' + repo + ':' + target
  function reset() {
    show(undefined)
    history([''])
    pick('')
    type('')
    tell('')
  }
  function browse(path: string, cursors = ['']) {
    run(async () => {
      const result = await call<RegistryPage>('local.registry', {
        name,
        repo: path,
        last: cursors.at(-1) || '',
      })
      show({ ...result, name, repo: path })
      history(cursors)
      pick('')
      tell('')
      set(path)
    })
  }
  function test() {
    run(async () => {
      try {
        const result = await call<{ ok: boolean; status: string }>('local.registryTest', { name, repo })
        record((prev) => ({
          ...prev,
          [name]: { ...result, status: result.status + (repo ? ' · ' + repo : '') },
        }))
      } catch (e) {
        record((prev) => ({ ...prev, [name]: { ok: false, status: 'Connection failed' } }))
        throw e
      }
    })
  }
  function copy() {
    run(async () => {
      await call('local.registryTag', { name, repo, source, target, confirm })
      tell('Created remote tag ' + ref + '. Reload the tag list to view it.')
      pick('')
    })
  }
  return (
    <ResourcePage title="Browse registry" onClose={() => !busy && close()} wide>
      <form
        className="panel local-page"
        onSubmit={(e) => {
          e.preventDefault()
          if (allowed) browse(repo)
        }}
      >
        <div className="tool-grid">
          <label>
            Registry host
            <input
              list="knownRegistries"
              value={name}
              disabled={busy}
              onChange={(e) => {
                host(e.target.value)
                reset()
              }}
              required
            />
          </label>
          <datalist id="knownRegistries">
            {known.map((r) => (
              <option key={r.name} value={r.name}>
                {r.provider?.label}
              </option>
            ))}
          </datalist>
          <label>
            Repository
            <input
              value={repo}
              disabled={busy}
              onChange={(e) => {
                set(e.target.value)
                reset()
              }}
              placeholder={provider?.example || 'project/image'}
              required={!!provider}
            />
          </label>
        </div>
        <small>
          {provider
            ? 'Enter a repository to list tags. Public image pulls can work even when tag listing is restricted.'
            : 'Leave the repository blank to request the registry catalog, if supported.'}
          {name === 'docker.io' && !repo && ' Test access checks library/nginx by default.'}
        </small>
        {!allowed && <small role="alert">This registry is blocked by server policy.</small>}
        <div className="row tools">
          <button className="primary" disabled={busy || !allowed || (!!provider && !repo)}>
            <Search />
            {repo || provider ? 'List tags' : 'List repositories'}
          </button>
          <button type="button" disabled={busy || !name || !allowed} onClick={test}>
            Test access
          </button>
        </div>
        {Object.entries(checks).map(([host, result]) => (
          <div key={host} className="row tools">
            <strong>{host}</strong>
            <span className={'pill ' + (result.ok ? 'good' : 'bad')}>{result.status}</span>
          </div>
        ))}
        {note}
        {message && (
          <div role="status" className="notice">
            {message}
          </div>
        )}
        {results && (
          <>
            <div className="row tools">
              <button
                type="button"
                disabled={busy || pages.length <= 1}
                onClick={() => browse(results.repo, pages.slice(0, -1))}
              >
                Previous
              </button>
              <small>
                Page {pages.length} · {results.items.length} results
              </small>
              <button
                type="button"
                disabled={busy || !results.next || pages.includes(results.next)}
                onClick={() => browse(results.repo, [...pages, results.next])}
              >
                Next
              </button>
            </div>
            <small>
              {readOnly
                ? 'Read only · Pull and remote tag actions are unavailable here.'
                : 'Pull downloads to Docker. Copy remote tag creates a new tag in this repository. Use Images → Tag to tag a local image.'}
            </small>
            <div className="tool-list">
              {results.items.map((s) => (
                <div key={s}>
                  <div className="row tool-item tools">
                    <Tag />
                    <span>{s}</span>
                    {results.repo ? (
                      readOnly ? null : (
                        <>
                          <button
                            disabled={busy}
                            type="button"
                            onClick={() =>
                              open({ op: 'image.pull', image: results.name + '/' + results.repo + ':' + s })
                            }
                          >
                            Pull
                          </button>
                          <button
                            disabled={busy}
                            type="button"
                            onClick={() => {
                              pick(s)
                              type('')
                              setTag('')
                              tell('')
                            }}
                          >
                            Copy remote tag
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              pick('')
                              manage({ source: s, action: 'rename' })
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            className="danger"
                            onClick={() => {
                              pick('')
                              manage({ source: s, action: 'remove' })
                            }}
                          >
                            Remove
                          </button>
                        </>
                      )
                    ) : (
                      <button type="button" disabled={busy} onClick={() => browse(s)}>
                        Browse tags
                      </button>
                    )}
                  </div>
                  {!readOnly && source === s && (
                    <div className="col pad">
                      <strong>
                        Copy remote tag · {repo}:{source}
                      </strong>
                      <small>
                        Requires permission to push a registry v2 manifest. No local image changes. Existing
                        tags are checked before writing.
                      </small>
                      <label>
                        New remote tag
                        <input
                          value={target}
                          disabled={busy}
                          onChange={(e) => {
                            setTag(e.target.value)
                            type('')
                          }}
                        />
                      </label>
                      {target && (
                        <label>
                          Type {ref} to publish
                          <input
                            value={confirm}
                            disabled={busy}
                            autoComplete="off"
                            onChange={(e) => type(e.target.value)}
                          />
                        </label>
                      )}
                      <div className="row tools">
                        <button type="button" disabled={busy} onClick={() => pick('')}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="primary"
                          disabled={busy || !target || target === s || confirm !== ref}
                          onClick={copy}
                        >
                          Publish remote tag
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {!results.items.length && <Empty>No results</Empty>}
            </div>
          </>
        )}
      </form>
      {!readOnly && remote && (
        <RemoteTag
          {...remote}
          name={name}
          repo={repo}
          call={call}
          cancel={() => manage(undefined)}
          complete={(message) => {
            show(
              (previous) =>
                previous && { ...previous, items: previous.items.filter((tag) => tag !== remote.source) },
            )
            tell(message)
            manage(undefined)
          }}
        />
      )}
    </ResourcePage>
  )
}
type Obj = { ID: string; Name: string; CreatedAt: string }
function Objects({ call, close }: Dialog) {
  const [items, set] = useState<Record<string, Obj[]>>({}),
    [kind, choose] = useState('config'),
    [epoch, reload] = useState(0)
  const { run, note, busy } = useAction()
  useEffect(() => {
    void run(async () => set(await call('local.objects')))
  }, [call, epoch])
  return (
    <ResourcePage title="Swarm configs & secrets" onClose={() => !busy && close()} wide>
      <div className="panel col local-page">
        <small>Requires an existing Swarm manager. Secret contents cannot be retrieved.</small>
        <div className="tabs">
          {['config', 'secret'].map((t) => (
            <button key={t} className={t === kind ? 'active' : ''} onClick={() => choose(t)}>
              {t === 'secret' ? 'Secrets' : 'Configs'}
            </button>
          ))}
        </div>
        {items[kind]?.map((v) => (
          <div key={v.ID} className="row tool-item">
            <span>{v.Name}</span>
            <small>{v.CreatedAt}</small>
            <button
              onClick={() => {
                if (window.confirm('Remove ' + kind + ' ' + v.Name + '?'))
                  run(async () => {
                    await call('local.objectRemove', { kind, id: v.ID, name: v.Name, confirm: v.Name })
                    reload((n) => n + 1)
                  })
              }}
            >
              Remove
            </button>
          </div>
        ))}
        <form
          key={kind}
          onSubmit={(e) => {
            e.preventDefault()
            const form = e.currentTarget
            const args = Object.fromEntries(new FormData(form))
            run(async () => {
              await call('local.objectCreate', { kind, ...args })
              form.reset()
              reload((n) => n + 1)
            })
          }}
        >
          <label>
            Name
            <input name="name" required />
          </label>
          <label>
            Value
            <textarea rows={4} name="value" required autoComplete="off" spellCheck={false} />
          </label>
          <button disabled={busy || !items[kind]}>Create {kind}</button>
        </form>
        {note}
      </div>
    </ResourcePage>
  )
}
