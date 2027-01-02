import { useEffect, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Boxes,
  Clock,
  Download,
  GitBranch,
  GripVertical,
  History,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react'
import type { Call } from './Resources'
import { formatDate, type Snapshot } from './model'
import {
  conditions,
  actions,
  triggers,
  step,
  reference,
  move,
  template,
  type Condition,
  type Plan,
  type Step,
} from './automationStudio'
import './automation-studio.css'

type Run = {
  at: number
  status: string
  steps: {
    action: Step['action']
    status: string
    attempt: number
    timeout: number
    elapsed: number
    reason?: string
  }[]
}
type Flow = {
  key: string
  id: string
  name: string
  enabled: boolean
  plan: Plan
  state: string
  history: Run[]
}
type List = { flows: Flow[]; paused: boolean }
type Preview = {
  target: string
  id: string
  count?: number
  state: string
  reason: string
  idle?: number
  fire: boolean
  trace: { path: string; kind: Condition['kind']; result: string }[]
  steps: { action: Step['action']; result: string }[]
}

function options(items: Record<string, string>) {
  return Object.entries(items).map(([v, label]) => (
    <option key={v} value={v}>
      {label}
    </option>
  ))
}
function Rule({
  value,
  onChange,
  remove,
  depth = 0,
}: {
  value: Condition
  onChange: (v: Condition) => void
  remove?: () => void
  depth?: number
}) {
  const group = value.kind === 'all' || value.kind === 'any'
  const set = (children: Condition[]) => onChange({ ...value, children })
  return (
    <div className={'as-rule ' + (group ? 'as-group' : '')}>
      <div className="as-row">
        <select
          aria-label={'Condition level ' + (depth + 1)}
          value={value.kind}
          onChange={(e) => {
            const kind = e.target.value as Condition['kind']
            onChange({
              kind,
              children:
                kind === 'all' || kind === 'any'
                  ? group
                    ? value.children
                    : [{ kind: 'running', children: [] }]
                  : [],
            })
          }}
        >
          {options(depth < 4 ? conditions : Object.fromEntries(Object.entries(conditions).slice(2)))}
        </select>
        {group && (
          <button type="button" onClick={() => set([...value.children, { kind: 'always', children: [] }])}>
            <Plus />
            Condition
          </button>
        )}
        {remove && (
          <button type="button" aria-label="Remove condition" onClick={remove}>
            <Trash2 />
          </button>
        )}
      </div>
      {group &&
        value.children.map((c, i) => (
          <Rule
            key={i}
            value={c}
            depth={depth + 1}
            onChange={(v) => set(value.children.map((x, j) => (j === i ? v : x)))}
            remove={
              value.children.length > 1 ? () => set(value.children.filter((_, j) => j !== i)) : undefined
            }
          />
        ))}
    </div>
  )
}
function Simulation({ value }: { value: Preview }) {
  return (
    <section className="panel as-box" aria-live="polite">
      <h3>Simulation · {value.fire ? 'Would run' : 'Skipped'}</h3>
      <strong>
        {value.target} · {value.state}
      </strong>
      <code>{value.id}</code>
      <p>
        {value.reason}
        {value.count != null ? ' · ' + value.count + ' players' : ''}
        {value.idle != null ? ' · ' + value.idle + ' minutes empty' : ''}
      </p>
      {value.trace.map((t) => (
        <div className="as-row" key={t.path}>
          <span>
            {t.path} · {conditions[t.kind]}
          </span>
          <small>{t.result}</small>
        </div>
      ))}
      {value.steps.map((s, i) => (
        <div className="as-row" key={i}>
          <strong>{actions[s.action]}</strong>
          <small>{s.result}</small>
        </div>
      ))}
      <p>Current observations only. No actions, retries or notifications were executed.</p>
    </section>
  )
}

export function AutomationStudio({ data, call }: { data: Snapshot; call: Call }) {
  const candidates = data.containers.filter((c) => !c.protected && !c.zentauri)
  const [list, show] = useState<List>({ flows: [], paused: false })
  const [id, target] = useState('')
  const [key, select] = useState('')
  const [confirmed, confirm] = useState('')
  const [enabled, enable] = useState(false)
  const [draft, set] = useState<Plan>(reference)
  const [result, display] = useState<Preview>()
  const [error, warn] = useState('')
  const [note, report] = useState('')
  const [busy, work] = useState(false)
  const container = candidates.find((c) => c.id === id)
  const active = list.flows.find((f) => f.key === key)
  const update = (patch: Partial<Plan>) => {
    set({ ...draft, ...patch })
    display(undefined)
    report('')
    warn('')
  }
  const steps = (items: Step[]) => update({ steps: items })
  const replace = (n: number, s: Step) => steps(draft.steps.map((i, j) => (j === n ? s : i)))
  function edit(plan: Plan, flow?: Flow) {
    set(plan)
    select(flow?.key || '')
    target(flow?.id || '')
    enable(flow?.enabled || false)
    confirm('')
    display(undefined)
    report('')
    warn('')
  }
  useEffect(() => {
    let mounted = true
    call<List>('tools.flowList')
      .then((v) => {
        if (mounted) show(v)
      })
      .catch((e) => {
        if (mounted) warn(e.message)
      })
    return () => {
      mounted = false
    }
  }, [call])
  async function perform(action: 'List' | 'Save' | 'Remove' | 'Simulate') {
    work(true)
    warn('')
    report('')
    try {
      const args = { plan: draft, enabled, id, name: container?.name, key, confirm: confirmed }
      if (action === 'Simulate') {
        display(undefined)
        display(await call<Preview>('tools.flowSimulate', args))
      } else {
        const next = await call<List>('tools.flow' + action, action === 'List' ? {} : args)
        show(next)
        if (action === 'Save') {
          const saved = key ? next.flows.find((f) => f.key === key) : next.flows.at(-1)
          if (saved) edit(saved.plan, saved)
          report(
            enabled
              ? 'Workflow enabled. Evaluation starts at the next scheduler pass.'
              : 'Saved as a disabled workflow.',
          )
        }
        if (action === 'Remove') {
          edit(reference())
          report('Workflow removed.')
        }
      }
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  async function load(file?: File) {
    if (!file) return
    try {
      if (file.size > 32768) throw Error('Choose a JSON template under 32 KiB.')
      edit(template(JSON.parse(await file.text())))
      report('Template loaded. Select a target, simulate and review before enabling.')
    } catch (e) {
      warn((e as Error).message)
    }
  }
  function save() {
    try {
      const a = document.createElement('a')
      a.download = 'zentauri-workflow.json'
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify(template(draft), null, 2)], { type: 'application/json' }),
      )
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 30000)
    } catch (e) {
      warn((e as Error).message)
    }
  }
  return (
    <div className="as-studio">
      <div className="as-row">
        <p>Design and simulate local workflows. New workflows start disabled.</p>
        <div className="as-row">
          <button disabled={busy} onClick={() => void perform('List')}>
            <RefreshCw />
            Refresh
          </button>
          <label className="action-link">
            <Upload />
            Import
            <input
              hidden
              type="file"
              accept=".json"
              onChange={(e) => {
                void load(e.target.files?.[0])
                e.target.value = ''
              }}
            />
          </label>
          <button onClick={save}>
            <Download />
            Export template
          </button>
        </div>
      </div>
      {list.paused && <div className="notice">Maintenance mode has paused automatic actions.</div>}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {note && (
        <div className="notice" role="status">
          {note}
        </div>
      )}
      <div className="as-layout">
        <aside className="as-column">
          <section className="as-box panel">
            <h3>
              <Boxes />
              Workflows
            </h3>
            <button onClick={() => edit(reference())}>
              <Plus />
              Game backup and stop
            </button>
            <button
              onClick={() =>
                edit({
                  ...reference(),
                  trigger: 'unhealthy',
                  condition: { kind: 'always', children: [] },
                  steps: [step('discord')],
                })
              }
            >
              <Plus />
              Health alert
            </button>
            {list.flows.map((f) => (
              <button
                key={f.key}
                aria-pressed={key === f.key}
                onClick={() => edit(f.plan, f)}
                className="as-entry"
              >
                <strong>{f.name}</strong>
                <small>
                  {triggers[f.plan.trigger]} · {f.enabled ? f.state : 'Disabled'}
                </small>
              </button>
            ))}
          </section>
          {active && (
            <section className="as-box panel">
              <h3>
                <History />
                Execution history
              </h3>
              {!active.history.length && <p>No runs recorded yet.</p>}
              {active.history.map((run, i) => (
                <details key={i} open={i === 0}>
                  <summary>
                    {formatDate(run.at)} · {run.status}
                  </summary>
                  {run.steps.map((s, j) => (
                    <div key={j} className="as-event">
                      <strong>{actions[s.action]}</strong>
                      <small>
                        {s.status} · attempt {s.attempt} · {s.elapsed}s / {s.timeout}s
                      </small>
                      {s.reason && <p>{s.reason}</p>}
                    </div>
                  ))}
                </details>
              ))}
            </section>
          )}
        </aside>
        <div className="as-column">
          <section className="as-box panel">
            <h3>
              <Clock />
              Trigger
            </h3>
            <div className="as-grid">
              <label>
                Container
                <select
                  disabled={!!key}
                  value={id}
                  onChange={(e) => {
                    target(e.target.value)
                    confirm('')
                    display(undefined)
                  }}
                >
                  <option value="">Select a container</option>
                  {active && !container && <option value={id}>{active.name} · unavailable</option>}
                  {candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Event or schedule
                <select
                  value={draft.trigger}
                  onChange={(e) => update({ trigger: e.target.value as Plan['trigger'] })}
                >
                  {options(triggers)}
                </select>
              </label>
              {draft.trigger === 'idle' && (
                <label>
                  Continuous empty minutes
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    value={draft.minutes}
                    onChange={(e) => update({ minutes: Number(e.target.value) })}
                  />
                </label>
              )}
              {draft.trigger === 'weekly' && (
                <label>
                  Day
                  <select value={draft.weekday} onChange={(e) => update({ weekday: Number(e.target.value) })}>
                    {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map(
                      (day, i) => (
                        <option value={i} key={day}>
                          {day}
                        </option>
                      ),
                    )}
                  </select>
                </label>
              )}
              {(draft.trigger === 'weekly' || draft.trigger === 'daily') && (
                <label>
                  Hour (UTC)
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={draft.hour}
                    onChange={(e) => update({ hour: Number(e.target.value) })}
                  />
                </label>
              )}
            </div>
            {draft.trigger === 'idle' && (
              <p>
                Unknown or interrupted player counts reset the timer. Stopping requires a verified checkpoint
                and a fresh zero count.
              </p>
            )}
          </section>
          <section className="as-box panel">
            <h3>
              <GitBranch />
              Conditions
            </h3>
            <Rule value={draft.condition} onChange={(condition) => update({ condition })} />
          </section>
          <section className="as-box panel">
            <h3>Actions</h3>
            <p>
              Drag to reorder or use the arrows. Failures skip later success steps. Only Discord can run on
              failure.
            </p>
            {draft.steps.map((s, i) => (
              <div
                key={i}
                className="as-step"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  const n = e.dataTransfer.getData('application/x-zentauri-step')
                  if (n !== '') steps(move(draft.steps, Number(n), i))
                }}
              >
                <div className="as-row">
                  <span
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData('application/x-zentauri-step', String(i))}
                  >
                    <GripVertical />
                    {i + 1}
                  </span>
                  <select
                    aria-label={'Action ' + (i + 1)}
                    value={s.action}
                    onChange={(e) => replace(i, step(e.target.value as Step['action']))}
                  >
                    {options(actions)}
                  </select>
                  <button
                    disabled={i === 0}
                    aria-label="Move up"
                    onClick={() => steps(move(draft.steps, i, i - 1))}
                  >
                    <ArrowUp />
                  </button>
                  <button
                    disabled={i === draft.steps.length - 1}
                    aria-label="Move down"
                    onClick={() => steps(move(draft.steps, i, i + 1))}
                  >
                    <ArrowDown />
                  </button>
                  <button
                    disabled={draft.steps.length === 1}
                    aria-label="Remove action"
                    onClick={() => steps(draft.steps.filter((_, j) => j !== i))}
                  >
                    <Trash2 />
                  </button>
                </div>
                <div className="as-grid">
                  <label>
                    Timeout (s)
                    <input
                      type="number"
                      min={5}
                      max={1800}
                      value={s.timeout}
                      onChange={(e) => replace(i, { ...s, timeout: Number(e.target.value) })}
                    />
                  </label>
                  <label>
                    Retries
                    <input
                      type="number"
                      min={0}
                      max={2}
                      disabled={s.action === 'restart' || s.action === 'stopEmpty'}
                      value={s.retries}
                      onChange={(e) => replace(i, { ...s, retries: Number(e.target.value) })}
                    />
                  </label>
                  {s.action === 'discord' && (
                    <label>
                      Run on
                      <select
                        value={s.when}
                        onChange={(e) => replace(i, { ...s, when: e.target.value as Step['when'] })}
                      >
                        <option value="success">Success</option>
                        <option value="failure">Failure</option>
                        <option value="always">Both outcomes</option>
                      </select>
                    </label>
                  )}
                </div>
              </div>
            ))}
            <button
              disabled={draft.steps.length >= 8}
              onClick={() => steps([...draft.steps, step('health')])}
            >
              <Plus />
              Add action
            </button>
          </section>
        </div>
        <div className="as-column">
          <section className="as-box panel">
            <h3>Review workflow</h3>
            <button disabled={busy || !container} onClick={() => void perform('Simulate')}>
              Simulate now
            </button>
            {draft.steps.some((s) => s.action === 'discord') && (
              <p>
                Discord uses the configured notification channel. Remove that step if no webhook is
                configured.
              </p>
            )}
            <label className="check">
              <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
              Enable automatic execution
            </label>
            <label>
              Type {container?.name || active?.name || 'container name'} to confirm
              <input value={confirmed} autoComplete="off" onChange={(e) => confirm(e.target.value)} />
            </label>
            <button
              className="primary"
              disabled={busy || !container || confirmed !== container.name}
              onClick={() => void perform('Save')}
            >
              {key ? 'Update' : 'Save'} workflow
            </button>
            {active && (
              <button disabled={busy || confirmed !== active.name} onClick={() => void perform('Remove')}>
                Remove workflow
              </button>
            )}
          </section>
          {result && <Simulation value={result} />}
        </div>
      </div>
    </div>
  )
}
