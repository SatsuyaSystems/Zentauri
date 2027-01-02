import { useEffect, useState } from 'react'
import { FlaskConical, CalendarClock } from 'lucide-react'
import type { Call } from './Resources'
import { bytes, type Snapshot } from './model'
import './UpdateLab.css'

type Trial = {
  phase: 'testing' | 'ready' | 'scheduled' | 'running' | 'failed' | 'complete'
  ticket: string
  name?: string
  message: string
  reference?: string
  trigger?: string
  path?: string
  port?: number
  previous?: string
  image?: string
  copied?: number
  mounts?: number
  start?: number
  until?: number
}

export function UpdateLab({ call, data }: { call: Call; data: Snapshot }) {
  const [trial, show] = useState<Trial>()
  const [error, warn] = useState('')
  const [open, expand] = useState(false)
  const [waiting, wait] = useState(false)
  const [id, choose] = useState('')
  const [trigger, set] = useState('process')
  const [port, listen] = useState('8080')
  const [path, route] = useState('/')
  const [copy, allow] = useState(false)
  const [confirm, approve] = useState('')
  const [later, defer] = useState(false)
  const [start, schedule] = useState('')
  const [minutes, length] = useState('30')
  const targets = data.containers.filter(
    (c) =>
      c.state === 'running' &&
      !c.stack &&
      !c.protected &&
      !c.swarmService &&
      !/^zentauri-(stage|rollback)-/.test(c.name),
  )
  const selected = targets.find((c) => c.id === id)
  const blocked =
    waiting || trial?.phase === 'scheduled' || trial?.phase === 'running' || trial?.phase === 'testing'
  useEffect(() => {
    let active = true,
      timer = 0
    async function load() {
      try {
        const r = await call<{ trial?: Trial }>('archives.lab', {})
        if (!active) return
        show(r.trial)
        if (r.trial && ['testing', 'scheduled', 'running'].includes(r.trial.phase))
          timer = window.setTimeout(load, r.trial.phase === 'scheduled' ? 15000 : 1800)
      } catch (e) {
        if (active) warn(e instanceof Error ? e.message : 'Could not check the update test.')
      }
    }
    if (!waiting) void load()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [call, waiting])

  async function send(op: string, args: Record<string, unknown>) {
    warn('')
    wait(true)
    try {
      show(await call<Trial>(op, args))
      approve('')
      allow(false)
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Update request failed.')
    } finally {
      wait(false)
    }
  }

  return (
    <section className="panel update-lab" aria-label="Update lab">
      <header className="panel-head">
        <h2>
          <FlaskConical /> Update lab
        </h2>
        <div className="row tools">
          <a href="#/update-lab">Test a stack</a>
          <a href="#/docs/update-lab">Setup guide</a>
          <button aria-expanded={open} onClick={() => expand(!open)}>
            {open ? 'Close test setup' : 'Test an update'}
          </button>
        </div>
      </header>
      {(error || trial || open) && (
        <div className="col pad">
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {trial && (
            <div className={trial.phase === 'failed' ? 'error' : 'notice'} role="status">
              <strong>
                {trial.name || 'Update lab'} · {trial.phase}
              </strong>
              <p>{trial.message}</p>
              {trial.image && (
                <small>
                  {trial.reference} · {trial.previous?.slice(7, 19)} → {trial.image.slice(7, 19)} ·{' '}
                  {trial.trigger}
                  {trial.trigger !== 'process'
                    ? ' ' + trial.port + (trial.trigger === 'http' ? trial.path || '' : '')
                    : ''}{' '}
                  · {bytes(trial.copied || 0)} copied
                </small>
              )}
              {trial.phase === 'scheduled' && trial.start && trial.until && (
                <p>
                  {new Date(trial.start * 1000).toLocaleString()} –{' '}
                  {new Date(trial.until * 1000).toLocaleString()}
                </p>
              )}
            </div>
          )}
          {trial?.phase === 'scheduled' && (
            <div>
              <button disabled={waiting} onClick={() => send('archives.cancel', { ticket: trial.ticket })}>
                Cancel maintenance
              </button>
            </div>
          )}
          {open && !blocked && (
            <form
              className="col"
              onSubmit={(e) => {
                e.preventDefault()
                if (selected && copy)
                  void send('archives.run', {
                    action: 'trial',
                    confirm: true,
                    id,
                    confirmName: selected.name,
                    copy,
                    trigger,
                    port: trigger === 'process' ? 80 : Number(port),
                    path: trigger === 'http' ? path : '/',
                  })
              }}
            >
              <p>
                Pull the candidate tag first. The test uses a disposable, offline clone without host mounts,
                published ports or access to Docker.
              </p>
              <div className="lab-fields">
                <label>
                  Standalone container
                  <select
                    required
                    value={id}
                    onChange={(e) => {
                      choose(e.target.value)
                      allow(false)
                    }}
                  >
                    <option value="">Choose a running container</option>
                    {targets.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} · {c.image}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Application check
                  <select value={trigger} onChange={(e) => set(e.target.value)}>
                    <option value="process">Process and Docker health</option>
                    <option value="http">HTTP GET</option>
                    <option value="tcp">TCP connection</option>
                  </select>
                </label>
                {trigger !== 'process' && (
                  <label>
                    Internal TCP port
                    <input
                      required
                      type="number"
                      min={1}
                      max={65535}
                      value={port}
                      onChange={(e) => listen(e.target.value)}
                    />
                  </label>
                )}
                {trigger === 'http' && (
                  <label>
                    Read-only HTTP path
                    <input required value={path} onChange={(e) => route(e.target.value)} />
                  </label>
                )}
              </div>
              <label className="check">
                <input type="checkbox" checked={copy} onChange={(e) => allow(e.target.checked)} />I trust the
                local image with the container environment and temporary copies of supported data folders.
              </label>
              <div>
                <button disabled={!copy || !selected} type="submit">
                  <FlaskConical /> Test update
                </button>
              </div>
            </form>
          )}
          {open && trial?.phase === 'ready' && (
            <form
              className="col lab-approve"
              onSubmit={(e) => {
                e.preventDefault()
                void send('archives.schedule', {
                  ticket: trial.ticket,
                  confirm,
                  start: later ? Math.floor(Date.parse(start) / 1000) : 0,
                  minutes: Number(minutes),
                })
              }}
            >
              <h3>Apply the tested image to {trial.name}</h3>
              <small>
                Zentauri backs up named volumes, then replaces the live container. Back up bind mounts
                separately. A failed application check rolls the container back. Changes to live data remain.
              </small>
              <div className="lab-fields">
                <label>
                  Maintenance window
                  <select value={later ? 'later' : 'now'} onChange={(e) => defer(e.target.value === 'later')}>
                    <option value="now">Start now</option>
                    <option value="later">Schedule within seven days</option>
                  </select>
                </label>
                {later && (
                  <label>
                    Start · local time
                    <input
                      required
                      type="datetime-local"
                      value={start}
                      onChange={(e) => schedule(e.target.value)}
                    />
                  </label>
                )}
                <label>
                  Window in minutes
                  <input
                    required
                    type="number"
                    min={5}
                    max={240}
                    value={minutes}
                    onChange={(e) => length(e.target.value)}
                  />
                </label>
                <label>
                  Type {trial.name} to approve
                  <input autoComplete="off" value={confirm} onChange={(e) => approve(e.target.value)} />
                </label>
              </div>
              <div>
                <button type="submit" className="primary" disabled={waiting || confirm !== trial.name}>
                  <CalendarClock />
                  {later ? 'Schedule update' : 'Update live container'}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  )
}
