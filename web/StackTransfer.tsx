import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Clock3,
  Database,
  Layers3,
  LoaderCircle,
  MoveRight,
  PencilLine,
  Plus,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react'
import type { Call, Open } from './Resources'
import { ResourcePage } from './ResourcePage'
import { type Container, type Snapshot, formatDate } from './model'
import { transferDestinations } from './resourceRoutes'
import { AppIcon, CopyText, Status } from './ui'
import './stack-transfer.css'

type Props = {
  container: Container
  data: Snapshot
  call: Call
  open: Open
  close: () => void
  done: (message: string) => void
  refresh?: ReactNode
}

type Destination = { id: string; name: string; service: string }

type Preview = Destination & {
  review: string
  container: string
  source: string
  oldService: string
  image: string
  running: boolean
  mounts: { type: string; source: string; target: string; readOnly: boolean }[]
  ports: string[]
  networks: string[]
  warnings: string[]
}

function CurrentContainer({ container: c }: { container: Container }) {
  return (
    <section className="panel">
      <header className="panel-head">
        <h2>
          <Box /> Current container
        </h2>
        <Status state={c.state} />
      </header>
      <dl>
        <div>
          <dt>Name</dt>
          <dd>{c.name}</dd>
        </div>
        <div>
          <dt>Stack</dt>
          <dd>{c.stack || 'Standalone'}</dd>
        </div>
        {c.service && (
          <div>
            <dt>Service</dt>
            <dd>{c.service}</dd>
          </div>
        )}
        <div>
          <dt>Image</dt>
          <dd>
            <code>{c.imageRef || c.image}</code>
          </dd>
        </div>
        <div>
          <dt>Published ports</dt>
          <dd>{c.ports || 'None'}</dd>
        </div>
        {c.networks && (
          <div>
            <dt>Networks</dt>
            <dd>{c.networks.join(', ') || 'None'}</dd>
          </div>
        )}
      </dl>
    </section>
  )
}

function DeploymentPreview({ plan }: { plan: Preview }) {
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    title.current?.focus({ preventScroll: true })
    title.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return (
    <section className="panel" aria-label="Move preview">
      <header className="panel-head">
        <h2 tabIndex={-1} ref={title}>
          <Layers3 /> Review move
        </h2>
      </header>
      <div className="move-flow">
        <div>
          <small>{plan.source || 'Standalone'}</small>
          <strong>{plan.oldService || plan.container}</strong>
        </div>
        <ArrowRight />
        <div>
          <small>{plan.name}</small>
          <strong>{plan.service}</strong>
        </div>
      </div>
      <dl>
        <div>
          <dt>Image</dt>
          <dd>
            <code>{plan.image}</code>
          </dd>
        </div>
        <div>
          <dt>After the move</dt>
          <dd>{plan.running ? 'Running' : 'Created, stopped'}</dd>
        </div>
        <div>
          <dt>Published ports</dt>
          <dd>{plan.ports.length ? plan.ports.map((p) => <code key={p}>{p}</code>) : 'None'}</dd>
        </div>
        <div>
          <dt>Networks</dt>
          <dd>{plan.networks.join(', ') || 'None'}</dd>
        </div>
      </dl>
      <header className="panel-head">
        <h2>
          <Database /> Mounts
        </h2>
        <span className="pill">{plan.mounts.length}</span>
      </header>
      {plan.mounts.length ? (
        plan.mounts.map((m) => (
          <div className="move-mount" key={m.target}>
            <div>
              <small>
                {m.type} · {m.readOnly ? 'Read only' : 'Read and write'}
              </small>
              <code>{m.source}</code>
            </div>
            <ArrowRight />
            <code>{m.target}</code>
          </div>
        ))
      ) : (
        <p className="muted pad">No mounted storage. Back up any files you need from this container.</p>
      )}
    </section>
  )
}

function MoveNotice({ container: c, plan }: { container: Container; plan?: Preview }) {
  return (
    <div className="move-notice">
      <h3>
        <TriangleAlert /> Container replacement
      </h3>
      {plan ? (
        <>
          <p>Docker removes the original container after a successful move.</p>
          <ul>
            {plan.warnings.map((message, i) => (
              <li key={i}>{message}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>
          {c.state === 'running'
            ? 'Expect downtime while Docker stops the original and starts its replacement.'
            : 'Docker creates the replacement and leaves it stopped.'}{' '}
          Mounted data stays in place. Back up any files stored only inside the container before continuing.
        </p>
      )}
    </div>
  )
}

export default function StackTransfer({ container: c, data, call, open, close, done, refresh }: Props) {
  const [name, select] = useState('')
  const [service, rename] = useState(() =>
    (c.service || c.name)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^[^a-z0-9]+/, '')
      .slice(0, 63),
  )
  const [plan, review] = useState<Preview>()
  const [confirmation, type] = useState('')
  const [issue, warn] = useState('')
  const [busy, work] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const destinations = transferDestinations(data, c)
  const target = destinations.find((d) => d.name === name)
  const conflict =
    !!target &&
    data.containers.some((other) => other.stack === target.name && !other.oneOff && other.service === service)
  const valid = /^[a-z0-9][a-z0-9_-]{0,62}$/.test(service)
  const ready = !!target && valid && !conflict && !data.deploymentBusy

  function back() {
    review(undefined)
    type('')
    warn('')
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !ready || (plan && confirmation !== plan.container)) return
    work(true)
    warn('')
    const here = location.hash
    const request = { id: c.id, name, service }
    try {
      if (!plan) {
        const next = await call<Preview>('deploy.movePreview', request)
        if (
          !next.review ||
          next.id !== c.id ||
          next.container !== c.name ||
          next.source !== (c.stack || '') ||
          next.name !== name ||
          next.service !== service
        )
          throw new Error(
            'The move no longer matches this container. Refresh the inventory and review again.',
          )
        review(next)
        return
      }
      const result = await call<Destination>('deploy.move', {
        ...request,
        review: plan.review,
        confirm: confirmation,
      })
      if (mounted.current && location.hash === here) {
        open({ op: 'stack', name: result.name })
        done('Moved ' + plan.container + ' to ' + result.name)
      }
    } catch (e) {
      back()
      warn(
        e instanceof Error
          ? e.message
          : 'The move could not be completed. Check the current container and stack before retrying.',
      )
    } finally {
      work(false)
    }
  }

  return (
    <ResourcePage
      title="Move to stack"
      onClose={close}
      icon={<AppIcon image={c.image} />}
      subtitle={
        <>
          <span>{c.name}</span>
          <code>{c.id.slice(0, 12)}</code>
          <CopyText text={c.id} />
        </>
      }
      actions={
        <>
          {!busy && !plan && refresh}
          <button onClick={() => open({ op: 'detail', container: c })}>
            <ArrowLeft /> View container
          </button>
        </>
      }
    >
      <div className="stack-transfer">
        <div className="move-columns">
          {plan ? <DeploymentPreview plan={plan} /> : <CurrentContainer container={c} />}
          <form className="panel" onSubmit={submit}>
            <header className="panel-head">
              <h2>
                {plan ? (
                  <>
                    <ShieldCheck /> Confirm move
                  </>
                ) : (
                  <>
                    <Layers3 /> Destination
                  </>
                )}
              </h2>
            </header>
            <div className="move-body">
              {plan ? (
                <>
                  <MoveNotice container={c} plan={plan} />
                  <label>
                    Type {plan.container} to confirm
                    <input
                      autoComplete="off"
                      disabled={busy}
                      required
                      spellCheck={false}
                      value={confirmation}
                      onChange={(e) => type(e.target.value)}
                    />
                  </label>
                </>
              ) : !destinations.length ? (
                <>
                  <p>
                    No destination stack is available on this host. Deploy a stack with the Compose editor
                    first.
                  </p>
                  <small>
                    Only successfully deployed editor stacks can receive a service. Git projects and imported
                    stacks are excluded.
                  </small>
                  <button type="button" onClick={() => open({ op: 'deploy.save' })}>
                    <Plus /> Deploy stack
                  </button>
                </>
              ) : (
                <>
                  <p className="muted">
                    {c.stack
                      ? 'Move this service into another editor stack on the same host. Zentauri updates both Compose definitions.'
                      : 'Add this container as a Compose service in a managed editor stack on the same host.'}
                  </p>
                  <label>
                    Destination stack
                    <select
                      aria-label="Destination stack"
                      required
                      disabled={busy}
                      value={name}
                      onChange={(e) => {
                        select(e.target.value)
                        warn('')
                      }}
                    >
                      <option value="">Choose a stack</option>
                      {destinations.map((d) => (
                        <option key={d.name} value={d.name}>
                          {d.displayName && d.displayName !== d.name
                            ? d.displayName + ' (' + d.name + ')'
                            : d.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {target && (
                    <small className="move-date">
                      <Clock3 /> Last deployed {formatDate(target.updated)}
                    </small>
                  )}
                  <label>
                    Service name
                    <input
                      required
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      maxLength={63}
                      value={service}
                      aria-invalid={!!service && (!valid || conflict)}
                      aria-describedby="service-name-help"
                      onChange={(e) => {
                        rename(e.target.value)
                        warn('')
                      }}
                    />
                  </label>
                  <small id="service-name-help" className={conflict || !valid ? 'move-invalid' : ''}>
                    {conflict
                      ? 'That service already exists in this stack. Choose another name.'
                      : 'Up to 63 lowercase letters, digits, hyphens or underscores. Start with a letter or digit.'}
                  </small>
                  <MoveNotice container={c} />
                </>
              )}
              {data.deploymentBusy && (
                <div className="notice" role="status">
                  A deployment is in progress. Refresh the inventory when it finishes.
                </div>
              )}
              {issue && (
                <div role="alert" className="error">
                  {issue}
                </div>
              )}
            </div>
            {(plan || !!destinations.length) && (
              <footer>
                {plan && (
                  <button type="button" disabled={busy} onClick={back}>
                    <PencilLine /> Edit destination
                  </button>
                )}
                <button
                  className="primary"
                  disabled={!ready || busy || (!!plan && confirmation !== plan.container)}
                >
                  {busy ? <LoaderCircle className="spin" /> : <MoveRight />}
                  {plan ? (busy ? 'Moving…' : 'Move container') : busy ? 'Checking…' : 'Review move'}
                </button>
              </footer>
            )}
          </form>
        </div>
      </div>
    </ResourcePage>
  )
}
