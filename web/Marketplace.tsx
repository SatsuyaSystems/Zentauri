import { useState } from 'react'
import { ArrowLeft, Boxes, FileCheck2, SquarePen } from 'lucide-react'
import type { Snapshot } from './model'
import type { Call } from './Resources'
import { portBindings } from './insights'
import type { EditorDraft } from './quickInstall'
import { bundles, composeBundle, customRecipe, verifyCatalog, type Recipe, type Catalog } from './marketplace'

type Bundle = (typeof bundles)[number]
const empty: Recipe = { name: '', image: '', port: 8080, target: 80, description: '', storage: '' }
export function Marketplace({
  data,
  editStack,
}: {
  data: Snapshot
  call: Call
  editStack: (draft: EditorDraft) => void
}) {
  const [selected, choose] = useState<Bundle>(),
    [name, rename] = useState(''),
    [root, folder] = useState('/srv/zentauri/apps')
  const [recipe, edit] = useState(empty),
    [error, say] = useState(''),
    [tab, show] = useState('Bundles')
  const [file, pick] = useState<File>(),
    [signature, sign] = useState(''),
    [key, trust] = useState(''),
    [catalog, accept] = useState<Catalog>()
  const open = (b: Bundle) => {
    choose(b)
    rename(b.title.toLowerCase().replaceAll(' ', '-'))
    say('')
    window.scrollTo(0, 0)
  }
  const preview = (r: Recipe) => {
    try {
      open(customRecipe(r))
    } catch (e) {
      say((e as Error).message)
    }
  }
  async function verify() {
    accept(undefined)
    say('')
    try {
      if (!file || file.size > 3000000) throw Error('Choose a catalog up to 3 MB.')
      const verified = await verifyCatalog(await file.arrayBuffer(), signature, key)
      const id = 'zentauri:catalog-version:' + key.trim()
      if (Number(localStorage.getItem(id)) > verified.version)
        throw Error('This browser has already verified a newer version from this key.')
      localStorage.setItem(id, String(verified.version))
      accept(verified)
    } catch (e) {
      say((e as Error).message)
    }
  }
  if (selected) {
    let draft: EditorDraft | undefined,
      problem = ''
    try {
      draft = composeBundle(selected, name, root)
    } catch (e) {
      problem = (e as Error).message
    }
    const conflicts = portBindings(data.containers).filter(
      (r) =>
        r.active &&
        r.protocol === 'tcp' &&
        Object.values(selected.services).some((s) =>
          s.ports?.some((p) => Number(p.split(':')[1]) === r.host),
        ),
    )
    return (
      <div className="col v5-panel">
        <div className="v5-row">
          <button onClick={() => choose(undefined)}>
            <ArrowLeft />
            Marketplace
          </button>
          <strong>{selected.title}</strong>
          <button className="primary" disabled={!draft} onClick={() => draft && editStack(draft)}>
            Open stack editor
          </button>
        </div>
        <div className="v5-grid">
          <section className="panel pad col">
            <h2>Setup</h2>
            <p>{selected.guide}</p>
            <label>
              Stack name
              <input value={name} onChange={(e) => rename(e.target.value)} />
            </label>
            <label>
              Parent data folder
              <input value={root} onChange={(e) => folder(e.target.value)} />
            </label>
            {problem && <div className="error">{problem}</div>}
            {draft?.env && (
              <>
                <strong>Required environment values</strong>
                <pre>{draft.env}</pre>
                <small>
                  Enter each value in the editor before deploying. Use a unique password for every account.
                </small>
              </>
            )}
            {data.deployments.some((d) => d.name === name) && (
              <div className="notice">
                A stack already uses this name. Choose a new name before deploying.
              </div>
            )}
            {conflicts.map((c, i) => (
              <div className="notice" key={i}>
                Port {c.host} is published by {c.c.name}. Change the host port in the editor.
              </div>
            ))}
            <small>
              Loopback only · No resource limits. Check permissions, image provenance and available ports
              before deployment.
            </small>
          </section>
          <section className="panel pad col">
            <h2>Services · {Object.keys(selected.services).length}</h2>
            {Object.entries(selected.services).map(([id, s]) => (
              <div className="col v5-item" key={id}>
                <strong>{id}</strong>
                <code>{s.image}</code>
                <small>{s.ports?.join(' · ') || 'Internal only'}</small>
                {s.depends_on && <span>Requires {s.depends_on.join(', ')}</span>}
                {s.volumes?.map((p) => (
                  <small key={p}>
                    {root}/{name}/{p.startsWith('@') ? p.slice(1) : id + p + ' → ' + p}
                  </small>
                ))}
              </div>
            ))}
          </section>
        </div>
        {draft && (
          <details className="panel pad">
            <summary>Compose preview</summary>
            <pre>{draft.yaml}</pre>
          </details>
        )}
      </div>
    )
  }
  return (
    <div className="col v5-panel">
      <div className="v5-row">
        {['Bundles', 'Template builder', 'Community catalogs'].map((t, i) => {
          const Icon = [Boxes, SquarePen, FileCheck2][i]
          return (
            <button
              key={t}
              aria-pressed={tab === t}
              className={tab === t ? 'primary' : ''}
              onClick={() => {
                say('')
                show(t)
              }}
            >
              <Icon />
              {t}
            </button>
          )
        })}
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {tab === 'Bundles' ? (
        <div className="v5-grid">
          {bundles.map((b) => (
            <section className="panel pad col" key={b.title}>
              <h2>{b.title}</h2>
              <div className="v5-row">
                {Object.keys(b.services).map((id) => (
                  <span className="pill" key={id}>
                    {id}
                  </span>
                ))}
              </div>
              <p>{b.guide}</p>
              <button onClick={() => open(b)}>Review {b.title}</button>
            </section>
          ))}
        </div>
      ) : tab === 'Template builder' ? (
        <section className="panel pad col">
          <h2>Build an app template</h2>
          <div className="v5-grid">
            {(['name', 'image', 'port', 'target', 'storage', 'description'] as const).map((field, i) => (
              <label key={field}>
                {
                  [
                    'Service name',
                    'Tagged image',
                    'Host port',
                    'Container port',
                    'Persistent container path (optional)',
                    'Setup notes',
                  ][i]
                }
                <input
                  type={typeof recipe[field] === 'number' ? 'number' : 'text'}
                  placeholder={['web', 'nginx:stable-alpine', '', '', '/data', 'Describe the setup steps'][i]}
                  value={recipe[field]}
                  onChange={(e) =>
                    edit({
                      ...recipe,
                      [field]: typeof recipe[field] === 'number' ? Number(e.target.value) : e.target.value,
                    })
                  }
                />
              </label>
            ))}
          </div>
          <label>
            Screenshot (optional, PNG or JPEG up to 1 MB)
            <input
              type="file"
              accept="image/png,image/jpeg"
              onChange={(e) => {
                const f = e.target.files?.[0]
                edit({ ...recipe, screenshot: undefined })
                if (!f) return
                if (f.size > 1000000 || !['image/png', 'image/jpeg'].includes(f.type)) {
                  say('Check screenshot type and size.')
                  return
                }
                const reader = new FileReader()
                reader.onload = () => edit((r) => ({ ...r, screenshot: String(reader.result) }))
                reader.readAsDataURL(f)
              }}
            />
          </label>
          {recipe.screenshot && (
            <img style={{ maxWidth: '100%' }} alt={recipe.name} src={recipe.screenshot} />
          )}
          <div className="v5-row">
            <button className="primary" onClick={() => preview(recipe)}>
              Review template
            </button>
            <a
              download="catalog.json"
              href={
                'data:application/json;charset=utf-8,' +
                encodeURIComponent(
                  JSON.stringify({ version: 1, publisher: 'Local', apps: [recipe] }, null, 2),
                )
              }
              onClick={(e) => {
                try {
                  customRecipe(recipe)
                } catch (err) {
                  e.preventDefault()
                  say((err as Error).message)
                }
              }}
            >
              Export unsigned catalog
            </a>
          </div>
        </section>
      ) : (
        <>
          <section className="panel pad col">
            <h2>Verify publisher</h2>
            <p>
              Get the public key independently from a publisher you trust. Verification covers the catalog
              bytes. Image tags can change.
            </p>
            <label>
              Catalog JSON
              <input
                type="file"
                accept=".json"
                onChange={(e) => {
                  accept(undefined)
                  pick(e.target.files?.[0])
                }}
              />
            </label>
            <div className="v5-grid">
              <label>
                Trusted Ed25519 public key (base64)
                <input
                  value={key}
                  onChange={(e) => {
                    accept(undefined)
                    trust(e.target.value)
                  }}
                />
              </label>
              <label>
                Detached signature (base64)
                <input
                  value={signature}
                  onChange={(e) => {
                    accept(undefined)
                    sign(e.target.value)
                  }}
                />
              </label>
            </div>
            <button onClick={verify} disabled={!key || !signature || !file}>
              Verify catalog
            </button>
          </section>
          {catalog && (
            <>
              <h2>
                {catalog.publisher} · Version {catalog.version} · Verified
              </h2>
              <div className="v5-grid">
                {catalog.apps.map((r) => (
                  <section key={r.name} className="panel pad col">
                    {r.screenshot && <img src={r.screenshot} style={{ width: '100%' }} alt={r.name} />}
                    <h3>{r.name}</h3>
                    <code>{r.image}</code>
                    <p>{r.description}</p>
                    <button onClick={() => preview(r)}>Review template</button>
                  </section>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
