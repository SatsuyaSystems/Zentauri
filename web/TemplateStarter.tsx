import { useState } from 'react'
import { AppWindow, Plus, Trash2, ShieldCheck } from 'lucide-react'
import { appDirectory, catalog, type BuiltIn, generateTemplate } from './stackCatalog'
import { gpuOverride } from './gpuOverride'
import { IconButton } from './ui'

type Output = ReturnType<typeof generateTemplate> & { overrides: string[] }
export function TemplateStarter({
  limits,
  filter,
  apply,
  gpu,
  disabled,
  demo,
}: {
  limits?: boolean
  filter: string
  apply: (data: Output) => void
  gpu: boolean
  disabled: boolean
  demo: boolean
}) {
  const [selected, select] = useState<BuiltIn>()
  const [name,setName]=useState('')
  const [category,choose]=useState('All')
  const [cpus,setCpu]=useState(1)
  const [memory,setMemory]=useState(512)
  const [secret,setSecret]=useState('')
  const [port, setPort] = useState(0)
  const [path, setPath] = useState('')
  const [storage, setStorage] = useState('folder')
  const [vars, setVars] = useState<{ key: string; value: string }[]>([])
  const [device, toggle] = useState(false)
  const [error, warn] = useState('')
  const rows = catalog.filter((t) => (category==='All'||category===t.category) && [t.name,t.category, t.summary, t.image].join(' ').toLowerCase().includes(filter))
  if (!selected)
    return (
      <>
      <div className="row stack-wrap stack-categories">{['All',...new Set(catalog.map(app=>app.category))].map(group=><button type="button" aria-pressed={category===group} key={group} onClick={()=>choose(group)}>{group}</button>)}</div>
      {!rows.length&&<p className="muted">No matching built-in apps.</p>}
      <div className="stack-catalog">
        {rows.map((t) => (
          <button
            type="button"
            disabled={disabled}
            key={t.name}
            onClick={() => {
              select(t)
              setPort(t.port)
              setName(t.name.toLowerCase().replace(/[ .]/g,'-'))
              setSecret('')
              setCpu(limits ? (t.name==='Ollama'?4:1) : 0)
              setMemory(limits ? (t.name==='Ollama'?8192:['Nginx','Redis','Valkey'].includes(t.name)?128:512) : 0)
              setStorage('folder')
              setPath('')
              setVars([])
              toggle(false)
              warn('')
            }}
          >
            <span className="row"><AppWindow /> {t.category}</span>
            <strong>{t.name}</strong>
            <span>{t.summary}</span>
          </button>
        ))}
      </div></>
    )
  const app = selected
  const folder = storage==='folder' ? appDirectory(name)+'/data' : storage==='custom' ? path : ''
  return (
    <form
      className="stack-builder"
      onSubmit={(event) => {
        event.preventDefault()
        try {
          const fields='secret' in app && !demo?[{key:app.secret,value:secret},...vars]:vars
          const data = generateTemplate(app, port, folder, fields,{cpus:cpus||undefined,memory:memory||undefined})
          apply({ ...data,name, overrides: device ? [gpuOverride(app.service)] : [] })
          setVars([])
          select(undefined)
        } catch (error) {
          warn((error as Error).message)
        }
      }}
    >
      <h2>
        <AppWindow /> {app.name}
      </h2>
      <p className="muted">
        {app.image} · container port {app.target} · {app.path}
      </p>
      <div className="form-grid">
        <label>Suggested project ID<input required maxLength={63} pattern="[a-z0-9][a-z0-9_\-]*" value={name} onChange={event=>setName(event.target.value)}/></label>
        <label>
          Loopback port
          <input
            type="number"
            value={port || ''}
            min={1}
            max={65535}
            required
            onChange={(e) => setPort(Number(e.target.value))}
          />
        </label>
        <label>CPU limit<input type="number" step={0.01} min={0.01} max={64} required={limits} placeholder={limits?'Required':'Unlimited'} value={cpus||''} onChange={event=>setCpu(Number(event.target.value))}/></label>
        <label>Memory limit (MiB)<input type="number" min={32} max={65536} required={limits} placeholder={limits?'Required':'Unlimited'} value={memory||''} onChange={event=>setMemory(Number(event.target.value))}/></label>
        {'secret' in app&&!demo&&<label className="wide">{app.secret}<input type="password" autoComplete="new-password" required minLength={12} value={secret} onChange={event=>setSecret(event.target.value)}/><small>Use a unique password. Administrators can read the stored .env file.</small></label>}
        {app.path&&<label className="wide">
          Storage
          <select value={storage} onChange={event=>setStorage(event.target.value)}>
            <option value="folder">Zentauri app directory</option>
            <option value="custom">Custom host directory</option>
            <option value="volume">{app.name==='Nginx'?'Use image contents':'Docker volume'}</option>
          </select>
        </label>}
        {app.path&&storage==='custom' && <label className="wide">Host directory
          <input required value={path} placeholder="/srv/my-app/data" onChange={e=>setPath(e.target.value)}/>
          <small>Use an existing folder on the Docker host.</small>
        </label>}
      </div>
      {path && (
        <small>
          Only use a trusted, existing directory.{' '}
          {app.name === 'Nginx'
            ? 'All files in it may be served.'
            : 'The service can write to this directory.'}
        </small>
      )}
      {gpu && app.name === 'Ollama' && !demo && (
        <label className="check">
          <input type="checkbox" checked={device} onChange={(e) => toggle(e.target.checked)} /> Share NVIDIA
          GPU 0 and read-only driver files
        </label>
      )}
      {!demo && (
        <>
          {vars.map((entry, i) => (
            <div className="row" key={i}>
              <input
                aria-label="Variable name"
                value={entry.key}
                placeholder="Variable name"
                onChange={(e) => setVars(vars.map((v, j) => (i === j ? { ...v, key: e.target.value } : v)))}
              />
              <input
                aria-label="Variable value"
                type="password"
                autoComplete="new-password"
                value={entry.value}
                placeholder="Value"
                onChange={(e) => setVars(vars.map((v, j) => (i === j ? { ...v, value: e.target.value } : v)))}
              />
              <IconButton label="Remove variable" onClick={() => setVars(vars.filter((_, j) => i !== j))}>
                <Trash2 />
              </IconButton>
            </div>
          ))}
          <div>
            <button type="button" onClick={() => setVars([...vars, { key: '', value: '' }])}>
              <Plus /> Add variable
            </button>
          </div>
          {!!vars.length && (
            <p className="muted">
              Values go in the private .env file. Administrators can read them. Keep credentials in a secret
              manager.
            </p>
          )}
        </>
      )}
      <div className="notice"><div className="row"><ShieldCheck/> Access preview</div>
        <p>127.0.0.1:{port} → {app.target}/tcp · {!app.path?'No persistent mount':folder?folder+(app.name==='Nginx'?' read only':' writable'):app.name==='Nginx'?'No data mount':'Project volume at '+app.path} · {device?'GPU 0 and driver files':'No requested devices'} · Standard privileges</p>
        <small>Review the YAML before deploying. Keep the port local unless you have configured authentication.</small>
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <div className="stack-buttons">
        <button
          type="button"
          onClick={() => {
            select(undefined)
            setVars([])
          }}
        >
          Cancel
        </button>
        <button disabled={disabled} className="primary">
          Review in editor
        </button>
      </div>
    </form>
  )
}

import { templateKeys, templateEnv } from './stackCatalog'
export function TemplateVariables({
  data,
  busy,
  apply,
  back,
}: {
  data: { name: string; yaml: string; overrides: string[] }
  busy: boolean
  apply: (data: Output) => void
  back: () => void
}) {
  const [values, set] = useState<Record<string, string>>({})
  const [error, warn] = useState('')
  const keys = templateKeys([data.yaml, ...data.overrides])
  return (
    <form
      className="panel stack-section"
      onSubmit={(event) => {
        event.preventDefault()
        try {
          apply({ ...data, env: templateEnv(values) })
        } catch (error) {
          warn((error as Error).message)
        }
      }}
    >
      <h2>
        <AppWindow /> Configure {data.name}
      </h2>
      <p className="muted">
        Set values for detected variables or leave them blank to use the file defaults. Check all
        substitutions and any additional variables in the editor. Values go in a separate .env file.
      </p>
      <div className="form-grid">
        {keys.map((key) => {
          const numeric = /(^|_)PORT$/i.test(key)
          return (
            <label key={key}>
              {key}
              <input
                disabled={busy}
                type={numeric ? 'number' : 'password'}
                autoComplete="new-password"
                min={numeric ? 1 : undefined}
                max={numeric ? 65535 : undefined}
                placeholder={
                  numeric
                    ? 'Host port'
                    : /(^|_)(PATH|DIR)$/i.test(key)
                      ? 'Directory or path'
                      : 'Optional value'
                }
                value={values[key] || ''}
                onChange={(event) => set({ ...values, [key]: event.target.value })}
              />
            </label>
          )
        })}
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <div className="stack-buttons">
        <button type="button" onClick={back}>
          Cancel
        </button>
        <button disabled={busy} className="primary">
          Review in editor
        </button>
      </div>
    </form>
  )
}
