import { useState } from 'react'
import { FileText } from 'lucide-react'
import type { Container } from './model'
import type { Open } from './Resources'
import { SearchBox, Status } from './ui'
import { ResourcePage } from './ResourcePage'

export function StackLogSources({ members, open, name, back }: { members: Container[]; open: Open; name:string; back:()=>void }) {
  const [query, search] = useState('')
  const [selected, select] = useState<string[]>([])
  const filtered = members.filter(c =>
    [c.service, c.name, c.id].some(s => s?.toLowerCase().includes(query.trim().toLowerCase())))
  const ids = selected.filter(id => members.some(c => c.id === id))
  function view(ids: string[]) {
    back()
    open({op:'local.logs',ids})
  }
  return <ResourcePage title="Choose log sources" subtitle={name} onClose={back} icon={<FileText/>}>
      <div className="panel stack-section col stack-page">
        <p>Combine up to eight container streams. Search by service, container name or ID.</p>
        <SearchBox placeholder="Filter services or containers" value={query} change={search} />
        <div className="row spread stack-wrap">
          <span>{ids.length} of 8 selected · {filtered.length} matching</span>
          <div className="row">
            <button disabled={!filtered.length || filtered.length > 8} onClick={() => select(filtered.map(c=>c.id))}>Select matching</button>
            <button onClick={() => select([])}>Clear</button>
          </div>
        </div>
        <div className="stack-log-list">
          {filtered.map(c => <label className="check" key={c.id}>
            <input type="checkbox" checked={ids.includes(c.id)} disabled={ids.length >= 8 && !ids.includes(c.id)}
              onChange={e => select(e.target.checked ? [...ids,c.id] : ids.filter(id=>id!==c.id))}/>
            <span className="stack-grow">{c.name} <small>{c.service || 'Unknown service'} · {c.id.slice(0,12)}</small></span>
            <Status state={c.state}/>
          </label>)}
          {!filtered.length && <p className="muted">No matching services or containers.</p>}
        </div>
        {selected.length!==ids.length && <div className="notice">A selected container was removed. Select its replacement before opening logs.</div>}
        <div className="row stack-wrap"><button onClick={back}>Cancel</button>
          <button className="primary" disabled={!ids.length} onClick={()=>view(ids)}>Open logs ({ids.length})</button>
        </div>
      </div>
  </ResourcePage>
}
