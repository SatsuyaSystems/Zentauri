import { useEffect, useMemo, useState } from 'react'
import {
  ArrowRight,
  BookOpen,
  Cable,
  Check,
  Copy,
  Download,
  Network,
  Power,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wifi,
} from 'lucide-react'
import type { Call } from './Resources'
import { ResourcePage } from './ResourcePage'
import { Loading } from './ui'
import {
  certificateDer,
  connectionOptions,
  networkDraft,
  reviewSettings,
  refreshedDraft,
  type HomeStatus,
  type NetworkDraft,
  type NetworkStatus,
} from './networkAccess.ts'
import './network-access.css'

export function NetworkAccessEntry() {
  return (
    <a className="panel network-entry" href="#/settings/network-access" aria-label="Network access">
      <span className="app-icon">
        <Network />
      </span>
      <span>
        <strong>Network access</strong>
        <span className="muted">Connect a phone or another computer to Zentauri over local HTTPS.</span>
      </span>
      <ArrowRight />
    </a>
  )
}

const stateLabels = {
  active: ['Active', 'good'],
  waiting: ['Waiting', 'warn'],
  disabled: ['Disabled', ''],
  error: ['Error', 'bad'],
  unavailable: ['Unavailable', 'warn'],
}

export function NetworkAccess({
  call,
  close,
  readOnly,
  proxyAvailable,
}: {
  call: Call
  close: () => void
  readOnly: boolean
  proxyAvailable?: boolean
}) {
  const [status, setStatus] = useState<HomeStatus>()
  const [draft, setDraft] = useState<NetworkDraft>()
  const [pending, setPending] = useState<'home.save' | 'home.renew' | 'home.scan'>()
  const [retry, setRetry] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [notice, setNotice] = useState('')

  // Network changes are independent of Docker inventory refresh. Ignore any read
  // that was already in flight when an administrator saved or renewed.
  useEffect(() => {
    if (pending) return
    let current = true
    let timer: number
    async function refresh() {
      setLoading(true)
      try {
        const next = await call<HomeStatus>('home.status', {})
        if (!current) return
        // A disabled controller has no host network namespace. Keep the last
        // explicit discovery while editing. Saving checks the live router again.
        setStatus((old) =>
          next.available && !next.enabled && old?.available && old.revision === next.revision
            ? { ...next, interfaces: old.interfaces }
            : next,
        )
        setLoadError('')
        if (!next.available || next.enabled) setDraft((d) => refreshedDraft(next, d))
      } catch (e) {
        if (!current) return
        setDraft((d) => refreshedDraft({ available: false }, d))
        setLoadError(e instanceof Error ? e.message : 'Could not refresh network status.')
      } finally {
        if (current) {
          setLoading(false)
          timer = window.setTimeout(refresh, 8000)
        }
      }
    }
    void refresh()
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [call, retry, pending])

  function edit(value?: NetworkDraft) {
    setDraft(value)
    setSaveError('')
    setNotice('')
  }

  const locked = readOnly || !!pending || !!loadError
  async function discover() {
    if (pending || readOnly || !status?.available) return
    setPending('home.scan')
    setNotice('')
    setSaveError('')
    try {
      const next = await call<HomeStatus>('home.scan', {})
      setStatus(next)
      setLoadError('')
      if (next.available && !next.enabled)
        setDraft((d) => refreshedDraft(next, d || { ...networkDraft(next), enabled: true }))
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'Could not detect local networks.')
    } finally {
      setPending(undefined)
    }
  }

  async function submit(action: 'home.save' | 'home.renew') {
    if (locked || !status?.available) return
    const args =
      action === 'home.save'
        ? draft && reviewSettings(status, draft).payload
        : !draft && { revision: status.revision }
    if (!args) return
    setPending(action)
    setSaveError('')
    setNotice('')
    try {
      const next = await call<HomeStatus>(action, args)
      setStatus(next)
      if (next.available) {
        setDraft(undefined)
        setNotice(action === 'home.save' ? 'Network settings saved.' : 'Server certificate renewed.')
      }
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'Network access could not be updated.')
    } finally {
      setPending(undefined)
    }
  }

  const discovering = pending === 'home.scan'
  const refresh = () => {
    if (status?.available && (status.enabled || draft?.enabled) && !readOnly && !loadError) void discover()
    else setRetry((n) => n + 1)
  }
  const [label, tone] = stateLabels[!status?.available || loadError ? 'unavailable' : status.state]
  return (
    <ResourcePage
      title="Network access"
      onClose={close}
      subtitle="Share this Zentauri installation over HTTPS on a trusted local network."
      icon={
        <span className="app-icon">
          <Network />
        </span>
      }
      status={
        (status || loadError) && (
          <span className={'pill ' + tone} role="status">
            {label}
          </span>
        )
      }
      actions={
        <>
          {proxyAvailable && (
            <a className="action-link" href="#/app-proxy">
              <Cable /> App proxy
            </a>
          )}
          <a className="action-link" href="#/docs/network-access">
            <BookOpen /> Setup guide
          </a>
          <button onClick={refresh} disabled={loading || !!pending}>
            <RefreshCw className={loading || discovering ? 'spin' : ''} /> Refresh status
          </button>
        </>
      }
    >
      <div className="network-access">
        {loadError && (
          <p className="error" role="alert">
            {loadError}
          </p>
        )}
        {saveError && (
          <p className="error" role="alert">
            {saveError}
          </p>
        )}
        {notice && (
          <p className="notice" role="status">
            {notice}
          </p>
        )}
        {!status && !loadError && <Loading />}
        {status && !status.available && (
          <section className="panel pad col">
            <h2>
              <Cable /> Network service unavailable
            </h2>
            <p>{status.reason || 'Zentauri cannot reach the local network service.'}</p>
            <p className="muted">
              Check the local Docker engine and the private control directory in your Zentauri Compose
              installation, then refresh the status.
            </p>
          </section>
        )}
        {status?.available && (
          <>
            {status.message && (
              <p className={status.state === 'error' ? 'error' : 'notice'} role="status">
                {status.message}
              </p>
            )}
            <div className="network-layout">
              <AccessSettings
                status={status}
                draft={draft}
                locked={locked}
                editing={edit}
                discover={discover}
                discovering={discovering}
                saving={pending === 'home.save'}
                save={() => void submit('home.save')}
              />
              <div className="network-devices">
                {!loadError && <DeviceConnection status={status} />}
                {status.certificate && (
                  <Certificate
                    key={status.revision}
                    certificate={status.certificate}
                    locked={locked || !!draft}
                    renewing={pending === 'home.renew'}
                    renew={() => void submit('home.renew')}
                  />
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </ResourcePage>
  )
}

function AccessSettings({
  status,
  draft,
  locked,
  saving,
  discover,
  discovering,
  editing,
  save,
}: {
  status: NetworkStatus
  draft?: NetworkDraft
  locked: boolean
  saving: boolean
  discover: () => void
  discovering: boolean
  editing: (draft?: NetworkDraft) => void
  save: () => void
}) {
  const values = draft || networkDraft(status)
  const { selected, validHost, validPort, needsTrust, conflict, payload } = reviewSettings(status, values)
  const inactive = locked || conflict || !values.enabled
  const networks = status.interfaces.filter((item) => item.networkId)
  const unavailable = status.interfaces.filter((item) => !item.networkId)
  const missing = !selected && !!values.interface
  function change(patch: Partial<NetworkDraft>) {
    const next = { ...values, ...patch }
    editing(reviewSettings(status, next).changed ? next : undefined)
  }
  return (
    <form
      className="panel network-settings"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (payload && !locked) save()
      }}
    >
      <div className="panel-head">
        <h2>
          <Network /> Local network
        </h2>
        <button
          type="button"
          className={values.enabled ? '' : 'primary'}
          disabled={locked || conflict}
          onClick={() => {
            if (!values.enabled && !status.enabled) discover()
            else change({ ...networkDraft(status), enabled: !values.enabled })
          }}
        >
          <Power />{' '}
          {discovering
            ? 'Finding networks…'
            : values.enabled
              ? 'Disable network access'
              : 'Enable network access'}
        </button>
      </div>
      <div className="col pad">
        {!values.enabled && (
          <p className="muted">
            {status.enabled
              ? 'Save changes to remove the home container. Your settings and certificates will be kept.'
              : 'Choose a trusted network to get started. Zentauri creates the home container when you save.'}
          </p>
        )}
        <label>
          Network interface
          <select
            aria-label="Network interface"
            disabled={inactive}
            required
            value={selected ? selected.networkId : ''}
            onChange={(event) => {
              const item = networks.find((x) => x.networkId === event.target.value)
              if (item) change({ interface: item.name, networkId: item.networkId, trustedId: '' })
            }}
          >
            <option value="" disabled>
              {missing
                ? values.interface + (values.enabled ? ' · Saved network unavailable' : ' · Saved network')
                : 'Choose a network'}
            </option>
            {networks.map((item) => (
              <option key={item.networkId} value={item.networkId}>
                {item.kind || (item.wireless ? 'Wi-Fi' : 'LAN')} · {item.name} · {item.address}
              </option>
            ))}
            {unavailable.length > 0 && (
              <optgroup label="Unavailable">
                {unavailable.map((item) => (
                  <option
                    disabled
                    key={item.name + '/' + item.address}
                    value={'offline:' + item.name + '/' + item.address}
                  >
                    {item.kind || 'Adapter'} · {item.name} · {item.reason || 'Unavailable'}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        {selected ? (
          <div className="network-details">
            <div>
              <small>{selected.wireless ? <Wifi /> : <Cable />} Address</small>
              <span>{selected.address}</span>
            </div>
            <div>
              <small>Subnet</small>
              <span>{selected.subnet}</span>
            </div>
            <div>
              <small>Gateway</small>
              <span>{selected.gateway || 'Direct link'}</span>
            </div>
          </div>
        ) : values.enabled && !networks.length ? (
          <p className="notice">
            No adapter is ready. Check the connection and private IPv4 address, then choose Refresh status to
            verify the router again.
          </p>
        ) : (
          missing &&
          values.enabled && (
            <p className="notice">
              The selected network is unavailable. Reconnect to it or choose a new network and confirm you
              trust it.
            </p>
          )
        )}
        <div className="network-fields">
          <label>
            Local hostname
            <input
              aria-label="Local hostname"
              autoCapitalize="none"
              spellCheck={false}
              autoComplete="off"
              value={values.hostname}
              disabled={inactive}
              required
              aria-invalid={!validHost}
              onChange={(event) => change({ hostname: event.target.value })}
            />
            {!validHost && (
              <small role="alert">
                Use 1–63 lowercase letters, digits or internal hyphens followed by .local, like
                zentauri.local.
              </small>
            )}
          </label>
          <label>
            HTTPS port
            <input
              aria-label="HTTPS port"
              type="number"
              inputMode="numeric"
              min={1024}
              max={65535}
              value={values.port}
              disabled={inactive}
              required
              aria-invalid={!validPort}
              onChange={(event) => change({ port: event.target.value })}
            />
            {!validPort && <small role="alert">Use 1024–65535 except 7878.</small>}
          </label>
        </div>
        {values.enabled && selected && !selected.gateway && (
          <p className="notice">
            This adapter has no verifiable router. Only choose it on a trusted network. Reconnects, address
            changes or a host restart can require approval again.
          </p>
        )}
        {values.enabled && selected?.wireless && (
          <p className="muted">
            Changing Wi-Fi can pause access. Review the network again before sharing from a new location.
          </p>
        )}
        {needsTrust && selected && (
          <div className="network-trust">
            <label className="check">
              <input
                type="checkbox"
                checked={values.trustedId === selected.networkId}
                disabled={inactive}
                onChange={(event) => change({ trustedId: event.target.checked ? selected.networkId : '' })}
              />
              I trust this network
            </label>
            <p className="muted">
              Other devices on {selected.subnet} will be able to reach the Zentauri sign-in page. Avoid public
              and guest networks.
            </p>
          </div>
        )}
        {conflict ? (
          <p className="notice" role="alert">
            Settings changed elsewhere. Reset changes to load the latest settings before editing again.
          </p>
        ) : (
          status.enabled &&
          draft && (
            <p className="notice">
              Saving may disconnect this session. You can reconnect locally on the computer running Zentauri.
            </p>
          )
        )}
      </div>
      <div className="network-actions">
        {draft && (
          <button type="button" disabled={saving} onClick={() => editing()}>
            Reset changes
          </button>
        )}
        <button type="submit" className="primary" disabled={!payload || locked}>
          <Check /> {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </form>
  )
}

function DeviceConnection({ status }: { status: NetworkStatus }) {
  const options = connectionOptions(status)
  const [choice, setChoice] = useState('')
  const current =
    options.find((option) => option.label === choice) ||
    (!status.mdns && options.find((option) => option.label === 'IP address')) ||
    options[0]
  return (
    <section className="panel pad col network-connect">
      <h2>
        <Smartphone /> Connect a device
      </h2>
      {current ? (
        <>
          <div className="network-connection">
            {current.qr?.startsWith('data:image/png;base64,') && (
              <img src={current.qr} width="184" height="184" alt={'QR code for ' + current.url} />
            )}
            <div className="col">
              {options.length > 1 && (
                <div className="network-options" role="group" aria-label="Connection address">
                  {options.map((option) => (
                    <button
                      key={option.label}
                      aria-pressed={option.label === current.label}
                      onClick={() => setChoice(option.label)}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              )}
              <a className="network-url" href={current.url} target="_blank" rel="noopener noreferrer">
                {current.url}
              </a>
              <CopyValue key={current.url} text={current.url} label="Copy URL" />
            </div>
          </div>
          {!status.mdns && (
            <p className="notice">Local hostname discovery is unavailable. Use the IP address to connect.</p>
          )}
          <p className="muted">
            Join the same network and install the verified certificate on your device. Open the address or
            scan the code, then sign in with your Zentauri account.
          </p>
        </>
      ) : (
        <>
          <p className="muted">The HTTPS address and QR code will appear here when the service is active.</p>
          <ol className="network-steps">
            <li>Connect your phone or computer to the same trusted network.</li>
            <li>
              Download the public CA certificate and verify its fingerprint before installing it on that
              device.
            </li>
            <li>Scan the QR code or open the HTTPS address and sign in.</li>
          </ol>
        </>
      )}
    </section>
  )
}

function CopyValue({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState('')
  useEffect(() => {
    if (!result) return
    const timer = window.setTimeout(() => setResult(''), 3000)
    return () => window.clearTimeout(timer)
  }, [result])
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setResult('Copied')
    } catch {
      setResult('Select and copy manually')
    }
  }
  return (
    <button type="button" className="network-copy" aria-live="polite" onClick={copy}>
      {result === 'Copied' ? <Check /> : <Copy />} {result || label}
    </button>
  )
}

function Certificate({
  certificate,
  locked,
  renewing,
  renew,
}: {
  certificate: NonNullable<NetworkStatus['certificate']>
  locked: boolean
  renewing: boolean
  renew: () => void
}) {
  const { pem, fingerprint, expires } = certificate
  const der = useMemo(() => certificateDer(pem), [pem])
  const [confirm, setConfirm] = useState(false)
  const date = new Date(expires)
  function download(extension: 'crt' | 'cer') {
    if (!der) return
    const file = new Blob([extension === 'crt' ? pem : der], { type: 'application/x-x509-ca-cert' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = 'zentauri-ca.' + extension
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  return (
    <section className="panel pad col network-certificate">
      <h2>
        <ShieldCheck /> Certificates
      </h2>
      <p className="muted">
        Install this public CA certificate only on devices you control. Compare its SHA-256 fingerprint with
        the one shown here on the Zentauri computer.
      </p>
      <div className="network-fingerprint">
        <small>CA fingerprint · SHA-256</small>
        <code>{fingerprint}</code>
        <CopyValue key={fingerprint} text={fingerprint} label="Copy fingerprint" />
      </div>
      {der ? (
        <div className="network-buttons">
          <button onClick={() => download('crt')} title="PEM · zentauri-ca.crt">
            <Download /> Download certificate
          </button>
          <button onClick={() => download('cer')} title="DER · zentauri-ca.cer">
            <Download /> Download .cer
          </button>
        </div>
      ) : (
        <p className="error">The public certificate is unavailable. Refresh the status to try again.</p>
      )}
      {date.getTime() <= Date.now() + 30 * 86400000 && (
        <p role="alert" className="error">
          The network certificate expires within 30 days or has expired. Check automatic renewal and the local
          CA.
        </p>
      )}
      <div className="network-renew">
        <p>
          Server certificate expires{' '}
          <time dateTime={expires}>
            {isNaN(date.getTime()) ? expires : date.toLocaleDateString(undefined, { dateStyle: 'medium' })}
          </time>
        </p>
        {!confirm ? (
          <button disabled={locked} onClick={() => setConfirm(true)}>
            <RefreshCw /> Renew certificate
          </button>
        ) : (
          <>
            <p className="notice">
              Renewing the server certificate may disconnect this session. The trusted CA stays the same.
            </p>
            <div className="network-buttons">
              <button disabled={renewing} onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button
                disabled={locked}
                className="primary"
                onClick={() => {
                  setConfirm(false)
                  renew()
                }}
              >
                Confirm renewal
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
