import { tr } from './locale'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
const VisualCompose = lazy(() => import('./VisualCompose'))
import {
  Check,
  Clock3,
  FileCode2,
  Files,
  GitBranch,
  Layers3,
  Settings2,
  ShieldCheck,
  Copy,
  Database,
  Eye,
  EyeOff,
  Globe,
  History,
  RefreshCw,
  Rocket,
  RotateCcw,
  Trash2,
  Webhook,
} from 'lucide-react'
import { formatDate, type Args, type Details, type Deployment } from './model'
import { GitCredentialSelector } from './GitCredentials'
import { RegistrySelector } from './AccountSecurity'
import type { Open } from './Resources'
import type { Container } from './model'
import { IconButton, Loading } from './ui'
import { ResourcePage } from './ResourcePage'
import { StackReview, ServiceHealth, type Reviewed } from './StackReview'
import { GitSources, GitCheck } from './StackSources'
import { useStackNavigation } from './stackNavigation'
import './stack-pages.css'
import { StackInputs, UploadText, TemplateLibrary } from './StackInputs'

type Props = {
  open?: Open
  global?: boolean
  members?: Container[]
  containers?: Container[]
  appDraft?: import('./quickInstall').EditorDraft
  limits?: boolean
  initialPage?: 'Templates' | 'Sources'
  projects?: Deployment[]
  readOnly?: boolean
  onRefresh?: () => void
  gpuServices?: string[]
  name?: string
  call: <T = unknown>(op: string, args?: Args) => Promise<T>
  onClose: () => void
  onDone: (message: string) => void
  demo: boolean
  gitOnly?: boolean
  changeControl?: boolean
}
type Options = {
  safeUpdate?: boolean
  imageUpdates: boolean
  registryAccount: string
  credential: string
  stablePaths: boolean
  force: boolean
  pull: string
}
type Saved = Details &
  Partial<Options> & {
    webhookPull?: string
    tag?: boolean
    webhookEnabled?: boolean
    files?: string[]
    env?: string
    overrides?: string[]
    currentRevision?: string
    displayName?: string
  }
type Form = Pick<
  Details,
  'name' | 'source' | 'yaml' | 'repository' | 'branch' | 'file' | 'interval' | 'window'
> &
  Options & { tag: boolean; files: string[]; overrides: string[]; env: string }
type Prompt = { title: string; text: string; action: string; run: () => void; danger?: boolean }

const templates = {
  Nginx:
    'services:\n  web:\n    image: nginx:stable-alpine\n    cpus: "0.5"\n    mem_limit: 128m\n    restart: unless-stopped\n    ports:\n      - "127.0.0.1:8181:80"\n',
  Redis:
    'services:\n  cache:\n    image: redis:7-alpine\n    cpus: "0.5"\n    mem_limit: 128m\n    restart: unless-stopped\n    command: ["redis-server", "--appendonly", "yes"]\n    ports:\n      - "127.0.0.1:6380:6379"\n    volumes:\n      - cache:/data\n\nvolumes:\n  cache:\n',
}
function fields(item?: Saved, gitOnly = false): Form {
  return {
    name: item?.name ?? '',
    imageUpdates: !!item?.imageUpdates,
    safeUpdate: !!item?.safeUpdate,
    credential: item?.credential || '',
    registryAccount: item?.registryAccount || '',
    stablePaths: !gitOnly && !!item?.stablePaths,
    force: !!item?.force,
    pull: item?.pull || '',
    source: gitOnly ? 'git' : (item?.source ?? 'editor'),
    yaml: gitOnly ? '' : (item?.yaml ?? ''),
    repository: item?.repository ?? '',
    branch: item?.branch || 'main',
    tag: !!item?.tag,
    file: item?.file || 'compose.yaml',
    interval: item?.interval ?? 0,
    window: item?.window ?? '',
    files: item?.source === 'git' ? (item.files ?? []) : [],
    overrides: gitOnly ? [] : (item?.overrides ?? []),
    env: gitOnly ? '' : (item?.env ?? ''),
  }
}
function message(error: unknown) {
  return error instanceof Error ? error.message : 'The request failed. Please try again.'
}

function WebhookURL({ url }: { url: string }) {
  const [visible, setVisible] = useState(false)
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setVisible(true)
      setManual(true)
    }
  }
  return (
    <>
      <div className="row">
        <input
          style={{ minWidth: 0 }}
          aria-label="Webhook URL"
          type={visible ? 'text' : 'password'}
          autoComplete="off"
          readOnly
          value={url}
          onFocus={(event) => event.currentTarget.select()}
        />
        <IconButton label={visible ? 'Hide URL' : 'Show URL'} onClick={() => setVisible(!visible)}>
          {visible ? <EyeOff /> : <Eye />}
        </IconButton>
        <button onClick={copy}>
          {copied ? (
            <>
              <Check /> Copied
            </>
          ) : (
            <>
              <Copy /> Copy
            </>
          )}
        </button>
      </div>
      <div className="muted">
        {manual ? 'Select the URL and copy it manually. ' : ''}Store this URL securely. You can only see it
        until you leave this deployment.
      </div>
    </>
  )
}

export function DeployModal({
  name: original,
  containers = [],
  appDraft,
  limits,
  initialPage,
  projects = [],
  readOnly = false,
  onRefresh,
  gpuServices,
  call,
  onClose,
  onDone,
  demo,
  gitOnly = false,
  changeControl,
}: Props) {
  const [visual, toggleVisual] = useState(false)
  const [record, setProject] = useState<Saved>()
  const [copy, setCopy] = useState(false)
  const [display, setDisplay] = useState('')
  const name = copy ? undefined : original
  const project = copy ? undefined : record
  const [draft, setDraft] = useState<Form>(() => ({
    ...fields(undefined, gitOnly),
    ...(!original && !gitOnly && !changeControl ? appDraft : undefined),
  }))
  const [page, setPage] = useState<string>(initialPage || 'Configuration')
  const [review, setReview] = useState<Reviewed>()
  const [finished, setFinished] = useState<{ name: string; text: string }>()
  const [hookPull, setHookPull] = useState('')
  const [failed, fail] = useState('')
  const [webhook, setWebhook] = useState('')
  const [prompt, setPrompt] = useState<Prompt>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const request = useRef(call)
  request.current = call

  useEffect(() => {
    if (!name) return
    let active = true
    setError('')
    request
      .current<Saved>('deploy.details', { name })
      .then((item) => {
        if (!active) return
        if (!item) throw new Error('Managed stack not found.')
        setProject(item)
        setHookPull(item.webhookPull || '')
        setDisplay(item.displayName ?? '')
        setDraft(fields(item, gitOnly))
      })
      .catch((err) => {
        if (active) setError(message(err))
      })
    return () => {
      active = false
    }
  }, [name, retry, gitOnly])

  const patch = (change: Partial<Form>) => setDraft((value) => ({ ...value, ...change }))
  const saved = fields(project, gitOnly)
  const changed = JSON.stringify(saved) !== JSON.stringify(draft)
  const unsaved = changed || !!(project && display !== (project.displayName ?? ''))
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const deploying = !!review && busy
  const navigation = useStackNavigation(!finished && !deploying && (unsaved || !!review), busy)
  const clearsWebhook =
    project?.webhookEnabled &&
    (project.source === 'editor' ||
      draft.source !== 'git' ||
      draft.pull !== saved.pull ||
      draft.stablePaths !== saved.stablePaths ||
      draft.credential !== saved.credential ||
      draft.registryAccount !== saved.registryAccount ||
      saved.env ||
      draft.env ||
      saved.overrides.length > 0 ||
      draft.overrides.length > 0 ||
      draft.repository.trim() !== project.repository ||
      draft.branch.trim() !== project.branch ||
      draft.tag !== !!project.tag ||
      draft.file.trim() !== project.file ||
      JSON.stringify(draft.files) !== JSON.stringify(project.files ?? []))
  function cancel() {
    if (deploying) return onClose()
    if (busy) return
    if (review) {
      setReview(undefined)
      setError('')
    } else if (prompt) {
      setPrompt(undefined)
      setError('')
    } else if (unsaved) {
      setPrompt({
        title: 'Discard unsaved changes?',
        text: 'Leaving this page will discard your changes.',
        action: 'Discard changes',
        danger: true,
        run: () => navigation.leave(onClose),
      })
    } else onClose()
  }
  async function submit(action: string, args: Args, text: string) {
    if (busy || readOnly) return
    setError('')
    fail('')
    setBusy(true)
    try {
      if (!demo && ['save', 'sync', 'remove', 'rollback'].includes(action) && !args.review) {
        const input = { ...args, expectedRevision: project?.currentRevision || project?.revision || '' }
        const plan = await call<Reviewed['plan']>('deploy.preview', { ...input, action })
        setReview({ action, args: input, text, plan })
        setPrompt(undefined)
      } else if (action === 'token') {
        const { token } = await call<{ token: string }>('deploy.token', {
          name,
          expectedRevision: project?.currentRevision || project?.revision,
          webhookPull: hookPull,
        })
        setWebhook(
          (demo ? 'https://demo.invalid' : location.origin) + '/api/webhook/' + encodeURIComponent(token),
        )
        setPrompt(undefined)
        if (project) setProject({ ...project, webhookEnabled: true, webhookPull: hookPull })
      } else if (action === 'disableToken' && project) {
        await call('deploy.disableToken', { name })
        setWebhook('')
        setProject({ ...project, webhookEnabled: false })
        setPrompt(undefined)
      } else {
        await call('deploy.' + action, args)
        if (!mounted.current) return
        if (!demo && ['save', 'sync', 'rollback'].includes(action)) {
          navigation.leave()
          setReview(undefined)
          setFinished({ name: String(args.name), text })
          onRefresh?.()
        } else navigation.leave(() => onDone(text))
      }
    } catch (err) {
      if (!mounted.current) return
      setError(message(err))
      if (args.review && ['save', 'sync', 'rollback'].includes(action) && !demo) {
        try {
          const state = await call<{ pending: boolean }>('deploy.readiness', { name: args.name })
          if (state.pending) {
            setReview(undefined)
            setPrompt(undefined)
            fail(String(args.name))
            onRefresh?.()
          }
        } catch {
          /* Validation can fail before the first record is saved. */
        }
      }
    } finally {
      setBusy(false)
    }
  }
  function save() {
    const data =
      draft.source === 'git'
        ? {
            ...draft,
            yaml: '',
            files: draft.files.map((f) => f.trim()),
            repository: draft.repository.trim(),
            branch: draft.branch.trim(),
            file: draft.file.trim(),
            window: draft.window.trim(),
          }
        : {
            ...fields(),
            name: draft.name,
            yaml: draft.yaml,
            overrides: draft.overrides,
            env: draft.env,
            pull: draft.pull,
            registryAccount: draft.registryAccount,
            safeUpdate: !!draft.safeUpdate,
            imageUpdates: draft.imageUpdates,
            force: draft.force,
            interval: draft.interval,
            window: draft.window.trim(),
          }
    if (data.source === 'editor' && !data.yaml.trim())
      return setError('Enter your Compose YAML or choose a template.')
    if (data.source === 'editor' && draft.imageUpdates && !['', 'always'].includes(draft.pull))
      return setError('Use Default or Always pull with scheduled image updates.')
    if (data.source === 'git') {
      let valid = false
      try {
        const url = new URL(data.repository)
        valid =
          url.protocol === 'https:' &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          url.pathname !== '/'
      } catch {
        /* Show the same hint for malformed URLs. */
      }
      if (!valid) return setError('Enter an HTTPS repository URL without credentials or query parameters.')
      if (!data.branch || !data.file) return setError('Enter a branch and a Compose file path.')
      if (data.file.startsWith('/') || data.file.includes('\\') || data.file.split('/').includes('..'))
        return setError('Enter the Compose file path relative to the repository root.')
      if (data.window && data.window.slice(0, 5) === data.window.slice(-5))
        return setError('Choose different start and end times.')
    }
    const extra = copy ? { copyOf: original, copyRevision: record?.currentRevision ?? record?.revision } : {}
    const run = () => void submit('save', { ...data, ...extra, createOnly: !name }, data.name + ' deployed')
    if (project?.imported)
      setPrompt({
        title: 'Deploy the imported stack?',
        action: 'Deploy stack',
        text: 'This starts managing the project from the saved copy. Compose may recreate containers, start stopped services and replace services. Stop other deployment automation first.',
        run,
      })
    else run()
  }
  function useTemplate(key: keyof typeof templates) {
    const run = () => {
      const generated = Object.entries(templates).some(
        ([label, yaml]) => draft.name === label.toLowerCase() && draft.yaml === yaml,
      )
      patch({ name: !draft.name || generated ? key.toLowerCase() : draft.name, yaml: templates[key] })
      setPrompt(undefined)
      setError('')
    }
    if (!draft.yaml.trim() || Object.values(templates).includes(draft.yaml)) run()
    else
      setPrompt({
        title: 'Replace your draft?',
        text: 'The ' + key + ' template will replace the YAML in the editor.',
        action: 'Use template',
        run,
      })
  }

  if (finished)
    return (
      <ResourcePage
        title={finished.text}
        subtitle="Compose finished. Check the service status below."
        onClose={() => onDone(finished.text)}
        actions={
          <button className="primary" onClick={() => onDone(finished.text)}>
            Done
          </button>
        }
      >
        <div className="stack-page col">
          <ServiceHealth
            call={call}
            name={finished.name}
            onRollback={onDone}
            readOnly={readOnly || gitOnly}
          />
          <a className="link" href={'#/stacks/view/' + encodeURIComponent(finished.name)}>
            Open stack and service logs
          </a>
        </div>
      </ResourcePage>
    )

  if (name && !project)
    return (
      <ResourcePage title={name} subtitle="Deployment configuration" onClose={onClose} wide>
        {error ? (
          <div className="panel stack-section col">
            <div role="alert" className="error">
              {error}
            </div>
            <div className="stack-buttons">
              <button onClick={onClose}>Cancel</button>
              <button className="primary" onClick={() => setRetry(retry + 1)}>
                Retry
              </button>
            </div>
          </div>
        ) : (
          <Loading />
        )}
      </ResourcePage>
    )

  const tabs: Record<string, typeof Settings2> = {
    Configuration: FileCode2,
    Templates: Files,
    Revisions: History,
    Webhook,
    Sources: GitBranch,
    Settings: Settings2,
  }
  const pages = [
    'Configuration',
    'Templates',
    ...(!project && !copy ? ['Sources'] : []),
    ...(project ? ['Revisions'] : []),
    ...(project && !project.imported && (!gitOnly || project.source === 'git') ? ['Webhook'] : []),
    ...(project && !demo ? ['Settings'] : []),
  ]
  const history = project
    ? [
        ...(project.revision
          ? [
              project.history.find((r) => r.revision === project.revision) ?? {
                revision: project.revision,
                time: project.updated,
              },
            ]
          : []),
        ...project.history.filter((r) => r.revision !== project.revision),
      ]
    : []
  const alert = error && (
    <div role="alert" className="error">
      {error}
    </div>
  )
  const remove = () =>
    project?.imported
      ? setPrompt({
          title: 'Detach the saved Compose file?',
          action: 'Detach file',
          text: 'Zentauri will forget its copy. All Docker resources, original files and any separate management assignment stay in place.',
          run: () => submit('detach', { name, confirm: name }, 'Compose file detached'),
        })
      : setPrompt({
          title: 'Remove ' + name + '?',
          action: 'Remove stack',
          danger: true,
          text: 'This removes the stack’s containers, project networks and revision history. Named volumes and stored checkout files are retained.',
          run: () => submit('remove', { name }, name + ' removed'),
        })

  return (
    <ResourcePage
      title={
        page === 'Sources'
          ? 'Git sources'
          : initialPage === 'Templates' && page === 'Templates'
            ? 'App Store'
            : copy
              ? 'Duplicate stack'
              : name
                ? tr('Configure') + ' ' + (project?.displayName || name)
                : 'Deploy stack'
      }
      icon={
        <span className="app-icon stack-symbol">{copy ? <Copy /> : name ? <Settings2 /> : <Rocket />}</span>
      }
      subtitle={
        page === 'Sources'
          ? 'Compare remote references and manage Git deployments'
          : page === 'Templates'
            ? 'Browse reusable Compose definitions'
            : name
              ? tr('Deployment · Docker project') + ' ' + name
              : copy
                ? tr('Copy of') + ' ' + original
                : 'Create a Docker Compose project'
      }
      onClose={cancel}
      status={
        deploying ? (
          <span className="pill">Running in background</span>
        ) : (
          unsaved && <span className="pill">Unsaved changes</span>
        )
      }
    >
      <div className="stack-page col">
        {navigation.confirmation}
        {readOnly && <div className="notice">Read-only mode. Deployment changes are unavailable.</div>}
        {failed && (
          <div className="col">
            <ServiceHealth
              call={call}
              name={failed}
              readOnly={readOnly || gitOnly}
              onRollback={(text) => navigation.leave(() => onDone(text))}
            />
            <a href={'#/stacks/view/' + encodeURIComponent(failed)} className="link">
              Open saved stack and service logs
            </a>
          </div>
        )}
        {review ? (
          <>
            {alert}
            <StackReview
              request={review}
              busy={busy || readOnly}
              back={cancel}
              confirm={(removeOrphans) =>
                void submit(
                  review.action,
                  { ...review.args, review: review.plan.review, removeOrphans },
                  review.text,
                )
              }
            />
          </>
        ) : prompt ? (
          <section className="panel stack-section stack-confirm col" aria-label="Confirm action">
            <h2>{tr(prompt.title)}</h2>
            <p className="muted">{tr(prompt.text)}</p>
            {alert}
            <div className="stack-buttons">
              <button autoFocus disabled={busy} onClick={cancel}>
                {prompt.action === 'Discard changes' ? 'Stay' : 'Cancel'}
              </button>
              <button
                disabled={busy || (readOnly && prompt.action !== 'Discard changes')}
                className={prompt.danger ? 'danger' : 'primary'}
                onClick={prompt.run}
              >
                {busy ? 'Working…' : tr(prompt.action)}
              </button>
            </div>
          </section>
        ) : (
          <>
            {pages.length > 1 && (
              <nav className="stack-tabs" aria-label="Deployment">
                {pages.map((p) => {
                  const Icon = tabs[p]
                  return (
                    <button
                      aria-current={page === p ? 'page' : undefined}
                      key={p}
                      disabled={busy}
                      className={page === p ? 'active' : ''}
                      onClick={() => {
                        setPage(p)
                        setError('')
                      }}
                    >
                      <Icon /> {p === 'Templates' ? 'App Store' : tr(p)}
                    </button>
                  )
                })}
              </nav>
            )}
            {page === 'Sources' && <GitSources call={call} projects={projects} disabled={readOnly || demo} />}
            {page === 'Templates' && (
              <TemplateLibrary
                limits={limits}
                call={call}
                demo={demo}
                gpu={!!gpuServices}
                readOnly={readOnly}
                draft={draft}
                gitOnly={gitOnly}
                busy={busy}
                setBusy={setBusy}
                apply={(item) => {
                  patch({
                    ...fields(undefined, gitOnly),
                    name: draft.name || item.name,
                    source: item.source === 'git' ? 'git' : 'editor',
                    repository: item.repository || '',
                    branch: item.branch || 'main',
                    tag: !!item.tag,
                    file: item.file || 'compose.yaml',
                    files: item.files || [],
                    yaml: item.yaml,
                    overrides: item.overrides,
                    env: item.env || '',
                  })
                  setPage('Configuration')
                }}
              />
            )}
            {page === 'Settings' && project && (
              <div className="col">
                {changed && (
                  <div className="notice">Save or discard your draft before changing stack settings.</div>
                )}
                {alert}
                <div className="stack-settings">
                  <form
                    className="panel stack-section"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void submit('rename', { name, displayName: display }, 'Stack name updated')
                    }}
                  >
                    <h2>
                      <Settings2 /> Stack identity
                    </h2>
                    <label>
                      Display name
                      <input
                        maxLength={80}
                        disabled={busy}
                        value={display}
                        placeholder={name}
                        onChange={(e) => setDisplay(e.target.value)}
                      />
                    </label>
                    <div className="muted">
                      Docker project ID <code>{name}</code> stays unchanged. Renaming preserves container IDs,
                      volume data and automation. Clear the display name to show only the ID.
                    </div>
                    <div className="stack-buttons">
                      <button
                        disabled={readOnly || busy || changed || display === (project.displayName ?? '')}
                        className="primary"
                      >
                        Rename stack
                      </button>
                    </div>
                  </form>
                  {(!gitOnly || project.source === 'git') && (
                    <section className="panel stack-section col">
                      <h2>
                        <Copy /> Duplicate stack
                      </h2>
                      <div className="muted">
                        Start an editable copy using the saved configuration. Volume data, imported .env
                        values, history, polling and webhooks are excluded. Git copies use the current branch
                        tip.
                      </div>
                      <div className="stack-buttons">
                        <button
                          disabled={readOnly || busy || changed}
                          onClick={() => {
                            setDraft({
                              ...fields(project, gitOnly),
                              name: project.name.slice(0, 58) + '-copy',
                              interval: 0,
                              env: '',
                              force: false,
                              credential: '',
                              registryAccount: '',
                              stablePaths: false,
                              imageUpdates: false,
                              window: '',
                            })
                            setCopy(true)
                            setPage('Configuration')
                          }}
                        >
                          <Copy />
                          Duplicate stack
                        </button>
                      </div>
                    </section>
                  )}
                </div>
                <section className="panel stack-section stack-danger">
                  <div className="col">
                    <h2>{project.imported ? 'Detach saved Compose file' : 'Remove stack'}</h2>
                    <p className="muted">
                      {project.imported
                        ? 'Forget the saved copy and leave Docker resources and original files in place.'
                        : 'Remove the containers, project networks and revision history. Named volumes and checkout files are retained.'}
                    </p>
                  </div>
                  <button className="danger" disabled={readOnly || busy || changed} onClick={remove}>
                    <Trash2 /> {project.imported ? 'Detach file' : 'Remove'}
                  </button>
                </section>
              </div>
            )}
            {page === 'Configuration' && (
              <form
                className="stack-configuration"
                onSubmit={(event) => {
                  event.preventDefault()
                  save()
                }}
              >
                {copy && (
                  <div className="notice">
                    Copy of {original}. Check environment values and credentials before deploying. Remove
                    fixed host ports, bind mounts, external resources and custom container names. Named
                    volumes start empty.
                  </div>
                )}
                {project?.imported && (
                  <div className="notice">
                    The imported copy has not been deployed. A deployment can recreate containers and start
                    stopped services. Stop any other deployment automation first.
                  </div>
                )}
                {project?.message && <div className="error">{project.message}</div>}
                {gitOnly && (
                  <div className="muted">
                    {changeControl
                      ? 'Each Git deployment needs an active change approval for this stack, repository, branch, all ordered Compose paths and exact commit.'
                      : 'Server policy allows deployments from Git only.'}
                    {project?.source === 'editor' &&
                      ' Choose a repository to replace the saved Compose file.'}
                  </div>
                )}
                <div className="stack-layout">
                  <div className="col">
                    <section className="panel stack-section col">
                      <h2>
                        <Layers3 /> Project
                      </h2>
                      <div className="form-grid">
                        <label>
                          Stack name
                          <input
                            required
                            disabled={!!name || busy}
                            placeholder="my-app"
                            value={draft.name}
                            maxLength={63}
                            pattern="[a-z0-9][a-z0-9_\-]*"
                            title="Start with a lowercase letter or digit. Use lowercase letters, digits, hyphens and underscores."
                            onChange={(event) => patch({ name: event.target.value })}
                          />
                        </label>
                        <label>
                          Source
                          <select
                            disabled={gitOnly || busy}
                            value={draft.source}
                            onChange={(event) => {
                              patch({
                                source: event.target.value as Form['source'],
                                force: false,
                                interval: 0,
                                window: '',
                                imageUpdates: false,
                              })
                              setError('')
                            }}
                          >
                            {!gitOnly && <option value="editor">Compose editor</option>}
                            <option value="git">Git repository</option>
                          </select>
                        </label>
                      </div>
                    </section>
                    {draft.source === 'editor' ? (
                      <section className="panel stack-section col">
                        <div className="row stack-wrap">
                          <h2 className="stack-grow">
                            <FileCode2 />
                            <label htmlFor="compose-yaml">compose.yaml</label>
                          </h2>
                          {!demo && (
                            <UploadText
                              label="Load YAML"
                              disabled={busy}
                              save={(yaml) => patch({ yaml })}
                              fail={setError}
                            />
                          )}
                          {!project &&
                            (Object.keys(templates) as (keyof typeof templates)[]).map((key) => (
                              <button
                                type="button"
                                disabled={busy}
                                key={key}
                                title={'Use ' + key + ' template'}
                                onClick={() => useTemplate(key)}
                              >
                                {key === 'Nginx' ? <Globe /> : <Database />}
                                {key}
                              </button>
                            ))}
                        </div>
                        <button type="button" aria-expanded={visual} onClick={() => toggleVisual(!visual)}>
                          <Layers3 />
                          {visual ? 'Hide visual builder' : 'Visual builder'}
                        </button>
                        {visual && (
                          <Suspense fallback={<small>Loading diagram…</small>}>
                            <VisualCompose
                              yaml={draft.yaml}
                              stack={draft.name}
                              containers={containers}
                              write={(yaml) => patch({ yaml })}
                              disabled={busy || readOnly}
                            />
                          </Suspense>
                        )}
                        <textarea
                          required
                          id="compose-yaml"
                          className="stack-editor"
                          rows={14}
                          spellCheck={false}
                          disabled={busy}
                          placeholder={'services:\n  web:\n    image: nginx:stable-alpine'}
                          value={draft.yaml}
                          onChange={(event) => patch({ yaml: event.target.value })}
                        />
                      </section>
                    ) : (
                      <>
                        <section className="panel stack-section col">
                          <h2>
                            <GitBranch /> Repository
                          </h2>
                          <div className="form-grid">
                            <label className="wide">
                              HTTPS repository URL
                              <input
                                type="url"
                                required
                                autoComplete="off"
                                spellCheck={false}
                                maxLength={2048}
                                disabled={busy}
                                placeholder="https://github.com/org/project.git"
                                value={draft.repository}
                                onChange={(event) =>
                                  patch({ repository: event.target.value, credential: '' })
                                }
                              />
                            </label>
                            <label>
                              {draft.tag ? 'Tag' : 'Branch'}
                              <input
                                required
                                disabled={busy}
                                maxLength={255}
                                spellCheck={false}
                                value={draft.branch}
                                onChange={(event) => patch({ branch: event.target.value })}
                              />
                            </label>
                            <label>
                              Compose file
                              <input
                                required
                                disabled={busy}
                                maxLength={512}
                                spellCheck={false}
                                value={draft.file}
                                onChange={(event) => patch({ file: event.target.value })}
                              />
                            </label>
                          </div>
                          {!demo && (
                            <GitCredentialSelector
                              call={call}
                              repository={draft.repository}
                              value={draft.credential}
                              change={(credential) => patch({ credential })}
                              disabled={busy || readOnly}
                            />
                          )}
                          {!demo && (
                            <GitCheck
                              credential={draft.credential}
                              call={call}
                              url={draft.repository}
                              busy={busy || readOnly}
                              patch={patch}
                              branchesOnly={changeControl}
                              tag={draft.tag}
                            />
                          )}
                          {!gitOnly && !demo && (
                            <>
                              <label className="check">
                                <input
                                  type="checkbox"
                                  checked={draft.stablePaths}
                                  disabled={busy}
                                  onChange={(event) => patch({ stablePaths: event.target.checked })}
                                />{' '}
                                Use a stable project directory
                              </label>
                              {draft.stablePaths && (
                                <p className="notice">
                                  All relative paths resolve under ZENTAURI_GIT_BIND_ROOT/
                                  {draft.name || 'project'}. Pre-create the project directory and bind sources
                                  at the same path on this Docker host and server. Implicit .env loading is
                                  disabled.
                                </p>
                              )}
                            </>
                          )}
                        </section>
                        <section className="panel stack-section col">
                          <h2>
                            <Clock3 /> Automatic updates
                          </h2>
                          <div className="form-grid">
                            <label>
                              Poll interval (minutes)
                              <input
                                type="number"
                                disabled={busy}
                                min={0}
                                max={10080}
                                step={1}
                                value={draft.interval}
                                onChange={(event) => patch({ interval: Number(event.target.value) })}
                              />
                            </label>
                            <label>
                              Change window (UTC)
                              <input
                                placeholder="22:00-03:00"
                                disabled={busy}
                                value={draft.window}
                                pattern="([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]"
                                title="Use HH:MM-HH:MM in UTC or leave blank"
                                onChange={(event) => patch({ window: event.target.value })}
                              />
                            </label>
                          </div>
                          {!demo && (
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={draft.force}
                                disabled={busy}
                                onChange={(event) => patch({ force: event.target.checked })}
                              />{' '}
                              Reapply on every poll, even if the commit is unchanged
                            </label>
                          )}
                          {draft.force && (
                            <p className="notice">
                              Each poll can start stopped services or replace containers. Select Always pull
                              to check for new images under the same tag.
                            </p>
                          )}
                          <div className="muted">
                            Set the interval to 0 to disable polling. The optional time window applies to
                            polling and webhooks only.
                          </div>
                        </section>
                      </>
                    )}
                    {!demo && draft.source === 'editor' && (
                      <section className="panel stack-section col">
                        <h2>
                          <Clock3 /> Automatic image updates
                        </h2>
                        <label className="check">
                          <input
                            type="checkbox"
                            checked={draft.imageUpdates}
                            disabled={busy}
                            onChange={(event) =>
                              patch({
                                imageUpdates: event.target.checked,
                                force: false,
                                interval: event.target.checked ? 60 : 0,
                                window: '',
                              })
                            }
                          />{' '}
                          Poll tagged images and deploy updates automatically
                        </label>
                        {draft.imageUpdates && (
                          <>
                            <div className="form-grid">
                              <label>
                                Poll interval (minutes)
                                <input
                                  required
                                  type="number"
                                  step={1}
                                  min={1}
                                  max={10080}
                                  value={draft.interval || ''}
                                  onChange={(event) => patch({ interval: Number(event.target.value) })}
                                />
                              </label>
                              <label>
                                Change window (UTC)
                                <input
                                  pattern="([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]"
                                  placeholder="22:00-03:00"
                                  value={draft.window}
                                  onChange={(event) => patch({ window: event.target.value })}
                                />
                              </label>
                            </div>
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={draft.force}
                                disabled={busy}
                                onChange={(event) => patch({ force: event.target.checked })}
                              />{' '}
                              Pull and reapply on every poll without checking for digest changes first
                            </label>
                            <div className="notice">
                              Automation may recreate containers. All services must be running, match the
                              saved definition and use images without builds. A change to one tag triggers the
                              whole project. Back up persistent data first.
                            </div>
                            <small>
                              Local default context · up to 24 services · Default or Always pull only. A
                              change window also limits editor webhooks.
                            </small>
                          </>
                        )}
                      </section>
                    )}
                    {!demo && (
                      <StackInputs
                        gitOnly={gitOnly}
                        gpuServices={gpuServices}
                        {...draft}
                        git={draft.source === 'git'}
                        busy={busy}
                        patch={patch}
                        fail={setError}
                      />
                    )}
                  </div>
                  <aside className="col">
                    {!demo && (
                      <section className="panel stack-section col">
                        <h2>
                          <Database /> Images
                        </h2>
                        <RegistrySelector
                          call={call}
                          value={draft.registryAccount}
                          onChange={(registryAccount: string) => patch({ registryAccount })}
                        />
                        <label>
                          Image pull policy
                          <select
                            disabled={busy}
                            value={draft.pull}
                            onChange={(e) => patch({ pull: e.target.value })}
                          >
                            <option value="">Default · pull on redeploy and automation</option>
                            <option value="always">Always pull</option>
                            <option value="policy">Use Compose policy</option>
                            <option value="never">Never pull · local images only</option>
                          </select>
                        </label>
                        {draft.source === 'editor' && !changeControl && (
                          <>
                            <label className="check">
                              <input
                                type="checkbox"
                                checked={!!draft.safeUpdate}
                                disabled={busy}
                                onChange={(event) => patch({ safeUpdate: event.target.checked })}
                              />
                              Safe update
                            </label>
                            <small>
                              Local editor stacks only. Wait for services, back up writable Docker volumes
                              before updates and restore the previous images if startup fails. Keep one
                              running container per service and the same service names. Bind mounts need a
                              separate backup. Data is never automatically reverted.
                            </small>
                          </>
                        )}
                        <small>
                          The default follows Compose on save and rollback. Scheduled checks run only when the
                          stack is reapplied.
                        </small>
                      </section>
                    )}
                    <section className="panel stack-section col">
                      <h2>
                        <Rocket /> Deployment
                      </h2>
                      <dl className="stack-facts">
                        <dt>Project ID</dt>
                        <dd>
                          <code>{draft.name || '—'}</code>
                        </dd>
                        <dt>Source</dt>
                        <dd>{draft.source === 'editor' ? 'Compose editor' : 'Git repository'}</dd>
                        <dt>Compose files</dt>
                        <dd>
                          {1 + draft.overrides.length + (draft.source === 'git' ? draft.files.length : 0)}
                        </dd>
                        {draft.source === 'git' ? (
                          <>
                            <dt>{draft.tag ? 'Tag' : 'Branch'}</dt>
                            <dd>
                              <code>{draft.branch || '—'}</code>
                            </dd>
                          </>
                        ) : (
                          !demo && (
                            <>
                              <dt>Environment</dt>
                              <dd>{draft.env ? '.env attached' : 'No .env file'}</dd>
                            </>
                          )
                        )}
                      </dl>
                      {clearsWebhook && (
                        <div className="notice">
                          Saving this configuration revokes the existing webhook URL. Create a fresh URL after
                          deployment.
                        </div>
                      )}
                      <div className="stack-trust muted">
                        <ShieldCheck />
                        {demo
                          ? 'Demo mode simulates deployment without running containers or contacting Git.'
                          : 'Only deploy Compose files and Git revisions you trust. They can control the Docker host.'}
                      </div>
                      {alert}
                      <div className="stack-buttons">
                        {project && demo && (
                          <button
                            className="danger"
                            style={{ marginRight: 'auto' }}
                            disabled={busy}
                            type="button"
                            onClick={remove}
                          >
                            <Trash2 /> {project.imported ? 'Detach file' : 'Remove'}
                          </button>
                        )}
                        <button type="button" disabled={busy} onClick={cancel}>
                          Cancel
                        </button>
                        <button type="submit" className="primary" disabled={readOnly || busy}>
                          <Rocket />
                          {busy ? 'Checking…' : name ? 'Save & deploy' : 'Deploy stack'}
                        </button>
                      </div>
                    </section>
                    {project && (
                      <section className="panel stack-section col">
                        <h2>
                          <Layers3 /> Saved deployment
                        </h2>
                        <div className="row stack-wrap">
                          <span
                            className={
                              'pill ' +
                              (project.imported ? '' : project.status === 'deployed' ? 'good' : 'bad')
                            }
                          >
                            {project.imported ? 'Imported' : project.status}
                          </span>
                          <span className="muted">
                            {project.status === 'failed' && project.revision && 'Last success · '}
                            {formatDate(project.updated)}
                          </span>
                        </div>
                        {(!gitOnly || project.source === 'git') && (
                          <button
                            type="button"
                            disabled={readOnly || busy}
                            onClick={() =>
                              setPrompt({
                                title: project.imported
                                  ? 'Deploy the imported stack?'
                                  : 'Redeploy ' + name + '?',
                                action: project.imported ? 'Deploy saved copy' : 'Redeploy',
                                text: project.imported
                                  ? 'Deploying the saved copy pulls fresh images, may recreate containers, start stopped services and replace services. Stop other deployment automation first. Unsaved edits here will be discarded.'
                                  : 'This uses the saved image pull policy and ' +
                                    (project.source === 'git'
                                      ? 'the current commit on the saved branch or tag.'
                                      : 'the last saved Compose file.') +
                                    ' Unsaved edits here will be discarded.',
                                run: () => submit('sync', { name }, name + ' redeployed'),
                              })
                            }
                          >
                            <RefreshCw /> {project.imported ? 'Deploy saved copy' : 'Redeploy'}
                          </button>
                        )}
                      </section>
                    )}
                  </aside>
                </div>
              </form>
            )}
            {page === 'Revisions' && (
              <section className="panel">
                <div className="panel-head">
                  <h2>
                    <History /> {project?.imported ? 'Saved import' : 'Deployment history'}
                  </h2>
                </div>
                {gitOnly && (
                  <div className="muted stack-inset">
                    Rollbacks are disabled by server policy. Revert changes in your Git repository to restore
                    a previous version.
                  </div>
                )}
                {!history.length ? (
                  <div className="muted stack-inset">No successful deployments yet.</div>
                ) : (
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Revision</th>
                          <th>{project?.imported ? 'Imported' : 'Deployed'}</th>
                          <th aria-label="Actions" />
                        </tr>
                      </thead>
                      <tbody>
                        {history.map((row) => (
                          <tr key={row.revision}>
                            <td>
                              <code>{row.revision}</code>
                              {row.commit && (
                                <div className="muted" title={row.commit}>
                                  Commit {row.commit.slice(0, 12)}
                                </div>
                              )}
                              {row.change && <div className="muted">Change {row.change}</div>}
                            </td>
                            <td>{formatDate(row.time)}</td>
                            <td>
                              {!demo && project && (
                                <RevisionSource call={call} name={project.name} revision={row.revision} />
                              )}
                              {row.revision === project?.revision && project.status === 'deployed' ? (
                                <span className="pill good">
                                  {project?.imported ? 'Saved copy' : 'Current'}
                                </span>
                              ) : (
                                !gitOnly &&
                                !project?.imported && (
                                  <button
                                    disabled={readOnly || busy}
                                    onClick={() =>
                                      setPrompt({
                                        title: 'Roll back to ' + row.revision + '?',
                                        action: 'Roll back',
                                        text: 'This restores the selected Compose files, pauses polling and revokes the webhook. Volume data and mutable image tags will not revert.',
                                        run: () =>
                                          submit(
                                            'rollback',
                                            { name, revision: row.revision },
                                            name + ' rolled back',
                                          ),
                                      })
                                    }
                                  >
                                    <RotateCcw /> Roll back
                                  </button>
                                )
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}
            {page === 'Webhook' && project && (
              <div className="stack-layout">
                <section className="panel stack-section col">
                  <h2>
                    <Webhook /> {project.source === 'git' ? 'Git' : 'Editor'} deployment webhook
                  </h2>
                  <div className="muted">
                    Send a POST request to{' '}
                    {project.source === 'git'
                      ? 'deploy the current commit on the saved branch or tag'
                      : 'redeploy the saved Compose files and .env values'}
                    . Anyone with this URL can trigger deployment. Request parameters cannot change variables,
                    images or the pull policy.
                  </div>
                  {demo && (
                    <div className="notice">Demo URLs are examples and cannot trigger deployments.</div>
                  )}
                  {!demo && (
                    <span className={'pill ' + (project.webhookEnabled ? 'good' : '')}>
                      {project.webhookEnabled ? 'Active' : 'Disabled'}
                    </span>
                  )}
                  {!demo && (
                    <label>
                      Pull policy for new URL
                      <select
                        value={hookPull}
                        disabled={busy || readOnly}
                        onChange={(e) => setHookPull(e.target.value)}
                      >
                        <option value="">Use saved deployment policy</option>
                        <option value="always">Always pull</option>
                        <option value="policy">Use Compose policy</option>
                        <option value="never">Never pull</option>
                      </select>
                      <small>Changing this option requires generating a new URL.</small>
                    </label>
                  )}
                  {webhook && <WebhookURL key={webhook} url={webhook} />}
                  <div className="stack-buttons">
                    <button onClick={cancel}>Close</button>
                    {!demo && project.webhookEnabled && (
                      <button
                        className="danger"
                        disabled={busy || readOnly}
                        onClick={() =>
                          setPrompt({
                            title: 'Disable webhook?',
                            text: 'The current URL will stop working immediately. Polling is unaffected.',
                            action: 'Disable webhook',
                            danger: true,
                            run: () => submit('disableToken', { name }, ''),
                          })
                        }
                      >
                        Disable webhook
                      </button>
                    )}
                    <button
                      disabled={busy || readOnly}
                      className="primary"
                      onClick={() =>
                        setPrompt({
                          title: 'Generate a webhook URL?',
                          text: 'Any previous URL for this stack will stop working immediately.',
                          action: 'Generate URL',
                          run: () => submit('token', { name }, ''),
                        })
                      }
                    >
                      Generate URL
                    </button>
                  </div>
                </section>
                <aside className="panel stack-section col">
                  <h2>
                    <GitBranch /> Saved target
                  </h2>
                  <dl className="stack-facts">
                    {project.source === 'git' ? (
                      <>
                        <dt>Repository</dt>
                        <dd>{project.repository}</dd>
                        <dt>{project.tag ? 'Tag' : 'Branch'}</dt>
                        <dd>
                          <code>{project.branch}</code>
                        </dd>
                      </>
                    ) : (
                      <>
                        <dt>Revision</dt>
                        <dd>
                          <code>{project.revision}</code>
                        </dd>
                        <dt>Variables</dt>
                        <dd>{project.env ? 'Saved .env' : 'No .env'}</dd>
                      </>
                    )}
                    {project.webhookEnabled && (
                      <>
                        <dt>Pull option</dt>
                        <dd>{project.webhookPull || 'Saved policy'}</dd>
                      </>
                    )}
                    <dt>Window</dt>
                    <dd>{project.window ? project.window + ' UTC' : 'Any time'}</dd>
                  </dl>
                </aside>
              </div>
            )}
          </>
        )}
      </div>
    </ResourcePage>
  )
}

function RevisionSource({ call, name, revision }: { call: Props['call']; name: string; revision: string }) {
  const [expanded, show] = useState(false)
  const [data, set] = useState<{ files: string[]; yaml: string; overrides?: string[]; source: string }>()
  const [error, warn] = useState('')
  const [busy, working] = useState(false)
  async function load() {
    working(true)
    warn('')
    try {
      set(await call('deploy.revision', { name, revision }))
    } catch (e) {
      warn(message(e))
    } finally {
      working(false)
    }
  }
  useEffect(() => {
    if (!data) return
    const hide = () => {
      set(undefined)
      show(false)
    }
    const timer = window.setTimeout(hide, 60000)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [data])
  return (
    <div className="stack-revision">
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          show(!expanded)
          set(undefined)
          warn('')
        }}
      >
        {expanded ? 'Hide files' : 'View files'}
      </button>
      {expanded && (
        <div className="col">
          {!data ? (
            <>
              <p>Saved YAML may contain secrets. Files hide after 60 seconds or when you leave this tab.</p>
              <button type="button" disabled={busy} onClick={load}>
                {busy ? 'Loading…' : 'Show revision files'}
              </button>
            </>
          ) : (
            <>
              <p>{data.files.join(' → ')}</p>
              {data.source === 'git' && (
                <small>
                  Inspect repository files at the recorded commit. Only local overrides are shown below.
                </small>
              )}
              {data.yaml && (
                <textarea
                  readOnly
                  value={data.yaml}
                  aria-label="Saved YAML"
                  rows={10}
                  className="stack-editor"
                />
              )}
              {data.overrides?.map((text, index) => (
                <textarea
                  className="stack-editor"
                  key={index}
                  rows={6}
                  readOnly
                  aria-label={tr('Saved override') + ' ' + (index + 1)}
                  value={text}
                />
              ))}
            </>
          )}
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
