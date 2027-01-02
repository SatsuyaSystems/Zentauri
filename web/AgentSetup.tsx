import { tr } from './locale'
import { useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Link2,
  LockKeyhole,
  Server,
  ShieldCheck,
  Terminal,
  Unlink,
} from 'lucide-react'
import type { Call } from './Resources'
import { type Link, startAgent } from './agent'
import './agent.css'

function Command({ command }: { command: string }) {
  const [caption, set] = useState('Copy command')
  return (
    <div className="agent-command">
      <div className="agent-bar">
        <small>Linux · Docker CLI</small>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(command)
              set('Copied')
            } catch {
              set('Select text to copy')
            }
          }}
        >
          {caption === 'Copied' ? <Check /> : <Copy />}
          {caption}
        </button>
      </div>
      <pre>{command}</pre>
    </div>
  )
}

export function AgentSetup({
  entry,
  call,
  onChange,
}: {
  entry?: Link
  call: Call
  onChange: (next?: Link) => void
}) {
  const [pending, wait] = useState(false),
    [error, warn] = useState('')
  const [confirm, sign] = useState(''),
    [code, type] = useState(''),
    [removing, remove] = useState(false)
  const linked = entry?.state === 'linked'
  async function run(op: string, args: Record<string, unknown>) {
    if (pending) return
    wait(true)
    warn('')
    try {
      const next = await call<Link>('agent.' + op, {
        ...args,
        ...(entry ? { name: entry.name, id: entry.id } : {}),
      })
      onChange(op === 'remove' ? undefined : next)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="agent-setup">
      <a className="action-link" href="#/environments">
        <ArrowLeft />
        All environments
      </a>
      <div className="agent-layout">
        <div className="col">
          <section className="panel pad col">
            <div className="agent-bar">
              <h2>
                <Server />
                {linked ? entry.name : 'Zentauri Agent'}
              </h2>
              <span className={'pill ' + (linked ? 'good' : '')}>
                <LockKeyhole />
                {linked ? 'Linked' : 'Mutual TLS'}
              </span>
            </div>
            {!linked && (
              <div className="agent-steps">
                {['Environment', 'Install agent', 'Verify'].map((title, i) => (
                  <div className={entry || !i ? 'on' : ''} key={title}>
                    <span>{entry && !i ? <Check /> : i + 1}</span>
                    {tr(title)}
                  </div>
                ))}
              </div>
            )}
            {!entry ? (
              <form
                className="col"
                onSubmit={(e) => {
                  e.preventDefault()
                  const f = new FormData(e.currentTarget)
                  void run('prepare', {
                    name: f.get('name'),
                    host: f.get('host'),
                    port: Number(f.get('port')),
                  })
                }}
              >
                <label>
                  Environment name
                  <input
                    name="name"
                    required
                    maxLength={63}
                    pattern="[a-z0-9][a-z0-9_\-]{0,62}"
                    placeholder="media-server"
                  />
                </label>
                <div className="agent-fields">
                  <label>
                    Docker host IPv4
                    <input name="host" required placeholder="192.168.1.20" autoComplete="off" />
                  </label>
                  <label>
                    Agent port
                    <input name="port" type="number" defaultValue={9001} required min={1024} max={65535} />
                  </label>
                </div>
                <small>
                  Enter the target machine’s stable IPv4 address. The install command publishes the agent only
                  on that address. Choose a port the controller can reach.
                </small>
                <div className="agent-actions">
                  <a className="action-link" href="#/environments">
                    Cancel
                  </a>
                  <button className="primary" disabled={pending}>
                    {pending ? 'Preparing…' : 'Generate install command'} <ArrowRight />
                  </button>
                </div>
              </form>
            ) : (
              <>
                <div className="agent-meta">
                  <div>
                    <small>Environment</small>
                    <strong>{entry.name}</strong>
                  </div>
                  <div>
                    <small>Endpoint</small>
                    <code>
                      {entry.host}:{entry.port}
                    </code>
                  </div>
                </div>
                {!linked ? (
                  <>
                    <h3>
                      <Terminal />
                      Install on the target host
                    </h3>
                    <p>
                      {entry.image.startsWith('ghcr.io/') ? (
                        'Docker will pull the matching agent if needed.'
                      ) : (
                        <>
                          Load <code>{entry.image}</code> on the target first.
                        </>
                      )}{' '}
                      Run this command there with Docker privileges. The final line prints the public agent
                      code.
                    </p>
                    <Command command={startAgent(entry)} />
                    <details>
                      <summary>How do I get the image?</summary>
                      {entry.image.startsWith('ghcr.io/') ? (
                        <p>
                          To download the matching agent in advance, run{' '}
                          <code>docker pull {entry.image}</code> on the target host.
                        </p>
                      ) : (
                        <>
                          <p>
                            Build from the matching source checkout on the target, or transfer the saved image
                            over a trusted connection and load it with Docker.
                          </p>
                          <pre>python3 scripts/build_release.py --agent-only</pre>
                        </>
                      )}
                    </details>
                    <form
                      className="col agent-verify"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void run('finish', { code: code.trim() })
                      }}
                    >
                      <h3>
                        <ShieldCheck />
                        Verify the agent
                      </h3>
                      <label>
                        Agent code
                        <textarea
                          value={code}
                          rows={3}
                          maxLength={3000}
                          onChange={(e) => type(e.target.value)}
                          placeholder="zt1.…"
                          spellCheck={false}
                          autoComplete="off"
                          required
                        />
                      </label>
                      <small>
                        Use the code from your own target terminal. To display it again, run{' '}
                        <code>docker exec zentauri-agent zentauri-agent code</code>.
                      </small>
                      <div className="agent-actions">
                        <button disabled={pending || !code.trim()} className="primary">
                          <Link2 />
                          {pending ? 'Verifying…' : 'Verify & connect'}
                        </button>
                      </div>
                    </form>
                  </>
                ) : (
                  <>
                    <div className="notice">
                      This agent accepts the controller certificate below. Open the environment from the fleet
                      to check its health and manage Docker.
                    </div>
                    <div className="agent-id">
                      <small>Controller certificate · SHA-256</small>
                      <code>{entry.client}</code>
                    </div>
                    <div className="agent-id">
                      <small>Agent certificate · SHA-256</small>
                      <code>{entry.server}</code>
                    </div>
                    <div className="agent-actions">
                      <a className="action-link" href="#/environments">
                        View environments <ArrowRight />
                      </a>
                    </div>
                  </>
                )}
              </>
            )}
            {error && !removing && (
              <div role="alert" className="error">
                {error}
              </div>
            )}
          </section>
          {entry && (
            <section className="panel pad col">
              <div className="agent-bar">
                <h3>
                  <Unlink />
                  {linked ? 'Remove connection' : 'Cancel pairing'}
                </h3>
                {!removing && (
                  <button disabled={pending} onClick={() => remove(true)}>
                    {linked ? 'Disconnect' : 'Discard setup'}
                  </button>
                )}
              </div>
              {removing && (
                <>
                  <p>
                    Stop and remove the agent on the target first. Removing the local connection leaves
                    workloads in place. A running agent stays locked to its original controller certificate. A
                    new binding requires a fresh identity on the target.
                  </p>
                  <label>
                    Type {entry.name} to confirm
                    <input autoComplete="off" value={confirm} onChange={(e) => sign(e.target.value)} />
                  </label>
                  {error && (
                    <div role="alert" className="error">
                      {error}
                    </div>
                  )}
                  <div className="agent-actions">
                    <button
                      disabled={pending}
                      onClick={() => {
                        remove(false)
                        sign('')
                        warn('')
                      }}
                    >
                      Keep
                    </button>
                    <button
                      className="danger"
                      disabled={pending || confirm !== entry.name}
                      onClick={() => void run('remove', { confirm })}
                    >
                      {linked ? 'Remove connection' : 'Discard setup'}
                    </button>
                  </div>
                </>
              )}
            </section>
          )}
        </div>
        <aside className="panel pad col">
          <h3>
            <ShieldCheck />
            One controller per agent
          </h3>
          <p>
            The installation command pins this controller’s public certificate. Both ends verify each other
            before Docker traffic flows.
          </p>
          <p>
            The agent keeps its binding in <code>/srv/zentauri/agent</code> across restarts. There is no
            public registration endpoint.
          </p>
          <p>
            Restrict the port to this controller with your firewall. Protect its Docker configuration like a
            host administrator credential.
          </p>
          <a className="link" href="#/docs/monitoring">
            Agent setup &amp; recovery <ArrowRight />
          </a>
        </aside>
      </div>
    </div>
  )
}
