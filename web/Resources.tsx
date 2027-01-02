import { ColumnRow, MoveHint, useRange } from './Workspace6'
import { tr } from './locale'
import { ContainerIcon, pinned as isPinned, togglePin } from './Desktop'
import { ResourceList, usePreference, Favorite, Preferences } from './ListViews'
import { HistoryPanel, CommandPreview } from './Studio'
import { RegistrySelector, canManage, canManageStack } from './AccountSecurity'
import { RegistryActions, RegistryIcon } from './RegistryActions'
import { publicRegistry, registryCatalog } from './registryCatalog'
import { VersionBadge } from './VersionBadge'
import { compareUptime } from './uptime'
import { WhoCanAccess } from './Personal'
import { ContainerFacts, DiagnosticOutput, Statistics, InventoryDetails } from './Diagnostics'
import { imageChange, localImage, tagged } from './imageReferences'
import { storageRoute } from './Storage'
import { useId, lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import {
  Archive,
  FolderOpen,
  ChartSpline,
  Cable,
  ArrowDownLeft,
  ArrowUpRight,
  Box,
  Code2,
  Cpu,
  Download,
  LayoutDashboard,
  MemoryStick,
  MoveRight,
  PencilLine,
  ShieldCheck,
  Terminal as TerminalIcon,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowDownToLine,
  ChevronRight,
  Database,
  Ellipsis,
  FileText,
  GitBranch,
  Layers,
  ListFilter,
  Network,
  Pause,
  Play,
  RefreshCw,
  Square,
  Trash2,
} from 'lucide-react'
import {
  actions,
  ago,
  bytes,
  formatDate,
  stackNames,
  originOf,
  stackOrigin,
  type Args,
  type Container,
  type Snapshot,
  type Session,
} from './model'
import {
  AppIcon,
  CopyText,
  Empty,
  IconButton,
  Loading,
  Modal,
  SearchBox,
  Select,
  Status,
  ViewAll,
} from './ui'
import { StackActions, StackDialog, MembershipButton, type Membership } from './Projects'
import { LocalDialog } from './Local'
import { ResourcePage } from './ResourcePage'
import { gpuOverride } from './gpuOverride'
import {
  canAct,
  canCommit,
  canTransfer,
  health,
  editable,
  containerTabs,
  resourceHash,
} from './resourceRoutes'

const Workloads = lazy(() => import('./Workloads').then(({ Workloads }) => ({ default: Workloads })))
const Deployment = lazy(() => import('./Deploy').then(({ DeployModal }) => ({ default: DeployModal })))
const Terminal = lazy(() => import('./Terminal'))
const StackTransfer = lazy(() => import('./StackTransfer'))

export const creates: Record<string, [string, string, string]> = {
  Containers: ['container.create', 'Container', 'Create container'],
  Stacks: ['deploy.save', 'Stack', 'Deploy stack'],
  Images: ['image.pull', 'Image', 'Pull image'],
  Volumes: ['volume.create', 'Volume', 'Create volume'],
  Networks: ['network.create', 'Network', 'Create network'],
  Registries: ['registry.login', 'Registry', 'Connect registry'],
}
export interface DialogState {
  appDraft?: import('./quickInstall').EditorDraft
  op: string
  name?: string
  imageId?: string
  since?: number
  identity?: string
  afterSuccess?: () => void
  image?: string
  container?: Container
  tab?: string
  ids?: string[]
  members?: string[]
  service?: string
}
export type Open = (m: DialogState) => void
export type Call = <T = unknown>(op: string, args?: Args) => Promise<T>
type Props = {
  scopeContext?: string
  scope?: string
  hiddenIds?: string[]
  data: Snapshot
  session?: Session
  readable?: boolean
  storageAccess?: boolean
  advanced?: boolean
  admin: boolean
  operator: boolean
  global: boolean
  open: Open
  gitOnly?: boolean
  changeControl?: boolean
  membership: Membership
  limits?: boolean
  restricted?: boolean
}

function operating(p: Props, c: Container) {
  return p.session?.user && p.scopeContext
    ? !p.session.maintenance && canManage(p.session.user, p.scopeContext, c)
    : p.operator
}
function stackOps(p: Props, name: string) {
  return p.session?.user && p.scopeContext
    ? !p.session.maintenance && canManageStack(p.session.user, p.scopeContext, name)
    : p.operator
}
function RowMenu({ label, children, text = false }: { label: string; children: ReactNode; text?: boolean }) {
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  return (
    <>
      <button
        type="button"
        className={text ? 'row-action' : 'icon-btn'}
        aria-label={tr('Actions for') + ' ' + label}
        popoverTarget={id}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect(),
            el = ref.current!
          requestAnimationFrame(() => {
            if (!el.matches(':popover-open')) return
            const width = el.offsetWidth,
              height = el.offsetHeight
            el.style.left = Math.max(8, Math.min(innerWidth - width - 8, r.right - width)) + 'px'
            const top = r.bottom + height + 8 <= innerHeight ? r.bottom + 4 : r.top - height - 4
            el.style.top = Math.max(8, Math.min(innerHeight - height - 8, top)) + 'px'
          })
        }}
      >
        <Ellipsis />
        {text && tr('Actions')}
      </button>
      <div
        popover="auto"
        id={id}
        className="row-popover"
        ref={ref}
        onClick={() => ref.current?.hidePopover()}
      >
        {children}
      </div>
    </>
  )
}
export function ContainerStatus({ c }: { c: Container }) {
  const check = health(c.status)
  return (
    <span className="container-status">
      <Status state={c.state} />
      {check && <Status state={check} />}
    </span>
  )
}
export function Controls({
  c,
  open,
  operator,
  admin,
  full = false,
  readable = operator,
  transfer = false,
}: {
  c: Container
  open: Open
  operator: boolean
  admin: boolean
  full?: boolean
  readable?: boolean
  transfer?: boolean
}) {
  const detail = (tab = 'Overview') => open({ op: 'detail', container: c, tab })
  const control = (verb: string, label: string, icon: ReactNode) =>
    !c.protected &&
    operator &&
    canAct(c.state, verb) && (
      <button
        className={verb === 'remove' ? 'remove-container' : ''}
        onClick={() => open({ op: 'container.' + verb, container: c })}
      >
        {icon}
        {tr(label)}
      </button>
    )
  const actions = (
    <>
      {control('start', 'Start', <Play />)}
      {control('unpause', 'Resume', <Play />)}
      {control('stop', 'Stop', <Square />)}
      {control('restart', 'Restart', <RefreshCw />)}
      {control('pause', 'Pause', <Pause />)}
      {admin && control('remove', 'Remove', <Trash2 />)}
    </>
  )
  if (full) return <div className="controls">{actions}</div>
  return (
    <div className="controls">
      {readable && (
        <>
          <IconButton label={tr('Logs for') + ' ' + c.name} onClick={() => detail('Logs')}>
            <FileText />
          </IconButton>
          <IconButton label={tr('Stats for') + ' ' + c.name} onClick={() => detail('Stats')}>
            <ChartSpline />
          </IconButton>
          <IconButton label={tr('Console for') + ' ' + c.name} onClick={() => detail('Console')}>
            <TerminalIcon />
          </IconButton>
        </>
      )}
      <RowMenu label={c.name}>
        <button onClick={() => detail()}>
          <Box />
          Overview
        </button>
        {readable && (
          <>
            <button onClick={() => detail('Attach')}>
              <Cable />
              Attach
            </button>
            <button onClick={() => detail('Inspect')}>
              <Code2 />
              Inspect
            </button>
          </>
        )}
        {c.stack && (
          <button onClick={() => open({ op: 'stack', name: c.stack })}>
            <Layers />
            Manage service
          </button>
        )}
        {transfer && (
          <button onClick={() => open({ op: 'deploy.move', container: c })}>
            <MoveRight />
            Move to stack
          </button>
        )}
        {actions}
      </RowMenu>
    </div>
  )
}

const headers = {
  name: 'Name',
  state: 'Status',
  image: 'Image',
  cpu: 'CPU',
  memory: 'Memory',
  ports: 'Ports',
  status: 'Uptime',
}
type SortKey = keyof typeof headers
export function Containers({ all, query = '', ...props }: Props & { all?: () => void; query?: string }) {
  const { data, open, operator, admin } = props
  const [q, setQ] = useState(query)
  const prefs = props.scope + (all ? ':overview:' : ':containers:')
  const [order, setOrder] = usePreference<number[]>(prefs + 'column-order', [])
  const range = useRange()
  const [dense, setDense] = usePreference(prefs + 'dense', false)
  const [pinned, pin] = usePreference<string[]>(props.scope + ':favorites', [])
  const [hidden, hide] = usePreference<string[]>(prefs + 'columns', [])
  const [filter, setFilter] = usePreference(prefs + 'state', 'All states')
  const [showHidden, unhide] = useState(false)
  const [source, showSource] = usePreference(prefs + 'source', 'All sources')
  const [sort, setSort] = usePreference<SortKey | undefined>(prefs + 'sort', undefined)
  const [desc, setDesc] = usePreference(prefs + 'desc', false)
  const [selected, select] = useState<string[]>([])
  const rows = data.containers.filter(
    (c) =>
      (showHidden || !props.hiddenIds?.includes(c.id)) &&
      (filter === 'All states' ||
        (filter === 'Stopped' ? 'exited' : filter.toLowerCase()) === c.state ||
        filter.toLowerCase() === health(c.status)) &&
      (source === 'All sources' ||
        originOf(data, c) === source ||
        (source === 'Tracked' && (c.stackEnrolled || c.enrolled))) &&
      [c.name, c.image, c.id, c.stack, c.ports, c.service, c.swarmStack, c.swarmService]
        .join(' ')
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  )
  if (sort)
    rows.sort((a, b) =>
      sort === 'status'
        ? compareUptime(a, b, desc)
        : (desc ? -1 : 1) *
          (typeof a[sort] === 'number'
            ? Number(a[sort]) - Number(b[sort])
            : String(a[sort]).localeCompare(String(b[sort]))),
    )
  rows.sort((a, b) => Number(isPinned(pinned, b)) - Number(isPinned(pinned, a)))
  const visible = all ? rows.slice(0, 5) : rows
  const selectable = visible.filter((c) => !c.protected && operating(props, c))
  const ids = selectable.filter((c) => selected.includes(c.id)).map((c) => c.id)
  const bulk = !all && (operator || !!selectable.length)
  const arrange = { order, setOrder, fixed: bulk ? 2 : 1, skip: !!all }
  const editableIds = selectable.filter((c) => ids.includes(c.id) && editable(c)).map((c) => c.id)
  return (
    <section className="panel resource-table">
      <div className="panel-head">
        {all ? (
          <>
            <h2>
              Containers <span className="count">{data.containers.length}</span>
            </h2>
            <ViewAll click={all} />
          </>
        ) : (
          <>
            <SearchBox placeholder="Search containers…" value={q} change={setQ} />
            <div className="row source-filters">
              <Select
                label="Container source"
                value={source}
                change={showSource}
                options={['All sources', 'External', 'Tracked', 'Zentauri']}
              />
              <ListFilter className="muted" />
              <Select
                label="Container status"
                value={filter}
                change={setFilter}
                options={[
                  'All states',
                  'Running',
                  'Stopped',
                  'Paused',
                  'Unhealthy',
                  'Starting',
                  'Healthy',
                  ...new Set(
                    data.containers
                      .map((c) => c.state)
                      .filter((v) => !['running', 'exited', 'paused'].includes(v)),
                  ),
                ]}
              />
            </div>
          </>
        )}
      </div>
      {!all && (
        <Preferences
          columns={['Image', 'CPU', 'Memory', 'Ports', 'Uptime', 'Management']}
          hidden={hidden}
          change={hide}
          dense={dense}
          compact={setDense}
        >
          <MoveHint reset={() => setOrder([])} />
        </Preferences>
      )}
      {!all && !!props.hiddenIds?.length && (
        <label className="hidden-rule">
          <input type="checkbox" checked={showHidden} onChange={() => unhide(!showHidden)} /> Show hidden (
          {props.hiddenIds.length})
        </label>
      )}
      {bulk && ids.length > 0 && (
        <div className="batch row">
          <strong>{ids.length} selected</strong>
          {ids.length === 2 && <a href={'#/compare?id=' + ids.join('&id=')}>Split view</a>}
          {props.advanced &&
            ids.length <= 8 &&
            ids.every((id) =>
              data.containers.some((c) => c.id === id && !c.stack && !c.swarmService && !c.protected),
            ) && <a href={'#/compare?bulk=1&id=' + ids.join('&id=')}>Bulk edit</a>}
          {['start', 'stop', 'restart', 'pause', 'unpause', ...(admin ? ['remove'] : [])].map((v) => (
            <button
              key={v}
              onClick={() => {
                open({ op: 'container.' + v, ids, afterSuccess: () => select([]) })
              }}
            >
              {tr(v)}
            </button>
          ))}
          {ids.length <= 8 && <button onClick={() => open({ op: 'local.logs', ids })}>Live logs</button>}
          {props.advanced && (
            <>
              <button
                disabled={ids.length > 8 || editableIds.length !== ids.length}
                onClick={() => open({ op: 'workload.update', ids })}
              >
                Update
              </button>
              <button
                disabled={ids.length > 8 || editableIds.length !== ids.length}
                onClick={() => open({ op: 'workload.rollback', ids })}
              >
                Rollback
              </button>
              <button disabled={ids.length > 32} onClick={() => open({ op: 'workload.compose', ids })}>
                Export Compose
              </button>
            </>
          )}
          {props.advanced && editableIds.length !== ids.length && (
            <small>
              Update and rollback require eligible standalone containers. Manage Compose services in Stacks.
            </small>
          )}
          <button className="link" onClick={() => select([])}>
            Clear
          </button>
        </div>
      )}
      <div className="table-wrap">
        <table
          className={
            all
              ? 'container-list'
              : 'container-list detailed ' +
                (dense ? ' compact-table ' : '') +
                hidden.map((h) => 'omit-' + h).join(' ')
          }
        >
          <thead>
            <ColumnRow header {...arrange}>
              {bulk && (
                <th className="select-col">
                  <input
                    type="checkbox"
                    aria-label="Select all containers"
                    disabled={!selectable.length}
                    checked={!!selectable.length && ids.length === selectable.length}
                    onChange={(e) => select(e.target.checked ? selectable.map((c) => c.id) : [])}
                  />
                </th>
              )}
              {(Object.keys(headers) as SortKey[]).map((k) => (
                <th
                  key={k}
                  className={'col-' + k}
                  aria-sort={sort === k ? (desc ? 'descending' : 'ascending') : 'none'}
                >
                  <button
                    className="sort"
                    onClick={() => {
                      setDesc(sort === k ? !desc : false)
                      setSort(k)
                    }}
                  >
                    {tr(headers[k])}
                    {sort === k ? (
                      desc ? (
                        <ArrowDown />
                      ) : (
                        <ArrowUp />
                      )
                    ) : (
                      <ArrowUpDown className={k === 'name' ? '' : 'quiet'} />
                    )}
                  </button>
                </th>
              ))}
              {!all && <th className="col-source">Management</th>}
              <th>Actions</th>
            </ColumnRow>
          </thead>
          <tbody>
            {visible.map((c) => (
              <ColumnRow
                {...arrange}
                key={c.id}
                onContextMenu={(e) => {
                  const target = e.currentTarget.querySelector<HTMLButtonElement>(
                    '.col-actions button[popovertarget]',
                  )
                  if (target) {
                    e.preventDefault()
                    target.click()
                  }
                }}
                className="interactive"
                onClick={() => open({ op: 'detail', container: c })}
              >
                {bulk && (
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={tr('Select') + ' ' + c.name}
                      disabled={c.protected || !operating(props, c)}
                      checked={ids.includes(c.id)}
                      onChange={(e) =>
                        select(
                          range(
                            e.nativeEvent,
                            c.id,
                            selectable.map((c) => c.id),
                            ids,
                          ),
                        )
                      }
                    />
                  </td>
                )}
                <td className="identity-cell">
                  {!all && (
                    <Favorite
                      label={c.name}
                      active={isPinned(pinned, c)}
                      click={() => pin(togglePin(pinned, c))}
                    />
                  )}
                  <a
                    className="name-cell"
                    href={resourceHash({ op: 'detail', container: c })}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <ContainerIcon c={c} scope={props.scope || ''} />
                    <span className="identity-text">
                      <span title={c.name}>{c.name}</span>
                      {!all && (
                        <small>
                          {c.stack
                            ? c.stack + (c.service ? ' / ' + c.service : '')
                            : c.swarmService || 'Standalone'}
                        </small>
                      )}
                    </span>
                  </a>
                </td>
                <td className="col-state">
                  <ContainerStatus c={c} />
                </td>
                <td title={c.image} className="col-image">
                  <span>{c.image}</span>
                  {!all && <VersionBadge containers={[c]} />}
                </td>
                <td className="col-cpu">
                  {c.state === 'running' && c.metricsAvailable !== false
                    ? Number(c.cpu.toFixed(2)) + '%'
                    : '—'}
                </td>
                <td className="col-memory">
                  {c.state === 'running' && c.metricsAvailable !== false ? bytes(c.memory, 0) : '—'}
                </td>
                <td className="col-ports" title={c.ports}>
                  {c.ports || '—'}
                </td>
                <td className="col-status" title={c.status}>
                  {c.state === 'running' ? c.status.replace(/^Up /, '').replace(/ \(.+\)$/, '') : '—'}
                </td>
                {!all && (
                  <td className="col-source" onClick={(e) => e.stopPropagation()}>
                    <div className="stack-origin">
                      <small>
                        {c.protected
                          ? 'Protected'
                          : c.stackEnrolled || c.enrolled
                            ? 'Tracked'
                            : tr(originOf(data, c))}
                      </small>
                      {props.admin && (
                        <MembershipButton membership={props.membership} data={data} container={c} />
                      )}
                    </div>
                  </td>
                )}
                <td className="col-actions" onClick={(e) => e.stopPropagation()}>
                  <Controls
                    {...props}
                    operator={operating(props, c)}
                    c={c}
                    transfer={props.advanced && canTransfer(data, c)}
                  />
                </td>
              </ColumnRow>
            ))}
          </tbody>
        </table>
        {!visible.length && (
          <Empty>
            {data.containers.length ? 'No matching containers' : 'No containers in this environment'}
          </Empty>
        )}
      </div>
    </section>
  )
}

export function Inventory({
  page,
  query,
  demo,
  call,
  refresh,
  ...props
}: Props & { page: string; query?: string; demo?: boolean; call: Call; refresh: () => void }) {
  const { data, open, admin, global, gitOnly } = props
  const [q, search] = useState(query || '')
  const [source, showSource] = useState('All sources')
  const [type, entity] = creates[page]
  const remove = (name: string, identity: string) =>
    admin && (
      <IconButton
        label={tr('Remove') + ' ' + name}
        onClick={() => open({ op: type.split('.')[0] + '.remove', name, identity })}
      >
        <Trash2 />
      </IconButton>
    )
  const registries =
    page === 'Registries' && global ? registryCatalog(data.registries, props.session?.registries) : []
  const tables: Record<
    string,
    { head: string[]; rows: { name: string; search?: string; cells: ReactNode[] }[] }
  > = {
    Images: {
      head: ['Image', 'Image ID', 'Size', 'Created', 'Actions'],
      rows: data.images.map((i) => ({
        name: i.name,
        cells: [
          <span className="row">
            <AppIcon image={i.name} />
            {i.name}
          </span>,
          <code>{i.id.replace('sha256:', '').slice(0, 12)}</code>,
          bytes(i.size),
          ago(i.created),
          (admin || global) && (
            <RowMenu label={i.name} text>
              {admin && !gitOnly && (
                <button onClick={() => open({ op: 'container.create', image: i.name, imageId: i.id })}>
                  <Play />
                  Run
                </button>
              )}
              {global && (
                <a
                  className="action-link"
                  href={resourceHash({ op: 'local.explorer', name: i.name, imageId: i.id })}
                >
                  Inspect image
                </a>
              )}
              {global && tagged(i.name) && (
                <button onClick={() => open({ op: 'image.check', name: i.name })}>
                  <RefreshCw />
                  Check for updates
                </button>
              )}
              {admin && (
                <>
                  {i.id !== i.name && (
                    <button onClick={() => open({ op: 'image.pull', image: i.name })}>
                      <ArrowDownToLine />
                      Pull
                    </button>
                  )}
                  <button
                    className="remove-container"
                    onClick={() => open({ op: 'image.remove', name: i.name, identity: i.id })}
                  >
                    <Trash2 />
                    Remove
                  </button>
                </>
              )}
            </RowMenu>
          ),
        ],
      })),
    },
    Networks: {
      head: ['Name', 'Driver', 'Scope', 'Subnet', 'Actions'],
      rows: data.networks.map((n) => ({
        name: n.name,
        cells: [
          <span className="row">
            <Network />
            {n.name}
          </span>,
          n.driver,
          n.scope,
          n.subnet || '—',
          ['bridge', 'host', 'none'].includes(n.name) ? <small>Built-in</small> : remove(n.name, n.id),
        ],
      })),
    },
    Volumes: {
      head: ['Name', 'Driver', 'Mount point', 'Created', 'Actions'],
      rows: data.volumes.map((v) => ({
        name: v.name,
        cells: [
          <span className="row">
            <Database />
            {v.name}
          </span>,
          v.driver,
          <code>{v.mountpoint}</code>,
          ago(v.created),
          v.protected ? (
            <small>Protected</small>
          ) : (
            <div className="controls volume-actions">
              {props.storageAccess && v.driver === 'local' && (
                <>
                  <a className="action-link" href={storageRoute('files', v.name)}>
                    <FolderOpen />
                    Files
                  </a>
                  <a className="action-link" href={storageRoute('backups', v.name)}>
                    <Archive />
                    Backups
                  </a>
                </>
              )}
              {remove(v.name, String(v.created))}
            </div>
          ),
        ],
      })),
    },
    Registries: {
      head: ['Registry', 'Access', 'Actions'],
      rows: registries.map((r) => ({
        name: r.name,
        search: r.provider?.label,
        cells: [
          <span className="row">
            <RegistryIcon entry={r} />
            <span className="registry-name">
              {r.provider?.label || r.name}
              {r.provider && <small>{r.name}</small>}
            </span>
          </span>,
          !r.allowed
            ? tr('Blocked by policy')
            : !r.configured
              ? tr('Public images')
              : demo
                ? tr('Demo entry')
                : 'Docker CLI',
          <RegistryActions entry={r} open={open} admin={admin} demo={demo} />,
        ],
      })),
    },
    Stacks: {
      head: ['Name', 'Source', 'Containers', 'State', 'Actions'],
      rows: stackNames(data).map((name) => {
        const project = data.deployments.find((d) => d.name === name)
        const containers = data.containers.filter((c) => c.stack === name)
        const n = containers.filter((c) => c.state === 'running').length
        return {
          name,
          cells: [
            <button className="name-cell" onClick={() => open({ op: 'stack', name })}>
              <Layers />
              {project?.displayName ? project.displayName + ' (' + name + ')' : name}
            </button>,
            project?.source === 'git' ? (
              <span className="row">
                <GitBranch /> Git
              </span>
            ) : project ? (
              project.imported ? (
                tr('Imported')
              ) : (
                'Editor'
              )
            ) : (
              <div className="stack-origin">
                <small>
                  {containers.some((c) => c.stackEnrolled) ? 'Tracked' : tr(stackOrigin(data, name))}
                </small>
                {admin && <MembershipButton membership={props.membership} data={data} name={name} />}
              </div>
            ),
            <>
              {n + ' / ' + containers.length}
              <VersionBadge containers={containers} />
            </>,
            project?.status === 'failed' ? (
              <span className="pill bad">Failed</span>
            ) : containers.length ? (
              <Status state={n === containers.length ? 'running' : n ? 'partial' : 'exited'} />
            ) : (
              project?.status
            ),
            <div className="controls">
              {stackOps(props, name) && <StackActions name={name} members={containers} open={open} />}
              {project && global && <button onClick={() => open({ op: 'deploy.save', name })}>Manage</button>}
              <IconButton label={tr('View') + ' ' + name} onClick={() => open({ op: 'stack', name })}>
                <ChevronRight />
              </IconButton>
            </div>,
          ],
        }
      }),
    },
  }
  const { head, rows } = tables[page]
  const shown = rows.filter((row) => {
    if (page !== 'Stacks')
      return [row.name, row.search].join(' ').toLowerCase().includes(q.trim().toLowerCase())
    if (
      source === 'Tracked'
        ? !data.containers.some((c) => c.stack === row.name && c.stackEnrolled)
        : source !== 'All sources' && stackOrigin(data, row.name) !== source
    )
      return false
    return [
      row.name,
      data.deployments.find((d) => d.name === row.name)?.displayName,
      ...data.containers.filter((c) => c.stack === row.name).flatMap((c) => [c.name, c.image, c.service]),
    ]
      .join(' ')
      .toLowerCase()
      .includes(q.trim().toLowerCase())
  })
  return (
    <section className="panel">
      <div className="panel-head">
        <SearchBox placeholder={tr('Search ' + page.toLowerCase() + '…')} value={q} change={search} />
        {page === 'Stacks' && global && (
          <div className="row">
            <button onClick={() => open({ op: 'deploy.templates' })}>App Store</button>
            <button onClick={() => open({ op: 'deploy.sources' })}>
              <GitBranch />
              Git sources
            </button>
          </div>
        )}
        {page === 'Stacks' && (
          <Select
            label="Stack source"
            value={source}
            change={showSource}
            options={['All sources', 'External', 'Tracked', 'Zentauri']}
          />
        )}
        <small>
          {shown.length} {tr(shown.length === 1 ? entity.toLowerCase() : page.toLowerCase())}
        </small>
      </div>
      <ResourceList
        {...{ head, page, data, call, refresh, admin }}
        rows={shown}
        prefs={props.scope + ':' + page + ':'}
      />
    </section>
  )
}

export function ResourceView({
  dialog,
  call,
  close,
  done,
  demo,
  context,
  refresh,
  ...props
}: Props & {
  onRefresh?: () => void
  refresh?: ReactNode
  dialog: DialogState
  call: Call
  close: () => void
  done: (msg: string) => void
  demo: boolean
  context: string
}) {
  const { op, name, container, ids } = dialog
  const { data, open, operator, global } = props
  const tab = dialog.tab || 'Overview'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failed, retry] = useState<string[]>()
  const pending = failed ?? ids
  const targets = data.containers.filter((row) => pending?.includes(row.id))
  const eligible = targets.filter((row) => !row.protected && canAct(row.state, op.split('.')[1]))
  const c = data.containers.find((row) => row.id === container?.id) ?? container
  if (op.startsWith('resource.') && name)
    return (
      <InventoryDetails
        demo={demo}
        op={op}
        name={name}
        {...props}
        permissions={global && !demo && !props.session?.maintenance}
        call={call}
        close={close}
      />
    )
  if (op.startsWith('local.'))
    return (
      <LocalDialog
        readOnly={!props.advanced}
        registryPolicy={props.session?.registries}
        {...{ data, open, call, context, close, done }}
        dialog={dialog}
      />
    )
  if (
    (props.global && op === 'workload.compose') ||
    (props.advanced && (op.startsWith('workload.') || op === 'container.create'))
  )
    return (
      <Suspense fallback={<Loading />}>
        <Workloads
          call={call}
          op={op === 'container.create' ? 'workload.create' : op}
          container={c}
          ids={ids}
          image={dialog.image}
          data={data}
          imageId={dialog.imageId}
          close={close}
          saved={done}
          editCompose={
            props.advanced
              ? (yaml) => open({ op: 'deploy.save', appDraft: { yaml, name: '', env: '' } })
              : undefined
          }
        />
      </Suspense>
    )
  if (op === 'image.check' && name)
    return <Update name={name} close={close} call={call} open={open} demo={demo} />
  if (op === 'deploy.move' && props.advanced && !demo && c && canTransfer(data, c))
    return (
      <Suspense fallback={<Loading />}>
        <StackTransfer container={c} {...{ data, call, open, close, done, refresh }} />
      </Suspense>
    )
  if (['deploy.save', 'deploy.templates', 'deploy.sources'].includes(op))
    return (
      <Suspense fallback={<Loading />}>
        <Deployment
          appDraft={dialog.appDraft}
          limits={props.limits}
          open={open}
          global={global}
          containers={data.containers}
          members={data.containers.filter((c) => c.stack === name)}
          onRefresh={props.onRefresh}
          projects={data.deployments}
          readOnly={!props.admin}
          initialPage={
            op === 'deploy.templates' ? 'Templates' : op === 'deploy.sources' ? 'Sources' : undefined
          }
          name={name}
          onClose={close}
          call={call}
          onDone={done}
          demo={demo}
          gitOnly={props.gitOnly}
          changeControl={props.changeControl}
          gpuServices={
            props.advanced
              ? [
                  ...new Set(
                    data.containers.flatMap((c) =>
                      c.stack === name && c.service && !c.oneOff && !c.protected ? [c.service] : [],
                    ),
                  ),
                ].sort()
              : undefined
          }
        />
      </Suspense>
    )
  if (op === 'detail' && c) {
    const running = c.state === 'running'
    const override =
      props.advanced &&
      c.stack &&
      c.service &&
      !c.protected &&
      !c.oneOff &&
      !data.deployments.some((d) => d.name === c.stack && d.source === 'editor') &&
      gpuOverride(c.service)
    const icons = [LayoutDashboard, FileText, ChartSpline, Code2, TerminalIcon, Cable]
    const source = localImage(c, data)
    const change = imageChange(c, source?.id)
    const showTracking = !c.zentauri && !c.protected && !data.deployments.some((d) => d.name === c.stack)
    const paired = !showTracking && !override && (c.service || c.swarmService)
    return (
      <ResourcePage
        title={c.name}
        onClose={close}
        icon={<ContainerIcon c={c} scope={props.scope || ''} />}
        status={<ContainerStatus c={c} />}
        subtitle={
          <>
            <span>{c.image}</span>
            <code>{c.id.slice(0, 12)}</code>
            <CopyText text={c.id} />
          </>
        }
        actions={
          props.global &&
          !c.protected && (
            <>
              <button onClick={() => open({ op: 'workload.compose', ids: [c.id] })}>
                <Download />
                Export Compose
              </button>
              {props.advanced && canTransfer(data, c) && (
                <button onClick={() => open({ op: 'deploy.move', container: c })}>
                  <MoveRight />
                  Move to stack
                </button>
              )}
              {props.advanced && canCommit(c) && (
                <button onClick={() => open({ op: 'workload.commit', container: c })}>
                  <Box />
                  Create image
                </button>
              )}
              {props.advanced && editable(c) && (
                <button className="primary" onClick={() => open({ op: 'workload.edit', container: c })}>
                  <PencilLine />
                  Edit or duplicate
                </button>
              )}
            </>
          )
        }
      >
        <div className="container-page">
          <div className="resource-sections">
            <nav aria-label="Container views">
              {containerTabs.map((name, i) => {
                if (i && !(props.readable ?? operator)) return null
                const Icon = icons[i]
                return (
                  <a
                    key={name}
                    href={resourceHash({ op: 'detail', container: c, tab: name })}
                    aria-current={tab === name ? 'page' : undefined}
                  >
                    <Icon />
                    {tr(name)}
                  </a>
                )
              })}
              {props.advanced && props.scopeContext === 'default' && props.session?.packaged && (
                <a href={'#/insights?tab=diagnose&id=' + c.id}>Diagnostics</a>
              )}
            </nav>
            {refresh}
          </div>
          {tab === 'Overview' ? (
            <>
              <div className="container-commands">
                {c.protected ? (
                  <span className="protected-note">
                    <ShieldCheck /> Protected container · Manage on the host
                  </span>
                ) : operating(props, c) ? (
                  <Controls {...props} operator={operating(props, c)} c={c} full />
                ) : (
                  <small>Read-only access</small>
                )}
                {props.admin && <MembershipButton membership={props.membership} data={data} container={c} />}
              </div>
              <section className="container-readings panel" aria-label="Resource usage">
                {[
                  { label: 'CPU usage', icon: Cpu, value: Number(c.cpu.toFixed(2)) + '%' },
                  { label: 'Memory', icon: MemoryStick, value: bytes(c.memory) },
                  { label: 'Network in', icon: ArrowDownLeft, value: bytes(c.rx) },
                  { label: 'Network out', icon: ArrowUpRight, value: bytes(c.tx) },
                ].map(({ label, icon: Icon, value }) => (
                  <div key={label}>
                    <span>
                      <Icon />
                      {tr(label)}
                    </span>
                    <strong>{running && c.metricsAvailable !== false ? value : '—'}</strong>
                  </div>
                ))}
              </section>
              <div className={paired ? 'container-facts paired-overview' : 'container-facts'}>
                <section className="panel">
                  <h2>
                    <Box />
                    Container details
                  </h2>
                  <dl>
                    <div>
                      <dt>Container ID</dt>
                      <dd>
                        <code>{c.id}</code>
                        <CopyText text={c.id} />
                      </dd>
                    </div>
                    <div>
                      <dt>Image</dt>
                      <dd>
                        {source ? (
                          <a
                            className="container-stack"
                            href={resourceHash({ op: 'resource.images', name: source.name })}
                          >
                            {c.imageRef || c.image}
                          </a>
                        ) : (
                          c.imageRef || c.image
                        )}
                        {change && (
                          <span className={'pill ' + change.kind} title={change.note}>
                            {change.text}
                          </span>
                        )}
                        <CopyText text={c.imageRef || c.image} />
                      </dd>
                    </div>
                    <div>
                      <dt>Created</dt>
                      <dd>{formatDate(c.created)}</dd>
                    </div>
                    <div>
                      <dt>Status</dt>
                      <dd>{c.status}</dd>
                    </div>
                  </dl>
                </section>
                <section className="panel">
                  <h2>
                    <Layers />
                    Deployment
                  </h2>
                  <dl>
                    <div>
                      <dt>Management</dt>
                      <dd>
                        {c.protected
                          ? 'Protected'
                          : c.stackEnrolled || c.enrolled
                            ? 'Tracked'
                            : tr(originOf(data, c))}
                      </dd>
                    </div>
                    <div>
                      <dt>Stack</dt>
                      <dd>
                        {c.stack ? (
                          <a className="container-stack" href={resourceHash({ op: 'stack', name: c.stack })}>
                            {c.stack}
                            <ChevronRight />
                          </a>
                        ) : (
                          c.swarmStack || 'Standalone'
                        )}
                      </dd>
                    </div>
                    {(c.service || c.swarmService) && (
                      <div>
                        <dt>Service</dt>
                        <dd>
                          {c.service || c.swarmService}
                          {c.oneOff ? ' (one-off)' : ''}
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>Published ports</dt>
                      <dd>{c.ports || 'None'}</dd>
                    </div>
                  </dl>
                  {showTracking && (
                    <p className="tracking-note">
                      {c.enrolled || c.stackEnrolled
                        ? 'Tracked by Docker ID. Releasing this assignment keeps your workload intact.'
                        : 'Add to Zentauri tracks this workload by Docker ID. It does not restart the container or change access.'}
                      {c.stack &&
                        ' Import the original Compose file from Stacks to manage its configuration.'}
                    </p>
                  )}
                  {override && (
                    <details className="container-gpu">
                      <summary>Compose device override</summary>
                      <p>
                        Use this override with the original Compose file. It passes GPU 0 and read-only NVIDIA
                        driver files to every replica of <strong>{c.service}</strong>. Requires a compatible
                        Linux x86-64 glibc image.
                      </p>
                      <div className="row spread">
                        <code>compose.gpu.yaml</code>
                        <CopyText text={override} />
                      </div>
                      <pre>{override}</pre>
                    </details>
                  )}
                </section>
              </div>
              {props.readable && (
                <div className="panel container-options">
                  {props.global && !demo && (
                    <WhoCanAccess session={props.session} call={call} context={context} container={c} />
                  )}
                  <CommandPreview c={c} />
                </div>
              )}
              {props.readable && (
                <ContainerFacts c={c} data={data} advanced={!!props.advanced} call={call} open={open} />
              )}
            </>
          ) : tab === 'Stats' ? (
            <>
              {global && !demo && <HistoryPanel key={c.id} c={c} call={call} />}
              <Statistics c={c} call={call} demo={demo} />
            </>
          ) : tab === 'Console' || tab === 'Attach' ? (
            <Suspense fallback={<Loading />}>
              <Terminal
                c={c}
                context={context}
                mode={tab === 'Attach' ? 'attach' : 'exec'}
                enabled={
                  !!global &&
                  !demo &&
                  ((tab === 'Attach' ? props.session?.attach : props.session?.exec) ?? !!props.advanced)
                }
              />
            </Suspense>
          ) : (
            <section className="panel col container-output" aria-label={tr(tab)}>
              <DiagnosticOutput
                key={c.id + tab + (dialog.since ?? '')}
                c={c}
                tab={tab}
                call={call}
                since={dialog.since}
                advanced={props.advanced}
              />
            </section>
          )}
        </div>
      </ResourcePage>
    )
  }
  if (op === 'stack' && name) {
    return (
      <StackDialog
        readable={props.readable}
        name={name}
        {...{ data, open, operator: stackOps(props, name || ''), global, close, call, done, demo }}
        advanced={props.advanced}
        canImport={props.admin && global && !props.gitOnly}
        membership={props.admin ? props.membership : undefined}
      />
    )
  }
  const create = Object.values(creates).find((arr) => arr[0] === op)
  const [kind, verb] = op.split('.')
  const danger = ['remove', 'stop', 'logout'].includes(verb)
  const title = tr(
    create?.[2] ??
      (verb === 'logout'
        ? 'Disconnect registry'
        : verb[0].toUpperCase() +
          verb.slice(1) +
          ' ' +
          (dialog.service ? 'service' : kind) +
          (ids ? 's' : '')),
  )
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const args = Object.fromEntries(new FormData(e.currentTarget))
    if (dialog.imageId && args.image === dialog.image) args.imageId = dialog.imageId
    setBusy(true)
    setError('')
    try {
      if (ids) {
        const errors = []
        const unsuccessful: string[] = []
        if (!eligible.length) throw new Error('No eligible containers remain.')
        for (const { id } of eligible) {
          try {
            await call(op, { id })
          } catch (e) {
            unsuccessful.push(id)
            errors.push(id.slice(0, 12) + ': ' + (e as Error).message)
          }
        }
        if (errors.length) retry(unsuccessful)
        if (errors.length)
          throw new Error(
            eligible.length - errors.length + ' of ' + eligible.length + ' completed. ' + errors.join(' · '),
          )
      } else if (kind === 'stack') await call(op, { name, service: dialog.service, ids: dialog.members })
      else await call(op, c ? { id: c.id } : name && !create ? { name, identity: dialog.identity } : args)
      dialog.afterSuccess?.()
      done((actions[op] || 'Action complete') + (ids ? ' (' + eligible.length + ')' : ''))
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }
  const Frame = create ? ResourcePage : Modal
  return (
    <Frame title={title} onClose={() => !busy && close()}>
      <form onSubmit={submit} className={create ? 'panel simple-create' : ''}>
        {create ? (
          <>
            <p className="muted">
              {demo ? 'Demo mode · Changes stay in this tab.' : tr('Environment ·') + ' ' + context}
            </p>
            {kind === 'container' ? (
              <>
                <div className="form-grid">
                  <label>
                    Container name
                    <input
                      required
                      autoFocus
                      name="name"
                      placeholder="web-server"
                      pattern="[a-zA-Z0-9][a-zA-Z0-9._\-]*"
                    />
                  </label>
                  <label>
                    Image
                    <input required name="image" placeholder="nginx:alpine" defaultValue={dialog.image} />
                  </label>
                  <label>
                    Restart policy
                    <select name="restart">
                      {['unless-stopped', 'always', 'on-failure', 'no'].map((s) => (
                        <option key={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Network
                    <select name="network">
                      <option value="">Default</option>
                      {data.networks
                        .filter((n) => !props.restricted || n.name !== 'host')
                        .map((n) => (
                          <option key={n.id}>{n.name}</option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Published ports
                    <textarea name="ports" placeholder="127.0.0.1:8080:80" rows={3} />
                    <small>One per line. Without an IP, Docker binds all interfaces.</small>
                  </label>
                  <label>
                    Environment variables
                    <textarea name="env" placeholder="NODE_ENV=production" rows={3} />
                    <small>One KEY=value pair per line.</small>
                  </label>
                  <label className="wide">
                    Volume mount
                    <input name="volume" placeholder="data:/var/lib/app" list="volume-mounts" />
                    <datalist id="volume-mounts">
                      {data.volumes
                        .filter((v) => !v.protected)
                        .map((v) => (
                          <option key={v.name} value={v.name + ':/data'} />
                        ))}
                    </datalist>
                    <small>Use an existing volume and an absolute container path.</small>
                  </label>
                  <label>
                    CPU limit (cores)
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required={props.limits}
                      placeholder={props.limits ? 'Required' : 'Unlimited'}
                      name="cpus"
                    />
                  </label>
                  <label>
                    Memory limit (MiB)
                    <input
                      type="number"
                      min="6"
                      required={props.limits}
                      placeholder={props.limits ? 'Required' : 'Unlimited'}
                      name="memory"
                    />
                  </label>
                </div>
              </>
            ) : (
              <>
                <label>
                  {tr(
                    {
                      image: 'Image',
                      registry: 'Registry address',
                      volume: 'Volume name',
                      network: 'Network name',
                    }[kind] ?? '',
                  )}
                  <input
                    required
                    autoFocus
                    name="name"
                    placeholder={
                      { image: 'nginx:latest', registry: 'ghcr.io', volume: 'app_data', network: 'app_net' }[
                        kind
                      ]
                    }
                    defaultValue={kind === 'registry' ? name : dialog.image}
                    pattern={kind === 'image' ? '.*[^\\/]' : undefined}
                  />
                  {kind === 'image' && dialog.image?.endsWith('/') && (
                    <small>
                      Add a repository and optional tag, for example {dialog.image}
                      {publicRegistry(dialog.image.slice(0, -1))?.example || 'project/image'}:tag.
                    </small>
                  )}
                </label>
                {kind === 'image' && !demo && <RegistrySelector call={call} />}
                {kind === 'network' && (
                  <label>
                    Driver
                    <select name="driver">
                      <option>bridge</option>
                      <option>overlay</option>
                    </select>
                  </label>
                )}
                {kind === 'registry' &&
                  (demo ? (
                    <div className="notice">Demo registries store the address only.</div>
                  ) : (
                    <>
                      <label>
                        Username
                        <input name="username" required autoComplete="off" />
                      </label>
                      <label>
                        Password or access token
                        <input type="password" name="password" required autoComplete="new-password" />
                      </label>
                      <div className="notice">
                        Credentials are shared across environments using the server’s Docker CLI
                        configuration. Configure a Docker credential helper for secure storage.
                      </div>
                    </>
                  ))}
              </>
            )}
          </>
        ) : (
          <p>
            {title}{' '}
            <strong>
              {ids
                ? eligible.length + ' eligible'
                : c?.name || (dialog.service ? name + ' / ' + dialog.service : name)}
            </strong>{' '}
            in <strong>{context}</strong>? {verb === 'remove' && tr('This action cannot be undone.')}
            {ids && (
              <span className="batch-review">
                {pending?.map((id) => {
                  const row = targets.find((c) => c.id === id)
                  return (
                    <span key={id}>
                      {row?.name || id.slice(0, 12)} ·{' '}
                      {eligible.some((c) => c.id === id)
                        ? verb
                        : 'Skipped · ' + (row?.protected ? 'protected' : row?.state || 'unavailable')}
                    </span>
                  )
                })}
              </span>
            )}
            {verb === 'logout' && tr('This disconnects the registry for all environments.')}
            {kind === 'stack' &&
              (verb === 'restart'
                ? 'Only running containers will restart.'
                : verb === 'start'
                  ? 'Only stopped or newly created containers will start.'
                  : 'Only running or restarting containers will stop.')}
            {kind === 'stack' && ' ' + tr('One-off jobs and paused containers are skipped.')}
          </p>
        )}
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className={danger ? 'danger' : 'primary'} disabled={busy || (!!ids && !eligible.length)}>
            {busy ? (
              <>
                <RefreshCw className="spin" />
                Working…
              </>
            ) : failed ? (
              'Retry failed'
            ) : (
              title
            )}
          </button>
        </div>
      </form>
    </Frame>
  )
}

function Update({
  name,
  call,
  open,
  close,
  demo,
}: {
  name: string
  call: Call
  open: Open
  close: () => void
  demo: boolean
}) {
  const [result, set] = useState<{ update: boolean; local: string; remote: string }>()
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    call<{ update: boolean; local: string; remote: string }>('image.check', { name })
      .then((v) => {
        if (current) set(v)
      })
      .catch((e) => {
        if (current) setError(e.message)
      })
    return () => {
      current = false
    }
  }, [name])
  return (
    <Modal title="Image update" onClose={close}>
      <div className="col">
        <strong>{name}</strong>
        {error ? (
          <div className="error">{error}</div>
        ) : !result ? (
          <Loading />
        ) : (
          <>
            <div className="notice">
              {demo
                ? 'Demo mode · No registry was contacted.'
                : result.update
                  ? 'The registry has a different digest for this tag.'
                  : 'This image is up to date.'}
            </div>
            {!demo && (
              <>
                <small>Local digest</small>
                <pre>{result.local}</pre>
                <small>Registry digest</small>
                <pre>{result.remote}</pre>
              </>
            )}
            {result.update && (
              <button className="primary" onClick={() => open({ op: 'image.pull', image: name })}>
                Pull image
              </button>
            )}
          </>
        )}
        <div className="modal-actions">
          <button onClick={close}>Done</button>
        </div>
      </div>
    </Modal>
  )
}
