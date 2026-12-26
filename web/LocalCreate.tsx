import { useState, type FormEvent } from 'react'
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
      <form className="panel pad dv-page" onSubmit={submit} onChangeCapture={() => markModified(true)}>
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
                  <input type="checkbox" checked={ipv4} onChange={(e) => set4(e.target.checked)} />
                  IPv4
                </label>
                <label className="check">
                  <input type="checkbox" checked={ipv6} onChange={(e) => set6(e.target.checked)} />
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
