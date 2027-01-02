import { imageChange, localImage, reference, tagged } from './imageReferences'
import { resourceHash } from './resourceRoutes'
import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  CalendarClock,
  CheckCircle,
  Clock,
  CloudDownload,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  ScanSearch,
} from 'lucide-react'
import type { Call, Open } from './Resources'
import { ago, formatDate, now, type Container, type Snapshot } from './model'
import { AppIcon, Empty, IconButton, SearchBox, Select, Status } from './ui'
import { UpdateLab } from './UpdateLab'
import { ControllerUpdate } from './ControllerUpdate'
import './updates.css'

type Props = {
  data: Snapshot
  call: Call
  open: Open
  demo: boolean
  advanced?: boolean
  controller?: boolean
}
type Check = {
  time: number
  error: string | null
  local: string | null
  remote: string | null
  update: boolean
}
type Settings = {
  revision: string
  tags: string[]
  hours: number
  next: number | null
  last: number | null
  notify: boolean
  checks: Record<string, Check>
}
const initial: Settings = {
  revision: '',
  tags: [],
  hours: 0,
  next: null,
  last: null,
  notify: false,
  checks: {},
}
const filters = ['All tags', 'Changed', 'Current', 'Failed', 'Unchecked', 'Monitored']
const maxTags = 32
function status(info?: Check) {
  return !info ? 'Unchecked' : info.error ? 'Failed' : info.update ? 'Changed' : 'Current'
}
function eligible(c: Container) {
  return (
    !c.stack &&
    !c.swarmService &&
    !c.swarmStack &&
    !c.protected &&
    !c.oneOff &&
    ['running', 'created', 'exited'].includes(c.state) &&
    !/^zentauri-(stage|rollback)-/.test(c.name)
  )
}
function digest(text: string | null) {
  return text?.replace(/^sha256:/, '').slice(0, 12)
}
function toggle(values: string[], value: string) {
  return values.includes(value) ? values.filter((v) => v !== value) : [...values, value]
}
function examples(tags: string[], prior: Settings): Settings {
  const checks = { ...prior.checks }
  for (const name of tags) {
    const changed = name.includes('nginx') || name.includes('redis')
    checks[name] = {
      time: now(),
      local: 'Sample local',
      remote: changed ? 'Sample new' : 'Sample local',
      error: null,
      update: changed,
    }
  }
  return { ...prior, checks }
}

export function Updates({ data, call, open, demo, advanced, controller }: Props) {
  const [results, set] = useState<Settings>(initial)
  const [ready, loaded] = useState(demo)
  const [busy, work] = useState(false)
  const [error, warn] = useState('')
  const [feedback, note] = useState('')
  const [selected, select] = useState<string[]>([])
  const [hours, interval] = useState('24')
  const [notify, alerts] = useState(false)
  const [filter, show] = useState(filters[0])
  const [query, search] = useState('')
  const [chosen, pick] = useState<string[]>([])
  const target = new URLSearchParams(location.hash.split('?')[1])
  const requested = target.get('stack') || target.get('container')
  const relevant = data.containers.filter(
    (c) => !requested || (target.has('stack') ? c.stack === requested : c.id === requested),
  )
  const [changedOnly, limit] = useState(false)
  const [config, configure] = useState(false)
  const local = useMemo(() => new Set(data.images.map((i) => i.name).filter(tagged)), [data.images])
  const tags = Array.from(new Set([...local, ...results.tags])).sort()
  const matching = tags.filter(
    (t) =>
      t.toLowerCase().includes(query.trim().toLowerCase()) &&
      (filter === 'All tags' ||
        (filter === 'Monitored'
          ? results.hours > 0 && results.tags.includes(t)
          : status(results.checks[t]) === filter)),
  )
  const checks = new Map([...local].map((tag) => [reference(tag), results.checks[tag]]))
  const sources = useMemo(() => new Map(data.containers.map((c) => [c.id, localImage(c, data)])), [data])
  const changeFor = (c: Container) => imageChange(c, sources.get(c.id)?.id)
  const candidates = data.containers
    .filter(eligible)
    .filter((c) => !changedOnly || checks.get(reference(c.imageRef || c.image))?.update || changeFor(c))
  const ids = candidates.filter((c) => chosen.includes(c.id)).map((c) => c.id)
  const running = results.hours > 0
  const colors: Record<string, string> = { Changed: 'info', Current: 'good', Failed: 'bad', Unchecked: '' }

  async function run(task: () => Promise<void>) {
    if (busy) return
    work(true)
    warn('')
    note('')
    try {
      await task()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  function apply(next: Settings) {
    set(next)
    select(next.tags)
    interval(String(next.hours || 24))
    alerts(next.notify)
    loaded(true)
  }
  function load() {
    return run(async () => apply(demo ? results : await call<Settings>('updates.status')))
  }
  useEffect(() => {
    void load()
  }, [])
  async function save(enable: boolean) {
    await run(async () => {
      const settings = {
        revision: results.revision,
        hours: enable ? Number(hours) : 0,
        tags: enable ? selected : [],
        notify: enable && notify,
      }
      const next = demo
        ? { ...results, ...settings, next: enable ? now() + 60 : null }
        : await call<Settings>('updates.save', settings)
      apply(next)
      configure(false)
      note(
        enable
          ? 'Monitor saved. The first run is due on the next scheduler check.'
          : 'Scheduled checks disabled. Previous results are retained.',
      )
    })
  }
  function scan(tags: string[]) {
    void run(async () => {
      const next = demo ? examples(tags, results) : await call<Settings>('updates.scan', { tags })
      if (next.revision !== results.revision) {
        apply(next)
        note('Monitor settings were changed elsewhere. The latest settings are shown.')
      } else {
        set(next)
        note('Checked ' + tags.length + ' tag' + (tags.length === 1 ? '' : 's') + '. No images were pulled.')
      }
    })
  }
  const summaries = [
    ['Changed', CloudDownload],
    ['Current', CheckCircle],
    ['Failed', AlertCircle],
    ['Unchecked', Clock],
  ] as const
  const unselected = matching.filter((t) => !selected.includes(t) && local.has(t))
  const readonly = !advanced || demo

  return (
    <div className="col update-center">
      {controller && <ControllerUpdate call={call} />}
      {controller&&advanced&&!demo&&<UpdateLab call={call} data={data}/>}
      {demo && (
        <p className="notice">
          Demo checks are simulated. Connect Docker to schedule registry comparisons and update containers.
        </p>
      )}
      <details
        className="panel version-report"
        open={!!requested || relevant.some((c) => changeFor(c)?.kind === 'warn')}
      >
        <summary>Container versions · {relevant.length}</summary>
        <div className="version-caption">
          <span>Pulling an image changes the local tag. Running containers keep their original image.</span>
          {requested && (
            <a className="action-link" href="#/update-center">
              Show all containers
            </a>
          )}
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {['Container', 'Container image', 'Local tag', 'Registry digest', 'Next action'].map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {relevant.map((c) => {
                const local = sources.get(c.id),
                  check = checks.get(reference(c.imageRef || c.image)),
                  change = changeFor(c)
                return (
                  <tr key={c.id}>
                    <td>
                      <a className="container-stack" href={resourceHash({ op: 'detail', container: c })}>
                        {c.name}
                      </a>
                    </td>
                    <td title={c.imageId}>{digest(c.imageId || null)}</td>
                    <td title={local?.id}>{digest(local?.id || null)}</td>
                    <td title={check?.remote || ''}>
                      {check?.remote ? digest(check.remote) : status(check)}
                    </td>
                    <td>
                      <div className="version-actions">
                        {change ? (
                          <span className={'pill ' + change.kind} title={change.note}>
                            {change.text}
                          </span>
                        ) : !local || !c.imageId ? (
                          'Unknown'
                        ) : check?.update ? (
                          'Tag changed'
                        ) : (
                          'Matches local'
                        )}
                        {c.protected ? (
                          change &&
                          c.service === 'zentauri' && (
                            <a className="action-link" href="#/docs/updates">
                              Update guide
                            </a>
                          )
                        ) : c.stack ? (
                          <a className="action-link" href={resourceHash({ op: 'stack', name: c.stack })}>
                            Manage stack
                          </a>
                        ) : change && eligible(c) && advanced ? (
                          <button onClick={() => open({ op: 'workload.edit', container: c })}>Review</button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </details>
      <div className="update-summary">
        {summaries.map(([key, Icon]) => (
          <button
            key={key}
            aria-pressed={filter === key}
            className={'panel ' + colors[key]}
            onClick={() => show(filter === key ? filters[0] : key)}
          >
            <Icon />
            <span>{key}</span>
            <b>{tags.filter((t) => status(results.checks[t]) === key).length}</b>
          </button>
        ))}
      </div>
      <section className="panel update-monitor">
        <div className="update-row">
          <h2>
            <CalendarClock />
            Image monitor
          </h2>
          <span className={'pill ' + (running ? 'good' : '')}>
            {ready ? (running ? 'Every ' + results.hours + 'h' : 'Off') : 'Loading'}
          </span>
          {running && (
            <small>
              {results.tags.length} monitored · Next check {formatDate(results.next || 0)}
            </small>
          )}
          <button className="push" disabled={busy || !ready} onClick={() => configure(!config)}>
            {config ? 'Close settings' : 'Monitor settings'}
          </button>
          <IconButton label="Reload saved settings and results" disabled={busy} onClick={load}>
            <RefreshCw />
          </IconButton>
        </div>
        {config && (
          <form
            className="monitor-config"
            onSubmit={(e) => {
              e.preventDefault()
              void save(true)
            }}
          >
            <p className="muted">
              Saving replaces the monitored list with the selected tags below. The server checks only those
              tags. Checks never update containers automatically.
            </p>
            <div className="update-row">
              <label>
                Every (hours)
                <input
                  type="number"
                  value={hours}
                  onChange={(e) => interval(e.target.value)}
                  min={1}
                  max={168}
                  required
                />
              </label>
              <label className="check">
                <input type="checkbox" checked={notify} onChange={() => alerts(!notify)} />
                Notify on changes via configured integrations
              </label>
            </div>
            <div className="update-row">
              <button
                className="primary"
                disabled={busy || !selected.length || selected.some((t) => !local.has(t))}
              >
                Monitor {selected.length} selected
              </button>
              {running && (
                <button type="button" disabled={busy} onClick={() => save(false)}>
                  Disable monitor
                </button>
              )}
              {results.last && <small>Last scheduled run {formatDate(results.last)}</small>}
            </div>
            {selected.some((t) => !local.has(t)) && (
              <small>Clear missing tags before saving or disable the monitor.</small>
            )}
          </form>
        )}
      </section>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {feedback && (
        <div className="notice" role="status">
          {feedback}
        </div>
      )}
      <section className="panel">
        <div className="update-row panel-head">
          <SearchBox placeholder="Find an image tag…" value={query} change={search} />
          <Select label="Check status" value={filter} options={filters} change={show} />
          <button
            className="primary push"
            disabled={busy || !selected.length || !ready}
            onClick={() => scan(selected)}
          >
            {busy ? <LoaderCircle className="spin" /> : <ScanSearch />}Check selected ({selected.length})
          </button>
        </div>
        <div className="update-row update-header">
          <button
            className="link"
            disabled={!ready || busy || !unselected.length || selected.length >= maxTags}
            onClick={() => select([...selected, ...unselected].slice(0, maxTags))}
          >
            Select visible
          </button>
          <button className="link" disabled={!selected.length || busy} onClick={() => select([])}>
            Clear
          </button>
          <small>Up to 32 tags · Checks contact their registries</small>
        </div>
        <div className="update-list">
          {matching.map((tag) => {
            const info = results.checks[tag]
            const result = status(info)
            const monitored = running && results.tags.includes(tag)
            return (
              <div className="tag-row" key={tag}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={selected.includes(tag)}
                    disabled={
                      busy ||
                      !ready ||
                      (!selected.includes(tag) && (!local.has(tag) || selected.length >= maxTags))
                    }
                    onChange={() => select(toggle(selected, tag))}
                  />
                  <AppIcon image={tag} />
                  <span>
                    {tag}
                    <small className={monitored || !local.has(tag) ? undefined : 'mobile-date'}>
                      {!local.has(tag)
                        ? 'Missing locally'
                        : monitored
                          ? 'Monitored'
                          : info
                            ? 'Last check ' + ago(info.time)
                            : 'Manual'}
                    </small>
                  </span>
                </label>
                <div className="tag-result">
                  <span className={'pill ' + colors[result]}>{result}</span>
                  {info &&
                    (info.error ? (
                      <small>{info.error}</small>
                    ) : (
                      <code title={'Local ' + info.local + ' · Registry ' + info.remote}>
                        {info.update ? digest(info.local) + ' → ' : ''}
                        {digest(info.remote)}
                      </code>
                    ))}
                </div>
                <small title={formatDate(info?.time || 0)}>{info ? ago(info.time) : '—'}</small>
                <IconButton
                  label={'Check ' + tag}
                  disabled={busy || !ready || !local.has(tag)}
                  onClick={() => scan([tag])}
                >
                  <ScanSearch />
                </IconButton>
              </div>
            )
          })}
          {!matching.length && (
            <Empty>
              {tags.length ? 'No matching tags' : 'No repository tags available. Pull a tagged image first.'}
            </Empty>
          )}
        </div>
      </section>
      <section className="panel">
        <div className="update-row panel-head">
          <h2>Standalone containers</h2>
          <label className="check">
            <input
              type="checkbox"
              checked={changedOnly}
              onChange={() => {
                limit(!changedOnly)
                pick([])
              }}
            />
            Changed tags only
          </label>
          {!readonly && (
            <div className="update-row push">
              <button disabled={!ids.length} onClick={() => open({ op: 'workload.rollback', ids })}>
                <RotateCcw />
                Rollback
              </button>
              <button
                className="primary"
                disabled={!ids.length}
                onClick={() => open({ op: 'workload.update', ids })}
              >
                <CloudDownload />
                Update ({ids.length})
              </button>
            </div>
          )}
        </div>
        <p className="update-header muted">
          {readonly
            ? 'Container changes require an unrestricted live environment. '
            : 'Select up to eight containers for review. '}
          Checks compare local and remote tags. A container may still use an older image even when a tag is
          current. Manage Compose and Swarm through their project.
        </p>
        <div className="update-list">
          {candidates.map((c) => (
            <label key={c.id} className="check candidate">
              {!readonly && (
                <input
                  type="checkbox"
                  checked={ids.includes(c.id)}
                  disabled={ids.length >= 8 && !ids.includes(c.id)}
                  onChange={() => pick(toggle(ids, c.id))}
                />
              )}
              <AppIcon image={c.image} />
              <span>
                {c.name}
                <small>
                  {c.image} · {status(checks.get(reference(c.imageRef || c.image)))}
                </small>
              </span>
              <Status state={c.state} />
            </label>
          ))}
          {!candidates.length && <Empty>No matching standalone containers</Empty>}
        </div>
      </section>
    </div>
  )
}
