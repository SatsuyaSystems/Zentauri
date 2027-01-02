import { useEffect, useState } from 'react'
import { Fingerprint, KeyRound, Monitor, RefreshCw } from 'lucide-react'
import { api, type Args, type Snapshot } from './model'
import type { Call } from './Resources'
import { AccountSecurity, RotateSecret } from './FactorSecurity'
export { NewDeviceNotice } from './FactorSecurity'
import { tr } from './locale'

type DeviceStatus = {
  local: boolean
  vault: boolean
  sessions: { id: string; current: boolean; name: string; at: number }[]
  keys: { key: string; label: string; origin: string; at: number }[]
}
function action<T = void>(method: string, args: Args = {}) {
  return api<T>('auth', { method: 'device.' + method, ...args })
}
function supported() {
  return (
    window.isSecureContext &&
    typeof PublicKeyCredential !== 'undefined' &&
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function' &&
    typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function' &&
    typeof PublicKeyCredential.prototype.toJSON === 'function' &&
    !/^\d+\.\d+\.\d+\.\d+$|^\[/.test(location.hostname)
  )
}
async function ceremony(add: boolean, label = '', password = '') {
  if (!supported()) throw new Error(tr('Use a supported browser on an HTTPS hostname or localhost.'))
  if (add) {
    const options = await action<PublicKeyCredentialCreationOptionsJSON>('register', { password })
    const key = await navigator.credentials.create({
      publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
    })
    if (!(key instanceof PublicKeyCredential)) throw new Error(tr('Registration canceled.'))
    return action('finishRegister', { challenge: options.challenge, label, credential: key.toJSON() })
  }
  const options = await action<PublicKeyCredentialRequestOptionsJSON>('login')
  const key = await navigator.credentials.get({
    publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
  })
  if (!(key instanceof PublicKeyCredential)) throw new Error(tr('Sign in canceled.'))
  return action('finishLogin', { challenge: options.challenge, credential: key.toJSON() })
}
export function PasskeyLogin({ complete }: { complete: () => void }) {
  const [busy, lock] = useState(false),
    [error, say] = useState('')
  if (!supported()) return null
  return (
    <>
      <button
        disabled={busy}
        onClick={async () => {
          lock(true)
          say('')
          try {
            await ceremony(false)
            complete()
          } catch (e) {
            say((e as Error).message)
          } finally {
            lock(false)
          }
        }}
      >
        <Fingerprint />
        Sign in with a passkey
      </button>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </>
  )
}
const date = (t: number) => new Date(1000 * t).toLocaleString()
export function Devices({
  advanced,
  call,
  data,
  local,
}: {
  advanced: boolean
  call: Call
  data: Snapshot
  local: boolean
}) {
  const [info, received] = useState<DeviceStatus>(),
    [password, prove] = useState(''),
    [name, label] = useState(''),
    [busy, lock] = useState(false),
    [error, say] = useState(''),
    [secrets, list] = useState<string[]>([]),
    [key, select] = useState(''),
    [value, enter] = useState(''),
    [shown, reveal] = useState<{ name: string; value: string }>(),
    [remove, confirm] = useState('')
  async function refresh() {
    const status = await action<DeviceStatus>('status')
    received(status)
    if (advanced && status.vault) list(await action<string[]>('secrets'))
  }
  async function run(fn: () => Promise<unknown>) {
    if (busy) return
    lock(true)
    say('')
    reveal(undefined)
    confirm('')
    try {
      await fn()
      await refresh()
    } catch (e) {
      say((e as Error).message)
    } finally {
      lock(false)
      prove('')
      enter('')
    }
  }
  useEffect(() => {
    refresh().catch((e) => say(e.message))
  }, [advanced])
  useEffect(() => {
    if (!shown) return
    const clear = () => reveal(undefined),
      timer = setTimeout(clear, 30000)
    document.addEventListener('visibilitychange', clear)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', clear)
    }
  }, [shown])
  return (
    <>
      <section className="panel pad col devices">
        <div className="row">
          <h2>
            <Monitor />
            Active sessions
          </h2>
          <button
            className="icon"
            aria-label="Refresh sessions"
            disabled={busy}
            onClick={() => run(async () => {})}
          >
            <RefreshCw />
          </button>
        </div>
        {info?.sessions.map((s) => (
          <div className="device-item" key={s.id}>
            <div>
              <strong>{s.name}</strong>
              <p className="muted">{date(s.at)}</p>
            </div>
            {s.current ? (
              <span className="pill">This session</span>
            ) : (
              <button disabled={busy} onClick={() => run(() => action('revoke', { id: s.id }))}>
                Revoke session
              </button>
            )}
          </div>
        ))}
        {info?.local && (
          <>
            <h2>
              <Fingerprint />
              Passkeys
            </h2>
            <p className="muted">
              Each passkey works on the exact address where you registered it. Changing your password
              invalidates your passkeys.
            </p>
            <label>
              Current password
              <input
                autoComplete="current-password"
                type="password"
                value={password}
                onChange={(e) => prove(e.target.value)}
              />
            </label>
            {supported() ? (
              <div className="device-item">
                <label>
                  Passkey name
                  <input value={name} onChange={(e) => label(e.target.value)} maxLength={64} />
                </label>
                <button
                  disabled={busy || !password || !name.trim()}
                  onClick={() =>
                    run(async () => {
                      await ceremony(true, name, password)
                      label('')
                    })
                  }
                >
                  Add passkey
                </button>
              </div>
            ) : (
              <p className="muted">Use a supported browser on an HTTPS hostname or localhost.</p>
            )}
            {info.keys.map((k) => (
              <div className="device-item" key={k.key}>
                <div>
                  <strong>{k.label}</strong>
                  <p className="muted">
                    {k.origin} · {date(k.at)}
                  </p>
                </div>
                <button
                  disabled={busy || !password}
                  onClick={() => run(() => action('remove', { key: k.key, password }))}
                >
                  Remove passkey
                </button>
              </div>
            ))}
            {advanced && info.vault && (
              <>
                <h2>
                  <KeyRound />
                  Shared secrets
                </h2>
                <p className="muted">
                  Local administrators can read these encrypted values. Enter your current password above for
                  each change or reveal.
                </p>
                <div className="device-item">
                  <label>
                    Secret name
                    <input
                      autoComplete="off"
                      maxLength={72}
                      value={key}
                      onChange={(e) => select(e.target.value)}
                    />
                  </label>
                  <label>
                    Secret value
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={value}
                      onChange={(e) => enter(e.target.value)}
                    />
                  </label>
                  <button
                    disabled={busy || !password || !value || !key}
                    onClick={() =>
                      run(async () => {
                        await action('secretSave', { password, label: key, value })
                        select('')
                      })
                    }
                  >
                    Save secret
                  </button>
                </div>
                {secrets.map((s) => (
                  <div className="device-item" key={s}>
                    <strong>{s}</strong>
                    {shown?.name === s ? (
                      <>
                        <code>{shown.value}</code>
                        <button onClick={() => reveal(undefined)}>Hide</button>
                      </>
                    ) : (
                      <button
                        disabled={busy || !password}
                        onClick={() =>
                          run(async () =>
                            reveal({
                              name: s,
                              ...(await action<{ value: string }>('secretRead', { password, label: s })),
                            }),
                          )
                        }
                      >
                        Reveal for 30 seconds
                      </button>
                    )}
                    <button
                      disabled={busy || !password}
                      onClick={() =>
                        remove === s ? run(() => action('secretRemove', { password, label: s })) : confirm(s)
                      }
                    >
                      {remove === s ? tr('Confirm deletion') : tr('Delete')}
                    </button>
                  </div>
                ))}
                {local && secrets.length > 0 && <RotateSecret secrets={secrets} />}
              </>
            )}
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>
      <AccountSecurity call={call} data={data} local={local} passwordUser={!!info?.local} />
    </>
  )
}
