import { tr } from './locale'
import { useEffect, useState, type FormEvent } from 'react'
import { FileCode2, FileText, History, Plus, RefreshCw, Scaling, ShieldCheck, Upload } from 'lucide-react'
import type { Call } from './Resources'
import { Omni } from './Omni'
import { actions, type Args } from './model'
import { Empty, IconButton, Loading, Modal, SearchBox, Select } from './ui'
import './kube.css'

type Props = { call: Call; demo: boolean; readOnly: boolean }
type Scope = { cluster: string; namespace: string }
type Namespace = { name: string; security: string }
type RecordRow = {
  name: string
  kind: string
  created?: string
  state?: string
  replicas?: number
  ready?: number
  containers?: { name: string; image: string }[]
  node?: string
  restarts?: number
  address?: string
  type?: string
  ports?: string[]
  storage?: string
  class?: string
  reason?: string
  object?: string
  count?: number
  hard?: Record<string, string>
  used?: Record<string, string>
  chart?: string
  revision?: string | number
  rollback?: boolean
}
type Inventory = { rows: RecordRow[]; charts?: string[] }
type Review = { review: string; targets: string[] }
const tabs = {
  workloads: ['Workload', 'Kind', 'Ready / desired', 'Images'],
  pods: ['Pod', 'Phase', 'Node', 'Restarts', 'Images'],
  network: ['Resource', 'Kind', 'Type / class', 'Address', 'Ports'],
  storage: ['Claim', 'Phase', 'Storage class', 'Requested'],
  quotas: ['Resource quota', 'Used / limit'],
  events: ['Reason', 'Type', 'Object', 'Count', 'Last seen'],
  helm: ['Release', 'Chart', 'Revision', 'Status', 'Updated'],
}
type Group = keyof typeof tabs
const titles: Record<Group, string> = {
  workloads: 'Workloads',
  pods: 'Pods',
  network: 'Networking',
  storage: 'Storage',
  quotas: 'Quotas',
  events: 'Events',
  helm: 'Helm',
}
const labels = {
  apply: 'Apply YAML',
  scale: 'Scale workload',
  restart: 'Restart rollout',
  security: 'Pod security',
  install: 'Install chart',
  upgrade: 'Upgrade release',
  rollback: 'Roll back release',
}
type Action = keyof typeof labels
type Dialog = { action: Action | 'logs' | 'history'; row?: RecordRow; yaml?: string }
const quota = `apiVersion: v1
kind: ResourceQuota
metadata:
  name: compute-budget
spec:
  hard:
    pods: "20"
    requests.cpu: "4"
    requests.memory: 8Gi
    limits.cpu: "8"
    limits.memory: 16Gi
`
const example = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 2
  selector:
    matchLabels: {app: web}
  template:
    metadata:
      labels: {app: web}
    spec:
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        seccompProfile: {type: RuntimeDefault}
      containers:
        - name: web
          image: nginxinc/nginx-unprivileged:stable-alpine
          ports: [{containerPort: 8080}]
          resources:
            requests: {cpu: 50m, memory: 32Mi}
            limits: {cpu: 250m, memory: 128Mi}
          securityContext:
            allowPrivilegeEscalation: false
            capabilities: {drop: ["ALL"]}
---
apiVersion: v1
kind: Service
metadata:
  name: web
spec:
  selector: {app: web}
  ports: [{port: 80, targetPort: 8080}]
`

// A read-only preview. Demo requests never leave the browser.
const fixture: Call = async <T,>(op: string, args: Args = {}) => {
  const app = { name: 'gateway', containers: [{ name: 'proxy', image: 'nginx:stable-alpine' }] }
  const rows: Record<Group, RecordRow[]> = {
    workloads: [
      { ...app, kind: 'Deployment', ready: 3, replicas: 3 },
      {
        name: 'cache',
        kind: 'StatefulSet',
        ready: 2,
        replicas: 2,
        containers: [{ name: 'cache', image: 'redis:7-alpine' }],
      },
    ],
    pods: [
      { ...app, name: 'gateway-79fd9-kf9pz', kind: 'Pod', state: 'Running', node: 'worker-01', restarts: 0 },
    ],
    network: [
      { name: 'gateway', kind: 'Service', type: 'ClusterIP', address: '10.0.14.82', ports: ['80/TCP'] },
    ],
    storage: [
      {
        name: 'cache-data',
        kind: 'PersistentVolumeClaim',
        state: 'Bound',
        class: 'standard',
        storage: '10Gi',
      },
    ],
    quotas: [
      {
        name: 'compute-budget',
        kind: 'ResourceQuota',
        hard: { pods: '20', 'requests.cpu': '4' },
        used: { pods: '5', 'requests.cpu': '1200m' },
      },
    ],
    events: [
      {
        name: 'event-1',
        kind: 'Event',
        reason: 'Scheduled',
        type: 'Normal',
        object: 'gateway-79fd9-kf9pz',
        count: 1,
      },
    ],
    helm: [{ name: 'gateway', kind: 'Release', state: 'deployed', chart: 'gateway-1.0.0', revision: 1 }],
  }
  const results: Record<string, unknown> = {
    'kube.contexts': { configured: true, contexts: ['preview-cluster'] },
    'kube.namespaces': { namespaces: [{ name: 'default', security: 'baseline' }] },
    'kube.list': { rows: rows[args.group as Group] },
    'kube.history': { rows: rows.helm },
    'kube.logs': { text: 'Sample log • Ready to serve traffic.' },
  }
  return results[op] as T
}

function message(error: unknown) {
  return error instanceof Error ? error.message : 'Cannot reach this Kubernetes context.'
}
function useQuery<T>(call: Call, op: string, args: Args, version = 0) {
  const key = JSON.stringify(args)
  const [state, set] = useState<{ data?: T; error?: string; key: string }>({ key: '' })
  useEffect(() => {
    let active = true
    set({ key })
    call<T>(op, JSON.parse(key))
      .then((data) => {
        if (active) set({ data, key })
      })
      .catch((error) => {
        if (active) set({ error: message(error), key })
      })
    return () => {
      active = false
    }
  }, [call, op, key, version])
  return state.key === key ? state : { data: undefined, error: '' }
}

export function Kubernetes(props: Props) {
  const [provision, setProvision] = useState(false)
  return (
    <div className="col kube">
      <div className="row">
        <div className="tabs">
          <button
            className={provision ? '' : 'active'}
            aria-pressed={!provision}
            onClick={() => setProvision(false)}
          >
            Cluster resources
          </button>
          <button
            className={provision ? 'active' : ''}
            aria-pressed={provision}
            onClick={() => setProvision(true)}
          >
            Omni provisioning
          </button>
        </div>
      </div>
      {provision ? <Omni {...props} /> : <ClusterResources {...props} />}
    </div>
  )
}

function ClusterResources({ call, demo, readOnly }: Props) {
  const query = demo ? fixture : call
  const [version, reload] = useState(0)
  const [selected, select] = useState('')
  const { data, error } = useQuery<{ configured: boolean; contexts: string[] }>(
    query,
    'kube.contexts',
    {},
    version,
  )
  const cluster = data?.contexts.includes(selected) ? selected : data?.contexts[0] || ''
  return (
    <div className="col kube">
      {(readOnly || demo) && (
        <div className="notice">
          {demo
            ? 'Sample cluster · Read-only Kubernetes and Helm preview.'
            : 'Server policy allows read-only Kubernetes access.'}
        </div>
      )}
      <section className="panel">
        <div className="panel-head">
          <div className="row">
            <h2>Cluster</h2>
            {cluster && data && (
              <Select label="Kubernetes context" value={cluster} options={data.contexts} change={select} />
            )}
          </div>
          <IconButton label="Refresh Kubernetes contexts" onClick={() => reload((v) => v + 1)}>
            <RefreshCw />
          </IconButton>
        </div>
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : !data ? (
          <Loading />
        ) : !data.configured ? (
          <div className="pad muted">
            Set ZENTAURI_KUBECONFIG on the server to a trusted kubeconfig file and install kubectl. Helm
            releases also require the Helm CLI.
          </div>
        ) : !cluster ? (
          <Empty>No Kubernetes contexts found.</Empty>
        ) : null}
      </section>
      {cluster && <Namespaces key={cluster} call={query} cluster={cluster} locked={readOnly || demo} />}
    </div>
  )
}

type Workspace = { call: Call; cluster: string; locked: boolean }
function Namespaces({ call, cluster, locked }: Workspace) {
  const [version, reload] = useState(0)
  const [selected, select] = useState('')
  const { data, error } = useQuery<{ namespaces: Namespace[] }>(call, 'kube.namespaces', { cluster }, version)
  if (error)
    return (
      <div className="error" role="alert">
        {error}
      </div>
    )
  if (!data) return <Loading />
  const current =
    data.namespaces.find((ns) => ns.name === selected) ||
    data.namespaces.find((ns) => ns.name === 'default') ||
    data.namespaces[0]
  if (!current) return <Empty>No active namespaces.</Empty>
  return (
    <Resources
      key={current.name}
      call={call}
      cluster={cluster}
      locked={locked}
      selected={current}
      namespaces={data.namespaces.map((n) => n.name)}
      select={select}
      refresh={() => reload((v) => v + 1)}
    />
  )
}

function cells(group: Group, row: RecordRow) {
  const images = row.containers?.map((c) => c.image).join(', ')
  switch (group) {
    case 'workloads':
      return [row.name, row.kind, row.ready + ' / ' + row.replicas, images]
    case 'pods':
      return [row.name, row.state, row.node, row.restarts, images]
    case 'network':
      return [row.name, row.kind, row.type, row.address, row.ports?.join(', ')]
    case 'storage':
      return [row.name, row.state, row.class, row.storage]
    case 'events':
      return [
        row.reason,
        row.type,
        row.object,
        row.count || 1,
        row.created ? new Date(row.created).toLocaleString() : null,
      ]
    case 'quotas':
      return [
        row.name,
        Object.entries(row.hard || {})
          .map(([key, v]) => key + '   ' + (row.used?.[key] || '0') + ' / ' + v)
          .join('\n'),
      ]
    case 'helm':
      return [row.name, row.chart, row.revision, row.state, row.created]
  }
}

function Resources({
  call,
  cluster,
  locked,
  selected,
  namespaces,
  select,
  refresh,
}: Workspace & {
  selected: Namespace
  namespaces: string[]
  select: (name: string) => void
  refresh: () => void
}) {
  const scope = { cluster, namespace: selected.name }
  const [group, setGroup] = useState<Group>('workloads')
  const [query, search] = useState('')
  const [version, reload] = useState(0)
  const [notice, setNotice] = useState('')
  const [dialog, open] = useState<Dialog>()
  const { data, error } = useQuery<Inventory>(call, 'kube.list', { ...scope, group }, version)
  const charts = data?.charts || []
  const rows =
    data?.rows.filter((row) =>
      cells(group, row).join(' ').toLowerCase().includes(query.trim().toLowerCase()),
    ) || []
  const controls = ['workloads', 'pods', 'helm'].includes(group)
  const close = () => open(undefined)
  const saved = (action: Action) => {
    close()
    setNotice(actions['kube.' + action] || 'Request accepted. Refresh to verify the current state.')
    if (action === 'security') refresh()
    else reload((v) => v + 1)
  }
  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <div className="row">
            <h2>Namespace</h2>
            <Select label="Namespace" value={selected.name} options={namespaces} change={select} />
          </div>
          <div className="row">
            <span className="muted">Pod security · {selected.security || tr('No enforce label')}</span>
            {!locked && (
              <>
                <IconButton label="Edit pod security" onClick={() => open({ action: 'security' })}>
                  <ShieldCheck />
                </IconButton>
                <button className="primary" onClick={() => open({ action: 'apply' })}>
                  <FileCode2 />
                  Apply YAML
                </button>
              </>
            )}
          </div>
        </div>
      </section>
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
      <section className="panel">
        <div className="panel-head">
          <div className="tabs">
            {(Object.keys(titles) as Group[]).map((key) => (
              <button
                key={key}
                className={key === group ? 'active' : ''}
                aria-pressed={group === key}
                onClick={() => {
                  setGroup(key)
                  search('')
                  setNotice('')
                }}
              >
                {tr(titles[key])}
              </button>
            ))}
          </div>
        </div>
        <div className="panel-head">
          <SearchBox
            placeholder={tr('Search ' + titles[group].toLowerCase() + '…')}
            value={query}
            change={search}
          />
          <div className="row">
            {!locked && group === 'quotas' && (
              <button onClick={() => open({ action: 'apply', yaml: quota })}>
                <Plus />
                Set quota
              </button>
            )}
            {!locked && group === 'helm' && !!charts.length && (
              <button className="primary" onClick={() => open({ action: 'install' })}>
                <Plus />
                Install chart
              </button>
            )}
            <IconButton label={tr('Refresh ' + titles[group])} onClick={() => reload((v) => v + 1)}>
              <RefreshCw />
            </IconButton>
          </div>
        </div>
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : !data ? (
          <Loading />
        ) : (
          <>
            {group === 'helm' && !locked && !charts.length && (
              <div className="notice">
                Add trusted .tgz packages to ZENTAURI_HELM_CHARTS on the server to enable installs and
                upgrades.
              </div>
            )}
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    {tabs[group].map((column) => (
                      <th key={column}>{column === 'Type' ? tr('Resource type') : tr(column)}</th>
                    ))}
                    {controls && <th>Actions</th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.kind + '/' + row.name}>
                      {cells(group, row).map((cell, i) => (
                        <td
                          key={i}
                          title={String(cell ?? '')}
                          className={group === 'quotas' ? 'quota-cell' : ''}
                        >
                          {cell ?? '—'}
                        </td>
                      ))}
                      {controls && (
                        <td>
                          <div className="controls">
                            {group === 'pods' && (
                              <IconButton
                                label={'Logs for ' + row.name}
                                onClick={() => open({ action: 'logs', row })}
                              >
                                <FileText />
                              </IconButton>
                            )}
                            {group === 'workloads' && !locked && (
                              <>
                                {row.kind !== 'DaemonSet' && (
                                  <IconButton
                                    label={'Scale ' + row.name}
                                    onClick={() => open({ action: 'scale', row })}
                                  >
                                    <Scaling />
                                  </IconButton>
                                )}
                                <IconButton
                                  label={'Restart ' + row.name}
                                  onClick={() => open({ action: 'restart', row })}
                                >
                                  <RefreshCw />
                                </IconButton>
                              </>
                            )}
                            {group === 'workloads' && locked && <span className="muted">Read only</span>}
                            {group === 'helm' && (
                              <>
                                <IconButton
                                  label={'History for ' + row.name}
                                  onClick={() => open({ action: 'history', row })}
                                >
                                  <History />
                                </IconButton>
                                {!locked && !!charts.length && (
                                  <IconButton
                                    label={'Upgrade ' + row.name}
                                    onClick={() => open({ action: 'upgrade', row })}
                                  >
                                    <Upload />
                                  </IconButton>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!rows.length && (
              <Empty>
                {query
                  ? 'No matches.'
                  : 'No ' + titles[group].toLowerCase() + ' resources in this namespace.'}
              </Empty>
            )}
          </>
        )}
      </section>
      {dialog &&
        (dialog.action === 'logs' && dialog.row ? (
          <Logs call={call} scope={scope} row={dialog.row} close={close} />
        ) : dialog.action === 'history' && dialog.row ? (
          <HistoryDialog
            call={call}
            scope={scope}
            row={dialog.row}
            close={close}
            locked={locked}
            open={open}
          />
        ) : (
          !locked && (
            <Change
              key={dialog.action}
              action={dialog.action as Action}
              row={dialog.row}
              initial={dialog.yaml}
              charts={charts}
              level={selected.security}
              call={call}
              scope={scope}
              saved={saved}
              close={close}
            />
          )
        ))}
    </>
  )
}

type DialogProps = { call: Call; scope: Scope; close: () => void }
function Logs({ call, scope, row, close }: DialogProps & { row: RecordRow }) {
  const names = row.containers?.map((c) => c.name) || []
  const [container, setContainer] = useState(names[0] || '')
  const [version, reload] = useState(0)
  const { data, error } = useQuery<{ text: string }>(
    call,
    'kube.logs',
    { ...scope, name: row.name, container },
    version,
  )
  return (
    <Modal title={tr('Pod logs') + ' · ' + row.name} onClose={close} wide>
      <div className="col">
        <div className="row spread">
          <Select label="Container" options={names} value={container} change={setContainer} />
          <button onClick={() => reload((v) => v + 1)}>
            <RefreshCw />
            Refresh
          </button>
        </div>
        {error ? (
          <div role="alert" className="error">
            {error}
          </div>
        ) : data ? (
          <pre>{data.text || 'No recent logs.'}</pre>
        ) : (
          <Loading />
        )}
      </div>
    </Modal>
  )
}
function HistoryDialog({
  call,
  scope,
  row,
  close,
  locked,
  open,
}: DialogProps & { row: RecordRow; locked: boolean; open: (d: Dialog) => void }) {
  const { data, error } = useQuery<Inventory>(call, 'kube.history', { ...scope, name: row.name })
  return (
    <Modal title={tr('Release history') + ' · ' + row.name} onClose={close} wide>
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : !data ? (
        <Loading />
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Revision</th>
                <th>Chart</th>
                <th>Status</th>
                <th>Restore</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((item) => (
                <tr key={item.revision}>
                  <td>{item.revision}</td>
                  <td>{item.chart}</td>
                  <td>{item.state}</td>
                  <td>
                    {Number(item.revision) === Number(row.revision) ? (
                      'Current'
                    ) : locked || !item.rollback ? (
                      'Read only'
                    ) : (
                      <button onClick={() => open({ action: 'rollback', row: item })}>Roll back</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Modal>
  )
}

function Change({
  action,
  row,
  initial,
  charts,
  level,
  call,
  scope,
  saved,
  close,
}: DialogProps & {
  action: Action
  row?: RecordRow
  initial?: string
  charts: string[]
  level: string
  saved: (a: Action) => void
}) {
  const [name, setName] = useState(row?.name || (action === 'install' ? '' : scope.namespace))
  const [replicas, count] = useState(String(row?.replicas ?? 1))
  const [policy, setPolicy] = useState(level === 'baseline' ? 'baseline' : 'restricted')
  const [chart, setChart] = useState(charts.includes(row?.chart + '.tgz') ? row?.chart + '.tgz' : '')
  const [values, setValues] = useState('')
  const [yaml, setYaml] = useState(initial || example)
  const [review, setReview] = useState<Review>()
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const preview = action === 'apply' && !review
  const helm = action === 'install' || action === 'upgrade'
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || (!preview && (!name || name !== confirm))) return
    setBusy(true)
    setError('')
    try {
      const base = { ...scope, name, confirm }
      if (preview) {
        setReview(await call<Review>('kube.review', { ...base, yaml }))
        return
      }
      const params: Record<Action, Args> = {
        apply: { yaml, review: review?.review },
        scale: { kind: row?.kind, replicas: Number(replicas), current: row?.replicas },
        restart: { kind: row?.kind },
        security: { level: policy },
        install: { chart, values },
        upgrade: { chart, values },
        rollback: { revision: Number(row?.revision) },
      }
      await call('kube.' + action, { ...base, ...params[action] })
      saved(action)
    } catch (e) {
      if (action === 'apply') {
        setReview(undefined)
        setConfirm('')
      }
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={tr(labels[action])}
      wide={action === 'apply' || helm}
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form onSubmit={submit}>
        <div className="muted">
          {scope.cluster} / {scope.namespace}
          {row ? ' / ' + row.name : ''}
        </div>
        <fieldset className="kube-options" disabled={busy}>
          {action === 'apply' && (
            <>
              <label>
                Namespaced manifests
                <textarea
                  value={yaml}
                  spellCheck={false}
                  rows={13}
                  required
                  onChange={(e) => {
                    setYaml(e.target.value)
                    setReview(undefined)
                    setConfirm('')
                    setError('')
                  }}
                />
              </label>
              {review ? (
                <div className="notice" role="status">
                  Server dry run passed for {review.targets.length} resources.{'\n'}
                  {review.targets.join('\n')}
                </div>
              ) : (
                <span className="muted">
                  Separate documents with ---. Review the server dry run before applying. Use only trusted
                  YAML.
                </span>
              )}
            </>
          )}
          {action === 'scale' && (
            <>
              <label>
                Desired replicas
                <input
                  type="number"
                  step={1}
                  min={0}
                  max={10000}
                  required
                  value={replicas}
                  onChange={(e) => count(e.target.value)}
                />
              </label>
              <div className="notice">
                {Number(replicas) === 0
                  ? 'All pods for this workload will stop.'
                  : 'Current desired replicas · ' + row?.replicas}
              </div>
            </>
          )}
          {action === 'restart' && (
            <div className="notice">
              Restart the pods of this {row?.kind}. The workload update strategy controls the rollout.
            </div>
          )}
          {action === 'security' && (
            <>
              <label>
                Pod Security Standard
                <select value={policy} onChange={(e) => setPolicy(e.target.value)}>
                  <option value="baseline">Baseline</option>
                  <option value="restricted">Restricted</option>
                </select>
              </label>
              <div className="notice">
                Set enforce, audit and warn labels for the entire namespace. Current enforcement ·{' '}
                {level || 'unset'}. This may block new pods or relax restrictions.
              </div>
            </>
          )}
          {helm && (
            <>
              {action === 'install' && (
                <label>
                  Release name
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={53}
                    placeholder="payments"
                  />
                </label>
              )}
              <label>
                Trusted chart package
                <select value={chart} required onChange={(e) => setChart(e.target.value)}>
                  <option value="">Select a package</option>
                  {charts.map((file) => (
                    <option key={file}>{file}</option>
                  ))}
                </select>
              </label>
              <label>
                Values YAML (optional)
                <textarea
                  value={values}
                  rows={6}
                  onChange={(e) => setValues(e.target.value)}
                  spellCheck={false}
                  placeholder="replicaCount: 2"
                />
              </label>
              <div className="notice">
                Hooks are disabled.{' '}
                {action === 'upgrade' ? 'Upgrading resets old values. Supply all overrides you need. ' : ''}
                Helm stores release values in the cluster.
              </div>
            </>
          )}
          {action === 'rollback' && (
            <div className="notice">
              Restore the saved manifest for revision {row?.revision} of {row?.chart}. This can replace
              running workloads.
            </div>
          )}
          {!preview && (
            <label>
              Type {name || 'the release name'} to confirm
              <input
                required
                value={confirm}
                autoComplete="off"
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
          )}
        </fieldset>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button
            type="submit"
            className={preview ? 'primary' : 'danger'}
            disabled={busy || (!preview && (!name || name !== confirm))}
          >
            {busy ? 'Submitting…' : preview ? 'Review changes' : tr(labels[action])}
          </button>
        </div>
      </form>
    </Modal>
  )
}
