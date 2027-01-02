import { useState, useRef, useEffect, type ReactNode } from 'react'
import { Layers, ArrowLeft, FolderOpen, Server, Star, Heart, ShieldCheck, Database } from 'lucide-react'
import type { Call } from './Resources'
import type { Snapshot, Session } from './model'
import { tr } from './locale'
import { decodeText, type Page } from './FileTools'
import { usePreference, toggle } from './ListViews'
import {
  installApp,
  installBlock,
  quickApps,
  profiles,
  versionChoices,
  type QuickSettings,
  type EditorDraft,
  type Installation,
} from './quickInstall'
import { type BuiltIn, appStores, companionImages } from './stackCatalog'
import { databaseTargets, type DatabaseSettings } from './quickConnections'
import { planGroup, checkUpdate, portableTemplate } from './AppPro'
import { resourceHash } from './resourceRoutes'
import './AppPro.css'

export type Likes = Record<string, { favorite?: boolean; stars?: number }>
export function AppScore({ app, likes, save }: { app: string; likes: Likes; save: (l: Likes) => void }) {
  const item = likes[app] || {}
  return (
    <div className="qa-score">
      <button
        type="button"
        aria-label={tr(item.favorite ? 'Remove favorite' : 'Add favorite') + ' · ' + app}
        title={item.favorite ? 'Remove favorite' : 'Add favorite'}
        aria-pressed={!!item.favorite}
        onClick={() => save({ ...likes, [app]: { ...item, favorite: !item.favorite } })}
      >
        <Heart fill={item.favorite ? 'currentColor' : 'none'} />
      </button>
      <label>
        <Star fill={item.stars ? 'currentColor' : 'none'} />
        <select
          aria-label={tr('My rating') + ' · ' + app}
          value={item.stars || 0}
          onChange={(e) => save({ ...likes, [app]: { ...item, stars: Number(e.target.value) } })}
        >
          <option value={0}>Rate</option>
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n} / 5
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
type Props = {
  data: Snapshot
  call: Call
  session: Session
  context: string
  connected: boolean
  refresh: () => Promise<void>
  editStack: (d: EditorDraft) => void
  close: () => void
  scope: string
}
function Return({ close }: { close: () => void }) {
  return (
    <button type="button" className="link" onClick={close}>
      <ArrowLeft />
      All apps
    </button>
  )
}
// Keep only counters here. The original controller call and generated secrets
// stay local to the running job. Navigation between pages leaves the queue alive.
const queues = new Map<string, { count: number; total: number; stop: boolean }>()
const updateQueue = () => window.dispatchEvent(new Event('zentauri-app-queue'))
export function Group({ data, call, session, close, context, connected, refresh, scope }: Props) {
  const [saved, persist] = usePreference<{ title: string; items: string[] }[]>(scope + ':groups', [])
  const [items, set] = useState<string[]>([])
  const [title, name] = useState('')
  const [prefix, setPrefix] = useState('')
  const [volume, setVolume] = useState(false)
  const [query, filter] = useState('')
  const [issue, warn] = useState('')
  const [busy, work] = useState(false)
  const [progress, report] = useState('')
  const [completed, finish] = useState<string[]>([])
  const [review, check] = useState<ReturnType<typeof planGroup>>()
  const active = useRef(false)
  const [, redraw] = useState(0)
  const queue = queues.get(scope)
  useEffect(() => {
    active.current = true
    const render = () => redraw((n) => n + 1)
    window.addEventListener('zentauri-app-queue', render)
    return () => {
      active.current = false
      window.removeEventListener('zentauri-app-queue', render)
    }
  }, [])
  const blocked = installBlock(session, connected, data)
  async function run(deploy = false) {
    if (busy || blocked || queues.has(scope)) return
    const job = { count: 0, total: items.length, stop: false }
    if (deploy) {
      queues.set(scope, job)
      updateQueue()
    }
    work(true)
    warn('')
    report('')
    try {
      const listeners =
        context === 'default' && session.packaged ? await call<number[]>('storage.appPorts') : []
      const plan = planGroup(items, data, session.limits, listeners, prefix.trim(), volume)
      if (!deploy || JSON.stringify(plan) !== JSON.stringify(review)) {
        check(plan)
        if (deploy) warn(tr('Ports or stack names changed. Review again.'))
        return
      }
      for (const { app, settings } of plan) {
        if (job.stop) break
        report(tr('Checking') + ' ' + app.name + '…')
        await installApp(call, app, settings, data, () => {
          report(tr('Installing') + ' ' + app.name + '…')
        })
        job.count++
        updateQueue()
        finish((done) => [...done, settings.name])
        set((prev) => prev.filter((item) => item !== app.name))
      }
      check(undefined)
      report(tr(job.count === job.total ? 'Group deployed.' : 'Queue stopped.'))
    } catch (e) {
      warn((e as Error).message)
      report('')
      check(undefined)
    } finally {
      if (deploy) {
        queues.delete(scope)
        updateQueue()
        if (active.current) await refresh().catch(() => {})
      }
      work(false)
    }
  }
  return (
    <div className="quick-apps">
      <Return close={close} />
      <section className="panel pad col qa-pro">
        <h2>
          <Layers />
          App groups
        </h2>
        <p>
          Deploy two to eight apps as independent local stacks. Each gets its own storage and credentials.
          Groups are saved in this browser.
        </p>
        {queue && (
          <div className="qa-check">
            <strong>
              {queue.count}/{queue.total} · {tr('App groups')}
            </strong>
            <button
              disabled={queue.stop}
              onClick={() => {
                queue.stop = true
                updateQueue()
              }}
            >
              Stop after current app
            </button>
          </div>
        )}
        {!queue && saved.length > 0 && (
          <div className="qa-groups">
            {saved.map((group) => (
              <div key={group.title}>
                <button
                  disabled={busy}
                  onClick={() => {
                    set(group.items)
                    name(group.title)
                    check(undefined)
                    filter('')
                  }}
                >
                  {group.title} · {group.items.length}
                </button>
                <button disabled={busy} onClick={() => persist(saved.filter((g) => g.title !== group.title))}>
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
        {!queue && !review && (
          <>
            <div className="form-grid">
              <label>
                Find an app
                <input value={query} onChange={(e) => filter(e.target.value)} />
              </label>
              <label>
                Group name
                <input value={title} maxLength={48} onChange={(e) => name(e.target.value)} />
              </label>
              <label>
                Stack prefix (optional)
                <input value={prefix} maxLength={31} onChange={(e) => setPrefix(e.target.value)} />
              </label>
              <label>
                Storage
                <select
                  value={volume ? 'volume' : 'folder'}
                  onChange={(e) => setVolume(e.target.value === 'volume')}
                >
                  <option value="folder">Zentauri app directory</option>
                  <option value="volume">Docker volume</option>
                </select>
              </label>
            </div>
            <div className="qa-group-pick">
              {quickApps
                .filter((a) => a.name.toLowerCase().includes(query.toLowerCase()))
                .map((app) => (
                  <label className="check" key={app.name}>
                    <input
                      type="checkbox"
                      checked={items.includes(app.name)}
                      disabled={busy || (!items.includes(app.name) && items.length >= 8)}
                      onChange={() => set(toggle(items, app.name))}
                    />
                    {app.name}
                  </label>
                ))}
            </div>
            <div className="qa-shortcuts">
              <span>
                {items.length}/8 · {items.join(', ')}
              </span>
              <button
                disabled={
                  busy || !title.trim() || items.length < 2 || saved.some((g) => g.title === title.trim())
                }
                onClick={() => {
                  persist([...saved, { title: title.trim(), items }])
                  name('')
                }}
              >
                Save group
              </button>
              <button
                className="primary"
                disabled={busy || !!blocked || items.length < 2}
                onClick={() => void run()}
              >
                Review group
              </button>
            </div>
          </>
        )}
        {review && (
          <>
            <h3>Deployment order</h3>
            {review.map(({ app, settings }, i) => (
              <div className="qa-check" key={app.name}>
                <strong>
                  {i + 1} · {app.name}
                </strong>
                <code>
                  {app.image} · 127.0.0.1:{settings.port}
                </code>
                <code>
                  {!appStores(app).length
                    ? tr('No persistent storage')
                    : volume
                      ? tr('Docker volume') + ' · ' + settings.name
                      : '/srv/zentauri/apps/' + settings.name}
                </code>
                {Object.values(companionImages(app, settings.tag)).map((image) => (
                  <code key={image}>{image}</code>
                ))}
              </div>
            ))}
            <p>
              Each stack passes a separate Compose review. You can switch pages. Keep this browser tab open. A
              failure keeps completed stacks. Find generated credentials in each stack’s .env file.
            </p>
            <div className="qa-shortcuts">
              <button disabled={busy} onClick={() => check(undefined)}>
                Back
              </button>
              <button className="primary" disabled={busy || !!blocked} onClick={() => void run(true)}>
                Deploy group
              </button>
            </div>
          </>
        )}
        {blocked && <div className="notice">{tr(blocked)}</div>}
        {progress && <p role="status">{progress}</p>}
        {issue && (
          <div className="error" role="alert">
            {issue}
          </div>
        )}
        {completed.map((name) => (
          <a key={name} href={resourceHash({ op: 'stack', name })}>
            {name} · {tr('Manage stack')}
          </a>
        ))}
      </section>
    </div>
  )
}

export function Import({ call, context, data, editStack, close, connected, session }: Props) {
  const [mode, show] = useState<'container' | 'host'>('container')
  const [id, pick] = useState('')
  const [name, rename] = useState('')
  const [dir, jump] = useState('')
  const [files, list] = useState<Page>()
  const [error, warn] = useState('')
  const [yaml, edit] = useState('')
  const [busy, work] = useState(false)
  const [agreed, agree] = useState(false)
  const [saved, report] = useState('')
  const blocked = installBlock(session, connected, data)
  async function run(task: () => Promise<void>) {
    if (busy || blocked) return
    work(true)
    warn('')
    report('')
    try {
      await task()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  function clear() {
    edit('')
    rename('')
    agree(false)
    warn('')
    report('')
  }
  async function browse(path: string, cursor = '') {
    await run(async () => {
      const page = await call<Page>('studio.host', { task: 'list', path, cursor })
      list(page)
      jump(path)
    })
  }
  return (
    <div className="quick-apps">
      <Return close={close} />
      <section className="panel pad col qa-pro">
        <h2>Import configuration</h2>
        {blocked && <div className="notice">{tr(blocked)}</div>}
        <div className="qa-shortcuts">
          <button
            disabled={busy}
            aria-pressed={mode === 'container'}
            onClick={() => {
              clear()
              show('container')
            }}
          >
            <Server />
            From container
          </button>
          {context === 'default' && (
            <button
              disabled={busy || !!blocked}
              aria-pressed={mode === 'host'}
              onClick={() => {
                clear()
                show('host')
                void browse('')
              }}
            >
              <FolderOpen />
              From host
            </button>
          )}
        </div>
        {mode === 'container' ? (
          <>
            <p>
              Generate a reusable template from a Docker container. Secrets and commands become placeholders.
              Host folders, published ports, networks, devices and elevated privileges are excluded.
            </p>
            <label>
              Container
              <select
                value={id}
                disabled={busy}
                onChange={(e) => {
                  clear()
                  pick(e.target.value)
                }}
              >
                <option value="">Select a container</option>
                {data.containers
                  .filter((c) => !c.protected)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.image}
                    </option>
                  ))}
              </select>
            </label>
            <div>
              <button
                disabled={busy || !!blocked || !id}
                onClick={() =>
                  run(async () => {
                    const result = await call<{ yaml: string }>('workload.compose', { ids: [id] })
                    edit(portableTemplate(result.yaml))
                    rename('app-template')
                    agree(false)
                  })
                }
              >
                Generate template
              </button>
            </div>
          </>
        ) : (
          <>
            <p>
              Choose Compose YAML inside the read-only project directory configured with ZENTAURI_BROWSE_ROOT.
              Only the selected file is copied. Replace relative paths and provide environment values in the
              editor.
            </p>
            <code>/{dir}</code>
            <div className="qa-tools-list">
              {dir && (
                <button
                  disabled={busy}
                  onClick={() => {
                    clear()
                    void browse(dir.split('/').slice(0, -1).join('/'))
                  }}
                >
                  ..
                </button>
              )}
              {files?.entries
                .filter((e) => e.kind === 'folder' || (e.kind === 'file' && /\.ya?ml$/i.test(e.name)))
                .map((e) => {
                  const path = [dir, e.name].filter(Boolean).join('/')
                  return (
                    <button
                      key={e.name}
                      disabled={busy}
                      onClick={() => {
                        clear()
                        if (e.kind === 'folder') {
                          void browse(path)
                          return
                        }
                        void run(async () => {
                          const text = decodeText(
                            (
                              await call<{ data: string }>('studio.host', {
                                task: 'read',
                                path,
                                revision: e.revision,
                              })
                            ).data,
                          )
                          edit(text)
                          rename('imported-app')
                        })
                      }}
                    >
                      {e.kind === 'folder' ? <FolderOpen /> : null}
                      {e.name}
                    </button>
                  )
                })}
              {files?.next && (
                <button disabled={busy} onClick={() => void browse(dir, files.next)}>
                  Next
                </button>
              )}
              {!files?.next &&
                files &&
                !files.entries.some((e) => e.kind === 'folder' || /\.ya?ml$/i.test(e.name)) && (
                  <p>No Compose files in this folder.</p>
                )}
            </div>
          </>
        )}
        {yaml !== '' && (
          <>
            <label>
              {mode === 'container' ? 'Template name' : 'Stack name'}
              <input value={name} maxLength={63} onChange={(e) => rename(e.target.value)} />
            </label>
            <label>
              Compose YAML
              <textarea
                rows={12}
                spellCheck={false}
                value={yaml}
                onChange={(e) => {
                  edit(e.target.value)
                  agree(false)
                }}
              />
            </label>
            <label className="check">
              <input type="checkbox" checked={agreed} onChange={(e) => agree(e.target.checked)} />I reviewed
              paths and permissions and removed sensitive values.
            </label>
            <div className="qa-shortcuts">
              {mode === 'container' && (
                <button
                  disabled={busy || !!blocked || !name || !agreed}
                  onClick={() =>
                    run(async () => {
                      await call('deploy.templateSave', { name, yaml, overrides: [] })
                      clear()
                      report(tr('Template saved.'))
                    })
                  }
                >
                  Save template
                </button>
              )}
              <button
                className="primary"
                disabled={busy || !!blocked || !name || !agreed}
                onClick={() => editStack({ name, yaml, env: '' })}
              >
                Stack editor
              </button>
            </div>
          </>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {saved && <p role="status">{saved}</p>}
      </section>
    </div>
  )
}

export function Compatibility({ entry, data }: { entry: Installation; data: Snapshot }) {
  const app = quickApps.find((item) => item.name === entry.app)
  const [tag, change] = useState(app?.image.split(':')[1] || '')
  const result = checkUpdate(entry, tag)
  if (!app) return null
  return (
    <section className="qa-pro">
      <h3>
        <ShieldCheck />
        Update compatibility
      </h3>
      <label>
        Candidate image tag
        <input value={tag} onChange={(e) => change(e.target.value)} list={'versions-' + entry.name} />
      </label>
      <datalist id={'versions-' + entry.name}>
        {versionChoices(app, data).map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
      {result.length ? (
        result.map((s) => (
          <p className="qa-warning" key={s}>
            {tr(s)}
          </p>
        ))
      ) : (
        <p>No major version change detected.</p>
      )}
      <small>
        Local tag and dependency comparison only. Confirm registry availability and migration requirements
        before upgrading.
      </small>
    </section>
  )
}

export function Guided({ app, settings, data }: { app: BuiltIn; settings: QuickSettings; data: Snapshot }) {
  const deps = Object.entries(companionImages(app, settings.tag)).filter(
    ([s]) => !settings.database || s !== 'database',
  )
  const [step, advance] = useState(0)
  const suggestions = profiles[app.name].memory
  const low =
    suggestions > data.host.memory / 1048576 || (!!settings.memory && Number(settings.memory) < suggestions)
  if (
    ![
      'Immich',
      'WordPress',
      'Nextcloud',
      'Jellyfin',
      'Grafana',
      'Gitea',
      'Home Assistant',
      'Vaultwarden',
    ].includes(app.name)
  )
    return null
  const db = settings.database
    ? databaseTargets(app, data).find((t) => t.id === settings.database?.target)
    : undefined
  return (
    <section className="qa-guide">
      <div className="qa-shortcuts">
        {['Prerequisites', 'Storage plan', 'First launch'].map((name, i) => (
          <button type="button" aria-pressed={i === step} key={name} onClick={() => advance(i)}>
            {i + 1} · {tr(name)}
          </button>
        ))}
      </div>
      {step === 0 ? (
        <>
          <p>Suggested memory · {suggestions} MiB</p>
          {low && (
            <p className="qa-warning">Available memory or your selected limit is below the suggestion.</p>
          )}
          {db && (
            <p>
              {db.host} · {db.network} · {db.postgres ? 'PostgreSQL' : 'MySQL / MariaDB'}
            </p>
          )}
          {deps.map(([name, image]) => (
            <p key={name}>
              {name} · {image} · {data.images.some((i) => i.name === image) ? 'Cached' : 'Pull required'}
            </p>
          ))}
          <p>{settings.address === '127.0.0.1' ? 'Local access only' : 'Network access enabled'}</p>
        </>
      ) : step === 1 ? (
        <>
          {appStores(app)
            .filter((m) => !settings.database || m.service !== 'database')
            .map((m) => (
              <p key={m.leaf}>
                {m.service} · {m.leaf} → {m.target}
              </p>
            ))}
          <p>Back up these locations together before changing versions.</p>
        </>
      ) : (
        <p>
          {settings.database
            ? 'Complete setup with your dedicated database account.'
            : tr(profiles[app.name].hint)}
        </p>
      )}
      {step < 2 && (
        <button type="button" className="link" onClick={() => advance(step + 1)}>
          Next
        </button>
      )}
    </section>
  )
}

type DbReview = { name: string; user: string; state: 'empty' | 'ready'; password?: string }
export function DbSetup({
  call,
  app,
  settings,
  data,
  change,
  passwordControl,
}: {
  call: Call
  app: BuiltIn
  settings: QuickSettings
  data: Snapshot
  change: (v: DatabaseSettings) => void
  passwordControl: ReactNode
}) {
  const value = settings.database
  const row = databaseTargets(app, data).find((t) => t.id === value?.target)
  const [review, set] = useState<DbReview>()
  const [confirm, type] = useState('')
  const [busy, work] = useState(false)
  const [error, warn] = useState('')
  const [done, finish] = useState(false)
  if (!row || !value || row.image === 'mysql') return null
  const target = row,
    db = value
  async function run(action: 'check' | 'create' | 'rotate') {
    if (busy) return
    work(true)
    warn('')
    try {
      const reply = await call<DbReview>('storage.appDatabase', {
        action,
        app: app.name,
        project: settings.name,
        container: target.id.split(':')[0],
        host: target.host,
        network: target.network,
        expected: review?.name,
        confirm,
      })
      if (action === 'check') {
        set(reply)
        return
      }
      if (!reply.password) throw Error('Missing account response.')
      change({ target: db.target, user: reply.user, name: reply.name, password: reply.password })
      finish(true)
      set(undefined)
      type('')
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  return (
    <section className="qa-guide">
      <h3>
        <Database />
        Managed database account
      </h3>
      <p>
        For local App Store database stacks. Assign one database and login to this app and stack name. Manual
        credentials above still work for external databases.
      </p>
      {done ? (
        <>
          <p role="status">
            Credentials filled. Save the stack to keep them. The database survives cancelled installations.
          </p>
          {passwordControl}
        </>
      ) : !review ? (
        <div>
          <button type="button" disabled={busy} onClick={() => run('check')}>
            Check database
          </button>
        </div>
      ) : (
        <>
          <code>
            {row.host} · {review.name}
          </code>
          <p>
            {review.state === 'empty'
              ? 'Create a new database and user now. Removing the app will keep this data.'
              : 'This account already exists. Rotating its password interrupts existing clients. Update their credentials separately.'}
          </p>
          <label>
            Type {settings.name} to confirm
            <input
              autoComplete="off"
              value={confirm}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault()
              }}
              onChange={(e) => type(e.target.value)}
            />
          </label>
          <div>
            <button
              type="button"
              disabled={busy || confirm !== settings.name}
              onClick={() => run(review.state === 'empty' ? 'create' : 'rotate')}
            >
              {review.state === 'empty' ? 'Create database and user' : 'Rotate password'}
            </button>
          </div>
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
