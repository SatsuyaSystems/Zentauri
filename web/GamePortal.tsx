import { useEffect, useState } from 'react'
import { Gamepad2, Play, RefreshCw, Users } from 'lucide-react'
import { api } from './model'
import { CopyText } from './ui'
import './game-pro.css'

type State = {
  title: string
  address: string
  state: string
  health?: string
  count: number | null
  wake: boolean
  whitelist: boolean
}

export function GamePortal() {
  const token = location.hash.split('/')[2]
  const [server, show] = useState<State>()
  const [error, warn] = useState('')
  const [player, set] = useState('')
  const [busy, work] = useState(false)
  const [message, report] = useState('')
  const [epoch, refresh] = useState(0)
  useEffect(() => {
    let active = true,
      fetching = false
    async function load() {
      if (fetching) return
      fetching = true
      try {
        const status = await api<State>('play', { token, action: 'status' })
        if (active) {
          show(status)
          warn('')
        }
      } catch (e) {
        if (active) {
          show(undefined)
          warn((e as Error).message)
        }
      } finally {
        fetching = false
      }
    }
    void load()
    const timer = setInterval(() => {
      if (!document.hidden) void load()
    }, 20000)
    return () => {
      active = false
      clearInterval(timer)
    }
  }, [token, epoch])
  async function send(action: string) {
    work(true)
    report('')
    warn('')
    try {
      await api('play', { token, action, player })
      report(
        action === 'wake'
          ? 'Start requested. Status updates automatically.'
          : 'Whitelist request sent for administrator approval.',
      )
      set('')
      refresh((v) => v + 1)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  const stopped = server?.state === 'created' || server?.state === 'exited'
  const ready = server?.state === 'running' && (server.health === 'healthy' || server.count != null)
  const stage = stopped
    ? 'Offline'
    : ready
      ? 'Ready'
      : server?.state === 'running'
        ? server.health === 'starting'
          ? 'Starting'
          : server.health === 'unhealthy'
            ? 'Health check failed'
            : 'Running · readiness unknown'
        : server?.state
  return (
    <div className="game-portal">
      <section className="game-pro panel">
        <div className="gp-line">
          <small>
            <Gamepad2 />
            Zentauri · Player portal
          </small>
          <button aria-label="Refresh status" onClick={() => refresh((v) => v + 1)}>
            <RefreshCw />
          </button>
        </div>
        {!server && !error && <p>Checking server status…</p>}
        {server && (
          <>
            <h1>{server.title}</h1>
            <div className="gp-line">
              <strong>{stage}</strong>
              <span>
                <Users /> {server.count ?? 'Unknown'} online
              </span>
            </div>
            <div
              className="gp-stage"
              data-stage={stopped ? 'off' : ready ? 'ready' : 'starting'}
              aria-label="Startup progress"
            >
              <i />
              <i />
              <i />
            </div>
            <label>
              Join address
              <div className="gp-line">
                <code>{server.address}</code>
                <CopyText text={server.address} />
              </div>
            </label>
            {server.wake && stopped && (
              <button className="primary" disabled={busy} onClick={() => void send('wake')}>
                <Play />
                Start server
              </button>
            )}
            {server.whitelist && (
              <form
                className="gp-line"
                onSubmit={(e) => {
                  e.preventDefault()
                  void send('request')
                }}
              >
                <input
                  required
                  aria-label="Minecraft username"
                  pattern="[A-Za-z0-9_]{1,16}"
                  value={player}
                  onChange={(e) => set(e.target.value)}
                  placeholder="Minecraft username"
                />
                <button disabled={busy}>Request whitelist</button>
              </form>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {message && (
          <p role="status" className="notice">
            {message}
          </p>
        )}
      </section>
    </div>
  )
}
