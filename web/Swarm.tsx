import { tr } from './locale'
import { useEffect, useState, type FormEvent } from 'react'
import {
  Plus,
  Box,
  ScrollText,
  Trash2,
  ListChecks,
  RefreshCw,
  RotateCcw,
  Scaling,
  Server,
} from 'lucide-react'
import type { Call } from './Resources'
import { Empty, IconButton, Loading, Modal, SearchBox } from './ui'

type Service = { id: string; name: string; mode: string; replicas: string; image: string; ports: string }
type Node = {
  id: string
  name: string
  state: string
  availability: string
  manager: string
  version: string
}
type Task = { id: string; name: string; node: string; desired: string; current: string; image: string }
type Inventory = { state: string; manager: boolean; services: Service[]; nodes: Node[] }
type Props = { call: Call; demo: boolean; readOnly: boolean }
const commands = {
  create: 'Create service',
  image: 'Update image',
  remove: 'Remove service',
  scale: 'Scale service',
  update: 'Force update',
  rollback: 'Roll back service',
}
type Change = keyof typeof commands
type Selection = { service: Service; action: Change | 'tasks' | 'logs' }
const sample: Inventory = {
  state: 'active',
  manager: true,
  nodes: ['manager-01', 'worker-01', 'worker-02'].map((name, i) => ({
    name,
    id: name,
    state: 'Ready',
    manager: i ? '' : 'Leader',
    availability: 'Active',
    version: '29.0.0',
  })),
  services: [
    {
      id: 'web',
      name: 'gateway_web',
      mode: 'replicated',
      replicas: '2/2',
      image: 'nginx:stable',
      ports: '*:8080->80/tcp',
    },
    {
      id: 'metrics',
      name: 'monitoring_agent',
      mode: 'global',
      replicas: '3/3',
      image: 'prom/node-exporter:latest',
      ports: '',
    },
  ],
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to contact the Swarm manager.'

export function Swarm({ call, demo, readOnly }: Props) {
  const [inventory, setInventory] = useState<Inventory>()
  const [query, search] = useState('')
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selection, select] = useState<Selection>()
  const locked = readOnly || demo
  const single = inventory?.nodes.length === 1
  function refresh() {
    setVersion((v) => v + 1)
  }
  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    const data = demo ? Promise.resolve(sample) : call<Inventory>('swarm.list')
    data
      .then((value) => {
        if (current) setInventory(value)
      })
      .catch((e) => {
        if (current) setError(message(e))
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [call, demo, version])
  const services =
    inventory?.services.filter((service) =>
      [service.name, service.image, service.mode]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    ) ?? []
  const reload = (
    <IconButton label="Refresh Swarm" onClick={refresh} disabled={loading}>
      <RefreshCw className={loading ? 'spin' : ''} />
    </IconButton>
  )
  if (error)
    return (
      <div className="col">
        <div role="alert" className="error">
          {error}
        </div>
        <button onClick={refresh}>Retry</button>
      </div>
    )
  if (!inventory) return <Loading />
  if (!inventory.manager)
    return (
      <section className="panel">
        <div className="panel-head">
          <h2 className="row">
            <Server /> Docker Swarm
          </h2>
          {reload}
        </div>
        <div className="pad muted">
          {inventory.state === 'active'
            ? 'This environment is a Swarm worker.'
            : 'This environment has no active Swarm manager.'}{' '}
          Choose a manager under Environments to view nodes and services.
        </div>
      </section>
    )
  return (
    <div className="col">
      {locked && (
        <div className="notice">
          {demo
            ? 'Sample Swarm · Explore nodes and tasks in read-only mode.'
            : 'Server deployment policies limit Swarm access to viewing services, tasks, logs and nodes.'}
        </div>
      )}
      {!locked && !single && (
        <div className="notice">
          Creating services, changing images and removing services require a single-node Swarm.
        </div>
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
      <section className="panel">
        <div className="panel-head" style={{ flexWrap: 'wrap' }}>
          <h2>
            Services <span className="count">{inventory.services.length}</span>
          </h2>
          <div className="row" style={{ flexWrap: 'wrap' }}>
            {!locked && single && (
              <button
                disabled={loading}
                className="primary"
                onClick={() => {
                  setNotice('')
                  select({
                    action: 'create',
                    service: { name: '', id: '', image: '', mode: 'replicated', ports: '', replicas: '0/1' },
                  })
                }}
              >
                <Plus />
                Create service
              </button>
            )}
            <SearchBox placeholder="Search services…" value={query} change={search} />
            {reload}
          </div>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {['Service', 'Mode', 'Replicas', 'Image', 'Published ports', 'Actions'].map((label) => (
                  <th key={label}>{tr(label)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {services.map((service) => {
                const open = (action: Selection['action']) => {
                  setNotice('')
                  select({ service, action })
                }
                return (
                  <tr key={service.id}>
                    <td>
                      <button className="link" onClick={() => open('tasks')}>
                        {service.name}
                      </button>
                    </td>
                    <td>{service.mode}</td>
                    <td>{service.replicas}</td>
                    <td title={service.image}>{service.image}</td>
                    <td title={service.ports}>{service.ports || '—'}</td>
                    <td>
                      <div className="row" style={{ gap: 3 }}>
                        <IconButton label={'Logs for ' + service.name} onClick={() => open('logs')}>
                          <ScrollText />
                        </IconButton>
                        <IconButton label={'Tasks for ' + service.name} onClick={() => open('tasks')}>
                          <ListChecks />
                        </IconButton>
                        {!locked && ['replicated', 'global'].includes(service.mode) && (
                          <>
                            {single && (
                              <IconButton
                                label={'Update image for ' + service.name}
                                onClick={() => open('image')}
                                disabled={loading}
                              >
                                <Box />
                              </IconButton>
                            )}
                            {service.mode === 'replicated' && (
                              <IconButton
                                label={'Scale ' + service.name}
                                onClick={() => open('scale')}
                                disabled={loading}
                              >
                                <Scaling />
                              </IconButton>
                            )}
                            <IconButton
                              label={'Force update ' + service.name}
                              onClick={() => open('update')}
                              disabled={loading}
                            >
                              <RefreshCw />
                            </IconButton>
                            <IconButton
                              label={'Roll back ' + service.name}
                              onClick={() => open('rollback')}
                              disabled={loading}
                            >
                              <RotateCcw />
                            </IconButton>
                            {single && (
                              <IconButton
                                label={'Remove ' + service.name}
                                onClick={() => open('remove')}
                                disabled={loading}
                              >
                                <Trash2 />
                              </IconButton>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {!services.length && <Empty>{query ? 'No matching services.' : 'No Swarm services.'}</Empty>}
      </section>
      <section className="panel">
        <div className="panel-head">
          <h2>
            Nodes <span className="count">{inventory.nodes.length}</span>
          </h2>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {['Hostname', 'Role', 'Status', 'Availability', 'Manager status', 'Docker Engine'].map(
                  (label) => (
                    <th key={label}>{tr(label)}</th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {inventory.nodes.map((node) => (
                <tr key={node.id}>
                  <td title={node.id}>{node.name}</td>
                  <td>{node.manager ? 'Manager' : 'Worker'}</td>
                  <td>
                    <span className={'pill ' + (node.state === 'Ready' ? 'good' : 'warn')}>
                      <i />
                      {node.state}
                    </span>
                  </td>
                  <td>{node.availability}</td>
                  <td>{node.manager || '—'}</td>
                  <td>{node.version}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!inventory.nodes.length && <Empty>No nodes reported.</Empty>}
      </section>
      {selection &&
        (selection.action === 'logs' ? (
          <Logs service={selection.service} call={call} demo={demo} close={() => select(undefined)} />
        ) : selection.action === 'tasks' ? (
          <Tasks service={selection.service} call={call} demo={demo} close={() => select(undefined)} />
        ) : (
          !locked && (
            <Confirm
              service={selection.service}
              action={selection.action}
              call={call}
              close={() => select(undefined)}
              accepted={(name) => {
                select(undefined)
                setNotice(
                  'Docker accepted the request for ' +
                    name +
                    (selection.action === 'remove'
                      ? '. Refresh services to verify removal.'
                      : '. Refresh its tasks to verify the rollout.'),
                )
                refresh()
              }}
            />
          )
        ))}
    </div>
  )
}

function Tasks({
  service,
  demo,
  call,
  close,
}: {
  service: Service
  demo: boolean
  call: Call
  close: () => void
}) {
  const [rows, setRows] = useState<Task[]>()
  const [error, setError] = useState('')
  const [version, reload] = useState(0)
  useEffect(() => {
    let current = true
    setError('')
    setRows(undefined)
    const result = demo
      ? Promise.resolve({
          tasks: sample.nodes.slice(-Number(service.replicas.split('/')[0])).map((node, i) => ({
            id: node.id,
            name: service.name + '.' + (i + 1),
            node: node.name,
            desired: 'Running',
            current: 'Running 3 hours ago',
            image: service.image,
          })),
        })
      : call<{ tasks: Task[] }>('swarm.tasks', { name: service.name, id: service.id })
    result
      .then((data) => {
        if (current) setRows(data.tasks)
      })
      .catch((e) => {
        if (current) setError(message(e))
      })
    return () => {
      current = false
    }
  }, [service, call, demo, version])
  return (
    <Modal title={tr('Tasks') + ' · ' + service.name} wide onClose={close}>
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : !rows ? (
        <Loading />
      ) : !rows.length ? (
        <Empty>No tasks reported.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {['Task', 'Node', 'Desired', 'Current state', 'Image'].map((label) => (
                  <th key={label}>{tr(label)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td title={row.id}>{row.name}</td>
                  <td>{row.node || '—'}</td>
                  <td>{row.desired}</td>
                  <td>{row.current}</td>
                  <td title={row.image}>{row.image}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="modal-actions">
        <button onClick={() => reload((v) => v + 1)} disabled={!rows && !error}>
          <RefreshCw />
          Refresh tasks
        </button>
      </div>
    </Modal>
  )
}

function Confirm({
  call,
  service,
  action,
  close,
  accepted,
}: {
  call: Call
  service: Service
  action: Change
  close: () => void
  accepted: (name: string) => void
}) {
  const [replicas, setCount] = useState(service.replicas.split('/')[1] || '')
  const [confirm, setConfirm] = useState('')
  const [name, setName] = useState(service.name)
  const [image, setImage] = useState('')
  const [published, setPublished] = useState('')
  const [target, setTarget] = useState('')
  const [cpus, setCpus] = useState('0.5')
  const [memory, setMemory] = useState('128')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const warning =
    action === 'remove'
      ? 'Docker will remove this service and stop all its tasks. Task-local files will be lost. Back up persistent data before removal.'
      : action === 'create'
        ? 'Only use trusted images. An ingress port exposes the service on the node’s network interfaces. Leave both ports empty for no published port.'
        : action === 'image'
          ? 'Docker will roll out the new image using the current service settings and update policy. Verify compatibility with existing data and secrets.'
          : action === 'rollback'
            ? 'Restore the previous service configuration, including its image and replica count. Docker needs an available rollback version.'
            : action === 'update'
              ? 'Replace running tasks using the current service configuration and rollout policy. This can interrupt traffic.'
              : replicas === '0'
                ? 'Scaling to zero stops every replica. The service will be unavailable.'
                : 'Docker will start or stop tasks to reach the new replica count.'
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !name || confirm !== name) return
    setBusy(true)
    setError('')
    try {
      await call('swarm.' + action, {
        name,
        ...(action === 'create'
          ? {
              replicas: Number(replicas),
              cpus: Number(cpus),
              memory: Number(memory),
              ...(published ? { published: Number(published), target: Number(target) } : {}),
            }
          : { id: service.id }),
        ...(['create', 'image'].includes(action) ? { image: image.trim() } : {}),
        confirm,
        ...(action === 'scale' ? { replicas: Number(replicas) } : {}),
      })
      accepted(name)
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <Modal
      title={tr(commands[action])}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form onSubmit={submit}>
        {action === 'create' ? (
          <label>
            Service name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
              placeholder="web"
              pattern="[A-Za-z0-9][A-Za-z0-9_.\-]*"
              maxLength={63}
              required
            />
          </label>
        ) : (
          <strong>
            {service.name} · {service.replicas} replicas
          </strong>
        )}
        {action === 'image' && (
          <div className="muted" style={{ overflowWrap: 'anywhere' }}>
            Current image · {service.image}
          </div>
        )}
        {['create', 'image'].includes(action) && (
          <label>
            Image with tag or digest
            <input
              required
              disabled={busy}
              value={image}
              onChange={(e) => setImage(e.target.value)}
              maxLength={512}
              placeholder="nginx:stable-alpine"
            />
          </label>
        )}
        {['create', 'scale'].includes(action) && (
          <label>
            Desired replicas
            <input
              type="number"
              min={action === 'create' ? 1 : 0}
              max={action === 'create' ? 100 : 10000}
              step="1"
              disabled={busy}
              value={replicas}
              onChange={(e) => setCount(e.target.value)}
              required
            />
          </label>
        )}
        {action === 'create' && (
          <div className="form-grid">
            <label>
              CPUs per replica
              <input
                required
                disabled={busy}
                type="number"
                step="0.01"
                min="0.01"
                max="256"
                value={cpus}
                onChange={(e) => setCpus(e.target.value)}
              />
            </label>
            <label>
              Memory per replica (MiB)
              <input
                required
                disabled={busy}
                type="number"
                min="6"
                max="1048576"
                value={memory}
                onChange={(e) => setMemory(e.target.value)}
              />
            </label>
            <label>
              Published TCP port
              <input
                required={!!target}
                disabled={busy}
                type="number"
                min="1"
                max="65535"
                placeholder="Optional"
                value={published}
                onChange={(e) => setPublished(e.target.value)}
              />
            </label>
            <label>
              Target TCP port
              <input
                required={!!published}
                disabled={busy}
                type="number"
                min="1"
                max="65535"
                placeholder="Optional"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              />
            </label>
          </div>
        )}
        <div className="notice">{tr(warning)}</div>
        <label>
          Type {name || 'the service name'} to confirm
          <input
            value={confirm}
            autoComplete="off"
            disabled={busy}
            onChange={(e) => setConfirm(e.target.value)}
            required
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
            className={action === 'create' ? 'primary' : 'danger'}
            disabled={busy || !name || confirm !== name}
          >
            {busy ? 'Submitting…' : tr(commands[action])}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Logs({
  service,
  call,
  close,
  demo,
}: {
  service: Service
  call: Call
  close: () => void
  demo: boolean
}) {
  const [tail, setTail] = useState(100)
  const [version, refresh] = useState(0)
  const [text, setText] = useState<string>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setText(undefined)
    setError('')
    const result = demo
      ? Promise.resolve({ text: service.name + ' · Ready to accept requests' })
      : call<{ text: string }>('swarm.logs', { name: service.name, id: service.id, tail })
    result
      .then((r) => {
        if (active) setText(r.text)
      })
      .catch((e) => {
        if (active) setError(message(e))
      })
    return () => {
      active = false
    }
  }, [service, call, demo, version, tail])
  return (
    <Modal title={tr('Logs') + ' · ' + service.name} wide onClose={close}>
      <div className="col">
        <div className="row">
          <select aria-label="Log lines" value={tail} onChange={(e) => setTail(Number(e.target.value))}>
            {[100, 300, 1000].map((n) => (
              <option key={n} value={n}>
                Last {n} lines
              </option>
            ))}
          </select>
          <button disabled={text === undefined && !error} onClick={() => refresh((v) => v + 1)}>
            <RefreshCw />
            Refresh
          </button>
        </div>
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : text === undefined ? (
          <Loading />
        ) : text ? (
          <pre>{text}</pre>
        ) : (
          <Empty>No service logs available.</Empty>
        )}
        <div className="muted">Log output may include sensitive application data.</div>
      </div>
    </Modal>
  )
}
