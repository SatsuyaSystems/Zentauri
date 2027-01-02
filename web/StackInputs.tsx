import { tr } from './locale'
import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Files, Layers3, Plus, Save, Trash2, Upload } from 'lucide-react'
import type { Args } from './model'
import { IconButton, Loading } from './ui'
import { TemplateCatalog } from './TemplateCatalog'
import type { AppDraft } from './stackExternal'
import { TemplateStarter, TemplateVariables } from './TemplateStarter'
import { templateKeys } from './stackCatalog'
import { gpuOverride } from './gpuOverride'

type Inputs = { files: string[]; overrides: string[]; env: string; yaml: string }
type InputProps = Inputs & {
  gpuServices?: string[]
  gitOnly?:boolean
  git: boolean
  busy: boolean
  patch: (change: Partial<Inputs>) => void
  fail: (text: string) => void
}

function UploadText({
  label,
  disabled,
  save,
  fail,
  limit = 1048576,
}: {
  label: string
  disabled: boolean
  save: (value: string) => void
  fail: (value: string) => void
  limit?: number
}) {
  const ref = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={ref}
        aria-label={label + ' file'}
        hidden
        style={{ display: 'none' }}
        type="file"
        disabled={disabled}
        onChange={async (event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (!file) return
          if (file.size > limit) return fail('This file exceeds ' + limit / 1024 + ' KiB.')
          try {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
            if (text.includes('\0')) throw new Error()
            save(text)
            fail('')
          } catch {
            fail('Select a readable UTF-8 text file.')
          }
        }}
      />
      <button type="button" disabled={disabled} onClick={() => ref.current?.click()}>
        <Upload />
        {label}
      </button>
    </>
  )
}

export function StackInputs({ files, overrides, env, git, busy, patch, fail, gpuServices,gitOnly }: InputProps) {
  const [service, setService] = useState('')
  const gpu = gpuOverride(service.trim())
  const list = git ? files : overrides
  const set = (items: string[]) => patch(git ? { files: items } : { overrides: items })
  const replace = (i: number, value: string) => set(list.map((v, j) => (j === i ? value : v)))
  function move(i: number, direction: number) {
    const changed = [...list]
    changed.splice(i + direction, 0, ...changed.splice(i, 1))
    set(changed)
  }
  return (
    <section className="panel stack-section col">
      <div className="row stack-wrap spread">
        <h2>
          <Layers3 /> {git?'Repository overrides':files.length?'Local overrides':'Compose overrides'}
        </h2>
        <button type="button" disabled={busy || files.length+overrides.length >= 7} onClick={() => set([...list, ''])}>
          <Plus />
          Add override
        </button>
      </div>
      <p className="muted">
        Compose merges files from top to bottom.{git ? ' Use paths from the repository root.' : ''}
      </p>
      {!git && gpuServices && (
        <details className="stack-gpu">
          <summary>Device override</summary>
          <div className="col">
            <p className="muted">
              Add a separate override for a trusted service. All its replicas receive NVIDIA GPU 0 and read-only
              driver files on deployment. Use a compatible Linux x86-64 glibc image.
            </p>
            <div className="row stack-wrap">
              <label>
                Compose service name
                <input
                  value={service}
                  placeholder="e.g. inference"
                  list="compose-gpu-services"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.preventDefault()
                  }}
                  disabled={busy}
                  onChange={(e) => setService(e.target.value)}
                />
                <datalist id="compose-gpu-services">
                  {gpuServices.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </label>
              <button
                type="button"
                disabled={busy || !gpu || files.length+overrides.length >= 7 || list.includes(gpu)}
                onClick={() => set([...list, gpu])}
              >
                <Plus />
                Add GPU override
              </button>
            </div>
            {gpu && list.includes(gpu) && (
              <small role="status">
                Override added for {service.trim()}. Review it below before deploying.
              </small>
            )}
            {service && !gpu && <small>Enter a valid service name from your Compose file.</small>}
          </div>
        </details>
      )}
      {list.map((text, i) => {
        const label = tr(git ? 'Repository override' : 'Override') + ' ' + (i + 1)
        const field=(git?'git-override-':'override-')+i
        return (
          <div key={i} className="col" style={{ gap: 6 }}>
            <div className="row stack-wrap">
              <label style={{ marginRight: 'auto' }} htmlFor={field}>
                {label}
              </label>
              {!git && (
                <UploadText
                  label="Load YAML"
                  disabled={busy}
                  save={(value) => replace(i, value)}
                  fail={fail}
                />
              )}
              <IconButton
                label={tr('Move {label} up').replace('{label}', label)}
                disabled={busy || i === 0}
                onClick={() => move(i, -1)}
              >
                <ArrowUp />
              </IconButton>
              <IconButton
                label={tr('Move {label} down').replace('{label}', label)}
                disabled={busy || i === list.length - 1}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </IconButton>
              <IconButton
                label={tr('Remove') + ' ' + label}
                disabled={busy}
                onClick={() => set(list.filter((_, j) => j !== i))}
              >
                <Trash2 />
              </IconButton>
            </div>
            {git ? (
              <input
                required
                id={field}
                value={text}
                maxLength={512}
                placeholder="deploy/production.yaml"
                spellCheck={false}
                disabled={busy}
                onChange={(e) => replace(i, e.target.value)}
              />
            ) : (
              <textarea
                required
                id={field}
                rows={5}
                value={text}
                placeholder="services:"
                spellCheck={false}
                disabled={busy}
                style={{ fontFamily: 'monospace', resize: 'vertical' }}
                onChange={(e) => replace(i, e.target.value)}
              />
            )}
          </div>
        )
      })}
      {git && !gitOnly && <details className="stack-environment" open={!!overrides.length||!!env}>
        <summary>Local overrides and .env <span className="pill">{overrides.length} files{env?' · variables attached':''}</span></summary>
        <p className="muted">Applied after repository files on each synchronization. An attached .env takes the place of the repository’s implicit .env. Trust every repository contributor with these values.</p>
        <StackInputs git={false} files={files} yaml="" overrides={overrides} env={env} patch={patch} busy={busy} fail={fail} gpuServices={gpuServices}/>
      </details>}
      {!git && (
        <details className="stack-environment">
          <summary>
            Environment file <span className="pill">{env ? '.env attached' : 'Optional'}</span>
          </summary>
          <div className="col" style={{ gap: 8, marginTop: 8 }}>
            <div className="row stack-wrap">
              <UploadText
                label="Import .env"
                disabled={busy}
                limit={131072}
                save={(value) => patch({ env: value })}
                fail={fail}
              />
              {env && (
                <button type="button" disabled={busy} onClick={() => patch({ env: '' })}>
                  Clear .env
                </button>
              )}
            </div>
            <textarea
              aria-label=".env values"
              disabled={busy}
              value={env}
              rows={5}
              spellCheck={false}
              autoComplete="off"
              placeholder="APP_PORT=8080"
              style={{ fontFamily: 'monospace', resize: 'vertical' }}
              onChange={(e) => patch({ env: e.target.value })}
            />
            <div className="muted">
              Use one KEY=value per line. Compose uses these values for interpolation. Administrators can read
              the stored revision. Use a secret manager for credentials.
            </div>
          </div>
        </details>
      )}
    </section>
  )
}
export { UploadText }

type Summary = { name: string; revision: string; source?:'git'|'editor' }
type Shared = Summary & AppDraft & { description: string }
type Action = { title: string; text: string; action: string; run: () => void; danger?: boolean }
type LibraryProps = {
  limits?: boolean
  demo: boolean
  gpu: boolean
  readOnly: boolean
  call: <T = unknown>(op: string, args?: Args) => Promise<T>
  draft: AppDraft & { source:'git'|'editor'; env:string }
  gitOnly?:boolean
  apply: (data:AppDraft) => void
  busy: boolean
  setBusy: (value: boolean) => void
}
export function TemplateLibrary({
  limits,
  call,
  draft,
  apply,
  busy: waiting,
  setBusy,
  demo,
  gpu,
  readOnly,
  gitOnly,
}: LibraryProps) {
  const busy = waiting || readOnly
  const hasDraft=!!(draft.yaml||draft.env||draft.overrides.length||draft.repository)
  const canSave=draft.source==='editor'?!!draft.yaml.trim():!!draft.repository?.trim()
  const [tab,go]=useState(gitOnly?'Saved templates':'Built-in apps')
  const [query, filter] = useState('')
  const search = query.trim().toLowerCase()
  const [prompt, confirm] = useState<Action>()
  const [library, setLibrary] = useState<Summary[]>()
  const [pending, setPending] = useState<Shared>()
  const visible = library?.filter((item) => (!gitOnly||item.source==='git') && item.name.toLowerCase().includes(search))
  const [selected, setSelected] = useState<Summary>()
  const descriptionField = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(draft.name)
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const ref = useRef(call)
  ref.current = call
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (demo) return
    let active = true
    ref
      .current<Summary[]>('deploy.templates')
      .then((items) => {
        if (active) setLibrary(items)
      })
      .catch((e) => {
        if (active) setError(String(e))
      })
    return () => {
      active = false
    }
  }, [retry, demo])
  async function perform(task: () => Promise<void>) {
    setError('')
    setMessage('')
    setBusy(true)
    try {
      await task()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Template request failed.')
    } finally {
      setBusy(false)
    }
  }
  const reset = () => {
    setSelected(undefined)
    setDescription('')
    setName('')
    setRetry((x) => x + 1)
  }
  const open = (item: Summary) =>
    call<Shared>('deploy.template', { name: item.name, revision: item.revision })
  const load = (item: Summary) =>
    perform(async () => {
      const template = await open(item)
      if (!demo && templateKeys([template.yaml, ...template.overrides]).length) setPending(template)
      else apply(template)
    })
  const remove = (item: Summary) =>
    perform(async () => {
      await call('deploy.templateRemove', { name: item.name, revision: item.revision })
      reset()
      setMessage('Template removed.')
    })
  const save = () =>
    perform(async () => {
      await call('deploy.templateSave', {
        name,
        description,
        revision: selected?.revision,
        ...(draft.source==='git'?{
          source:'git',repository:draft.repository?.trim(),branch:draft.branch?.trim(),tag:draft.tag,file:draft.file?.trim(),files:draft.files
        }:{yaml:draft.yaml,overrides:draft.overrides}),
      })
      reset()
      go('Saved templates')
      setMessage('Template saved. No stacks were deployed.')
    })
  if (pending)
    return <TemplateVariables data={pending} apply={apply} busy={busy} back={() => setPending(undefined)} />
  if (prompt)
    return (
      <section className="panel stack-section stack-confirm col">
        <h2>{prompt.title}</h2>
        <p className="muted">{prompt.text}</p>
        <div className="stack-buttons">
          <button autoFocus onClick={() => confirm(undefined)}>
            Cancel
          </button>
          <button
            disabled={busy}
            className={prompt.danger ? 'danger' : 'primary'}
            onClick={() => {
              confirm(undefined)
              prompt.run()
            }}
          >
            {prompt.action}
          </button>
        </div>
      </section>
    )
  return (
    <div className="stack-layout">
      <section className="panel stack-section col">
        <h2>
          <Files /> App Store
        </h2>
        <div className="muted">
          Choose an app, configure its settings and review the Compose plan before deployment. Templates replace draft files and variables.
        </div>
        <input
          type="search"
          aria-label="Search templates"
          placeholder="Search templates"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        {!demo && <div className="row stack-wrap stack-categories">{[...(!gitOnly?['Built-in apps']:[]),'Saved templates','External catalog'].map(group=><button type="button" key={group} aria-pressed={tab===group} onClick={()=>{go(group);setError('');setMessage('')}}>{group}</button>)}</div>}
        {tab==='External catalog' && <TemplateCatalog call={call} gitOnly={gitOnly} busy={busy} setBusy={setBusy} search={search} apply={item=>hasDraft?confirm({
          title:'Replace draft files?',text:'Your current source, overrides and .env will be replaced.',action:'Use template',run:()=>apply(item)
        }):apply(item)}/>}
        {tab==='Built-in apps'&& <TemplateStarter
          limits={limits}
          filter={search}
          disabled={busy}
          demo={demo}
          gpu={gpu}
          apply={(item) =>
            hasDraft
              ? confirm({
                  title: 'Replace draft files?',
                  text: 'Your current YAML, overrides and .env will be replaced.',
                  action: 'Use template',
                  run: () => apply(item),
                })
              : apply(item)
          }
        />}
        {tab==='Saved templates' && <h2>Saved templates</h2>}
        {error && (
          <div role="alert" className="error">
            {error}{' '}
            <button
              type="button"
              onClick={() => {
                setError('')
                setRetry((x) => x + 1)
              }}
            >
              Reload
            </button>
          </div>
        )}
        {message && (
          <div role="status" className="notice">
            {message}
          </div>
        )}
        {tab==='Saved templates' && (demo ? (
          <div className="notice">Custom templates require a connected server.</div>
        ) : !library && !error ? (
          <Loading />
        ) : visible?.length ? (
          <ul className="stack-library">
            {visible.map((item) => (
              <li key={item.name} className="row spread stack-wrap">
                <div className="stack-library-name">
                  <strong>{item.name}</strong>
                  <small>{item.source==='git'?'Git template':'Shared Compose template'}</small>
                </div>
                <div className="row stack-wrap">
                  <button
                    disabled={busy}
                    onClick={() =>
                      hasDraft
                        ? confirm({
                            title: 'Replace draft files?',
                            text: 'The current YAML, overrides and .env values will be removed from this draft.',
                            action: 'Use template',
                            run: () => void load(item),
                          })
                        : void load(item)
                    }
                  >
                    Use template
                  </button>
                  <button
                    disabled={busy || !canSave}
                    onClick={() =>
                      void perform(async () => {
                        const source = await open(item)
                        setSelected(item)
                        setName(item.name)
                        setDescription(source.description)
                        setMessage('')
                        requestAnimationFrame(() => descriptionField.current?.focus())
                      })
                    }
                  >
                    Update
                  </button>
                  <IconButton
                    label={'Delete template ' + item.name}
                    disabled={busy}
                    onClick={() =>
                      confirm({
                        title: 'Delete ' + item.name + '?',
                        text: 'Existing stacks are unaffected. This removes the shared template for every administrator.',
                        action: 'Delete template',
                        danger: true,
                        run: () => void remove(item),
                      })
                    }
                  >
                    <Trash2 />
                  </IconButton>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          library && (
            <div className="notice">
              {search ? 'No matching saved templates.' : 'No saved templates yet.'}
            </div>
          )
        ))}
      </section>
      {!demo && canSave ? (
        <form
          className="panel stack-section"
          onSubmit={(e) => {
            e.preventDefault()
            if (selected)
              confirm({
                title: 'Update ' + selected.name + '?',
                text: 'Replace this shared template with the current draft and its overrides.',
                action: 'Update template',
                run: () => void save(),
              })
            else void save()
          }}
        >
          <h2>
            <Save />
            {selected ? 'Update from current draft' : 'Save draft as template'}
          </h2>
          <div className="col">
            <label>
              Template name
              <input
                disabled={busy || !!selected}
                required
                maxLength={63}
                pattern="[a-z0-9][a-z0-9_\-]*"
                placeholder="web-service"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Description
              <input
                disabled={busy}
                ref={descriptionField}
                maxLength={240}
                placeholder="Optional"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
          </div>
          <div className="muted">
            {draft.source==='git'?'Includes only the repository, branch or tag and ordered file paths. Credentials, local overrides and polling settings are excluded.':'Includes the base YAML and '+draft.overrides.length+' overrides. Remove any embedded credentials first. Environment files are excluded.'} Shared with all deployment administrators.
          </div>
          <div className="stack-buttons">
            {selected && (
              <button type="button" disabled={busy} onClick={reset}>
                Cancel update
              </button>
            )}
            <button disabled={busy} className="primary">
              <Save />
              {selected ? 'Update template' : 'Save template'}
            </button>
          </div>
        </form>
      ) : (
        <section className="panel stack-section col">
          <h2>
            <Save />
            Save draft as template
          </h2>
          <p className="muted">
            {demo
              ? 'Choose an app to explore its generated configuration.'
              : 'Open a managed stack or enter a Git URL or YAML in Configuration to save a new template.'}
          </p>
        </section>
      )}
    </div>
  )
}
