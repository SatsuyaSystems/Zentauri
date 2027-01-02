import { tr } from './locale'
import { useEffect, useRef, useState } from 'react'
import { Activity, FileCode2, Layers3, RefreshCw, ShieldCheck } from 'lucide-react'
import type { Call } from './Resources'
import { formatDate, type Args } from './model'
import { Loading } from './ui'

type Plan = {
  access?:{service:string;ports:string[];mounts:string[];devices:string[];permissions:string[]}[]
  files: { file: string; change: string; first: number; added: number; removed: number }[]
  services: {
    service: string
    current: number
    desired: number
    before: string[]
    after: string[]
    action: string
  }[]
  commit: string
  conflict?: boolean
  previousUnavailable?: boolean
  orphans: number
  jobs: number
  review: string
}
export type Reviewed = { action: string; args: Args; text: string; plan: Plan }
const actions: Record<string, string> = {
  save: 'Confirm deployment',
  sync: 'Confirm redeployment',
  rollback: 'Confirm rollback',
  remove: 'Remove stack',
}
export function StackReview({
  request,
  busy,
  back,
  confirm,
}: {
  request: Reviewed
  busy: boolean
  back: () => void
  confirm: (remove: boolean) => void
}) {
  const [remove, setRemove] = useState(false)
  const { plan, action, args } = request
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [])
  const orphanCount = plan.orphans
  return (
    <section className="panel stack-section col">
      <h2 ref={heading} tabIndex={-1}>
        <ShieldCheck /> Review changes to {String(args.name)}
      </h2>
      {plan.conflict && (
        <div role="alert" className="error">
          This stack changed since you opened it. Compare your draft with the latest files below. Copy any
          edits you want to keep, then reopen the stack. This draft cannot overwrite the new revision.
        </div>
      )}
      <div className="row stack-wrap">
        {!!args.expectedRevision && <span className="pill">Opened at {String(args.expectedRevision)}</span>}
        {action === 'rollback' && <span className="pill">Restore {String(args.revision)}</span>}
        {plan.commit && (
          <span className="pill" title={plan.commit}>
            Git {plan.commit.slice(0, 12)}
          </span>
        )}
        <span className="muted">Values and credentials are hidden.</span>
      </div>
      {plan.previousUnavailable && (
        <div className="notice">
          The previous checkout is missing. All incoming files appear as additions. Verify the commit
          separately before restoring.
        </div>
      )}
      <div className="stack-file-review">
        {plan.files.map((f) => (
          <div key={f.file}>
            <strong>
              <FileCode2 /> {f.file}
            </strong>
            <span>
              {tr(f.change)}
              {f.change !== 'Unchanged' && ' · from line ' + f.first + ' · +' + f.added + ' / −' + f.removed}
            </span>
          </div>
        ))}
      </div>
      {!!plan.access?.length && <>
        <h2><ShieldCheck/> Requested access</h2>
        <div className="table-wrap">
          <table><thead><tr><th>Service</th><th>Published ports</th><th>Host bind mounts</th><th>Devices</th><th>Additional privileges or settings</th></tr></thead>
          <tbody>{plan.access.map(item=><tr key={item.service}>
            <td>{item.service}</td>
            {[item.ports,item.mounts,item.devices,item.permissions].map((fields,index)=><td key={index}>{fields.length?fields.map((v,i)=><div key={i}>{v}</div>):'—'}</td>)}
          </tr>)}</tbody></table>
        </div>
        <p className="muted">Check the trusted source for all privileges and host paths. Computed paths can be hidden. A published port without an address can accept connections on every host interface.</p>
      </>}
      <h2>
        <Layers3 /> Service impact
      </h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Service</th>
              <th>Action</th>
              <th>Replicas</th>
              <th>Current mounts</th>
              <th>Proposed mounts</th>
            </tr>
          </thead>
          <tbody>
            {plan.services.map((s) => {
              const keep = s.action === 'Orphan' && !remove
              return (
                <tr key={s.service}>
                  <td>{s.service}</td>
                  <td>
                    <span
                      className={
                        'pill ' + (s.action === 'Remove' || (s.action === 'Orphan' && remove) ? 'bad' : '')
                      }
                    >
                      {s.action === 'Orphan' ? (keep ? 'Keep orphan' : 'Remove orphan') : tr(s.action)}
                    </span>
                  </td>
                  <td>
                    {s.current} → {keep ? s.current : s.desired}
                  </td>
                  <td>{s.before.join(', ') || '—'}</td>
                  <td>{(keep ? s.before : s.after).join(', ') || '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="muted">
        Mounts show container destinations. Review host paths and data backups separately.{' '}
        {action === 'remove'
          ? 'Named volumes and stored files are retained.'
          : 'Compose can recreate containers. New image contents and changes outside Zentauri may affect this estimate.'}
      </p>
      {plan.jobs > 0 && (
        <div className="notice">
          {plan.jobs} one-off containers also belong to this project. Compose cleanup may remove completed
          jobs.
        </div>
      )}
      {orphanCount > 0 && (
        <label className="check notice">
          <input
            type="checkbox"
            checked={remove}
            disabled={busy || !!plan.conflict}
            onChange={(e) => setRemove(e.target.checked)}
          />
          Also remove {orphanCount} orphan container{orphanCount === 1 ? '' : 's'} missing from this
          definition. Unsaved container data will be lost.
        </label>
      )}
      <div className="stack-buttons">
        <button disabled={busy} onClick={back}>
          Back to {action === 'save' ? 'editor' : 'stack'}
        </button>
        {!plan.conflict && (
          <button
            disabled={busy || !plan.review}
            className={action === 'remove' || remove ? 'danger' : 'primary'}
            onClick={() => confirm(remove)}
          >
            {busy ? 'Applying…' : tr(actions[action])}
          </button>
        )}
      </div>
    </section>
  )
}

type Health = {
  revision:string
  applied?:number
  pending:boolean
  message:string
  imported:boolean
  rollback?:string
  time: number
  members: { service: string; name: string; id: string; readiness: string; state: string }[]
}
export function ServiceHealth({ name, call, onRollback, readOnly }: { name: string; call: Call;onRollback?:(text:string)=>void;readOnly?:boolean }) {
  const [history,record]=useState<{revision:string;time:number;status:string}[]>([])
  const [review,showReview]=useState<Reviewed>()
  const [busy,working]=useState(false)
  const [health, setHealth] = useState<Health>()
  const [error, warn] = useState('')
  const [retry, check] = useState(0)
  const latest = useRef(call)
  latest.current = call
  useEffect(() => {
    let active = true
    let timer: number
    async function read() {
      try {
        const result = await latest.current<Health>('deploy.readiness', { name })
        if (!active) return
        setHealth(result)
        const states=result.members.map(m=>m.readiness)
        const status=result.pending?'Apply failed':!states.length?'No services': ['Unhealthy','Timed out','Stopped','Paused','Unknown','Starting','No healthcheck','Ready'].find(s=>states.includes(s)) || 'Unknown'
        record(old=>{
          const previous=old.at(-1)
          if (previous?.revision===result.revision && previous.status===status)return old
          return [...(previous?.revision===result.revision?old:[]),{revision:result.revision,time:result.time,status}].slice(-8)
        })
        warn('')
        timer = window.setTimeout(read, result.members.some((m) => m.readiness === 'Starting') ? 5000 : 30000)
      } catch (err) {
        if (active) warn((err as Error).message)
      }
    }
    void read()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [name, retry])
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const [issue,fail]=useState('')
  async function rollback(removeOrphans?:boolean){
    if(!health?.rollback||busy||readOnly)return
    working(true);fail('')
    const args={name,revision:health.rollback,expectedRevision:health.revision}
    try{
      if(!review){
        const plan=await latest.current<Plan>('deploy.preview',{...args,action:'rollback'})
        showReview({action:'rollback',args,text:'Roll back '+name,plan})
      }else{
        await latest.current('deploy.rollback',{...review.args,review:review.plan.review,removeOrphans})
        if (!mounted.current) return
        showReview(undefined)
        check(x=>x+1)
        onRollback?.(name+' rolled back')
      }
    }catch(e){fail((e as Error).message)}
    finally{working(false)}
  }
  if(review)return <div className="col"><p className="notice">Rollback pauses polling and revokes the webhook. Volume contents and mutable image tags will not revert.</p>{issue&&<p role="alert" className="error">{issue}</p>}<StackReview request={review} back={()=>{showReview(undefined);fail('')}} confirm={rollback} busy={busy||!!readOnly}/></div>
  return (
    <section className="panel stack-section col">
      <div className="row stack-wrap spread">
        <h2>
          <Activity /> Service readiness
        </h2>
        <button onClick={() => check((x) => x + 1)}>
          <RefreshCw /> Refresh
        </button>
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {!health && !error && <Loading />}
      {health && (
        <>
          <div className="stack-lifecycle" aria-label="Deployment progress">
            {health.applied && !health.pending && <span>{health.imported?'Imported':'Applied'}<small>{formatDate(health.applied)}</small></span>}
            {history.map((entry,i)=><span key={i} data-state={entry.status}>{tr(entry.status)}<small>{formatDate(entry.time)}</small></span>)}
          </div>
          {health.message && <div role="alert" className="error">{health.message}</div>}
          {health.rollback && !readOnly && <div className="row stack-wrap spread"><small>Previous applied revision · <code>{health.rollback}</code></small>
            <button type="button" disabled={busy} onClick={()=>rollback()}>Preview rollback</button></div>}
          {issue&&<p role="alert" className="error">{issue}</p>}
          <p className="muted">
            Checked {formatDate(health.time)}. Changes shown since opening this view. Health checks still starting after two minutes are marked timed
            out. Containers without checks cannot report readiness.
          </p>
          {health.members.length === 0 ? (
            <div className="notice">No service containers found.</div>
          ) : (
            <ul className="stack-library">
              {health.members.map((m) => {
                const route = '#/containers/view/' + encodeURIComponent(m.id)
                return (
                  <li className="row spread stack-wrap" key={m.id}>
                    <div className="stack-library-name">
                      <strong>{m.service}</strong>
                      <p className="muted">
                        {m.name} · {m.state}
                      </p>
                    </div>
                    <div className="row stack-wrap">
                      <span
                        className={
                          'pill ' +
                          (m.readiness === 'Ready'
                            ? 'good'
                            : ['Stopped', 'Unhealthy', 'Timed out'].includes(m.readiness)
                              ? 'bad'
                              : '')
                        }
                      >
                        {tr(m.readiness)}
                      </span>
                      <a className="link" href={route + '/logs'}>
                        Logs
                      </a>
                      <a className="link" href={route + '/stats'}>
                        Stats
                      </a>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
