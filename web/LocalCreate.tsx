import { useState, useLayoutEffect, useRef, type FormEvent } from 'react'
import { scopes } from './tasks'
import { Database, Network } from 'lucide-react'
import { ResourcePage } from './ResourcePage'
import { useStackNavigation } from './stackNavigation'
import type { Call } from './Resources'
import type { Args } from './model'
import './docker-v1.css'

function Pool({ v6 = false }: { v6?: boolean }) {
  const suffix = v6 ? '6' : '',
    root = v6 ? 'fd00:ab::' : '172.30.0.'
  return (
    <section className="col dv-meter">
      <strong>{v6 ? 'IPv6' : 'IPv4'} settings</strong>
      <label>
        Subnet
        <input name={'subnet' + suffix} placeholder={v6 ? 'fd00:ab::/64' : '172.30.0.0/16'} />
      </label>
      <div className="tool-grid">
        <label>
          Gateway
          <input name={'gateway' + suffix} placeholder={root + '1'} />
        </label>
        <label>
          Allocation range
          <input name={'ip-range' + suffix} placeholder={v6 ? 'fd00:ab::/80' : '172.30.0.0/24'} />
        </label>
      </div>
      <label>
        Excluded addresses
        <textarea rows={2} name={'excludes' + suffix} placeholder={'router=' + root + '2'} />
      </label>
      <small>
        Use one name=address per line to reserve addresses. Supply a subnet when specifying a gateway, range
        or exclusion.
      </small>
    </section>
  )
}

type Draft = {
  time: number
  values: Record<string, string>
  ipv4: boolean
  ipv6: boolean
  internal: boolean
  attachable: boolean
}
const resourceFields = [
  'name',
  'driver',
  'mode',
  'parent',
  'subnet',
  'gateway',
  'ip-range',
  'subnet6',
  'gateway6',
  'ip-range6',
]
function allowed(field: string, value: string) {
  if (field === 'driver') return ['bridge', 'overlay', 'ipvlan', 'macvlan'].includes(value)
  if (field === 'mode') return ['local', 'tmpfs', 'driver'].includes(value)
  return (field === 'name' || field === 'parent' ? /^[a-zA-Z0-9._-]{1,255}$/ : /^[a-fA-F0-9.:/]{1,60}$/).test(
    value,
  )
}
function savedDraft(key: string) {
  try {
    const record = JSON.parse(sessionStorage.getItem(key) || 'null') as Draft | null
    if (!record || Date.now() - record.time >= 86400000 || typeof record.time !== 'number' || !record.values)
      return
    if (
      Object.entries(record.values).some(
        ([field, value]) =>
          !resourceFields.includes(field) || typeof value !== 'string' || !allowed(field, value),
      )
    )
      return
    return record
  } catch {
    return
  }
}

type Props = { volume: boolean; call: Call; done: (s: string) => void; close: () => void }
export function LocalCreate({ volume, call, done, close }: Props) {
  const [name, setName] = useState(''),
    [mode, choose] = useState('local'),
    [driver, setDriver] = useState('bridge')
  const [ipv4, set4] = useState(true),
    [ipv6, set6] = useState(false)
  const [error, warn] = useState(''),
    [busy, wait] = useState(false)
  const title = volume ? 'Create volume' : 'Create network'
  const [modified, markModified] = useState(false)
  const scope = scopes.get(call),
    key = 'zt:resource-draft:' + JSON.stringify([scope, volume])
  const formRef = useRef<HTMLFormElement>(null)
  const [draft, offer] = useState(() => (scope ? savedDraft(key) : undefined))
  const [restoring, restore] = useState<Draft>()
  function clearDraft() {
    try {
      sessionStorage.removeItem(key)
    } catch {}
    offer(undefined)
  }
  function remember(form: HTMLFormElement) {
    markModified(true)
    if (!scope) return
    const data = new FormData(form),
      values: Record<string, string> = {}
    for (const field of resourceFields) {
      const value = data.get(field)
      if (typeof value === 'string' && allowed(field, value)) values[field] = value
    }
    const next: Draft = {
      values,
      time: Date.now(),
      ipv4: !!form.querySelector('[data-v4]:checked'),
      ipv6: !!form.querySelector('[data-v6]:checked'),
      internal: data.has('internal'),
      attachable: data.has('attachable'),
    }
    if (
      !Object.keys(values).some((k) => !['mode', 'driver'].includes(k)) &&
      (!values.mode || values.mode === 'local') &&
      (!values.driver || values.driver === 'bridge') &&
      !next.internal &&
      !next.attachable &&
      !next.ipv6
    )
      return clearDraft()
    try {
      sessionStorage.setItem(key, JSON.stringify(next))
    } catch {}
    offer(undefined)
  }
  useLayoutEffect(() => {
    if (!restoring || !formRef.current) return
    const form = formRef.current
    for (const [field, value] of Object.entries(restoring.values)) {
      const input = form.elements.namedItem(field)
      if (input instanceof HTMLInputElement) input.value = value
    }
    for (const field of ['internal', 'attachable'] as const) {
      const input = form.elements.namedItem(field)
      if (input instanceof HTMLInputElement) input.checked = restoring[field] === true
    }
    restore(undefined)
    remember(form)
  }, [restoring])
  function applyDraft(d: Draft) {
    setName(d.values.name || '')
    choose(d.values.mode || 'local')
    setDriver(d.values.driver || 'bridge')
    set4(d.ipv4 === true)
    set6(d.ipv6 === true)
    restore(d)
  }
  const navigation = useStackNavigation(modified || busy, busy, {
    title: busy ? 'Creation in progress' : 'Discard ' + (volume ? 'volume' : 'network') + ' settings?',
    message: busy
      ? 'Wait for Docker to finish before leaving.'
      : 'Leaving this page discards the fields you entered.',
  })
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const form = new FormData(e.currentTarget)
    const args: Args = Object.fromEntries(form.entries())
    if (!volume)
      Object.assign(args, { ipv4, ipv6, internal: form.has('internal'), attachable: form.has('attachable') })
    wait(true)
    warn('')
    try {
      await call(volume ? 'local.volume' : 'local.network', args)
      clearDraft()
      navigation.leave(() => done((volume ? 'Volume ' : 'Network ') + name + ' created'))
    } catch (e) {
      warn((e as Error).message)
      wait(false)
    }
  }
  return (
    <ResourcePage
      title={title}
      icon={volume ? <Database /> : <Network />}
      onClose={() => !busy && close()}
      wide
    >
      {navigation.confirmation}
      <form
        className="panel pad dv-page"
        ref={formRef}
        onSubmit={submit}
        onChangeCapture={(e) => remember(e.currentTarget)}
      >
        {draft && (
          <div className="notice v5-row">
            <strong>
              Saved {volume ? 'volume' : 'network'} draft · {draft.values.name || 'Unnamed'}
            </strong>
            <small>Re-enter labels, exclusions and driver options.</small>
            <button type="button" onClick={() => applyDraft(draft)}>
              Restore draft
            </button>
            <button type="button" onClick={clearDraft}>
              Discard draft
            </button>
          </div>
        )}
        <fieldset disabled={busy} className="col dv-fields">
          <div className="tool-grid">
            <label>
              {volume ? 'Volume' : 'Network'} name
              <input
                required
                name="name"
                autoComplete="off"
                maxLength={255}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={volume ? 'app_data' : 'app_net'}
              />
            </label>
            {volume ? (
              <label>
                Storage type
                <select name="mode" value={mode} onChange={(e) => choose(e.target.value)}>
                  <option value="local">Local · persistent</option>
                  <option value="tmpfs">tmpfs · temporary memory</option>
                  <option value="driver">Custom driver and options</option>
                </select>
              </label>
            ) : (
              <label>
                Driver
                <select name="driver" value={driver} onChange={(e) => setDriver(e.target.value)}>
                  {['bridge', 'macvlan', 'ipvlan', 'overlay'].map((d) => (
                    <option key={d}>{d}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {volume ? (
            <>
              {mode === 'local' && (
                <small>
                  Docker stores the data in a named local volume. Use Network volume in Volumes for an NFS or
                  SMB share.
                </small>
              )}
              {mode === 'tmpfs' && (
                <>
                  <div className="notice">
                    Data disappears when the last mount closes, including on host restart. The size is an
                    upper bound, not a reservation.
                  </div>
                  <div className="tool-grid">
                    <label>
                      Maximum size · MiB
                      <input name="size" type="number" min={1} max={16777216} defaultValue="128" required />
                    </label>
                    <label>
                      Unix permissions
                      <input name="permissions" pattern="[0-7]{3}" defaultValue="700" required />
                    </label>
                  </div>
                  <small>
                    Uses the local driver with nosuid and nodev. Docker may store memory pages in swap.
                  </small>
                </>
              )}
              {mode === 'driver' && (
                <>
                  <label>
                    Installed volume driver
                    <input name="driver" defaultValue="local" required />
                  </label>
                  <div className="notice">
                    Driver options can grant access to data outside the container. Docker stores them in clear
                    text. Only use trusted drivers. Local host bind mounts are blocked here.
                  </div>
                  <label>
                    Type {name || 'the volume name'} to authorize custom driver settings
                    <input name="confirm" required autoComplete="off" />
                  </label>
                </>
              )}
            </>
          ) : (
            <>
              {['macvlan', 'ipvlan'].includes(driver) && (
                <label>
                  Parent interface
                  <input name="parent" placeholder="eth0" required />
                </label>
              )}
              <div className="row tools">
                <label className="check">
                  <input type="checkbox" data-v4 checked={ipv4} onChange={(e) => set4(e.target.checked)} />
                  IPv4
                </label>
                <label className="check">
                  <input type="checkbox" data-v6 checked={ipv6} onChange={(e) => set6(e.target.checked)} />
                  IPv6
                </label>
                <label className="check">
                  <input type="checkbox" name="internal" />
                  Internal only
                </label>
                {driver === 'overlay' && (
                  <label className="check">
                    <input type="checkbox" name="attachable" />
                    Attachable
                  </label>
                )}
              </div>
              {!ipv4 && !ipv6 && <p role="alert">Enable IPv4 or IPv6.</p>}
              <div className="dv-list">
                {ipv4 && <Pool />}
                {ipv6 && <Pool v6 />}
              </div>
              <small>
                Leave settings blank to use Docker’s address pools. IPv6 and overlay require support on the
                selected Docker engine.
              </small>
            </>
          )}
          <div className="tool-grid">
            <label>
              Labels
              <textarea name="labels" rows={3} placeholder="team=platform" />
            </label>
            {(!volume || mode === 'driver') && (
              <label>
                Driver options
                <textarea
                  name="options"
                  rows={3}
                  placeholder={
                    volume ? 'type=tmpfs\ndevice=tmpfs\no=size=128m' : 'com.docker.network.driver.mtu=1450'
                  }
                />
              </label>
            )}
          </div>
          <small>Use one key=value pair per line. Docker and Zentauri labels are reserved.</small>
          {error && (
            <div role="alert" className="error">
              {error}
            </div>
          )}
          <div className="modal-actions">
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button className="primary" disabled={!volume && !ipv4 && !ipv6}>
              {busy ? 'Creating…' : title}
            </button>
          </div>
        </fieldset>
      </form>
    </ResourcePage>
  )
}
