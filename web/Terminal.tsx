import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import {
  Cable,
  CircleAlert,
  CornerDownLeft,
  FileText,
  Layers,
  Plug,
  Unplug,
  TerminalSquare,
} from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import type { Container } from './model'
import { resourceHash } from './resourceRoutes'
import { attachLine, commandArgs } from './terminalCommand'
import './terminal.css'

type Props = {
  c: Container
  context: string
  mode?: 'attach' | 'exec'
  enabled?: boolean
}
type Info = {
  state: string
  program: string
  tty: boolean
  openStdin: boolean
  stdinOnce: boolean
  user: string
}
type Phase = 'idle' | 'connecting' | 'connected' | 'readonly' | 'enabling' | 'writable' | 'ended'
type Connection = {
  socket: WebSocket
  close: () => void
}

const errors: Record<string, string> = {
  error: 'The session closed unexpectedly. Check the container and try again.',
  expired: 'Access expired or the running process changed. Check the container and sign in again.',
  idle: 'Session closed after 15 minutes without input.',
  invalid: 'Check the command and user. Try a shell path such as /bin/sh and a username or UID.',
  'command-failed':
    'The command failed. Check whether this image includes that shell or executable and the selected user exists.',
  blocked: 'Input was blocked. Confirm input access and send one printable line at a time.',
}

function unavailable(state: string) {
  if (state === 'paused') return 'This container is paused. Resume it from Overview before connecting.'
  if (state === 'restarting')
    return 'This container is restarting. Wait until it is running and refresh its status.'
  if (state === 'created') return 'This container has not started yet. Review its settings in Overview.'
  return 'This container is stopped. Check its last logs or review the deployment.'
}

export default function Console({ c, context, mode = 'exec', enabled = false }: Props) {
  const attach = mode === 'attach'
  const allowed = enabled && !c.protected
  const reason = c.protected
    ? 'This container is protected. Manage it directly on the host.'
    : !enabled
      ? 'An unrestricted live environment and global administrator access are required.'
      : c.state !== 'running'
        ? unavailable(c.state)
        : ''
  return (
    <section className="panel col container-output term-page" aria-label={attach ? 'Attach' : 'Console'}>
      {reason ? (
        <>
          <h2>
            <CircleAlert />
            {attach ? 'Attach' : 'Console'} unavailable
          </h2>
          <p className="muted">{reason}</p>
        </>
      ) : (
        <Session key={JSON.stringify([context, c.id, mode])} c={c} context={context} attach={attach} />
      )}
      <div className="term-links">
        <a href={resourceHash({ op: 'detail', container: c, tab: 'Logs' })}>
          <FileText />
          {c.state === 'running' ? 'View logs' : 'View last logs'}
        </a>
        {allowed && !reason && (
          <a href={resourceHash({ op: 'detail', container: c, tab: attach ? 'Console' : 'Attach' })}>
            {attach ? <TerminalSquare /> : <Cable />}
            {attach ? 'Open console' : 'Attach to main process'}
          </a>
        )}
        {c.stack && (
          <a href={resourceHash({ op: 'stack', name: c.stack })}>
            <Layers />
            {c.stack}
            {c.service ? ' / ' + c.service : ''}
          </a>
        )}
        <a href={resourceHash({ op: 'detail', container: c })}>Overview</a>
      </div>
    </section>
  )
}

// Live output is untrusted. Keep a bounded, text-only transcript for Attach,
// with separate UTF-8 decoders for stdout and stderr. PID 1 never receives
// terminal emulator responses, cursor updates, paste events or raw keypresses.
function transcript(screen: HTMLPreElement) {
  screen.replaceChildren()
  const decoders = [new TextDecoder(), new TextDecoder(), new TextDecoder()]
  let length = 0
  return (data: Uint8Array) => {
    const channel = data[0]
    const text = decoders[channel]?.decode(data.subarray(1), { stream: true })
    if (!text) return
    const follow = screen.scrollHeight - screen.scrollTop - screen.clientHeight < 30
    const span = document.createElement('span')
    if (channel === 2) span.className = 'term-stderr'
    span.textContent = text
    screen.append(span)
    length += text.length
    while ((length > 160000 || screen.childElementCount > 1200) && screen.firstChild) {
      length -= screen.firstChild.textContent?.length || 0
      screen.firstChild.remove()
    }
    if (follow) screen.scrollTop = screen.scrollHeight
  }
}

function Session({ c, context, attach }: Pick<Props, 'c' | 'context'> & { attach: boolean }) {
  const [info, details] = useState<Info>()
  const [revision, retry] = useState(0)
  const [error, warn] = useState('')
  const [command, choose] = useState('/bin/sh')
  const [user, asUser] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  const [confirm, review] = useState(false)
  const [line, edit] = useState('')
  const [sending, wait] = useState(false)
  const [sent, ack] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const output = useRef<HTMLPreElement>(null)
  const connection = useRef<Connection | undefined>(undefined)
  const terminal = useRef<Terminal | undefined>(undefined)
  const active = phase !== 'idle' && phase !== 'ended'
  const writable = phase === 'writable'
  const canWrite = info?.openStdin && !info.stdinOnce
  const target = new URLSearchParams({ context, id: c.id }).toString()

  useEffect(() => {
    const controller = new AbortController()
    warn('')
    details(undefined)
    fetch('/api/terminal/status?' + target, {
      headers: { 'X-Zentauri': '1' },
      signal: controller.signal,
      cache: 'no-store',
    })
      .then(async (res) => {
        if (!res.ok) throw new Error('Unavailable')
        const value = (await res.json()) as Info
        if (!controller.signal.aborted) details(value)
      })
      .catch(() => {
        if (!controller.signal.aborted)
          warn('Cannot verify this container. Check access and refresh its status.')
      })
    return () => controller.abort()
  }, [target, revision])

  useEffect(() => {
    const leave = () => {
      if (connection.current) disconnect()
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      connection.current?.close()
      terminal.current?.dispose()
    }
  }, [])

  function disconnect() {
    connection.current?.close()
    setPhase('ended')
    review(false)
    edit('')
    wait(false)
    ack(false)
  }

  // This is the only socket creation path. Rendering a link, restoring a tab,
  // changing a field, or refreshing container metadata cannot run a command.
  function connect() {
    if (connection.current || !info || info.state !== 'running') return
    let argv: string[] = []
    try {
      if (!attach) argv = commandArgs(command)
    } catch (e) {
      warn((e as Error).message)
      return
    }
    warn('')
    setPhase('connecting')
    review(false)
    ack(false)
    terminal.current?.dispose()
    terminal.current = undefined
    const append = attach ? transcript(output.current!) : undefined
    const mode = attach ? 'attach' : 'exec'
    const ws = new WebSocket(
      (location.protocol === 'https:' ? 'wss://' : 'ws://') +
        location.host +
        '/api/terminal?' +
        target +
        '&mode=' +
        mode +
        '&cols=100&rows=28',
      'zentauri.pty',
    )
    ws.binaryType = 'arraybuffer'
    let resize: ResizeObserver | undefined
    let failed = false
    let startupTimer = 0
    let ready = false
    let receivedOutput = false
    const encoder = new TextEncoder()
    const queued: string[] = []
    function enableInput() {
      if (ready || failed || ws.readyState !== WebSocket.OPEN || connection.current?.socket !== ws) return
      ready = true
      for (const value of queued) ws.send(encoder.encode(value))
      queued.length = 0
      setPhase('connected')
    }
    const close = () => {
      clearTimeout(startupTimer)
      queued.length = 0
      ws.onopen = ws.onclose = ws.onmessage = null
      resize?.disconnect()
      ws.close()
      if (connection.current?.socket === ws) connection.current = undefined
    }
    connection.current = { socket: ws, close }
    ws.onopen = () => {
      if (attach) return
      const term = new Terminal({
        cursorBlink: true,
        fontSize: 14,
        fontFamily: 'ui-monospace, monospace',
        scrollback: 2500,
        theme: {
          background: '#0b0b0f',
          foreground: '#e8e4ef',
          cursor: '#bb9aff',
          selectionBackground: '#514078',
        },
      })
      terminal.current = term
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(host.current!)
      fit.fit()
      ws.send(JSON.stringify({ command: argv, user: user.trim() }))
      ws.send(JSON.stringify([term.cols, term.rows]))
      resize = new ResizeObserver(() => {
        if (host.current?.clientWidth) fit.fit()
      })
      resize.observe(host.current!)
      term.onResize(({ cols, rows }) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify([cols, rows]))
      })
      term.onData((s) => {
        if (ws.readyState !== WebSocket.OPEN) return
        // Allow the initial cursor-position reply through before releasing typed input.
        if (!ready && !/^\x1b\[\d+;\d+R$/.test(s)) queued.push(s)
        else ws.send(encoder.encode(s))
      })
      term.focus()
      // Some programs wait for stdin without printing a prompt.
      startupTimer = window.setTimeout(enableInput, 1200)
    }
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') {
        const data = new Uint8Array(e.data)
        if (append) append(data)
        else if (receivedOutput || ready) terminal.current?.write(data)
        else {
          receivedOutput = true
          terminal.current?.write(data, () => {
            if (ready || connection.current?.socket !== ws) return
            clearTimeout(startupTimer)
            startupTimer = window.setTimeout(enableInput, 80)
          })
        }
        return
      }
      switch (e.data) {
        case 'readonly':
          setPhase('readonly')
          break
        case 'writable':
          setPhase('writable')
          break
        case 'sent':
          wait(false)
          edit('')
          ack(true)
          break
        default:
          failed = true
          wait(false)
          warn(errors[e.data] || errors.error)
      }
    }
    ws.onclose = (e) => {
      if (!e.wasClean && !failed)
        warn('Connection closed. Check permissions, session capacity and container state.')
      disconnect()
    }
  }

  function control(value: string) {
    const ws = connection.current?.socket
    if (ws?.readyState !== WebSocket.OPEN) return
    warn('')
    ws.send(value)
  }
  const explanation =
    info && !info.openStdin
      ? 'Standard input is closed. Use Console for a new process. To receive commands, recreate this service with stdin_open: true in Compose or Keep stdin open in Runtime.'
      : info?.stdinOnce
        ? 'Docker may close standard input after one connection. Input stays locked to protect the running process.'
        : 'Watch live output first. Enable input separately if this application accepts commands.'
  const label = {
    idle: attach ? 'Docker attach' : 'Docker exec',
    connecting: 'Connecting…',
    connected: 'Connected',
    readonly: 'Connected · Read only',
    enabling: 'Checking access…',
    writable: 'Input enabled',
    ended: attach ? 'Detached' : 'Disconnected',
  }[phase]
  return (
    <>
      <div className="term-heading">
        <h2>
          {attach ? (
            <>
              <Cable />
              Main process
            </>
          ) : (
            <>
              <TerminalSquare />
              New process
            </>
          )}
        </h2>
        <span className={'term-status ' + phase} role="status">
          {label}
        </span>
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {!info && !error && <small>Checking container status…</small>}
      {info && info.state !== 'running' && <p>{unavailable(info.state)}</p>}
      {((!info && error) || (info && info.state !== 'running')) && (
        <button className="term-retry" onClick={() => retry((v) => v + 1)}>
          Check again
        </button>
      )}
      {info?.state === 'running' && (
        <>
          {attach ? (
            <>
              <div className="term-meta">
                <code>
                  <strong>PID 1</strong> {info.program}
                </code>
                <span>
                  stdin <b>{info.openStdin ? 'Open' : 'Closed'}</b>
                </span>
                <span>
                  TTY <b>{info.tty ? 'Yes' : 'No'}</b>
                </span>
                {!info.tty && (
                  <span>
                    stdout · <span className="term-stderr">stderr</span>
                  </span>
                )}
              </div>
              <p className="muted">
                {writable
                  ? 'Commands go directly to the running application. Detach leaves it running.'
                  : explanation}
              </p>
            </>
          ) : (
            <>
              <div className="term-config">
                <label>
                  Command
                  <input
                    value={command}
                    onChange={(e) => choose(e.target.value)}
                    list="term-commands"
                    autoComplete="off"
                    disabled={active}
                    maxLength={4096}
                    spellCheck={false}
                  />
                  <datalist id="term-commands">
                    {['/bin/sh', '/bin/bash', '/bin/ash', '/bin/zsh'].map((path) => (
                      <option key={path} value={path} />
                    ))}
                  </datalist>
                </label>
                <label>
                  User
                  <input
                    value={user}
                    onChange={(e) => asUser(e.target.value)}
                    autoComplete="off"
                    disabled={active}
                    placeholder={info.user || 'Container default'}
                    maxLength={255}
                    spellCheck={false}
                  />
                </label>
              </div>
              <p className="muted">
                Start a separate process with a shell or command such as id -u. Quote arguments containing
                spaces. Leave User blank for the container default or enter a name or UID with an optional
                group.
              </p>
            </>
          )}
          <div className="term-controls">
            {active ? (
              <button type="button" className="primary" onClick={disconnect}>
                <Unplug />
                {attach ? 'Detach' : 'Disconnect'}
              </button>
            ) : (
              <button
                type="button"
                className="primary"
                onClick={connect}
                disabled={!attach && !command.trim()}
              >
                <Plug />
                {attach ? 'Attach read only' : 'Connect'}
              </button>
            )}
            {canWrite && phase === 'readonly' && !confirm && (
              <button onClick={() => review(true)}>Enable input…</button>
            )}
            {writable && (
              <button
                onClick={() => {
                  control('disable')
                  setPhase('enabling')
                  edit('')
                  wait(false)
                  ack(false)
                }}
              >
                Disable input
              </button>
            )}
          </div>
          {confirm && (
            <div className="term-warning">
              <p>
                Input goes directly to <strong>{c.name}</strong>. Commands can stop the service or change its
                data. Zentauri blocks control keys such as Ctrl+C. The application may ignore input.
              </p>
              <div className="term-controls">
                <button
                  onClick={() => {
                    review(false)
                    setPhase('enabling')
                    control('enable:' + c.id)
                  }}
                >
                  Enable input
                </button>
                <button onClick={() => review(false)}>Stay read only</button>
              </div>
            </div>
          )}
        </>
      )}
      {attach ? (
        <pre
          className="term-stream"
          ref={output}
          tabIndex={0}
          aria-label="Live process output"
          hidden={phase === 'idle'}
        />
      ) : (
        <div className="pty" ref={host} hidden={phase === 'idle'} />
      )}
      {writable && (
        <form
          className="term-line"
          onSubmit={(e) => {
            e.preventDefault()
            if (sending || !line) return
            if (!attachLine(line)) {
              warn('Enter one printable line up to 4,096 bytes.')
              return
            }
            wait(true)
            control('line:' + line)
          }}
        >
          <label>
            Command for {c.name}
            <input
              value={line}
              onPaste={(e) => {
                if (!attachLine(e.clipboardData.getData('text'))) {
                  e.preventDefault()
                  warn('Paste one printable line up to 4,096 bytes.')
                }
              }}
              onChange={(e) => {
                edit(e.target.value)
                ack(false)
                warn('')
              }}
              placeholder="Enter one line"
              readOnly={sending}
              autoComplete="off"
              maxLength={4096}
              spellCheck={false}
            />
          </label>
          <button className="primary" disabled={!line || sending} type="submit">
            <CornerDownLeft />
            {sending ? 'Sending…' : 'Send'}
          </button>
        </form>
      )}
      {sent && writable && <small role="status">Line sent to standard input.</small>}
      <small>
        Sessions close after 15 minutes without input or one hour in total.
        {attach
          ? ' Only new output appears. Use Logs for earlier messages.'
          : ' Avoid secrets in command arguments. Detached processes may continue after disconnect.'}
      </small>
    </>
  )
}
