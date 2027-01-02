import { useCallback, useEffect, useState } from 'react'
import { Clock, Link2, SlidersHorizontal } from 'lucide-react'
import type { Call } from './Resources'
import { formatDate, type Args } from './model'
import { CopyText } from './ui'
import { GameAnalysis } from './GameAnalysis'
import './game-pro.css'

type Link = {
  grant: string
  title: string
  address: string
  expires: number
  wake: boolean
  whitelist: boolean
  requests: { at: number; player: string }[]
}
type Policy = {
  quiet: number
  busy: number
  threshold: number
  history: boolean
  channel: string
  users: string
  botWake: boolean
  botState?: string
  state?: string
  samples: { at: number; count: number; names?: string[] }[]
}
type Result = { links: Link[]; token?: string; policy?: Policy; botAvailable: boolean }
export function GamePro({
  id,
  storageKey,
  java,
  call,
  name,
  analysis = false,
}: {
  id: string
  storageKey: string
  java: boolean
  call: Call
  name: string
  analysis?: boolean
}) {
  const request = useCallback(
    <T,>(action: string, args: Args = {}) =>
      call<T>('tools.playAdmin', { ...args, id, key: storageKey, action }),
    [id, storageKey, call],
  )
  const [busy, work] = useState(false)
  const [error, warn] = useState('')
  const [data, show] = useState<Result>()
  const [message, report] = useState('')
  useEffect(() => {
    if (analysis) return
    let active = true
    request<Result>('list')
      .then((v) => {
        if (active) show(v)
      })
      .catch((e) => {
        if (active) warn(e.message)
      })
    return () => {
      active = false
    }
  }, [request, analysis])
  async function send(action: string, args: Args = {}) {
    work(true)
    warn('')
    report('')
    try {
      show(await request<Result>(action, args))
      report(
        action === 'policy'
          ? 'Player policy saved.'
          : action === 'create'
            ? 'Copy the link now. The token will not be shown again.'
            : '',
      )
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  if (analysis) return <GameAnalysis call={request} />
  const p = data?.policy
  const url = data?.token ? location.origin + location.pathname + '#/play/' + data.token : ''
  return (
    <>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {message && (
        <div className="notice" role="status">
          {message}
        </div>
      )}
      {data && (
        <div className="gm-overview">
          <section className="game-pro panel">
            <h3>
              <Link2 />
              Player access
            </h3>
            <p>
              Anyone with a link can see this server’s status, address and player count. Use a reachable HTTPS
              address and share links privately.
            </p>
            {url && (
              <div className="gp-link">
                <input
                  readOnly
                  value={url}
                  aria-label="Player portal URL"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <CopyText text={url} />
              </div>
            )}
            <form
              className="gm-tools"
              onSubmit={(e) => {
                e.preventDefault()
                const f = new FormData(e.currentTarget)
                void send('create', {
                  title: f.get('title'),
                  address: f.get('address'),
                  hours: Number(f.get('hours')),
                  wake: f.has('wake'),
                  whitelist: f.has('whitelist'),
                })
              }}
            >
              <label>
                Server title
                <input name="title" defaultValue={name} maxLength={80} required />
              </label>
              <div className="gm-fields">
                <label>
                  Join address
                  <input name="address" placeholder="play.example.org:25565" maxLength={255} required />
                </label>
                <label>
                  Expire after (hours)
                  <input name="hours" defaultValue="24" type="number" min={1} max={720} required />
                </label>
              </div>
              <label className="check">
                <input type="checkbox" name="wake" />
                Allow starting this server
              </label>
              {java && (
                <label className="check">
                  <input type="checkbox" name="whitelist" />
                  Accept whitelist requests for review
                </label>
              )}
              <button disabled={busy} className="primary">
                Create player link
              </button>
            </form>
            <div className="gp-line">
              <h4>Active links · {data.links.length}</h4>
              <button disabled={busy} onClick={() => void send('list')}>
                Refresh
              </button>
            </div>
            {data.links.map(({ grant, title, address, wake, whitelist, requests, expires }) => (
              <div key={grant}>
                <div className="gp-line">
                  <strong>{title}</strong>
                  <button disabled={busy} onClick={() => void send('revoke', { grant })}>
                    Revoke
                  </button>
                </div>
                <p>
                  {address} · {wake ? 'Start allowed' : 'Status only'}
                  {whitelist ? ' · Whitelist requests' : ''}
                </p>
                <small>Expires {formatDate(expires)}</small>
                {requests.map(({ player, at }) => (
                  <div className="gp-line" key={player}>
                    <span>
                      {player} · {formatDate(at)}
                    </span>
                    <button disabled={busy} onClick={() => void send('reject', { grant, player })}>
                      Reject
                    </button>
                    <button disabled={busy} onClick={() => void send('approve', { grant, player })}>
                      Approve
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </section>
          <form
            className="game-pro panel"
            onSubmit={(e) => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              void send('policy', {
                quiet: Math.round(Number(f.get('quiet')) * 10),
                busy: Math.round(Number(f.get('busy')) * 10),
                threshold: Number(f.get('threshold')),
                history: f.has('history'),
                channel: f.get('channel'),
                users: f.get('users'),
                botWake: f.has('botWake'),
              })
            }}
          >
            <h3>
              <SlidersHorizontal />
              Player policy
            </h3>
            <p>
              Adjust CPU limits only with a verified player count. Leave both blank to stop adjusting. The
              last Docker limit remains until changed.
            </p>
            <div className="gm-fields">
              <label>
                Quiet CPU cores
                <input
                  name="quiet"
                  type="number"
                  min={0.1}
                  max={64}
                  step={0.1}
                  defaultValue={p?.quiet ? p.quiet / 10 : ''}
                />
              </label>
              <label>
                Busy CPU cores
                <input
                  name="busy"
                  type="number"
                  min={0.1}
                  max={64}
                  step={0.1}
                  defaultValue={p?.busy ? p.busy / 10 : ''}
                />
              </label>
            </div>
            <label>
              Busy at (players)
              <input
                type="number"
                required
                min={1}
                max={500}
                defaultValue={p?.threshold || 1}
                name="threshold"
              />
            </label>
            <label className="check">
              <input type="checkbox" name="history" defaultChecked={p?.history} />
              Record up to 360 player samples{java ? ' including Java usernames' : ''}
            </label>
            <small>Turning off history clears existing samples for this server.</small>
            <h4>Discord bot</h4>
            <p>
              {data.botAvailable
                ? 'Bot secret mounted.'
                : 'Mount the bot token at /run/secrets/zentauri-game-bot to enable.'}{' '}
              Use a dedicated channel for !zt status. Clear the channel to disconnect.
            </p>
            <label>
              Channel ID
              <input name="channel" pattern="[0-9]{17,20}" defaultValue={p?.channel} />
            </label>
            <label>
              Authorized user IDs
              <input name="users" placeholder="Space-separated Discord IDs" defaultValue={p?.users} />
            </label>
            <label className="check">
              <input type="checkbox" name="botWake" defaultChecked={p?.botWake} />
              Allow authorized users to send !zt wake
            </label>
            <button disabled={busy}>Save player policy</button>
            {p && (
              <small>{[p.state, p.botState].filter(Boolean).join(' · ') || 'Waiting for first sample'}</small>
            )}
          </form>
          {p?.history && (
            <section className="panel game-pro">
              <h3>
                <Clock />
                Player history
              </h3>
              <p>
                Samples are taken about once per minute while the server is running. Gaps indicate missing
                observations.
              </p>
              <div className="gp-track">
                {[...p.samples].reverse().map((s) => (
                  <div className="gp-line" key={s.at}>
                    <small>{formatDate(s.at)}</small>
                    <span>
                      {s.count} online {s.names?.join(', ')}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </>
  )
}
