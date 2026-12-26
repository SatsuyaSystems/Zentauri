import { useEffect, useState } from 'react'
import { ArrowRight, CircleAlert, RefreshCw, Server } from 'lucide-react'
import { type Directory, type Session, type FleetSummary, api, bytes, usage, stackNames } from './model'
import { type createDemo } from './demo'
import { Empty, SearchBox, Select } from './ui'

type Health = {
  status: 'Healthy' | 'Needs attention' | 'Offline'
  engine?: string
  cpu?: number
  ram?: number
  used?: string
  capacity?: string
  containers?: number
  running?: number
  stacks?: number
  issues: string[]
}

export function overview(data: FleetSummary): Health {
  const unhealthy = data.containers.filter(
    (c) => c.status.includes('(unhealthy)') || ['restarting', 'dead'].includes(c.state),
  ).length
  const failed = data.deployments.filter((d) => d.status === 'failed').length
  const issues = [...(data.warnings || [])]
  if (unhealthy) issues.push('Unhealthy or restarting containers: ' + unhealthy)
  if (failed) issues.push('Failed deployments: ' + failed)
  const { cpu, ram } = usage(data)
  return {
    status: issues.length ? 'Needs attention' : 'Healthy',
    engine: data.host.version,
    cpu,
    ram,
    used: bytes((data.host.memory * ram) / 100),
    capacity: bytes(data.host.memory),
    containers: data.containers.length,
    running: data.containers.filter((c) => c.state === 'running').length,
    stacks: stackNames(data).length,
    issues,
  }
}

export function Fleet({
  session,
  current,
  switchTo,
  demo,
  sim,
}: {
  session: Session
  current: string
  switchTo: (context: string) => void
  demo: boolean
  sim: ReturnType<typeof createDemo>
}) {
  const [query, search] = useState('')
  const [state, filter] = useState('All states')
  const [group, select] = useState('All groups')
  const [stamp, reload] = useState(0)
  const [readings, setReadings] = useState(new Map<string, Health>())
  const groups =
    (demo ? (sim(current || session.contexts[0], 'user.list', {}) as Directory).groups : session.groups) || []
  const keys = JSON.stringify(session.contexts)
  useEffect(() => {
    let cancelled = false
    const queue: string[] = JSON.parse(keys)
    setReadings(new Map())
    async function worker() {
      while (!cancelled && queue.length) {
        const env = queue.shift()!
        let metric: Health
        try {
          metric = demo
            ? overview(sim(env, 'snapshot', {}) as FleetSummary)
            : overview(await api<FleetSummary>('action', { op: 'fleet.summary', context: env }))
        } catch (e) {
          metric = { status: 'Offline', issues: [(e as Error).message] }
        }
        if (!cancelled) setReadings((prev) => new Map(prev).set(env, metric))
      }
    }
    void worker()
    void worker()
    return () => {
      cancelled = true
    }
  }, [keys, stamp, sim, demo])
  const active = session.contexts.filter((env) => readings.get(env)?.status === 'Healthy').length
  const waiting = session.contexts.filter((env) => !readings.has(env)).length
  const visible = session.contexts
    .map((env) => ({ env, reading: readings.get(env), tags: groups.filter((g) => g.contexts.includes(env)) }))
    .filter(({ env, reading, tags }) => {
      if (group !== 'All groups' && !tags.some((g) => g.name === group)) return false
      if (state !== 'All states' && state !== reading?.status) return false
      return [env, ...tags.flatMap((g) => [g.name, ...g.tags])]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    })
  return (
    <section className="panel fleet">
      <div className="panel-head">
        <div className="row">
          <h2>Docker fleet</h2>
          <span className="count">{session.contexts.length}</span>
        </div>
        <button disabled={!!waiting} onClick={() => reload((v) => v + 1)}>
          <RefreshCw className={waiting ? 'spin' : ''} />
          {waiting ? 'Checking…' : 'Check health'}
        </button>
      </div>
      <div className="fleet-tools row">
        <SearchBox placeholder="Find a host, group or tag…" value={query} change={search} />
        <Select
          label="Health"
          value={state}
          change={filter}
          options={['All states', 'Healthy', 'Needs attention', 'Offline']}
        />
        {groups.length > 0 && (
          <Select
            label="Environment group"
            value={group}
            change={select}
            options={['All groups', ...groups.map((g) => g.name)]}
          />
        )}
      </div>
      <div className="row fleet-summary">
        <span className="pill good">
          <i />
          {active} healthy
        </span>
        <span className="muted">{session.contexts.length - active - waiting} need attention</span>
        {!!waiting && <span className="muted">{waiting} remaining</span>}
      </div>
      {visible.map(({ env, reading, tags }) => (
        <div key={env} className="fleet-host">
          <div className="fleet-title">
            <div className="row">
              <Server />
              <strong>{env}</strong>
              {env === current && <span className="pill">Selected</span>}
            </div>
            <span className={'pill ' + (!reading ? '' : reading.status === 'Healthy' ? 'good' : 'bad')}>
              <i />
              {reading?.status || 'Checking'}
            </span>
            <button onClick={() => switchTo(env)}>
              {env === current ? 'Dashboard' : 'Switch'} <ArrowRight />
            </button>
          </div>
          {!!tags.length && (
            <div className="row fleet-tags">
              {tags.map((g) => (
                <button key={g.name} onClick={() => select(g.name)}>
                  {[g.name, ...g.tags.map((t) => '#' + t)].join(' ')}
                </button>
              ))}
            </div>
          )}
          {reading && reading.status !== 'Offline' && (
            <div className="fleet-values">
              <div>
                <small>Engine</small>
                <strong>{reading.engine || '—'}</strong>
              </div>
              <div>
                <small>Running</small>
                <strong>
                  {reading.running} / {reading.containers}
                </strong>
              </div>
              <div>
                <small>Stacks</small>
                <strong>{reading.stacks}</strong>
              </div>
              <div>
                <small>CPU</small>
                <strong>{reading.cpu?.toFixed(1)}%</strong>
              </div>
              <div>
                <small>Memory</small>
                <strong>
                  {reading.used} / {reading.capacity}
                </strong>
              </div>
            </div>
          )}
          {reading?.issues.map((message, i) => (
            <div key={i} className="row fleet-error">
              <CircleAlert />
              {message}
            </div>
          ))}
        </div>
      ))}
      {!visible.length && (
        <Empty>
          {session.contexts.length ? 'No matching environments' : 'No visible Docker environments'}
        </Empty>
      )}
      <div className="pad muted">
        {demo
          ? 'Sample hosts and groups. Connect Docker to discover your own environments.'
          : 'Configure remote Docker contexts on the server using SSH or mutual TLS, then select Discover contexts.'}
        {session.user?.admin && (
          <>
            {' '}
            Manage environment groups in{' '}
            <a className="link" href="#/users-teams">
              Users &amp; teams
            </a>
            .
          </>
        )}
      </div>
    </section>
  )
}
