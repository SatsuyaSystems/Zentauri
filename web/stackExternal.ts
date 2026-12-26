/** Public catalog conversion is intentionally conservative. Unknown container
 * options never silently become part of a deployment. */
export type AppDraft={
  name:string;yaml:string;overrides:string[];env?:string;source?:'git'|'editor';
  repository?:string;branch?:string;file?:string;files?:string[];tag?:boolean
}
export type ExternalApp={
  title:string;description:string;category:string;draft?:AppDraft;error?:string;inputs:string[];notes:string[]
}
type Row=Record<string,unknown>
const row=(value:unknown):Row=>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid template entry.')
  return value as Row
}
function array(value:unknown){
  if(value===undefined||value===null)return []
  if(!Array.isArray(value)||value.length>64)throw new Error('Expected a list of up to 64 settings.')
  return value as unknown[]
}
function text(value:unknown,otherwise=''){
  if(value==null)return otherwise
  if(typeof value!=='string')throw new Error('Expected a text setting.')
  return value.trim()
}
const port=(raw:string)=>/^\d{1,5}$/.test(raw)&&Number(raw)>0&&Number(raw)<=65535
const key=(name:string)=>/^[A-Za-z_][A-Za-z_0-9]{0,127}$/.test(name)
const allowedFields=new Set(['type','id','name','title','description','categories','platform','logo','note','maintainer','url','image','ports','env','volumes','command','restart_policy','labels','administrator_only','interactive','hostname','network','privileged','devices','cap_add','cap_drop','read_only','network_mode','networkMode','registry','version','access_control','documentation','explanation','source','yaml','repository','branch','file','files','tag','overrides'])
function convertImage(obj:Row,notes:string[],inputs:string[]){
  const unsupported=Object.keys(obj).filter(k=>!allowedFields.has(k))
  if(unsupported.length)throw new Error('Unsupported settings: '+unsupported.join(', '))
  for(const name of ['network','network_mode','networkMode','labels','hostname','access_control','devices','cap_add','cap_drop','interactive','privileged','registry']){
    if(obj[name] && (!Array.isArray(obj[name])||(obj[name] as unknown[]).length))throw new Error('Review '+name+' in the original catalog. Automatic conversion is disabled.')
  }
  const image=text(obj.image)
  if(!/^[a-zA-Z0-9][A-Za-z0-9._:/@-]+$/.test(image))throw new Error('Invalid image reference.')
  const app:Row={image}
  if(obj.read_only===true)app.read_only=true
  if(obj.restart_policy){
    const value=text(obj.restart_policy)
    if(!['no','always','on-failure','unless-stopped'].includes(value))throw new Error('Unsupported restart policy.')
    app.restart=value
  }
  if(obj.command){
    app.command=Array.isArray(obj.command)?array(obj.command).map(v=>text(v)):text(obj.command)
    notes.push('Custom command · read it before continuing')
  }
  const ports=array(obj.ports).map(value=>{
    const matched=/^(?:(\d+):)?(\d+)(?:\/(tcp|udp))?$/.exec(text(value))
    if(!matched||!port(matched[2])||matched[1]&&!port(matched[1]))throw new Error('Only [host:]container[/tcp|udp] port mappings are supported.')
    const result='127.0.0.1:'+(matched[1]||matched[2])+':'+matched[2]+'/'+(matched[3]||'tcp')
    notes.push(result)
    return result
  })
  if(ports.length)app.ports=ports
  const volumes:Row={}
  const mounts=array(obj.volumes).map((value,index)=>{
    const vol=row(value)
    const target=text(vol.container)
    if(!/^\/[A-Za-z0-9._/-]+$/.test(target)||target.split('/').includes('..')||vol.bind)throw new Error('External host mounts require manual Compose review.')
    const source='data'+(index+1)
    volumes[source]={}
    notes.push('Project volume at '+target+(vol.readonly===true?' · read only':' · writable'))
    return {type:'volume',source,target,read_only:vol.readonly===true}
  })
  if(mounts.length)app.volumes=mounts
  if(inputs.length){
    app.environment=Object.fromEntries(inputs.map(k=>[k,'${'+k+':?required}']))
    notes.push('Enter all variables manually. Catalog defaults are ignored.')
  }
  notes.push('Standard privileges · no requested devices')
  return JSON.stringify({services:{app},...(mounts.length?{volumes}:{})},null,2)
}
export function externalApp(raw:unknown):ExternalApp{
  const fallback:ExternalApp={title:'Untitled',description:'',category:'Other',inputs:[],notes:[]}
  try{
    const obj=row(raw)
    fallback.title=text(obj.title,text(obj.name,'Untitled')).slice(0,120)
    fallback.description=text(obj.description).slice(0,360)
    fallback.category=text(array(obj.categories)[0],'Other').slice(0,60)
    if(obj.platform && text(obj.platform).toLowerCase()!=='linux')throw new Error('Only Linux applications are supported here.')
    const name=text(obj.name,fallback.title).toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/^[^a-z0-9]+/,'').slice(0,63)||'app'
    const type=Number(obj.type)
    if(type===2)throw new Error('This template requires Docker Swarm.')
    if(obj.type!=null&&![1,3].includes(type))throw new Error('Unsupported template type.')
    const inputs=array(obj.env).map(v=>text(row(v).name))
    if(!inputs.every(key)||new Set(inputs).size!==inputs.length)throw new Error('Invalid or duplicate variable names.')
    fallback.inputs=inputs
    const base={name,yaml:'',overrides:[]}
    if(obj.repository){
      const repo=typeof obj.repository==='string'?{url:obj.repository}:row(obj.repository)
      const repository=text(repo.url)
      const url=new URL(repository)
      if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname==='/')throw new Error('Use an HTTPS Git repository without embedded credentials.')
      const branch=text(obj.branch,text(repo.ref,'main'))
      const file=text(obj.file,text(repo.stackfile,'compose.yaml'))
      const files=array(obj.files).map(v=>text(v))
      if(files.length>7||[file,...files].some(v=>!v||v.startsWith('/')||v.includes('\\')||v.split('/').includes('..')))throw new Error('Use relative paths within the repository.')
      fallback.draft={...base,source:'git',repository,branch,file,files,tag:obj.tag===true}
      fallback.notes=[repository,branch+' · '+[file,...files].join(' → '),'Access requirements depend on the exact Git revision. Review before deploying.']
    }else if(obj.yaml){
      const yaml=text(obj.yaml)
      const overrides=array(obj.overrides).map(v=>text(v))
      if(!yaml||overrides.length>7)throw new Error('Invalid Compose definition.')
      fallback.draft={...base,source:'editor',yaml,overrides}
      fallback.notes=['Review each Compose file and all resolved access requirements before deploying.']
    }else{
      fallback.draft={...base,source:'editor',yaml:convertImage(obj,fallback.notes,inputs)}
    }
  }catch(e){fallback.error=e instanceof Error?e.message:'Unsupported catalog entry.'}
  return fallback
}
