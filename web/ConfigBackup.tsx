import { useEffect, useRef, useState } from 'react'
import { Archive, CloudUpload, RefreshCw } from 'lucide-react'
import { bytes, formatDate, type Args, type Session } from './model'
import { IconButton, Loading, CopyText } from './ui'

type Call = <T = unknown>(op: string, args?: Args) => Promise<T>
interface Status {
  hours: number
  next: number
  running: boolean
  destination?: string
  warning?: string
  lastSuccess: number
  lastAttempt: number
  lastObject: string
  size: number
  error: string
}

export function ConfigBackup({
  call,
  demo,
  maintenance,
}: {
  call: Call
  demo: boolean
  maintenance?: boolean
}) {
  const ref = useRef(call)
  ref.current = call
  const [state, setState] = useState<Status>()
  const [hours, setHours] = useState('24')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (demo) return
    let active = true
    let timer: number | undefined
    const load = () =>
      void ref
        .current<Status>('backup.status')
        .then((value) => {
          if (!active) return
          setState(value)
          setHours(String(value.hours || 24))
          if (value.running) timer = window.setTimeout(load, 4000)
        })
        .catch((e) => {
          if (active) setError(e instanceof Error ? e.message : 'Could not load backup settings.')
        })
    load()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [demo, retry])
  if (demo) return null
  async function perform(action: 'save' | 'run', interval = 0) {
    if (busy) return
    setBusy(action)
    setError('')
    setMessage('')
    try {
      const next = await call<Status>('backup.' + action, action === 'run' ? {} : { hours: interval })
      setState(next)
      setHours(String(next.hours || 24))
      setMessage(
        action === 'run'
          ? 'Configuration uploaded.'
          : interval
            ? 'Schedule saved. The first upload starts on the next server check.'
            : 'Scheduled backups paused.',
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Backup request failed.')
      setRetry((x) => x + 1)
    } finally {
      setBusy('')
    }
  }
  const disabled = !!(maintenance || busy || state?.running)
  return (
    <section className="panel pad col">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <Archive />
        <h2 style={{ marginRight: 'auto' }}>Configuration backups</h2>
        {state && (
          <span
            className={
              'pill ' + (!maintenance && state.hours && state.destination && !state.error ? 'good' : '')
            }
          >
            {state.running || busy === 'run'
              ? 'Uploading'
              : maintenance
                ? 'Maintenance'
                : !state.destination
                  ? 'Not configured'
                  : state.hours
                    ? 'Every ' + state.hours + 'h'
                    : 'Off'}
          </span>
        )}
        <IconButton
          label="Refresh backup status"
          disabled={!!busy}
          onClick={() => {
            setError('')
            setMessage('')
            setRetry((x) => x + 1)
          }}
        >
          <RefreshCw />
        </IconButton>
      </div>
      {!state && !error && <Loading />}
      {state && (
        <>
          <div className="muted">
            Back up the server’s access settings, policies, schedules and saved Compose definitions across all
            environments. Keep the installation key, workload data, Git checkouts and Docker CLI credentials
            separately.
          </div>
          {state.warning && (
            <div role="alert" className="error">
              {state.warning}
            </div>
          )}
          {!state.destination ? (
            <div className="notice">
              Set <code>ZENTAURI_BACKUP_FILE</code> on the server to a private S3 configuration file.
              Credentials stay on the server.
            </div>
          ) : (
            <>
              <dl>
                <div>
                  <dt>Destination</dt>
                  <dd style={{ overflowWrap: 'anywhere' }}>{state.destination}</dd>
                </div>
                <div>
                  <dt>Last success</dt>
                  <dd>
                    {state.lastSuccess
                      ? formatDate(state.lastSuccess) + ' · ' + bytes(state.size)
                      : 'No uploads yet'}
                  </dd>
                </div>
                {state.lastObject && (
                  <div>
                    <dt>Latest object</dt>
                    <dd style={{ overflowWrap: 'anywhere' }}>{state.lastObject}</dd>
                  </div>
                )}
                {!!state.next && (
                  <div>
                    <dt>Next upload</dt>
                    <dd>{maintenance ? 'Paused' : formatDate(state.next)}</dd>
                  </div>
                )}
              </dl>
              <div className="notice">
                Archives may contain password hashes and .env values. Use a private, encrypted bucket with a
                retention policy.
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  void perform('save', Number(hours))
                }}
              >
                <div className="row" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <label style={{ flex: '1 1 125px' }}>
                    Interval in hours
                    <input
                      type="number"
                      disabled={disabled}
                      min="1"
                      max="720"
                      step="1"
                      required
                      value={hours}
                      onChange={(e) => setHours(e.target.value)}
                    />
                  </label>
                  <button className="primary" disabled={disabled || state.hours === Number(hours)}>
                    {state.hours ? 'Save schedule' : 'Enable schedule'}
                  </button>
                  <button type="button" disabled={disabled} onClick={() => void perform('run')}>
                    <CloudUpload />
                    {busy === 'run' ? 'Uploading…' : 'Back up now'}
                  </button>
                </div>
              </form>
            </>
          )}
          {!!state.hours && (
            <div className="row">
              <button disabled={disabled} onClick={() => void perform('save')}>
                Pause schedule
              </button>
            </div>
          )}
          {!state.running && !busy && state.error && !error && (
            <div role="alert" className="error">
              {formatDate(state.lastAttempt)} · {state.error}
            </div>
          )}
        </>
      )}
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {message && (
        <div role="status" className="muted">
          {message}
        </div>
      )}
    </section>
  )
}

type ArchiveList = { archives: { name: string; time: number; size: number }[] }
const maxLocal = 128 * 1024 * 1024

export function Restore({ session, demo, call }: { session: Session; demo: boolean; call: Call }) {
  const [kind, pick] = useState<'volume' | 'configuration' | 'offline'>('volume')
  const [busy, wait] = useState(false)
  const [status, record] = useState<string>()
  const [error, warn] = useState('')
  const [digest, enter] = useState('')
  const [file, select] = useState<File>()
  const [match, verified] = useState(false)
  const volume = kind === 'volume'
  const canRestore =
    !demo && !session.gitOnly && !session.maintenance && !session.restricted && !!session.contexts.length
  const hash = digest.trim().toLowerCase()
  const validHash = /^[a-f0-9]{64}$/.test(hash)
  const check = [
    'python3 -B scripts/verify_restore.py "/private/backup.tar.gz"',
    validHash ? hash : 'TRUSTED_SHA256',
  ].join(' ')
  async function checkStatus() {
    wait(true)
    warn('')
    record(undefined)
    try {
      if (volume) {
        const { archives } = await call<ArchiveList>('storage.status')
        const latest = archives.slice().sort((a, b) => b.time - a.time)[0]
        record(
          latest
            ? archives.length +
                ' archives in this environment. Latest · ' +
                latest.name +
                ' · ' +
                formatDate(latest.time) +
                ' · ' +
                bytes(latest.size)
            : 'No volume archives found in this environment.',
        )
      } else {
        const s = await call<Status>('backup.status')
        record(
          s.lastSuccess
            ? 'Last successful upload · ' +
                formatDate(s.lastSuccess) +
                ' · ' +
                bytes(s.size) +
                (s.error ? ' · Latest attempt failed.' : '')
            : s.destination
              ? 'No successful configuration upload recorded.'
              : 'No configuration destination configured.',
        )
      }
    } catch {
      warn('Backup status unavailable. Check your environment and permissions.')
    } finally {
      wait(false)
    }
  }
  async function compare() {
    if (!file || !validHash || file.size > maxLocal) return
    wait(true)
    warn('')
    verified(false)
    try {
      const data = await file.arrayBuffer()
      const magic = new Uint8Array(data, 0, 2)
      if (magic[0] !== 31 || magic[1] !== 139) {
        warn('Choose a gzip archive from Zentauri.')
        return
      }
      const actual = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('')
      if (actual === hash) verified(true)
      else warn('Checksum mismatch. Stop and obtain a verified copy before restoring.')
    } catch {
      warn('Unable to verify this file. Run the isolated check on Linux.')
    } finally {
      wait(false)
    }
  }
  return (
    <section className="panel pad col restore-tools">
      <h2>
        <Archive />
        Restore
      </h2>
      <div role="group" className="tabs" aria-label="Backup type">
        {(['volume', 'configuration', 'offline'] as const).map((value) => (
          <button
            key={value}
            className={kind === value ? 'active' : ''}
            aria-pressed={kind === value}
            disabled={busy}
            onClick={() => {
              if (kind === value) return
              pick(value)
              warn('')
              record(undefined)
              verified(false)
              enter('')
              select(undefined)
            }}
          >
            {value === 'volume'
              ? 'Volume data'
              : value === 'configuration'
                ? 'Configuration (S3)'
                : 'Offline backup'}
          </button>
        ))}
      </div>
      {volume ? (
        <p className="muted">
          A volume archive contains the files from one local Docker volume. It excludes bind mounts and server
          settings. Verify application consistency separately, especially for databases.
        </p>
      ) : kind === 'configuration' ? (
        <p className="muted">
          An S3 configuration archive covers accounts, teams, policies, schedules and saved deployment
          definitions. Download it with a trusted recovery account. It excludes the installation key, Docker
          CLI credentials, Git checkouts, audit history, local and S3 backup schedules and volume data.
        </p>
      ) : (
        <p className="muted">
          An offline archive covers regular files from the Zentauri data directory, including accounts, audit
          history, deployment records, local archives and any credentials stored there. Back up the
          installation key, external secrets, bind mounts and Docker volumes separately.
        </p>
      )}
      {kind !== 'offline' && !demo && (
        <div className="row tools">
          <button disabled={busy} onClick={checkStatus}>
            <RefreshCw />
            Check backup status
          </button>
          {status && <small role="status">{status}</small>}
        </div>
      )}
      {volume ? (
        <>
          <p>
            Pick the right archive and confirm an unused volume name. Zentauri checks the archive size and
            checksum before creating the new volume. Inspect the restored files and test the application
            before reconnecting a workload.
          </p>
          {canRestore ? (
            <div>
              <a className="link" href="#/volumes/backups">
                Open volume backups →
              </a>
            </div>
          ) : (
            <small>
              Volume restores require a connected environment with changes enabled and no Git-only or Compose
              restriction.
            </small>
          )}
        </>
      ) : (
        <div key={kind} className="col">
          <small>
            Use a trusted SHA-256 checksum obtained independently. A matching checksum confirms the bytes
            only. The isolated check below also verifies the archive structure and administrator record.
          </small>
          <div className="tool-grid">
            <label>
              Expected SHA-256
              <input
                value={digest}
                onChange={(e) => {
                  enter(e.target.value)
                  verified(false)
                  warn('')
                }}
                disabled={busy}
                placeholder="64 hexadecimal characters"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <label>
              Archive for local verification
              <input
                type="file"
                accept=".gz,.tgz"
                disabled={busy}
                onChange={(e) => {
                  select(e.target.files?.[0])
                  verified(false)
                  warn('')
                }}
              />
            </label>
          </div>
          <div className="row tools">
            <button
              onClick={compare}
              disabled={busy || !file || !validHash || file.size > maxLocal || !crypto.subtle}
            >
              Verify checksum
            </button>
            <small>
              The file stays in your browser. For files over 128 MiB or browsers without Web Crypto, use the
              Linux check.
            </small>
          </div>
          {match && (
            <div className="notice" role="status">
              Checksum verified for {file?.name}. Continue with a test restore.
            </div>
          )}
          <details>
            <summary>Test a restore in a private directory</summary>
            <div className="col">
              <small>
                Run from the project directory on Linux with Python 3.11 or newer. Replace the sample path and
                checksum. Keep the archive outside the live installation and allow space beside it for the
                uncompressed data. The tool verifies the digest, restores to a fresh private directory and
                removes its test copy.
              </small>
              <div className="row spread">
                <code>{check}</code>
                <CopyText text={check} />
              </div>
              <small>
                Once verified, restore the same trusted archive to a new directory with scripts/backup.py.
                Keep the current data intact. Start the recovered instance with ZENTAURI_MAINTENANCE=1 to
                review users, deployments and automation before switching over. Follow docs/backup.md for the
                full procedure.
              </small>
            </div>
          </details>
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </section>
  )
}
