import { useEffect, useRef, useState } from 'react'
import { RefreshCw, Users, Terminal, Send } from 'lucide-react'
import type { Call } from './Resources'

const actions = {
  kick: 'Kick',
  ban: 'Ban',
  pardon: 'Unban',
  op: 'Grant operator',
  deop: 'Revoke operator',
  allow: 'Add to whitelist',
  unallow: 'Remove from whitelist',
}
type Action = keyof typeof actions
type Reply = { players: string[]; output: string }

export function GameConsole({ call, enabled }: { call: Call; enabled: boolean }) {
  const [players, list] = useState<string[]>()
  const [history, append] = useState<{ title: string; reply: string }[]>([])
  const [busy, work] = useState(false)
  const [error, warn] = useState('')
  const [player, select] = useState('')
  const [action, choose] = useState<Action>('kick')
  const [command, type] = useState('')
  const [confirm, review] = useState(false)
  const [live, setLive] = useState(true)
  const [output, setOutput] = useState('')
  const [disconnected, setDisconnected] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!enabled || busy || !live) return
    let disposed = false
    let timer: number
    let last = 0
    const poll = async () => {
      if (document.visibilityState === 'visible') {
        const logs = call<{ text: string }>('storage.console', { kind: 'logs' })
          .then((data) => {
            if (!disposed) {
              setOutput(data.text)
              setDisconnected(false)
            }
          })
          .catch(() => {
            if (!disposed) setDisconnected(true)
          })
        if (Date.now() - last >= 12000) {
          last = Date.now()
          try {
            const r = await call<Reply>('storage.console', { kind: 'list' })
            if (!disposed) list(r.players)
          } catch {
            if (!disposed) list(undefined)
          }
        }
        await logs
      }
      if (!disposed) timer = window.setTimeout(poll, 4000)
    }
    void poll()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [enabled, call, busy, live])
  useEffect(() => {
    const e = end.current
    if (live && e) e.scrollTop = e.scrollHeight
  }, [output, live])
  const suggestions = [
    'list',
    'time query daytime',
    'weather clear',
    'say ',
    'whitelist list',
    'banlist players',
    'save-all flush',
    ...(players || []).flatMap((name) =>
      ['kick ', 'ban ', 'op ', 'deop ', 'whitelist add ', 'whitelist remove '].map((c) => c + name),
    ),
  ]
  async function run(kind: string, title: string) {
    if (busy || !enabled) return
    work(true)
    warn('')
    review(false)
    try {
      const data = await call<Reply>('storage.console', {
        kind,
        ...(kind === 'command' ? { command } : Object.hasOwn(actions, kind) ? { player } : {}),
      })
      if (kind === 'list') list(data.players)
      if (kind === 'command') type('')
      append((h) => [{ title, reply: data.output || 'No output returned.' }, ...h].slice(0, 20))
      if (kind === 'ban' || kind === 'kick' || kind === 'command') list(undefined)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  if (!enabled)
    return (
      <div className="notice">
        Start Minecraft Java and wait for RCON. Server controls require unrestricted administrator access.
      </div>
    )
  return (
    <>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <section className="panel game-body gm-tools">
        <div className="gm-confirm">
          <h3>Live console</h3>
          <button onClick={() => setLive(!live)}>{live ? 'Pause live view' : 'Resume live view'}</button>
        </div>
        <small>
          Latest 100 lines · Player list refreshes every 12 seconds while visible. Logs may contain secrets.
        </small>
        {disconnected && <small role="status">Live view unavailable. Retrying…</small>}
        <div ref={end} className="gm-console" style={{ maxHeight: 280, overflow: 'auto' }}>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {output || 'Waiting for server output…'}
          </pre>
        </div>
      </section>
      <div className="gm-overview gm-tools">
        <section className="panel game-body">
          <div className="gm-confirm">
            <h3>
              <Users />
              Players {players && '· ' + players.length}
            </h3>
            <button disabled={busy} onClick={() => void run('list', 'Online players')}>
              <RefreshCw />
              {players ? 'Refresh' : 'List players'}
            </button>
          </div>
          {players?.length ? (
            <div className="gm-actions">
              {players.map((name) => (
                <button
                  key={name}
                  aria-pressed={name === player}
                  onClick={() => {
                    select(name)
                    review(false)
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          ) : (
            <p>
              {players
                ? 'No player names detected. Check the console response.'
                : 'List online players or enter a name below. Refresh after a command to see changes.'}
            </p>
          )}
          <div className="gm-actions">
            <button disabled={busy} onClick={() => void run('whitelist', 'Whitelist')}>
              Show whitelist
            </button>
            <button disabled={busy} onClick={() => void run('bans', 'Banned players')}>
              Show bans
            </button>
          </div>
          <div className="gm-fields">
            <label>
              Player name
              <input
                value={player}
                spellCheck={false}
                onChange={(e) => {
                  select(e.target.value)
                  review(false)
                }}
                maxLength={16}
              />
            </label>
            <label>
              Action
              <select
                value={action}
                onChange={(e) => {
                  choose(e.target.value as Action)
                  review(false)
                }}
              >
                {Object.entries(actions).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <small>
            Changes take effect on the running server. A whitelist set in Settings is synchronized again at
            startup.
          </small>
          {!confirm ? (
            <button disabled={busy || !/^\w{1,16}$/.test(player)} onClick={() => review(true)}>
              Review action
            </button>
          ) : (
            <div className="notice gm-confirm">
              <strong>
                {actions[action]} · {player}
              </strong>
              <div className="gm-actions">
                <button onClick={() => review(false)}>Cancel</button>
                <button
                  disabled={busy}
                  className={action === 'ban' || action === 'kick' ? 'danger' : 'primary'}
                  onClick={() => void run(action, actions[action] + ' · ' + player)}
                >
                  Confirm
                </button>
              </div>
            </div>
          )}
        </section>
        <section className="panel game-body">
          <h3>
            <Terminal />
            RCON console
          </h3>
          <p>
            Commands run as the server administrator. Keep secrets out of commands. No RCON port is published
            by Zentauri.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void run('command', 'Server command')
            }}
            className="gm-send"
          >
            <input
              aria-label="RCON command"
              list="gm-command-hints"
              onKeyDown={(e) => {
                if (e.key === 'Tab' && !e.shiftKey && command.trim()) {
                  const matched = suggestions.filter((v) => v.startsWith(command))
                  if (matched.length === 1 && matched[0] !== command) {
                    e.preventDefault()
                    type(matched[0])
                  }
                }
              }}
              value={command}
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
              onChange={(e) => type(e.target.value)}
              placeholder="say Hello, everyone!"
              maxLength={512}
            />
            <datalist id="gm-command-hints">
              {suggestions.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
            <button className="primary" disabled={busy || !command.trim()}>
              <Send />
              Send
            </button>
          </form>
          <div className="gm-console" aria-live="polite">
            {busy && <small>Waiting for the server…</small>}
            {!history.length && !busy && <small>Server responses appear here, newest first.</small>}
            {history.map(({ title, reply }, i) => (
              <div key={i}>
                <strong>{title}</strong>
                <pre>{reply}</pre>
              </div>
            ))}
          </div>
          {history.length > 0 && <button onClick={() => append([])}>Clear view</button>}
        </section>
      </div>
    </>
  )
}
