import { tr } from './locale'
import { useEffect, useState } from 'react'
import { ArrowRight, CircleAlert, RefreshCw, Server } from 'lucide-react'
import { type Directory, type Session, type FleetSummary, api, bytes, usage, stackNames } from './model'
import { type createDemo } from './demo'
import { AgentSetup } from './AgentSetup'
import type { Link } from './agent'
import type { Call } from './Resources'
import { Empty, Loading, SearchBox, Select } from './ui'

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
  if (unhealthy) issues.push(tr('Unhealthy or restarting containers') + ': ' + unhealthy)
  if (failed) issues.push(tr('Failed deployments') + ': ' + failed)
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
  call,
  setup,
  onSync,
}: {
  call?: Call
  setup?: string
  onSync: (removed?: string) => void
  session: Session
  current: string
  switchTo: (context: string) => void
  demo: boolean
  sim: ReturnType<typeof createDemo>
}) {
  const [links, setLinks] = useState<Link[]>()
  const [problem, warn] = useState('')
  useEffect(() => {
    if (!call) return
    let stale = false
    void call<{ links: Link[] }>('agent.list', {})
      .then((result) => {
        if (!stale) {
          setLinks(result.links)
          warn('')
        }
      })
      .catch((e) => {
        if (!stale) warn(e.message)
      })
    return () => {
      stale = true
    }
  }, [call, setup])
  const [query, search] = useState('')
  const [state, filter] = useState('All states')
  const [group, select] = useState('All groups')
  const [stamp, reload] = useState(0)
  const [readings, setReadings] = useState(new Map<string, Health>())
  const groups =
    (demo ? (sim(current || session.contexts[0], 'user.list', {}) as Directory).groups : session.groups) || []
  const keys = JSON.stringify(session.contexts)
  useEffect(() => {
    if (setup) return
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
  }, [keys, stamp, sim, demo, setup])
  if (call && setup) {
    const entry = links?.find((x) => x.id === setup)
    if (setup !== 'new' && !entry)
      return !links && !problem ? (
        <Loading />
      ) : (
        <div className="notice">
          {problem || 'This setup is no longer available.'}{' '}
          <a className="link" href="#/environments">
            All environments
          </a>
        </div>
      )
    return (
      <AgentSetup
        key={setup + (entry?.state || '')}
        entry={entry}
        call={call}
        onChange={(next) => {
          setLinks((items) => [
            ...(items || []).filter((r) => r.id !== (entry?.id || next?.id)),
            ...(next ? [next] : []),
          ])
          if (!next || next.state === 'linked') onSync(!next ? entry?.name : undefined)
          location.hash = next ? '#/environments?agent=' + next.id : '#/environments'
          window.scrollTo(0, 0)
        }}
      />
    )
  }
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
    <>
      {call && problem && <div className="error">{problem}</div>}
      {call &&
        links
          ?.filter((l) => l.state === 'pending' || !session.contexts.includes(l.name))
          .map((link) => (
            <section className="panel pad agent-bar" key={link.id}>
              <div>
                <strong>{link.name}</strong> · {link.host}:{link.port}
                <small>
                  {link.state === 'pending'
                    ? 'Agent setup in progress'
                    : 'The Docker context is missing. Check the controller configuration.'}
                </small>
              </div>
              <a className="action-link" href={'#/environments?agent=' + link.id}>
                {link.state === 'pending' ? 'Resume setup' : 'Agent settings'} <ArrowRight />
              </a>
            </section>
          ))}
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
                {env === 'default' && <small>Local</small>}
                {call &&
                  links
                    ?.filter((l) => l.name === env && l.state === 'linked')
                    .map((l) => (
                      <a key={l.id} className="link agent-endpoint" href={'#/environments?agent=' + l.id}>
                        Agent · {l.host}:{l.port}
                      </a>
                    ))}
                {env === current && <span className="pill">Selected</span>}
              </div>
              <span className={'pill ' + (!reading ? '' : reading.status === 'Healthy' ? 'good' : 'bad')}>
                <i />
                {reading ? tr(reading.status) : tr('Checking…')}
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
            : call
              ? 'Use Add environment to link a Zentauri Agent. Discover contexts refreshes existing connections.'
              : 'Ask your administrator to configure Docker contexts with SSH or mutual TLS.'}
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
    </>
  )
}
