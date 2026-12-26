import { ShieldCheck } from 'lucide-react'
import { Status } from './ui'

export type Comparison = {
  matches:boolean
  services:{
    service:string
    image?:string
    desired?:number
    current:{id:string;state:string;image:string}[]
    differences:string[]
    unknowns:string[]
  }[]
}
export function StackCompare({comparison}:{comparison:Comparison}){
  return <section className="panel stack-section col" aria-live="polite">
    <h2><ShieldCheck/> Compare with Docker</h2>
    <p className={comparison.matches?'notice':'error'}>
      {comparison.matches?'Image references, replica counts and Compose configuration hashes match. Import will check them again.':'The file cannot be imported. Correct differences or keep tracking the existing project without saving a definition.'}
    </p>
    <div className="table-wrap">
      <table>
        <thead><tr><th>Service</th><th>In Docker</th><th>In your file</th><th>Verification</th></tr></thead>
        <tbody>
        {comparison.services.map(s=><tr key={s.service}>
          <td>{s.service || 'Unknown'}</td>
          <td>{s.current.length? s.current.map(c=><div key={c.id} title={c.id}>
            <Status state={c.state || 'unknown'}/> {c.image} <small>{c.id.slice(0,12)}</small>
          </div>):'Missing'}</td>
          <td>{s.image ? <>{s.image}<small style={{display:'block'}}>{s.desired} replicas</small></>:'Missing'}</td>
          <td>{!s.differences.length && !s.unknowns.length && <span className="pill good">Matches</span>}
            {s.differences.map(item=><div key={item}><span className="pill bad">{item}</span></div>)}
            {s.unknowns.map(item=><div key={item}><span className="pill">Unknown</span> {item}</div>)}
          </td>
        </tr>)}
        </tbody>
      </table>
    </div>
    <p className="muted">A hash difference can result from Compose versions, variable expansion or paths. Individual variable values, original file contents, data on disk, image contents and changes made after creation remain unverified.</p>
  </section>
}
