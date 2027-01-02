import { useEffect, useState } from 'react'
import { Files, Save, Trash2 } from 'lucide-react'
import type { Call } from './Resources'
import type { Snapshot } from './model'
import type { BuiltIn } from './stackCatalog'
import { appTemplate, readAppTemplate, type EditorDraft, type QuickSettings } from './quickInstall'

type Props = { call: Call; data: Snapshot; blocked: string }
type Item = { name: string; revision: string; source: string }
type Choice = { app: BuiltIn; settings: QuickSettings }
export function SaveRecipe({ choice, call, data, blocked }: { choice: Choice } & Props) {
  const [name, rename] = useState('')
  const [busy, work] = useState(false)
  const [message, tell] = useState('')
  async function save() {
    if (!name || busy || blocked) return
    work(true)
    try {
      const yaml = appTemplate(choice.app, choice.settings, data)
      await call('deploy.templateSave', {
        name,
        description: 'App Store preset for ' + choice.app.name,
        yaml,
        overrides: [],
      })
      tell('Saved ' + name + ' in Shared templates.')
      rename('')
    } catch (e) {
      tell((e as Error).message)
    } finally {
      work(false)
    }
  }
  return (
    <details className="qa-section">
      <summary>Save as shared template</summary>
      <p>
        Keep this tag, restart policy, resource limits and storage type. New installations get fresh names,
        ports, credentials and local access. Custom folders revert to the Zentauri app directory. Environment
        variables are excluded.
      </p>
      <div className="qa-fields">
        <label>
          Template name
          <input
            placeholder="my-preset"
            value={name}
            onChange={(e) => rename(e.target.value)}
            maxLength={63}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void save()
              }
            }}
          />
        </label>
        <button type="button" disabled={!name || busy || !!blocked} onClick={save}>
          <Save />
          Save template
        </button>
      </div>
      {message && <small role="status">{message}</small>}
    </details>
  )
}

export function AppTemplates({
  call,
  data,
  blocked,
  limits,
  open,
  editStack,
}: Props & { limits?: boolean; open: (choice: Choice) => void; editStack: (draft: EditorDraft) => void }) {
  const [templates, list] = useState<Item[]>([])
  const [issue, warn] = useState('')
  const [busy, work] = useState(false)
  const [confirm, ask] = useState('')
  const [adding, show] = useState(false)
  const [name, rename] = useState('')
  const [yaml, edit] = useState('')
  const [refresh, reload] = useState(0)
  useEffect(() => {
    let active = true
    call<Item[]>('deploy.templates').then(
      (items) => {
        if (active) list(items.filter((t) => t.source === 'editor'))
      },
      (e) => {
        if (active) warn(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [call, refresh])
  async function run(task: () => Promise<void>) {
    if (busy || blocked) return
    work(true)
    warn('')
    try {
      await task()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  async function load(item: Item) {
    const row = await call<{ yaml: string; overrides: string[] }>('deploy.template', {
      name: item.name,
      revision: item.revision,
    })
    if (row.overrides.length)
      throw Error('Open this multi-file template in the stack editor under App Store → Saved templates.')
    const recipe = readAppTemplate(row.yaml, data, limits)
    if (recipe) open(recipe)
    else editStack({ name: item.name, yaml: row.yaml, env: '' })
  }
  async function save() {
    await call('deploy.templateSave', { name, yaml, overrides: [] })
    rename('')
    edit('')
    show(false)
    reload((n) => n + 1)
  }
  async function remove(item: Item) {
    await call('deploy.templateRemove', { name: item.name, revision: item.revision })
    ask('')
    reload((n) => n + 1)
  }
  return (
    <details className="panel qa-templates">
      <summary>
        <Files />
        Shared templates · {templates.length}
      </summary>
      <p>
        Save a recipe from Customize or add your own Compose file. Other administrators can use these
        templates. Review each deployment in the stack editor.
      </p>
      {issue && (
        <div className="error" role="alert">
          {issue}
        </div>
      )}
      {templates.map((item) => (
        <div key={item.revision} className="qa-template">
          <strong>{item.name}</strong>
          {confirm === item.name ? (
            <>
              <span>Delete this template?</span>
              <button disabled={busy} onClick={() => ask('')}>
                Cancel
              </button>
              <button disabled={busy || !!blocked} onClick={() => run(() => remove(item))}>
                Delete template
              </button>
            </>
          ) : (
            <>
              <button disabled={busy || !!blocked} onClick={() => run(() => load(item))}>
                Use template
              </button>
              <button
                disabled={busy || !!blocked}
                aria-label={'Remove template ' + item.name}
                onClick={() => ask(item.name)}
              >
                <Trash2 />
              </button>
            </>
          )}
        </div>
      ))}
      {adding ? (
        <form
          className="qa-section"
          onSubmit={(e) => {
            e.preventDefault()
            void run(save)
          }}
        >
          <label>
            Template name
            <input required value={name} onChange={(e) => rename(e.target.value)} maxLength={63} />
          </label>
          <label>
            Compose YAML
            <textarea
              required
              spellCheck={false}
              rows={9}
              value={yaml}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
          <p>
            Leave secrets out of the file. Reference environment variables and provide their values in the
            stack editor at deployment.
          </p>
          <div className="qa-actions">
            <button type="button" onClick={() => show(false)}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={busy || !!blocked}>
              <Save />
              Save template
            </button>
          </div>
        </form>
      ) : (
        <button type="button" disabled={busy || !!blocked} onClick={() => show(true)}>
          Add Compose template
        </button>
      )}
    </details>
  )
}
