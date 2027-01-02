import { tr } from './locale'
import { useState, type FormEvent, type ReactNode } from 'react'
import {
  Activity,
  ArrowRight,
  Boxes,
  FileCode2,
  FileUp,
  FileText,
  Layers3,
  Play,
  RefreshCw,
  Settings2,
  Square,
  Plus,
  Unlink,
  ShieldCheck,
} from 'lucide-react'
import { type Args, type Container, type Snapshot, formatDate, originOf, stackOrigin } from './model'
import type { Call, Open } from './Resources'
import { AppIcon, Empty, IconButton, SearchBox, Status, Modal } from './ui'
import { ResourcePage, ResourceParent } from './ResourcePage'
import { StackInputs } from './StackInputs'
import { deferStackNavigation, useStackNavigation } from './stackNavigation'
import { StackCompare, type Comparison } from './StackCompare'
import { StackLogSources } from './StackLogSources'
import { ServiceHealth } from './StackReview'
import './stack-pages.css'

type Scope = { name: string; members: Container[]; open: Open; service?: string }

export function StackActions({ name, members, open, service }: Scope) {
  const targets = members.filter((c) => !c.oneOff)
  if (!targets.length) return null
  if (targets.some((c) => c.protected)) return <small>Protected</small>
  const control = (verb: string, icon: ReactNode) => (
    <IconButton
      label={tr(verb) + ' ' + (service ? name + ' / ' + service : name)}
      onClick={() =>
        open({
          op: 'stack.' + verb,
          name,
          service,
          members: targets.map((c) => c.id),
        })
      }
    >
      {icon}
    </IconButton>
  )
  return (
    <>
      {targets.some((c) => c.state === 'exited' || c.state === 'created') && control('start', <Play />)}
      {targets.some((c) => ['running', 'restarting'].includes(c.state)) && control('stop', <Square />)}
      {targets.some((c) => c.state === 'running') && control('restart', <RefreshCw />)}
    </>
  )
}

type Props = {
  name: string
  data: Snapshot
  open: Open
  close: () => void
  operator: boolean
  readable?: boolean
  global: boolean
  advanced?: boolean
  canImport: boolean
  membership?: Membership
  call: Call
  done: (message: string) => void
  demo: boolean
}

export function StackDialog({
  name,
  data,
  open,
  close,
  operator,
  readable = operator,
  global,
  advanced,
  canImport,
  call,
  done,
  demo,
  membership,
}: Props) {
  const [importing, setImporting] = useState(false)
  const [choosingLogs, chooseLogs] = useState(false)
  const [filter, setFilter] = useState('')
  const project = data.deployments.find((d) => d.name === name)
  const members = data.containers.filter((c) => c.stack === name)
  const services = new Map<string, Container[]>()
  for (const row of members) {
    const service = row.service || ''
    const group = services.get(service) || []
    group.push(row)
    services.set(service, group)
  }
  const eligible = members.length > 0 && members.every((c) => c.service && !c.protected && !c.oneOff)
  if (choosingLogs && readable)
    return (
      <ResourceParent.Provider value="Stack">
        <StackLogSources name={name} members={members} open={open} back={()=>chooseLogs(false)} />
      </ResourceParent.Provider>
    )
  if (importing)
    return (
      <ResourceParent.Provider value="Stack">
        <ImportCompose
          name={name}
          members={members}
          data={data}
          membership={membership}
          call={call}
          done={done}
          back={() => setImporting(false)}
          demo={demo}
        />
      </ResourceParent.Provider>
    )
  const query = filter.toLowerCase().trim()
  const visible = [...services].filter(
    ([service, rows]) =>
      service.toLowerCase().includes(query) ||
      rows.some((c) => [c.name, c.image].some((field) => field.toLowerCase().includes(query))),
  )
  const running = members.filter((c) => c.state === 'running').length
  const origin = project?.imported
    ? 'Imported'
    : project?.source === 'git'
      ? 'Git repository'
      : project
        ? 'Compose editor'
        : stackOrigin(data, name)
  return (
    <ResourcePage
      title={project?.displayName || name}
      icon={
        <span className="app-icon stack-symbol">
          <Layers3 />
        </span>
      }
      subtitle={
        tr('Docker Compose stack ·') + ' ' +
        services.size +
        ' ' + tr(services.size === 1 ? 'service' : 'services') +
        ' · ' +
        members.length +
        ' ' + tr(members.length === 1 ? 'container' : 'containers')
      }
      onClose={close}
      actions={
        project
          ? global && (
              <button className="primary" onClick={() => open({ op: 'deploy.save', name })}>
                <Settings2 /> Manage deployment
              </button>
            )
          : canImport &&
            eligible && (
              <button onClick={() => setImporting(true)}>
                <FileUp /> Import Compose file
              </button>
            )
      }
    >
      <div className="stack-page stack-details col">
        {project?.message && <div className="error">{project.message}</div>}
        <div className="stack-layout">
          <div className="col stack-services">
            <section className="panel">
              <div className="panel-head">
                <h2>
                  <Boxes /> Services <span className="pill">{services.size}</span>
                </h2>
                {(members.length > 4 || filter) && (
                  <SearchBox
                    value={filter}
                    change={setFilter}
                    placeholder="Filter services, names or images"
                  />
                )}
              </div>
              {visible.map(([service, rows]) => (
                <section className="stack-service" key={service}>
                  <header className="row spread">
                    <div className="row">
                      <strong>{service || tr('No service label')}</strong>
                      <small>
                        {rows.length} {rows.length === 1 ? 'container' : 'containers'}
                      </small>
                    </div>
                    {operator && service && (
                      <div className="controls">
                        <StackActions {...{ name, service, open }} members={rows} />
                      </div>
                    )}
                  </header>
                  {rows.map((c) => (
                    <div className="row spread" key={c.id}>
                      <button className="service-name" onClick={() => open({ op: 'detail', container: c })}>
                        <AppIcon image={c.image} />
                        <span>
                          {c.name}
                          <small>
                            {c.image}
                            {c.ports ? ' · ' + c.ports : ''}
                          </small>
                        </span>
                      </button>
                      <div className="row stack-container-state">
                        {c.oneOff && <small>One-off</small>}
                        <Status state={c.state} />
                        {operator && (
                          <IconButton
                            label={'Logs for ' + c.name}
                            onClick={() => open({ op: 'detail', container: c, tab: 'Logs' })}
                          >
                            <FileText />
                          </IconButton>
                        )}
                        {operator && (
                          <IconButton
                            label={'Stats for ' + c.name}
                            onClick={() => open({ op: 'detail', container: c, tab: 'Stats' })}
                          >
                            <Activity />
                          </IconButton>
                        )}
                        <IconButton
                          label={'View ' + c.name}
                          onClick={() => open({ op: 'detail', container: c })}
                        >
                          <ArrowRight />
                        </IconButton>
                      </div>
                    </div>
                  ))}
                </section>
              ))}
              {!visible.length && (
                <Empty>
                  {members.length ? 'No matching services' : 'No containers found for this project'}
                </Empty>
              )}
            </section>
            {global && project && !demo && <ServiceHealth call={call} name={name} readOnly={!canImport} onRollback={done}/>}
            {members.some((c) => c.oneOff || c.state === 'paused') && (
              <small>
                Project and service actions skip one-off jobs and paused containers. Open an individual
                container to manage it.
              </small>
            )}
          </div>
          <aside className="col">
            <div className="panel stack-section col">
              <div className="row stack-wrap spread">
                <h2>
                  <Layers3 /> Stack overview
                </h2>
                {operator && (
                  <div className="controls">
                    <StackActions {...{ name, members, open }} />
                  </div>
                )}
              </div>
              {members.length > 0 && (
                <div className="stack-progress">
                  <div className="row spread">
                    <strong>
                      {running} of {members.length} running
                    </strong>
                    <small>{Math.round((100 * running) / members.length)}%</small>
                  </div>
                  <div aria-hidden="true">
                    <span style={{ width: (running / members.length) * 100 + '%' }} />
                  </div>
                </div>
              )}
              <dl className="stack-facts">
                <dt>Project ID</dt>
                <dd>
                  <code>{name}</code>
                </dd>
                <dt>Source</dt>
                <dd>{tr(origin)}</dd>
                {project && (
                  <>
                    {!project.imported && (
                      <>
                        <dt>Status</dt>
                        <dd>{project.status}</dd>
                      </>
                    )}
                    <dt>Updated</dt>
                    <dd>{formatDate(project.updated)}</dd>
                  </>
                )}
                {project?.source === 'git' && (
                  <>
                    <dt>Repository</dt>
                    <dd>{project.repository}</dd>
                    <dt>Branch</dt>
                    <dd>
                      <code>{project.branch}</code>
                    </dd>
                  </>
                )}
              </dl>
              {readable && members.length > 0 && (
                <>
                  <button onClick={() => members.length > 8 ? chooseLogs(true) : open({op:'local.logs',ids:members.map(c=>c.id)})}>
                    <FileText/> Live logs
                  </button>
                  {advanced && members.length <= 32 && !members.some((c) => c.protected) && (
                    <button onClick={() => open({ op: 'workload.compose', ids: members.map((c) => c.id) })}>
                      <FileCode2 /> Generate Compose
                    </button>
                  )}
                </>
              )}
            </div>
            {!project && (
              <section className="panel stack-section col">
                <h2>
                  Compose discovery{' '}
                  {members.some((m) => m.stackEnrolled) && <span className="pill good">Tracked</span>}
                </h2>
                <p className="muted">
                  Docker labels identify this stack. Lifecycle actions use existing containers and leave your
                  original Compose files unchanged.
                </p>
                {membership && <MembershipButton data={data} name={name} membership={membership} />}
                {canImport && members.length > 0 && !eligible && (
                  <small>
                    Import requires service labels on every container and a project without protected
                    containers or one-off jobs.
                  </small>
                )}
              </section>
            )}
          </aside>
        </div>
      </div>
    </ResourcePage>
  )
}

function ImportCompose({
  name,
  members,
  call,
  done,
  back,
  data,
  membership,
  demo,
}: Pick<Props, 'name' | 'call' | 'done' | 'demo' | 'data' | 'membership'> & { members: Container[]; back: () => void }) {
  const [ids] = useState(() => members.map((c) => c.id))
  const [yaml, edit] = useState('')
  const [comparison, report] = useState<{result:Comparison,key:string}>()
  const [generated, setGenerated] = useState(false)
  const [confirm, sign] = useState('')
  const [extra, setExtra] = useState<{ env: string; overrides: string[] }>({ env: '', overrides: [] })
  const [busy, working] = useState(false)
  const [error, warn] = useState('')
  const navigation = useStackNavigation(!!(yaml || extra.env || extra.overrides.length || confirm), busy)
  const cancel = () => {
    if (!busy && !deferStackNavigation(back)) back()
  }
  const key = JSON.stringify([yaml,extra])
  const result = comparison?.key===key ? comparison.result : undefined
  const stale=members.length!==ids.length || members.some(c=>!ids.includes(c.id))
  async function inspect(generate=false){
    if (busy || stale) return
    warn('')
    working(true)
    report(undefined)
    try{
      if(generate){
        const generated=await call<{yaml:string}>('workload.compose',{ids})
        edit(generated.yaml)
        setGenerated(true)
      }else{
        const result=await call<Comparison>('deploy.compare',{name,ids,yaml,...extra})
        report({result,key})
      }
    }catch(error){warn((error as Error).message)}finally{working(false)}
  }
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !result?.matches || stale || confirm !== name || !yaml.trim()) return
    warn('')
    working(true)
    try {
      await call('deploy.import', { name, ids, yaml, confirm, ...extra })
      navigation.leave()
      done(name + ' imported without restarting any containers')
    } catch (error) {
      warn((error as Error).message)
      working(false)
    }
  }
  return (
    <ResourcePage
      title="Import Compose file"
      icon={
        <span className="app-icon stack-symbol">
          <FileUp />
        </span>
      }
      subtitle={tr('Docker project ·') + ' ' + name}
      onClose={cancel}
    >
      {navigation.confirmation}
      <form className="stack-page" onSubmit={submit}>
        <div className="stack-layout">
          <div className="col">
            <section className="panel stack-section col">
              <h2>
                <FileCode2 /> Original Compose file
              </h2>
              <p className="muted">
                Supply the trusted base file, any ordered overrides and variables for {ids.length} existing{' '}
                {ids.length === 1 ? 'container' : 'containers'}. Docker Compose resolves paths on the server.
                Review variables, mounts and credentials before importing.
              </p>
              {demo ? (
                <div className="notice">
                  Docker verification is available after you connect a real host. Never paste secrets into the
                  demo.
                </div>
              ) : (
                <>
                  <label>
                    Choose a local file
                    <input
                      type="file"
                      accept=".yml,.yaml,.json"
                      disabled={busy}
                      onChange={async (e) => {
                        const file = e.target.files?.[0]
                        if (!file) return
                        setGenerated(false)
                        edit('')
                        warn('')
                        if (file.size > 1048576) return warn('The Compose file must be 1 MiB or smaller.')
                        working(true)
                        try {
                          edit(await file.text())
                        } catch {
                          warn('The selected file could not be read.')
                        } finally {
                          working(false)
                        }
                      }}
                    />
                  </label>
                  {ids.length<=32 && !yaml && <button type="button" disabled={busy || stale} onClick={()=>inspect(true)}><FileCode2/> Generate draft from Docker</button>}
                  {generated && <div className="notice">Generated from containers, with placeholders for sensitive values. Restore original service names, replicas, volume mappings and variables before comparing. The original source cannot be recovered from Docker.</div>}
                  <label>
                    Compose YAML
                    <textarea
                      required
                      value={yaml}
                      className="stack-editor"
                      rows={16}
                      spellCheck={false}
                      disabled={busy}
                      placeholder="Paste your original Compose file here"
                      onChange={(e) => edit(e.target.value)}
                    />
                  </label>
                </>
              )}
            </section>
            {!demo && (
              <StackInputs
                git={false}
                files={[]}
                {...extra}
                yaml={yaml}
                busy={busy}
                patch={(change) => setExtra((prev) => ({ ...prev, ...change }))}
                fail={warn}
              />
            )}
          </div>
          <aside className="panel stack-section col">
            <h2>
              <ShieldCheck /> Verify project
            </h2>
            <p className="muted">
              Zentauri checks that your file matches the existing services, then saves a private copy. Import
              leaves containers and original files unchanged.
            </p>
            {!demo && <button type="button" disabled={busy || stale || !yaml.trim()} onClick={()=>inspect()}>
              <ShieldCheck/> Compare with Docker
            </button>}
            {stale && <div className="error">Project members changed. Reopen this page to review the current containers.</div>}
            {result && !stale && <p className={result.matches?'notice':'error'}>{result.matches?'Verified. Confirm below.':'Verification failed. Review the service comparison below.'}</p>}
            {!demo && result?.matches && !stale && (
              <label>
                Type {name} to confirm
                <input
                  required
                  value={confirm}
                  autoComplete="off"
                  disabled={busy}
                  onChange={(e) => sign(e.target.value)}
                />
              </label>
            )}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            <div className="stack-buttons">
              <button type="button" disabled={busy} onClick={cancel}>
                Back
              </button>
              {!demo && (
                <button className="primary" disabled={busy || stale || !result?.matches || confirm !== name || !yaml.trim()}>
                  {busy ? 'Checking…' : 'Verify & import'}
                </button>
              )}
            </div>
            {membership && !members.some(c=>c.stackEnrolled) && <div className="col">
              <h2>Track only</h2><small>Link this project without saving files or changing Docker.</small>
              <MembershipButton data={data} name={name} membership={membership}/>
            </div>}
          </aside>
        </div>
        {result && !stale && <StackCompare comparison={result}/>}
      </form>
    </ResourcePage>
  )
}

export type Membership = (op: string, args: Args) => Promise<void>

export function MembershipButton({
  data,
  container,
  name,
  membership,
}: {
  data: Snapshot
  container?: Container
  name?: string
  membership: Membership
}) {
  const [busy, working] = useState(false)
  const [error, warn] = useState('')
  const rows = name ? data.containers.filter((c) => c.stack === name) : []
  const protectedMember = rows.some((c) => c.protected)
  const previous = rows.find((c) => c.previousStackIds?.length)?.previousStackIds
  const [review, setReview] = useState<{
    previous: string[]
    current: { id: string; name: string; service?: string; state: string }[]
  }>()
  const managed = container ? container.enrolled : rows.some((c) => c.stackEnrolled)
  if (
    container
      ? !managed && (container.protected || originOf(data, container) === 'Zentauri')
      : !name || !rows.length || (!managed && !previous && protectedMember)
  )
    return null
  const label = managed ? 'Release from Zentauri' : previous ? 'Review replacement' : 'Add to Zentauri'
  async function change() {
    if (busy) return
    working(true)
    warn('')
    try {
      const op = 'enrollment.' + (managed ? 'remove' : 'add') + (container ? 'Container' : 'Stack')
      await membership(
        op,
        container
          ? { id: container.id }
          : review
            ? { name, ids: review.current.map((c) => c.id), previousIds: review.previous }
            : { name, ids: rows.map((c) => c.id) },
      )
      setReview(undefined)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      working(false)
    }
  }
  return (
    <div className="membership">
      {review && (
        <Modal wide title="Review replacement" onClose={() => !busy && setReview(undefined)}>
          <div className="col stack-page">
            <p>
              Every original container of <strong>{name}</strong> was replaced. The project name alone cannot
              verify its identity. Check the Docker IDs and services before tracking this project again.
            </p>
            <h2>Previously tracked</h2>
            <div className="stack-member-review">
              {review.previous.map((id) => (
                <code key={id}>{id}</code>
              ))}
            </div>
            <h2>Current containers</h2>
            <div className="stack-member-review">
              {review.current.map((c) => (
                <div key={c.id}>
                  <strong>
                    {c.service || c.name} · {c.name} · {c.state}
                  </strong>
                  <code>{c.id}</code>
                </div>
              ))}
            </div>
            <div className="notice">
              Tracking only changes the local assignment. No Compose files are saved and no containers are
              modified.
            </div>
            {error && (
              <div role="alert" className="error">
                {error}
              </div>
            )}
            <div className="modal-actions">
              <button disabled={busy} onClick={() => setReview(undefined)}>
                Keep untracked
              </button>
              {protectedMember && <p className="muted">Protected containers cannot be tracked.</p>}
              <button className="primary" disabled={busy || protectedMember || managed} onClick={change}>
                Track replacement
              </button>
            </div>
          </div>
        </Modal>
      )}
      <button
        className={'link ' + (managed ? 'release' : '')}
        disabled={busy}
        onClick={() =>
          previous
            ? setReview({
                previous,
                current: rows.map(({ id, name, service, state }) => ({ id, name, service, state })),
              })
            : void change()
        }
        aria-label={tr(label) + ' · ' + (container?.name || name)}
        title={
          managed
            ? 'Remove the assignment and leave Docker unchanged'
            : 'Track this ' +
              (container ? 'container' : 'whole Compose project') +
              ' without restarting any containers'
        }
      >
        {busy ? <RefreshCw className="spin" /> : managed ? <Unlink /> : <Plus />}
        {tr(label)}
      </button>
      {error && (
        <div role="alert" className="membership-error">
          {error}
        </div>
      )}
    </div>
  )
}
