import { safeDraft } from './everyday'
import { scopes } from './tasks'
import { tr } from './locale'
import { DockerPreview } from './DockerPreview'
import { useStackNavigation } from './stackNavigation'
import { containerPreview } from './dockerPreview'
import { useEffect, useState, type FormEvent } from 'react'
import {
  Activity,
  ArrowRight,
  Box,
  Clock3,
  Cpu,
  Download,
  FileCode2,
  HardDrive,
  History,
  Keyboard,
  Network,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Split,
  Tags,
  Terminal,
  Webhook,
} from 'lucide-react'
import type { Call } from './Resources'
import type { Container, Snapshot } from './model'
import { CopyText, Loading } from './ui'
import { ResourcePage } from './ResourcePage'
import './workloads.css'
import { Rows } from './WorkloadRows'
import { GpuSelector } from './GpuSelector'

type Props = {
  editCompose?: (yaml: string) => void
  call: Call
  op: string
  container?: Container
  ids?: string[]
  image?: string
  imageId?: string
  data?: Snapshot
  close: () => void
  saved: (message: string) => void
}
type Spec = Record<string, string | boolean>
type Details = {
  name: string
  running: boolean
  proof: string
  spec: Spec
  envKeys: string[]
  labelKeys: string[]
  volumes?: string[]
  hasWebhook: boolean
  hasRollback: boolean
}
type Operation = 'create' | 'edit' | 'duplicate' | 'rename' | 'update' | 'rollback' | 'webhook'
const operations: Record<Operation, string> = {
  create: 'Create container',
  edit: 'Edit',
  duplicate: 'Duplicate',
  rename: 'Rename',
  update: 'Update image',
  rollback: 'Rollback',
  webhook: 'Webhook',
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Cannot complete this container operation.'
const sections = [
  { title: 'General', icon: Settings2, fields: ['image', 'restart', 'hostname'] },
  { title: 'Network', icon: Network, fields: ['network', 'ports', 'ipv4', 'ipv6', 'dns', 'extraHosts'] },
  { title: 'Storage', icon: HardDrive, fields: ['mounts'] },
  { title: 'Environment', icon: Tags, fields: ['env', 'labels'] },
  {
    title: 'Runtime',
    icon: Terminal,
    fields: [
      'user',
      'workdir',
      'entrypoint',
      'command',
      'tty',
      'interactive',
      'init',
      'logDriver',
      'logOptions',
      'runtime',
      'sysctls',
    ],
  },
  {
    title: 'Resources',
    icon: Cpu,
    fields: ['cpus', 'memory', 'memoryReservation', 'shmSize', 'gpu', 'gpuCapabilities', 'devices'],
  },
  {
    title: 'Health',
    icon: Activity,
    fields: ['health', 'healthInterval', 'healthTimeout', 'healthRetries', 'healthStart'],
  },
  {
    title: 'Access',
    icon: ShieldCheck,
    fields: ['readOnly', 'privileged', 'noNewPrivileges', 'capAdd', 'capDrop'],
  },
] as const
type Section = (typeof sections)[number]['title']
type Draft = {
  name: string
  spec: Spec
  section: Section
  start: boolean
  pull: boolean
  disableHealth: boolean
  gpuCount: string
  gpuDevices: string
}
const blank: Spec = { network: 'bridge', restart: 'no', image: '' }
const count = (n: number) => n + ' ' + tr(n === 1 ? 'container' : 'containers')

export function Workloads(props: Props) {
  if (props.op === 'workload.history') return <RecoveryPoints {...props} />
  if (props.op === 'workload.commit' && props.container)
    return <CreateImage {...props} container={props.container} />
  return (
    <Configure key={JSON.stringify([props.op, props.container?.id, props.ids, props.image])} {...props} />
  )
}

function CreateImage({ container, call, saved, close }: Props & { container: Container }) {
  const [repo, setRepo] = useState('')
  const [tag, setTag] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const target = repo.trim() + ':' + tag.trim()
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || confirm !== container.name) return
    setBusy(true)
    setError('')
    try {
      await call('workload.commit', { id: container.id, name: target, confirm })
      saved('Created local image ' + target)
    } catch (e) {
      setError(message(e))
      setBusy(false)
    }
  }
  return (
    <ResourcePage
      title="Create image"
      subtitle={container.name + ' · ' + container.id.slice(0, 12)}
      onClose={() => !busy && close()}
    >
      <form className="panel pad col" onSubmit={submit}>
        <p>
          Save this container’s writable layer as a new local image. Mounted volumes and bind mounts are
          excluded. Docker pauses a running container during capture.
        </p>
        <div className="notice">
          Files, environment variables, labels and commands may contain secrets. Review the image before
          sharing it.
        </div>
        {container.stack && (
          <small>
            The Compose project and its services stay unchanged. Compose ownership labels are cleared on the
            image.
          </small>
        )}
        <div className="form-grid">
          <label>
            Repository
            <input
              required
              autoFocus
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="local/web"
            />
          </label>
          <label>
            New tag
            <input required value={tag} onChange={(e) => setTag(e.target.value)} placeholder="snapshot-1" />
          </label>
        </div>
        <label>
          Type {container.name} to confirm
          <input autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </label>
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        <div className="row tools">
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={busy || confirm !== container.name || !repo.trim() || !tag.trim()}
          >
            {busy ? 'Creating image…' : 'Create image'}
          </button>
        </div>
      </form>
    </ResourcePage>
  )
}

type Point = { owner: string; id: string; name: string; latest: boolean }
function RecoveryPoints({
  call,
  close,
  saved,
  container,
}: Pick<Props, 'call' | 'close' | 'saved' | 'container'>) {
  const [points, load] = useState<Point[]>()
  const [point, select] = useState<Point>()
  const [confirmation, type] = useState('')
  const [error, warn] = useState('')
  const [busy, working] = useState(false)
  useEffect(() => {
    let active = true
    call<{ points: Point[] }>('workload.history')
      .then(({ points }) => {
        if (active) load(points.filter((p) => !container || container.id === p.owner))
      })
      .catch((e) => {
        if (active) warn(message(e))
      })
    return () => {
      active = false
    }
  }, [call, container?.id])
  async function retire(event: FormEvent) {
    event.preventDefault()
    if (busy || !point || confirmation !== point.name) return
    working(true)
    warn('')
    try {
      await call('workload.discard', { id: point.id, owner: point.owner, confirm: confirmation })
      saved('Recovery point retired. Volumes were kept.')
    } catch (e) {
      warn(message(e))
      type('')
    } finally {
      working(false)
    }
  }
  function back() {
    if (busy) return
    if (!point) return close()
    select(undefined)
    type('')
    warn('')
  }
  return (
    <ResourcePage
      title={point ? 'Retire recovery point' : 'Recovery points'}
      subtitle={container?.name || 'Standalone containers'}
      onClose={back}
      wide
    >
      <div className="workload panel">
        {point ? (
          <form onSubmit={retire}>
            <div className="wl-body">
              <h2>
                <History /> Owner {point.owner.slice(0, 12)}
              </h2>
              <div className="row spread">
                <code className="wl-point">{point.name}</code>
                <CopyText text={point.name} />
              </div>
              <div className="notice">
                This permanently removes the stopped recovery container and its writable layer. Mounted
                volumes and the active container remain in place. If Docker already removed the point, only
                the saved reference is cleared.
              </div>
              <label>
                Type the full recovery name to confirm
                <input
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  value={confirmation}
                  onChange={(e) => type(e.target.value)}
                />
              </label>
              {error && (
                <div className="error" role="alert">
                  {error}
                </div>
              )}
            </div>
            <div className="wl-actions">
              <button type="button" disabled={busy} onClick={back}>
                Cancel
              </button>
              <button type="submit" className="danger" disabled={busy || confirmation !== point.name}>
                {busy ? 'Retiring…' : 'Retire recovery point'}
              </button>
            </div>
          </form>
        ) : (
          <div className="wl-body">
            <h2>
              <History /> Saved versions {points && <small>{points.length}</small>}
            </h2>
            <p className="muted">
              Each point is a stopped container. Rollback uses the latest point for its active container.
              Retiring it promotes the next older point, if available.
            </p>
            {error ? (
              <div className="error" role="alert">
                {error}
              </div>
            ) : !points ? (
              <Loading />
            ) : !points.length ? (
              <div className="empty">No saved recovery points.</div>
            ) : (
              <div className="wl-targets">
                {points.map((p) => (
                  <div key={p.id}>
                    <div className="wl-target-name">
                      <span>
                        <Clock3 />
                        <strong>{p.latest ? 'Latest' : 'Earlier'}</strong> · Owner {p.owner.slice(0, 12)}
                      </span>
                      <code>{p.name}</code>
                    </div>
                    <button type="button" onClick={() => select(p)}>
                      Retire
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </ResourcePage>
  )
}

function Configure(props: Props) {
  const { op, ids, container, call, close } = props
  const [records, setRecords] = useState<Details[]>()
  const [error, setError] = useState('')
  const [yaml, setYaml] = useState('')
  const key = JSON.stringify(ids || (container ? [container.id] : []))
  useEffect(() => {
    let active = true
    const selected: string[] = JSON.parse(key)
    setRecords(undefined)
    setError('')
    setYaml('')
    async function read() {
      if (op === 'workload.compose') {
        const result = await call<{ yaml: string }>(op, { ids: selected })
        if (active) setYaml(result.yaml)
      } else {
        const values = await Promise.all(selected.map((id) => call<Details>('workload.inspect', { id })))
        if (active) setRecords(values)
      }
    }
    void read().catch((e) => {
      if (active) setError(message(e))
    })
    return () => {
      active = false
    }
  }, [call, key, op])
  const action = op.slice('workload.'.length)
  const title =
    action === 'compose'
      ? tr('Export Compose')
      : action === 'create'
        ? tr('Create container')
        : container?.name || tr(action === 'update' ? 'Update' : 'Roll back') + ' ' + count(ids?.length || 0)
  if (yaml && !error)
    return <Export editCompose={props.editCompose} yaml={yaml} close={close} total={ids?.length || 1} />
  if (error || !records) {
    return (
      <ResourcePage title={title} onClose={close} wide>
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : (
          <Loading />
        )}
      </ResourcePage>
    )
  }
  return <Editor {...props} initial={action as Operation} records={records} title={title} />
}

function Export({
  yaml,
  close,
  total,
  editCompose,
}: {
  editCompose?: Props['editCompose']
  yaml: string
  close: () => void
  total: number
}) {
  function download() {
    const href = URL.createObjectURL(new Blob([yaml], { type: 'application/yaml' }))
    const link = document.createElement('a')
    link.href = href
    link.download = 'compose.yaml'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(href), 3000)
  }
  return (
    <ResourcePage
      title="Export Compose"
      subtitle={tr('Draft from') + ' ' + count(total)}
      onClose={close}
      wide
      actions={
        <>
          <button className={editCompose ? '' : 'primary'} onClick={download}>
            <Download /> Download YAML
          </button>
          {editCompose && (
            <button className="primary" onClick={() => editCompose(yaml)}>
              <FileCode2 />
              Open in stack editor
            </button>
          )}
        </>
      }
    >
      <div className="col workload">
        <div className="notice">
          This draft references existing storage and networks. Review paths, privileges and port conflicts.
          Supply environment, command and health check values using the placeholders. Labels are omitted.
        </div>
        <div className="panel">
          <div className="panel-head">
            <h2>
              <FileCode2 />
              compose.yaml
            </h2>
            <CopyText text={yaml} />
          </div>
          <pre className="wl-yaml" tabIndex={0}>
            {yaml}
          </pre>
        </div>
      </div>
    </ResourcePage>
  )
}

function Editor({
  initial,
  title,
  records,
  container,
  ids,
  image,
  imageId,
  data,
  close,
  saved: finish,
  call,
}: Props & { initial: Operation; title: string; records: Details[] }) {
  const source = records[0]
  const [action, choose] = useState(initial)
  const [drafts, setDrafts] = useState<Partial<Record<Operation, Draft>>>({})
  const seed: Spec =
    action === 'duplicate'
      ? { ...source.spec, ipv4: '', ipv6: '' }
      : source?.spec || { ...blank, image: image || '' }
  const [localId] = useState(() => imageId || data?.images.find((item) => item.name === image)?.id)
  const defaultPull = (!source && !image) || action === 'update' || action === 'webhook'
  const draft: Draft = drafts[action] ?? {
    name: action === 'duplicate' ? source.name + '-copy' : source?.name || '',
    spec: seed,
    section: 'General',
    start: action !== 'duplicate',
    pull: defaultPull,
    disableHealth: false,
    gpuCount: typeof seed.gpu === 'string' && /^\d+$/.test(seed.gpu) ? seed.gpu : '1',
    gpuDevices: typeof seed.gpu === 'string' && seed.gpu.startsWith('device=') ? seed.gpu : 'device=0',
  }
  const { spec, name, section, pull, start, disableHealth } = draft
  const [confirm, approve] = useState('')
  const [busy, working] = useState(false)
  const [error, warn] = useState('')
  const [url, setUrl] = useState('')
  const [hook, enabled] = useState(!!source?.hasWebhook)
  const [notice, inform] = useState('')
  const [grant, approvePrivilege] = useState('')
  const [history, showHistory] = useState(false)
  const [backupVolumes, setBackupVolumes] = useState(true)
  const [modified, markModified] = useState(false)
  const [gpuOpen, setGpuOpen] = useState<boolean>()
  const navigation = useStackNavigation(modified || busy, busy, {
    title: busy ? 'Container operation in progress' : 'Discard container settings?',
    message: busy
      ? 'Wait for Docker to finish before leaving.'
      : 'Leaving this page discards your unsaved container settings, including other action tabs.',
  })
  const draftKey =
    'zt:limits:' + JSON.stringify([scopes.get(call), action, container?.id || '', imageId || ''])
  function readDraft() {
    try {
      const v = JSON.parse(sessionStorage.getItem(draftKey) || 'null')
      if (v && Date.now() - v.time < 86400000 && v.proof === source?.proof) return safeDraft(v.spec)
    } catch {}
  }
  const [recover, offer] = useState(readDraft)
  useEffect(() => offer(readDraft()), [draftKey])
  const clearDraft = () => {
    try {
      sessionStorage.removeItem(draftKey)
    } catch {}
    offer(undefined)
  }
  const saved = (message: string) => {
    clearDraft()
    navigation.leave(() => finish(message))
  }
  const volumeNames = [...new Set(records.flatMap((r) => r.volumes || []))].sort()
  if (history)
    return (
      <>
        {navigation.confirmation}
        <RecoveryPoints container={container} call={call} close={() => showHistory(false)} saved={saved} />
      </>
    )
  const multiple = !!ids?.length
  const settings = ['create', 'edit', 'duplicate'].includes(action)
  const typed = multiple
    ? action === 'update'
      ? 'UPDATE'
      : 'ROLLBACK'
    : action === 'create'
      ? ''
      : action === 'duplicate'
        ? name
        : source?.name
  const invalid = action === 'rollback' && records.some((r) => !r.hasRollback)
  const changed: Spec = {}
  for (const [key, value] of Object.entries(spec)) {
    if (
      (!source || value !== seed[key]) &&
      (!['entrypoint', 'command', 'health', 'env', 'labels'].includes(key) || value !== '')
    )
      changed[key] = value
  }
  if (spec.network !== seed.network) {
    for (const key of ['ipv4', 'ipv6']) if (spec[key]) changed[key] = spec[key]
  }
  if (spec.logDriver !== seed.logDriver && spec.logOptions) changed.logOptions = spec.logOptions
  if (disableHealth) changed.health = ''
  const localRun = action === 'create' && !pull && !!image && spec.image === image
  if (localRun && localId) changed.image = localId
  const liveKeys = Object.keys(changed).filter(
    (key) => ['cpus', 'memory', 'restart'].includes(key) && changed[key] !== '',
  )
  const replaceKeys = Object.keys(changed).filter((key) => !liveKeys.includes(key))
  const labels: Record<string, string> = {
    cpus: 'CPU limit',
    memory: 'Memory limit',
    memoryReservation: 'Memory reservation',
    shmSize: 'Shared memory',
    extraHosts: 'Extra hosts',
    gpuCapabilities: 'GPU capabilities',
    noNewPrivileges: 'Block privilege escalation',
    restart: 'Restart policy',
    ipv4: 'IPv4',
    ipv6: 'IPv6',
    dns: 'DNS',
    gpu: 'GPU',
    capAdd: 'Added capabilities',
    capDrop: 'Dropped capabilities',
    readOnly: 'Read-only root',
    env: 'Environment',
    logDriver: 'Log driver',
    logOptions: 'Log rotation',
    health: 'Health check',
    healthStart: 'Start period',
    healthRetries: 'Retries',
    healthInterval: 'Health interval',
    healthTimeout: 'Health timeout',
    workdir: 'Working directory',
  }
  const fieldLabel = (key: string) => tr(labels[key] || key[0].toUpperCase() + key.slice(1))
  const live = action === 'edit' && !pull && liveKeys.length > 0 && !replaceKeys.length
  const unavailable =
    !!busy ||
    !!invalid ||
    (settings && !!spec.privileged && grant !== 'PRIVILEGED') ||
    (!!typed && confirm !== typed) ||
    (!multiple && !name) ||
    (settings && !spec.image) ||
    (localRun && !localId) ||
    (action === 'rename' && name === source?.name) ||
    (action === 'duplicate' && name === source?.name) ||
    (action === 'edit' && !pull && !Object.keys(changed).length)
  function patch(next: Partial<Draft>) {
    if (
      ['edit', 'duplicate', 'create', 'rename'].includes(action) &&
      Object.keys(next).some((k) => k !== 'section')
    )
      markModified(true)
    if (next.spec && scopes.get(call) && settings) {
      const keep = safeDraft(Object.fromEntries(Object.entries(next.spec).filter(([k, v]) => v !== seed[k])))
      try {
        if (Object.keys(keep).length)
          sessionStorage.setItem(
            draftKey,
            JSON.stringify({ time: Date.now(), proof: source?.proof, spec: keep }),
          )
        else sessionStorage.removeItem(draftKey)
      } catch {}
      offer(undefined)
    }
    setDrafts((prev) => ({ ...prev, [action]: { ...(prev[action] || draft), ...next } }))
    warn('')
  }
  function change(key: string, value: string | boolean) {
    const next: Partial<Draft> = { spec: { ...spec, [key]: value } }
    if (key === 'gpu' && typeof value === 'string') {
      if (!value || value === 'nvidia-direct') next.spec!.gpuCapabilities = ''
      if (value.startsWith('device=')) next.gpuDevices = value
      else if (/^\d+$/.test(value)) next.gpuCount = value
    }
    if (key === 'privileged') approvePrivilege('')
    patch(next)
  }
  function select(next: Operation) {
    if (action === next || busy) return
    choose(next)
    approvePrivilege('')
    warn('')
    approve('')
    inform('')
    setUrl('')
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (unavailable) return
    const button = (event.nativeEvent as SubmitEvent).submitter
    const revoke = button instanceof HTMLButtonElement && button.value === 'revoke'
    working(true)
    warn('')
    inform('')
    try {
      const id = container?.id
      const base = {
        name,
        id,
        proof: source?.proof,
        confirm: name,
        ...(settings && spec.privileged ? { grantPrivileged: grant } : {}),
      }
      if (live && button instanceof HTMLButtonElement && button.value === 'live') {
        await call('workload.live', { ...base, spec: changed })
        saved(name + ' updated in place')
        return
      }
      if (action === 'webhook') {
        const result = await call<{ token?: string }>('workload.webhook', {
          id,
          name,
          confirm,
          mode: revoke ? 'revoke' : 'rotate',
          pull,
        })
        enabled(!revoke)
        setUrl(result.token ? window.location.origin + '/api/workload/' + result.token : '')
        inform(revoke ? 'Webhook revoked.' : 'Copy the URL now. It cannot be retrieved later.')
        approve('')
        return
      }
      if (action === 'update' || action === 'rollback') {
        const targets = ids || (id ? [id] : [])
        await call('workload.' + action, {
          ids: targets,
          name: records.map((r) => r.name).join(', '),
          pull,
          backupVolumes: action === 'update' && backupVolumes,
          confirm: action === 'update' ? 'UPDATE' : 'ROLLBACK',
        })
        saved(tr(action === 'update' ? 'Updated' : 'Rolled back') + ' ' + count(targets.length))
      } else {
        await call('workload.' + action, action === 'rename' ? base : { ...base, spec: changed, pull, start })
        saved(
          name +
            (action === 'rename'
              ? ' renamed'
              : action === 'edit'
                ? ' recreated'
                : start
                  ? ' created and started'
                  : ' created'),
        )
      }
    } catch (e) {
      warn(message(e))
      approve('')
    } finally {
      working(false)
    }
  }
  function input(key: string, label: string, hint = '', extra = false) {
    const attrs = {
      value: String(spec[key] ?? ''),
      placeholder: hint,
      autoComplete: 'off',
      spellCheck: false,
      onChange: (e: { target: { value: string } }) => change(key, e.target.value),
    }
    return (
      <label key={key}>
        {tr(label)}
        {extra ? <textarea rows={3} {...attrs} /> : <input {...attrs} />}
      </label>
    )
  }
  function flag(key: string, label: string) {
    return (
      <label key={key} className="wl-check">
        <input type="checkbox" checked={!!spec[key]} onChange={(e) => change(key, e.target.checked)} />
        {tr(label)}
      </label>
    )
  }
  const pullOption = (
    <label className="wl-check">
      <input type="checkbox" checked={pull} onChange={(e) => patch({ pull: e.target.checked })} />
      {action === 'create' ? 'Pull before running' : 'Pull the latest image for this tag'}
    </label>
  )
  const trigger = {
    create: 'Create container',
    edit: 'Recreate container',
    duplicate: 'Create duplicate',
    rename: 'Rename container',
    update: 'Update',
    rollback: 'Roll back',
    webhook: hook ? 'Rotate URL' : 'Enable webhook',
  }[action]
  const gpu = String(spec.gpu || '')
  const direct = gpu === 'nvidia-direct'
  const presets = [
    { label: 'No GPU', value: '' },
    { label: 'All GPUs', value: 'all' },
    { label: 'GPU count', value: draft.gpuCount },
    { label: 'Device IDs', value: draft.gpuDevices },
    { label: 'NVIDIA direct (GPU 0)', value: 'nvidia-direct' },
  ]
  return (
    <ResourcePage
      title={title}
      subtitle={
        container && source ? (
          <span className="wl-source">
            <Box /> {source.running ? 'Running' : 'Stopped'} · {source.spec.image}
          </span>
        ) : action === 'create' ? (
          tr('Choose a name and image. Configure other settings as needed.')
        ) : (
          tr('Standalone containers')
        )
      }
      wide
      onClose={() => {
        if (!busy) close()
      }}
    >
      {navigation.confirmation}
      {settings && recover && (
        <div className="panel pad col">
          <strong>Unsaved resource settings</strong>
          <small>
            {Object.entries(recover)
              .map(([k, v]) => k + ' = ' + v)
              .join(' · ')}
          </small>
          <div className="row tools">
            <button onClick={() => patch({ spec: { ...spec, ...recover } })}>Restore draft</button>
            <button onClick={clearDraft}>Discard draft</button>
          </div>
        </div>
      )}
      <form className="workload" onSubmit={submit}>
        <fieldset disabled={busy}>
          {container && (
            <div className="wl-operations" role="group" aria-label="Container actions">
              {(Object.keys(operations) as Operation[])
                .filter((op) => op !== 'create')
                .map((op) => (
                  <button type="button" aria-pressed={action === op} key={op} onClick={() => select(op)}>
                    {tr(operations[op])}
                  </button>
                ))}
            </div>
          )}
          <div className="panel wl-shell">
            {settings && (
              <div className="wl-layout">
                <div className="wl-sections" role="group" aria-label="Container settings">
                  {sections.map(({ title: value, icon: Icon, fields }) => {
                    const modified =
                      fields.some((key) => key in changed && changed[key] !== seed[key]) ||
                      (value === 'General' &&
                        (name !== (source?.name || '') ||
                          pull !== defaultPull ||
                          start !== (action !== 'duplicate')))
                    return (
                      <button
                        type="button"
                        key={value}
                        aria-pressed={section === value}
                        onClick={() => patch({ section: value })}
                      >
                        <Icon /> {tr(value)}
                        {modified && <span className="wl-dot" title="Modified" />}
                      </button>
                    )
                  })}
                </div>
                <div className="wl-body" key={section}>
                  {section === 'General' && (
                    <>
                      <h2>Container settings</h2>
                      {action === 'duplicate' && (
                        <div className="wl-note">
                          <Split /> The copy inherits environment values and storage. Check shared data,
                          published ports and secrets before starting it.
                        </div>
                      )}
                      <div className="wl-grid">
                        <label>
                          Container name
                          <input
                            value={name}
                            onChange={(e) => patch({ name: e.target.value })}
                            readOnly={action === 'edit'}
                            placeholder="web-01"
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </label>
                        {input('image', 'Image', 'nginx:stable-alpine')}
                        <label>
                          Restart policy
                          <input
                            value={String(spec.restart || '')}
                            onChange={(e) => change('restart', e.target.value)}
                            list="wl-restart"
                            placeholder="on-failure:3"
                          />
                          <datalist id="wl-restart">
                            {['no', 'always', 'unless-stopped', 'on-failure'].map((s) => (
                              <option key={s}>{s}</option>
                            ))}
                          </datalist>
                        </label>
                        {input('hostname', 'Hostname', 'Automatic')}
                      </div>
                      <div className="wl-group">
                        <h3>Startup</h3>
                        {pullOption}
                        {localRun &&
                          (localId ? (
                            <small>
                              Using the selected local image <code>{localId}</code>. No registry request will
                              be made.
                            </small>
                          ) : (
                            <div className="error">
                              This local image is unavailable. Select it again in Images.
                            </div>
                          ))}
                        {action !== 'edit' && (
                          <label className="wl-check">
                            <input
                              type="checkbox"
                              checked={start}
                              onChange={(e) => patch({ start: e.target.checked })}
                            />
                            Start after creation
                          </label>
                        )}
                      </div>
                    </>
                  )}
                  {section === 'Environment' && (
                    <>
                      <h2>Environment and labels</h2>
                      <div className="wl-field">
                        {input(
                          'env',
                          source ? 'Environment changes' : 'Environment variables',
                          'KEY=value',
                          true,
                        )}
                        <small>
                          {source
                            ? 'Keep existing values by leaving this blank. Use KEY=value to override or -KEY to remove. '
                            : 'One KEY=value pair per line.'}
                          {!!source?.envKeys.length && 'Existing keys · ' + source.envKeys.join(', ')}
                        </small>
                      </div>
                      <div className="wl-field">
                        {input('labels', source ? 'Label changes' : 'Labels', 'owner=platform', true)}
                        <small>
                          One KEY=value or -KEY per line. Docker and Zentauri labels are reserved.{' '}
                          {!!source?.labelKeys.length && 'Existing keys · ' + source.labelKeys.join(', ')}
                        </small>
                      </div>
                    </>
                  )}
                  {section === 'Runtime' && (
                    <>
                      <h2>Process and command</h2>
                      <div className="wl-grid">
                        {input('user', 'User and group', '1000:1000')}
                        {input('workdir', 'Working directory', '/app')}
                      </div>
                      <Rows field="entrypoint" spec={spec} change={change} />
                      <Rows field="command" spec={spec} change={change} />
                      <div className="wl-group">
                        <h3>Engine settings</h3>
                        {input('runtime', 'Runtime', 'Engine default, e.g. runc')}
                        {input('sysctls', 'Namespaced sysctls', 'net.ipv4.ip_forward=1', true)}
                        <small>
                          Enter one key=value per line. Only namespaced network and IPC settings are accepted.
                        </small>
                        <h3>Logging</h3>
                        <label>
                          Log driver
                          <select
                            value={String(spec.logDriver || '')}
                            onChange={(e) =>
                              patch({ spec: { ...spec, logDriver: e.target.value, logOptions: '' } })
                            }
                          >
                            {Array.from(
                              new Set([
                                '',
                                'json-file',
                                'local',
                                'journald',
                                'none',
                                String(seed.logDriver || ''),
                              ]),
                            ).map((driver) => (
                              <option key={driver} value={driver}>
                                {driver || 'Engine default'}
                              </option>
                            ))}
                          </select>
                        </label>
                        {['json-file', 'local'].includes(String(spec.logDriver)) && (
                          <>
                            {input(
                              'logOptions',
                              'Rotation options',
                              'max-size=10m\nmax-file=3\ncompress=true',
                              true,
                            )}
                            <small>Use one option per line. Changing drivers resets existing options.</small>
                          </>
                        )}
                      </div>
                      <div className="wl-choices">
                        {flag('tty', 'Allocate a TTY')}
                        {flag('interactive', 'Keep stdin open')}
                        {flag('init', 'Use an init process')}
                      </div>
                    </>
                  )}
                  {section === 'Health' && (
                    <>
                      <h2>Health check</h2>
                      <p className="muted">
                        Leave the command blank to keep the current or image health check. Set timings in
                        seconds.
                      </p>
                      {!disableHealth && (
                        <>
                          {input('health', 'Health check · shell command', 'curl -f http://localhost/health')}
                          <div className="wl-grid">
                            {input('healthInterval', 'Interval (seconds)', '5')}
                            {input('healthTimeout', 'Timeout (seconds)', '3')}
                            {input('healthStart', 'Start period (seconds)', '0')}
                            {input('healthRetries', 'Retries', '3')}
                          </div>
                        </>
                      )}
                      <label className="wl-check">
                        <input
                          type="checkbox"
                          checked={disableHealth}
                          onChange={(e) => patch({ disableHealth: e.target.checked })}
                        />
                        Disable health check
                      </label>
                      <div className="wl-note">
                        <Activity /> On startup, Zentauri waits up to 90 seconds for a healthy result when a
                        check is configured.
                      </div>
                    </>
                  )}
                  {section === 'Network' && (
                    <>
                      <h2>Network and ports</h2>
                      <div className="wl-field">
                        <label>
                          Network
                          <select
                            value={String(spec.network || 'bridge')}
                            onChange={(e) =>
                              patch({ spec: { ...spec, network: e.target.value, ipv4: '', ipv6: '' } })
                            }
                          >
                            {Array.from(
                              new Set([
                                ...(data?.networks.map((n) => n.name) || []),
                                'bridge',
                                'none',
                                'host',
                                String(seed.network || 'bridge'),
                              ]),
                            ).map((n) => (
                              <option key={n}>{n}</option>
                            ))}
                          </select>
                        </label>
                        <small>
                          Changing the primary network preserves other attachments. Use a user-defined network
                          for fixed addresses.
                        </small>
                      </div>
                      {!['bridge', 'host', 'none', 'default'].includes(String(spec.network)) && (
                        <div className="wl-grid">
                          {input('ipv4', 'Fixed IPv4', 'Automatic')}
                          {input('ipv6', 'Fixed IPv6', 'Automatic')}
                        </div>
                      )}
                      {input('dns', 'DNS servers', '1.1.1.1, 1.0.0.1')}
                      {input('extraHosts', 'Extra hosts', 'internal.example=host-gateway', true)}
                      <small>One hostname=address per line. Use IPv4, IPv6 or host-gateway.</small>
                      <Rows field="ports" spec={spec} change={change} />
                      <small>
                        Without a host IP Docker publishes on every host interface. Leave the host port blank
                        for automatic assignment.
                      </small>
                    </>
                  )}
                  {section === 'Storage' && (
                    <>
                      <h2>Storage</h2>
                      <div className="wl-field">
                        <Rows field="mounts" spec={spec} change={change} data={data} />
                        <small>
                          Choose an existing volume or specify an absolute path on the Docker host. Editing
                          this list replaces explicit mounts.
                        </small>
                      </div>
                      <div className="notice">
                        Bind sources refer to the Docker host. Attaching sensitive host files or the Docker
                        socket can give the container control over the host.
                      </div>
                    </>
                  )}
                  {section === 'Resources' && (
                    <>
                      <h2>Resource limits</h2>
                      <div className="wl-grid">
                        {input('cpus', 'CPU cores', '0.5')}
                        {input('memory', 'Memory limit · MiB', '256')}
                        {input('memoryReservation', 'Memory reservation · MiB', '128')}
                        {input('shmSize', 'Shared memory · MiB', 'Engine default')}
                      </div>
                      <div className="wl-field">
                        <small>
                          A reservation is a soft limit under memory pressure. It must not exceed the hard
                          limit. Shared memory sets the size of /dev/shm.
                        </small>
                      </div>
                      <details
                        className="wl-gpu"
                        open={gpuOpen ?? !!gpu}
                        onToggle={(e) => setGpuOpen(e.currentTarget.open)}
                      >
                        <summary>GPU access{gpu ? ' · Configured' : ''}</summary>
                        {(gpuOpen ?? !!gpu) && (
                          <div className="wl-group">
                            <div className="wl-presets" role="group" aria-label="GPU presets">
                              {presets.map(({ label, value }) => (
                                <button
                                  key={label}
                                  type="button"
                                  aria-pressed={gpu === value}
                                  onClick={() => change('gpu', value)}
                                >
                                  {tr(label)}
                                </button>
                              ))}
                            </div>
                            <GpuSelector
                              call={call}
                              choice={gpu}
                              capabilities={String(spec.gpuCapabilities || '')}
                              change={change}
                            />
                            <div className="wl-field">
                              {!direct && input('gpu', 'GPU selector', 'all, a count, or device=0,1')}
                              {direct ? (
                                <details className="wl-direct" open>
                                  <summary>NVIDIA direct requirements</summary>
                                  <p>
                                    Shares GPU 0 and read-only NVIDIA driver files from a Linux x86-64 Debian
                                    or Ubuntu host with a compatible glibc image. No NVIDIA container runtime
                                    is required.
                                  </p>
                                  <small>
                                    Maps /dev/nvidia0, /dev/nvidiactl and /dev/nvidia-uvm. The host must
                                    provide /usr/bin/nvidia-smi and the libraries libcuda.so.1,
                                    libnvidia-ml.so.1 and libnvidia-ptxjitcompiler.so.1 under
                                    /usr/lib/x86_64-linux-gnu/. Rootless or restricted hosts may block access.
                                  </small>
                                </details>
                              ) : (
                                <small>
                                  Select a count or device IDs using the Docker GPU runtime or CDI.
                                </small>
                              )}
                            </div>
                          </div>
                        )}
                      </details>
                      <div className="wl-field">
                        {input('devices', 'Host devices', '/dev/video0:/dev/video0:rw', true)}
                        <small>
                          Map one device per line with r, w or m permissions.
                          {direct && ' NVIDIA direct manages its own device and driver mounts.'}
                        </small>
                      </div>
                    </>
                  )}
                  {section === 'Access' && (
                    <>
                      <h2>Filesystem and capabilities</h2>
                      {flag('readOnly', 'Read-only root filesystem')}
                      {flag('noNewPrivileges', 'Prevent new privileges')}
                      {flag('privileged', 'Privileged mode')}
                      <small>
                        Privileged containers can access all host devices and bypass normal isolation. Prefer
                        granting only the individual capabilities required.
                      </small>
                      <div className="wl-grid">
                        {input('capAdd', 'Add capabilities', 'NET_BIND_SERVICE')}
                        {input('capDrop', 'Drop capabilities', 'ALL')}
                      </div>
                      <small>
                        Separate Linux capabilities with commas. Only grant capabilities required by this
                        image.
                      </small>
                    </>
                  )}
                </div>
              </div>
            )}
            {action === 'rename' && (
              <div className="wl-body">
                <h2>
                  <Keyboard /> Rename container
                </h2>
                <label>
                  New name
                  <input value={name} onChange={(e) => patch({ name: e.target.value })} autoComplete="off" />
                </label>
                <div className="wl-note">
                  <ArrowRight />
                  The container ID and running state stay the same. Update clients that depend on the old
                  name.
                </div>
              </div>
            )}
            {(action === 'update' || action === 'rollback') && (
              <div className="wl-body">
                <h2>
                  {action === 'update' ? <RefreshCw /> : <RotateCcw />}{' '}
                  {action === 'update' ? 'Update image' : 'Roll back to the latest recovery point'}
                </h2>
                <div className="wl-targets">
                  {records.map((r) => (
                    <div key={r.name}>
                      <div className="wl-target-name">
                        <strong>{r.name}</strong>
                        <code>{r.spec.image}</code>
                      </div>
                      <small>
                        {action === 'rollback' && !r.hasRollback
                          ? 'No rollback point'
                          : r.running
                            ? 'Running'
                            : 'Stopped'}
                      </small>
                    </div>
                  ))}
                </div>
                {action === 'update' && pullOption}
                {action === 'update' && volumeNames.length > 0 && (
                  <div className="notice">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={backupVolumes}
                        onChange={(e) => setBackupVolumes(e.target.checked)}
                      />
                      Back up Docker volumes before updating
                    </label>
                    <p style={{ overflowWrap: 'anywhere' }}>{volumeNames.join(' · ')}</p>
                    <small>
                      Saves one local archive per volume. Bind mounts are excluded. Running databases may need
                      a separate dump. A failed backup cancels the update. Review archives in Volumes.
                    </small>
                  </div>
                )}
                {action === 'rollback' && container && (
                  <button className="wl-history" type="button" onClick={() => showHistory(true)}>
                    <History /> Manage recovery points
                  </button>
                )}
                <div className="notice">
                  {invalid
                    ? 'Every selected container needs a rollback point. Change the selection and try again.'
                    : action === 'update'
                      ? 'Recreate these standalone containers with their current settings. Running replacements must pass startup checks. Stopped containers stay stopped.'
                      : 'Restore each previous container under the active name. The current version becomes the next rollback point.'}{' '}
                  Rollback leaves changes to mounted data in place.
                </div>
              </div>
            )}
            {action === 'webhook' && (
              <div className="wl-body">
                <h2>
                  <Webhook /> Update webhook
                </h2>
                <p className="muted">
                  {hook
                    ? 'A webhook is active. Rotating invalidates its current URL.'
                    : 'Create a private POST URL to update this container.'}
                </p>
                {pullOption}
                <div className="notice">
                  Anyone with the URL can trigger an update and restart this workload. Protect it like a
                  password and use HTTPS.
                </div>
                {notice && <div role="status">{notice}</div>}
                {url && (
                  <div className="row">
                    <input aria-label="Webhook URL" readOnly value={url} onFocus={(e) => e.target.select()} />
                    <CopyText text={url} />
                  </div>
                )}
              </div>
            )}
            {action === 'edit' && (liveKeys.length > 0 || replaceKeys.length > 0 || pull) && (
              <div className="wl-review col">
                <strong>Review changes</strong>
                {[...liveKeys, ...replaceKeys].map((k) => {
                  const hidden = ['env', 'labels', 'health', 'entrypoint', 'command', 'logOptions'].includes(
                    k,
                  )
                  return (
                    <div key={k} className="wl-diff">
                      <small>{fieldLabel(k)}</small>
                      <code>− {hidden ? 'Hidden' : String(seed[k] ?? '') || 'Default'}</code>
                      <code>+ {hidden ? 'Updated privately' : String(changed[k] ?? '') || 'Default'}</code>
                    </div>
                  )
                })}
                {!!liveKeys.length && (
                  <small>
                    Can update in place ·{' '}
                    {liveKeys
                      .map(
                        (k) =>
                          fieldLabel(k) +
                          ' (' +
                          (seed[k] || tr('unlimited')) +
                          ' → ' +
                          changed[k] +
                          (k === 'memory' ? ' MiB' : '') +
                          ')',
                      )
                      .join(', ')}
                  </small>
                )}
                {(!!replaceKeys.length || pull) && (
                  <small>
                    Requires recreation ·{' '}
                    {[...replaceKeys.map(fieldLabel), ...(pull ? [tr('image pull')] : [])].join(', ')}
                  </small>
                )}
                {live && (
                  <small>
                    Apply in place keeps this ID and creates no recovery point. Lowering memory can stop the
                    process.
                  </small>
                )}
              </div>
            )}
            {action === 'edit' && (
              <div className="wl-note wl-review">
                <ShieldCheck /> Recreation keeps the previous container for rollback.{' '}
                {source.running
                  ? 'The replacement must pass startup checks.'
                  : 'This container will stay stopped.'}{' '}
                Volume data is shared across versions.
              </div>
            )}
            {action === 'create' && <DockerPreview text={containerPreview(name, changed, start, pull)} />}
            {settings && !!spec.privileged && (
              <div className="notice wl-review">
                <label>
                  Privileged mode can give this container full control of the Docker host. Type PRIVILEGED to
                  approve.
                  <input
                    value={grant}
                    onChange={(e) => approvePrivilege(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
              </div>
            )}
            {settings && section !== 'General' && (!name || !spec.image) && (
              <div className="wl-status">
                <button type="button" className="link" onClick={() => patch({ section: 'General' })}>
                  Enter a name and image in General <ArrowRight />
                </button>
              </div>
            )}
            {error && (
              <div className="error wl-status" role="alert">
                {error}
              </div>
            )}
            {busy && (
              <div className="muted wl-status" role="status">
                Waiting for Docker. Health checks can take up to 90 seconds per container.
              </div>
            )}
            <div className="wl-actions">
              {typed && !invalid ? (
                <label>
                  Type {typed} to confirm
                  <input
                    value={confirm}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => approve(e.target.value)}
                  />
                </label>
              ) : (
                action === 'create' && (
                  <small>
                    {start ? 'Starts immediately after creation.' : 'Creates a stopped container.'}
                  </small>
                )
              )}
              <div className="wl-buttons">
                <button type="button" disabled={busy} onClick={close}>
                  Cancel
                </button>
                {live && (
                  <button type="submit" className="primary" value="live" disabled={unavailable}>
                    Apply in place
                  </button>
                )}
                <button
                  type="submit"
                  className={
                    ['create', 'duplicate', 'rename', 'webhook'].includes(action) ? 'primary' : 'danger'
                  }
                  disabled={unavailable}
                >
                  {busy ? 'Working…' : tr(trigger)}
                </button>
                {action === 'webhook' && hook && (
                  <button type="submit" className="danger" value="revoke" disabled={unavailable}>
                    Revoke
                  </button>
                )}
              </div>
            </div>
          </div>
        </fieldset>
      </form>
    </ResourcePage>
  )
}
