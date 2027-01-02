import { tr } from './locale'
import { ResourcePage, ResourceParent } from './ResourcePage'
import { useStackNavigation } from './stackNavigation'
import { useEffect, useState, type FormEvent } from 'react'
import {
  ArrowRight,
  Box,
  Clock,
  ListChecks,
  Pencil,
  Plus,
  Pause,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wrench,
} from 'lucide-react'
import type { Call } from './Resources'
import { ago, formatDate, now, type Args } from './model'
import { Empty, IconButton, Loading, Modal } from './ui'
import './governance.css'

type Props = {
  hash?: string
  call: Call
  contexts: string[]
  context: string
  demo: boolean
  gitOnly: boolean
}
type Group = { name: string; contexts: string[] }
type Spec = {
  name: string
  container: string
  environment: string
  group: string
  restart: string
  cpus: string
  memory: string
  automatic: boolean
  interval: number
}
type Target = {
  context: string
  id: string
  state: string
  status: 'unchecked' | 'drift' | 'compliant' | 'blocked'
  changes: { field: string; from: string; to: string }[]
  proof: string
  manualOnly: boolean
  message: string
}
type Review = { spec: Spec; targets: Target[]; proof: string }
type Policy = { spec: Spec; revision: string; checked: number; targets: Target[] }
type Inventory = { policies: Policy[]; groups: Group[] }
type Operation =
  { kind: 'pause' | 'remove'; policy: Policy } | { kind: 'repair'; policy: Policy; target: Target }

const empty: Spec = {
  name: '',
  container: '',
  group: '',
  environment: '',
  restart: '',
  cpus: '',
  memory: '',
  automatic: false,
  interval: 5,
}
const statuses = { unchecked: 'Unchecked', drift: 'Drift', compliant: 'Compliant', blocked: 'Blocked' }
const errorText = (err: unknown) => (err instanceof Error ? err.message : 'Unable to load policy data.')
function example(contexts: string[]): Inventory {
  const members = contexts.slice(0, 2)
  return {
    groups: [{ name: 'Web servers', contexts: members }],
    policies: [
      {
        spec: {
          ...empty,
          name: 'web-runtime',
          group: 'Web servers',
          container: 'nginx-proxy',
          restart: 'unless-stopped',
          cpus: '0.5',
        },
        revision: 'sample',
        checked: now() - 120,
        targets: members.map((context, i) => ({
          context,
          id: i ? 'af3b04d72658' : 'fe6fc2dc1206',
          state: 'running',
          status: i ? 'compliant' : 'drift',
          changes: i
            ? []
            : [
                { field: 'Restart', from: 'no', to: 'unless-stopped' },
                { field: 'CPU cores', from: 'Unlimited', to: '0.5' },
              ],
          message: '',
          manualOnly: false,
          proof: '',
        })),
      },
    ],
  }
}

function Targets({ targets, repair }: { targets: Target[]; repair?: (t: Target) => void }) {
  return (
    <div className="gov-targets">
      {targets.map((target) => (
        <div key={target.context} className="gov-target">
          <div className="gov-identity">
            <strong>{target.context}</strong>
            {target.id && (
              <small>
                <code title={target.id}>{target.id.slice(0, 12)}</code>
                {target.state && ' · ' + target.state}
              </small>
            )}
          </div>
          <span
            className={
              'pill ' +
              (target.status === 'compliant'
                ? 'good'
                : target.status === 'blocked'
                  ? 'bad'
                  : target.status === 'drift'
                    ? 'warn'
                    : '')
            }
          >
            <i />
            {tr(statuses[target.status])}
          </span>
          <div className="gov-changes">
            {target.changes.map((change) => (
              <div key={change.field}>
                <span className="muted">{change.field}</span> {change.from} <ArrowRight />{' '}
                <strong>{change.to}</strong>
              </div>
            ))}
            {target.message && <span className="muted">{target.message}</span>}
            {target.status === 'compliant' && <span className="muted">All selected settings match.</span>}
            {target.status === 'unchecked' && (
              <span className="muted">Run a scan to check current settings.</span>
            )}
            {target.manualOnly && (
              <small>Lowering a running container’s memory requires manual review.</small>
            )}
          </div>
          {repair && target.status === 'drift' && (
            <button onClick={() => repair(target)}>
              <Wrench /> Repair
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

function Editor({
  call,
  context,
  contexts,
  gitOnly,
  groups,
  item,
  close,
  saved,
}: Props & {
  groups: Group[]
  item?: Policy
  close: () => void
  saved: (msg: string) => void
}) {
  const [form, setForm] = useState<Spec>(
    item
      ? { ...item.spec, automatic: !gitOnly && item.spec.automatic }
      : { ...empty, environment: context || contexts[0] || '' },
  )
  const [review, setReview] = useState<Review>()
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dirty, mark] = useState(false)
  const navigation = useStackNavigation(dirty || busy || !!review, busy, {
    message: 'Leaving this page discards this policy draft and preview.',
  })
  const patch = (change: Partial<Spec>) => {
    mark(true)
    setForm({ ...form, ...change })
    setError('')
  }
  const group = groups.find((g) => g.name === form.group)
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const data = { ...form, revision: item?.revision }
      if (!review) setReview(await call<Review>('governance.preview', data))
      else {
        await call('governance.save', { ...data, proof: review.proof, confirm })
        navigation.leave()
        saved(
          form.name +
            ' saved. ' +
            (form.automatic
              ? 'Automatic repairs start on a scheduled check.'
              : 'Monitoring only. Docker settings are unchanged.'),
        )
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }
  const eligible = review?.targets.every((t) => t.status !== 'blocked')
  return (
    <ResourceParent.Provider value="Governance">
      <ResourcePage
        title={review ? 'Review policy' : item ? 'Edit policy' : 'New policy'}
        wide
        onClose={() => {
          if (!busy) close()
        }}
      >
        <form className="panel pad col" onSubmit={submit}>
          {!review ? (
            <>
              <div className="form-grid">
                <label>
                  Policy name
                  <input
                    required
                    disabled={!!item || busy}
                    placeholder="web-runtime"
                    maxLength={64}
                    value={form.name}
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                </label>
                <label>
                  Container name
                  <input
                    required
                    disabled={busy}
                    placeholder="nginx-proxy"
                    value={form.container}
                    onChange={(e) => patch({ container: e.target.value })}
                  />
                </label>
                <label>
                  Scope
                  <select
                    required
                    disabled={busy}
                    value={form.group ? 'g:' + form.group : 'e:' + form.environment}
                    onChange={(e) => {
                      const key = e.target.value
                      patch(
                        key.startsWith('g:')
                          ? { group: key.slice(2), environment: '' }
                          : { group: '', environment: key.slice(2) },
                      )
                    }}
                  >
                    {form.group && !group && (
                      <option value={'g:' + form.group} disabled>
                        {form.group} (missing group)
                      </option>
                    )}
                    {form.environment && !contexts.includes(form.environment) && (
                      <option value={'e:' + form.environment} disabled>
                        {form.environment} (unavailable)
                      </option>
                    )}
                    <optgroup label="Environments">
                      {contexts.map((c) => (
                        <option key={c} value={'e:' + c}>
                          {c}
                        </option>
                      ))}
                    </optgroup>
                    {!!groups.length && (
                      <optgroup label="Environment groups">
                        {groups.map((g) => (
                          <option key={g.name} value={'g:' + g.name}>
                            {g.name} · {g.contexts.length} environments
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </label>
                <label>
                  Check interval (minutes)
                  <input
                    type="number"
                    disabled={busy}
                    min={5}
                    max={1440}
                    required
                    defaultValue={form.interval}
                    onChange={(e) => patch({ interval: Number(e.target.value) })}
                  />
                </label>
              </div>
              <div className="muted">
                Use one exact container name across{' '}
                {group ? group.contexts.join(', ') : form.environment || 'the selected environment'}. Up to
                eight environments per policy. Replacements require a new review.
              </div>
              <div className="form-grid">
                <label className="wide">
                  Restart policy
                  <select
                    disabled={busy}
                    value={form.restart}
                    onChange={(e) => patch({ restart: e.target.value })}
                  >
                    <option value="">Leave unchanged</option>
                    {['no', 'always', 'unless-stopped', 'on-failure'].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label>
                  CPU limit (cores)
                  <input
                    type="number"
                    disabled={busy}
                    min="0.01"
                    max="256"
                    step="0.001"
                    placeholder="Leave unchanged"
                    value={form.cpus}
                    onChange={(e) => patch({ cpus: e.target.value })}
                  />
                </label>
                <label>
                  Memory limit (MiB)
                  <input
                    type="number"
                    disabled={busy}
                    min="16"
                    max="1048576"
                    placeholder="Leave unchanged"
                    value={form.memory}
                    onChange={(e) => patch({ memory: e.target.value })}
                  />
                </label>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={form.automatic}
                  disabled={gitOnly || busy}
                  onChange={(e) => patch({ automatic: e.target.checked })}
                />{' '}
                Automatically repair drift on scheduled checks
              </label>
              <div className="notice">
                {gitOnly
                  ? 'Git-only mode permits monitoring. Repairs are disabled.'
                  : form.automatic
                    ? 'Automatic updates affect live resources. Tightening a running container’s memory limit always requires a manual repair.'
                    : 'Monitoring only. Previewing and saving do not change Docker settings.'}
              </div>
            </>
          ) : (
            <>
              <strong>
                {form.name} · {form.container}
              </strong>
              <div className="muted">
                Check every {form.interval} minutes · {summary(form)}
              </div>
              <Targets targets={review.targets} />
              {item && (
                <div className="muted">
                  Saving replaces the existing bindings. Check every container ID above.
                </div>
              )}
              {!eligible ? (
                <div className="error">Resolve blocked targets, then preview again.</div>
              ) : (
                <>
                  <div className="notice">
                    {form.automatic
                      ? 'Automatic repair is enabled. Scheduled checks may update every listed container. CPU limits can throttle applications. Restart policies change how containers recover. Live memory reductions require manual approval.'
                      : 'Monitoring only. Review drift and confirm each repair separately.'}
                  </div>
                  <label>
                    Type {form.name} to confirm
                    <input
                      autoComplete="off"
                      disabled={busy}
                      required
                      value={confirm}
                      onChange={(e) => setConfirm(e.target.value)}
                    />
                  </label>
                </>
              )}
            </>
          )}
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
          <div className="modal-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                if (!review) close()
                else {
                  setReview(undefined)
                  setConfirm('')
                  setError('')
                }
              }}
            >
              {review ? 'Back' : 'Cancel'}
            </button>
            <button
              type="submit"
              className="primary"
              disabled={busy || (!!review && (!eligible || confirm !== form.name))}
            >
              {busy ? 'Working…' : review ? 'Save policy' : 'Preview changes'}
            </button>
          </div>
        </form>
        {navigation.confirmation}
      </ResourcePage>
    </ResourceParent.Provider>
  )
}

function summary(s: Spec) {
  return [s.restart && 'Restart ' + s.restart, s.cpus && s.cpus + ' CPU cores', s.memory && s.memory + ' MiB']
    .filter(Boolean)
    .join(' · ')
}

function Confirmation({
  action,
  run,
  close,
  busy,
  error,
}: {
  action: Operation
  run: (op: string, args: Args, notice: string) => void
  close: () => void
  busy: boolean
  error: string
}) {
  const {
    kind,
    policy: { spec, revision },
  } = action
  const label = { repair: 'Repair drift', remove: 'Remove policy', pause: 'Pause automatic repair' }[kind]
  const [confirm, setConfirm] = useState('')
  const expected = kind === 'repair' ? spec.container : spec.name
  return (
    <Modal
      wide={kind === 'repair'}
      title={tr(label)}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (busy || confirm !== expected) return
          const extra =
            action.kind === 'repair' ? { context: action.target.context, proof: action.target.proof } : {}
          run(
            'governance.' + kind,
            { name: spec.name, revision, confirm, ...extra },
            kind === 'repair'
              ? 'Repair verified on ' + extra.context + '.'
              : kind === 'pause'
                ? 'Monitoring continues with automatic repair paused.'
                : 'Policy removed. Docker settings are unchanged.',
          )
        }}
      >
        {action.kind === 'repair' ? (
          <>
            <strong>
              {spec.container} · {spec.name}
            </strong>
            <Targets targets={[action.target]} />
            <div className="notice">
              Docker will update only the listed settings on this container. CPU limits can throttle a
              service. Lowering memory can terminate processes. Future Compose deployments may replace these
              settings.
            </div>
          </>
        ) : (
          <div className="muted">
            {kind === 'pause'
              ? 'Keep monitoring drift without automatic changes.'
              : 'Stop monitoring this workload. Existing Docker settings will remain in place.'}
          </div>
        )}
        <label>
          Type {expected} to confirm
          <input
            required
            disabled={busy}
            autoComplete="off"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </label>
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || confirm !== expected}
            className={kind === 'remove' ? 'danger' : 'primary'}
          >
            {busy ? 'Working…' : tr(label)}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Governance(props: Props) {
  const { call, demo, gitOnly, contexts } = props
  const [data, setData] = useState<Inventory>()
  const [version, setVersion] = useState(0)
  const [action, choose] = useState<Operation>()
  const base = '#/governance'
  const route = props.hash?.startsWith(base + '/') ? props.hash.slice(base.length + 1) : ''
  function edit(policy?: Policy | null) {
    location.hash =
      base +
      (policy === undefined ? '' : policy === null ? '/new' : '/edit/' + encodeURIComponent(policy.spec.name))
  }
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const [loading, setLoading] = useState(true)
  function refresh() {
    setVersion((v) => v + 1)
  }
  useEffect(() => {
    let active = true
    setLoading(true)
    const inventory = demo ? Promise.resolve(example(contexts)) : call<Inventory>('governance.list')
    inventory
      .then((result) => {
        if (active) {
          setData(result)
          setError('')
        }
      })
      .catch((e) => {
        if (active) setError(errorText(e))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [call, demo, version, contexts])
  function done(message: string) {
    setError('')
    setNotice(message)
    if (route) edit(undefined)
    choose(undefined)
    refresh()
  }
  async function run(op: string, args: Args, text: string) {
    if (pending || demo) return
    setPending(true)
    setNotice('')
    setError('')
    try {
      await call(op, args)
      done(text)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setPending(false)
    }
  }
  const busy = pending || loading
  useEffect(() => {
    if (busy || demo || action || route || !data?.policies.length || error) return
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh()
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [busy, demo, action, route, data, error])
  if (!data)
    return error ? (
      <div className="col">
        <div role="alert" className="error">
          {error}
        </div>
        <button onClick={refresh}>Retry</button>
      </div>
    ) : (
      <Loading />
    )
  if (route) {
    const item = data.policies.find((p) => 'edit/' + encodeURIComponent(p.spec.name) === route)
    if (demo || (!item && route !== 'new'))
      return (
        <div className="panel pad col">
          <p>This policy is unavailable.</p>
          <div>
            <button onClick={() => edit()}>Back to policies</button>
          </div>
        </div>
      )
    return (
      <Editor key={route} {...props} groups={data.groups} item={item} close={() => edit()} saved={done} />
    )
  }
  const targets = data.policies.flatMap((p) => p.targets)
  return (
    <div className="col">
      {demo && (
        <div className="notice">
          Sample policies · The demo is read-only. Connect Docker to preview your own workloads.
        </div>
      )}
      {gitOnly && (
        <div className="notice">
          Git-only mode limits governance to monitoring. No Docker changes will be applied.
        </div>
      )}
      {error && !action && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="notice">
          {notice}
        </div>
      )}
      <section className="panel gov-head">
        <header className="panel-head">
          <h2 className="row">
            <ShieldCheck /> Fleet policies <span className="count">{data.policies.length}</span>
          </h2>
          {!demo && (
            <div className="row">
              <IconButton label="Refresh policy results" onClick={refresh} disabled={busy}>
                <RefreshCw className={loading ? 'spin' : ''} />
              </IconButton>
              <button className="primary" disabled={busy} onClick={() => edit(null)}>
                <Plus /> New policy
              </button>
            </div>
          )}
        </header>
        {targets.length ? (
          <div className="gov-counts">
            {(['compliant', 'drift', 'blocked', 'unchecked'] as const).map((s) => (
              <div key={s}>
                <strong>{targets.filter((t) => t.status === s).length}</strong>
                <span>{tr(statuses[s])}</span>
              </div>
            ))}
          </div>
        ) : (
          <Empty>
            Monitor restart policies and resource limits for an exact container name across one environment or
            a group. Automatic repairs are off by default.
          </Empty>
        )}
      </section>
      {data.policies.map((policy) => {
        const s = policy.spec
        return (
          <section className="panel gov-card" key={s.name}>
            <header className="panel-head">
              <h2 className="row">
                <Box />
                {s.name}
              </h2>
              <div className="row">
                <span className={'pill ' + (s.automatic && !gitOnly ? 'good' : '')}>
                  {s.automatic && !gitOnly ? 'Automatic repair' : 'Monitor only'}
                </span>
                {!demo && (
                  <>
                    <button
                      disabled={busy}
                      onClick={() =>
                        run('governance.scan', { name: s.name }, 'Scan complete for ' + s.name + '.')
                      }
                    >
                      <ListChecks /> Scan now
                    </button>
                    {s.automatic && (
                      <IconButton
                        label="Pause automatic repair"
                        disabled={busy}
                        onClick={() => choose({ kind: 'pause', policy })}
                      >
                        <Pause />
                      </IconButton>
                    )}
                    <IconButton label="Edit policy" disabled={busy} onClick={() => edit(policy)}>
                      <Pencil />
                    </IconButton>
                    <IconButton
                      label="Remove policy"
                      disabled={busy}
                      onClick={() => choose({ kind: 'remove', policy })}
                    >
                      <Trash2 />
                    </IconButton>
                  </>
                )}
              </div>
            </header>
            <div className="gov-meta">
              <strong>{s.container}</strong> · {s.group ? 'Group ' + s.group : s.environment} · {summary(s)}
              <div className="row" title={formatDate(policy.checked)}>
                <Clock />
                Every {s.interval} min ·{' '}
                {policy.checked ? 'Last scan ' + ago(policy.checked) : 'Awaiting scan'}
              </div>
            </div>
            <Targets
              targets={policy.targets}
              repair={
                demo || gitOnly || busy
                  ? undefined
                  : (target) => {
                      setError('')
                      choose({ kind: 'repair', policy, target })
                    }
              }
            />
          </section>
        )
      })}
      {action && (
        <Confirmation
          action={action}
          close={() => {
            choose(undefined)
            setError('')
          }}
          busy={pending}
          error={error}
          run={run}
        />
      )}
    </div>
  )
}
