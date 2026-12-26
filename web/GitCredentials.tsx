import { useEffect, useRef, useState } from 'react'
import { GitBranch, KeyRound, Plus, RotateCcw, Trash2 } from 'lucide-react'
import type { Call } from './Resources'
import './stack-pages.css'

type Credential={id:string;label:string;repository:string;shared:boolean}
type Listing={enabled:boolean;items:Credential[]}

function useCredentials(call:Call){
  const [data,setData]=useState<Listing>()
  const [error,warn]=useState('')
  const [nonce,update]=useState(0)
  const ref=useRef(call)
  ref.current=call
  useEffect(()=>{
    let active=true
    ref.current<Listing>('deploy.credentials').then(result=>{if(active)setData(result)}).catch(e=>{if(active)warn((e as Error).message)})
    return ()=>{active=false}
  },[nonce])
  return {data,error,warn,reload:()=>{warn(''); update(n=>n+1)}}
}
export function GitCredentialSelector({call,repository,value,change,disabled}:{
  call:Call;repository:string;value:string;change:(id:string)=>void;disabled:boolean
}){
  const {data,error,reload}=useCredentials(call)
  const eligible=data?.items.filter(item=>item.repository===repository.trim())??[]
  const item=eligible.find(c=>c.id===value)
  return <>
    <label>Git credential
      <select value={value} onChange={e=>change(e.target.value)} disabled={disabled}>
        <option value="">Server default or public access</option>
        {value && !item && <option value={value} disabled>Unavailable for this repository or user</option>}
        {eligible.map(c=><option key={c.id} value={c.id}>{c.label} · {c.shared?'Shared':'Personal'}</option>)}
      </select>
      <small>{item && !item.shared ? 'Personal credentials allow manual deployment only. Disable polling and leave webhooks off.' :
        'Only exact repository matches appear. Manage saved credentials in your account.'}</small>
    </label>
    {error && <small>{error} <button type="button" onClick={reload}>Reload credentials</button></small>}
  </>
}

export function GitCredentials({call,global}:{call:Call;global:boolean}){
  const {data,error,warn,reload}=useCredentials(call)
  const [editor,setEditor]=useState<Credential>()
  const [remove,setRemove]=useState<Credential>()
  const [message,setMessage]=useState('')
  const [busy,working]=useState(false)
  const patch=(data:Partial<Credential>)=>{if(editor)setEditor({...editor,...data})}
  const submit=async(form?:HTMLFormElement)=>{
    if(busy)return
    working(true); warn(''); setMessage('')
    try{
      if(form && editor){
        const body=new FormData(form)
        await call('deploy.credentialSave',{...editor,username:body.get('username'),token:body.get('token')})
        setMessage(editor.id?'Git credential rotated.':'Git credential saved.')
      }else if(remove){
        await call('deploy.credentialRemove',{id:remove.id})
        setMessage('Git credential removed.')
      }
      setEditor(undefined);setRemove(undefined);reload()
    }catch(e){warn((e as Error).message)}
    finally{working(false)}
  }
  return <section className="panel stack-page stack-section col">
    <div className="row spread stack-wrap">
      <h2><GitBranch/> Git credentials</h2>
      {data?.enabled&&!editor&&!remove&&<button onClick={()=>{setMessage('');setEditor({id:'',label:'',repository:'',shared:false})}}><Plus/> Add credential</button>}
    </div>
    <p className="muted">Personal credentials are available to you for manual deployment. {global && 'Shared credentials can be used by every deployment administrator, including automation.'} Use a read-only token scoped to one repository.</p>
    {data && !data.enabled && <div className="notice">Set ZENTAURI_KEY_FILE to enable encrypted storage. Existing server-provided Git credentials continue to work.</div>}
    {editor ? <form onSubmit={e=>{e.preventDefault();void submit(e.currentTarget)}} autoComplete="off">
      <h2><KeyRound/> {editor.id?'Rotate credential':'Add credential'}</h2>
      <div className="form-grid">
        <label>Label<input required maxLength={100} disabled={busy} placeholder="Release automation" value={editor.label} onChange={e=>patch({label:e.target.value})}/></label>
        <label>Visibility<select value={editor.shared?'shared':'personal'} disabled={busy||!!editor.id||!global} onChange={e=>patch({shared:e.target.value==='shared'})}>
          <option value="personal">Personal</option>{global&&<option value="shared">Shared</option>}
        </select></label>
        <label className="wide">Exact HTTPS repository URL<input required type="url" pattern="https://.+" maxLength={2048} disabled={busy||!!editor.id} placeholder="https://git.example.com/team/app.git" value={editor.repository} onChange={e=>patch({repository:e.target.value})}/></label>
        <label>Git username<input required name="username" spellCheck={false} disabled={busy} autoComplete="off"/></label>
        <label>Access token<input required name="token" type="password" autoComplete="new-password" disabled={busy}/></label>
      </div>
      {editor.id&&<small>Existing stacks keep this credential reference. Supply a new token and username.</small>}
      <div className="stack-buttons">
        <button type="button" disabled={busy} onClick={()=>{setEditor(undefined);warn('')}}>Cancel</button>
        <button className="primary" disabled={busy}>{editor.id?'Rotate credential':'Save credential'}</button>
      </div>
    </form>:remove?<div className="col">
      <p>Remove <strong>{remove.label}</strong>? Future fetches using this credential will fail. Revoke the original token at your Git provider separately.</p>
      <div className="stack-buttons"><button disabled={busy} onClick={()=>setRemove(undefined)}>Cancel</button>
        <button className="danger" disabled={busy} onClick={()=>submit()}>Remove credential</button></div>
    </div>:data?.enabled&&<>
      {data.items.length===0&&<small>No saved credentials.</small>}
      <ul className="stack-library">{data.items.map(c=><li className="row spread stack-wrap" key={c.id}>
        <div className="stack-library-name"><strong>{c.label} · {c.shared?'Shared':'Personal'}</strong><small>{c.repository}</small></div>
        <div className="row"><button onClick={()=>{setMessage('');setEditor(c)}}><RotateCcw/> Rotate</button>
          <button onClick={()=>{setMessage('');setRemove(c)}}><Trash2/> Remove</button></div>
      </li>)}</ul>
    </>}
    {message && <small role="status">{message}</small>}
    {error && <div className="error" role="alert">{error}</div>}
  </section>
}
