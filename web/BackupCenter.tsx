import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Archive,
  ArrowUpRight,
  CalendarClock,
  Cloud,
  Download,
  HardDrive,
  KeyRound,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { ConfigBackup, Restore } from './ConfigBackup'
import { bytes, formatDate, type Session } from './model'
import type { Call, Open } from './Resources'
import { IconButton, Loading } from './ui'
import { deferStackNavigation, useStackNavigation } from './stackNavigation'
import { RecoveryPoints } from './RecoveryPoints'
import { ArchiveCenter } from './ArchiveCenter'
import './backup-center.css'
type Props = { call: Call; open: Open; context: string; readOnly: boolean; session?: Session }
type ArchiveItem = { id: string; size: number; time: number }
type Schedule = { hours: number; keep: number; last: number; next: number; failed: boolean }
type Data = { encrypted: boolean; schedule: Schedule; archives: ArchiveItem[] }
const tabs = ['Local snapshots', 'Portable backup', 'S3 uploads', 'Recovery'] as const
const maxUpload = 40 * 1024 * 1024
function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}
function password(f: FormData) {
  const pass = String(f.get('passphrase') || '')
  const encoded = new TextEncoder().encode(pass)
  if (pass.includes('\0') || encoded.length < 12 || encoded.length > 256)
    throw Error('Use 12 to 256 UTF-8 bytes for the passphrase.')
  return { pass, encoded }
}
async function unlock(f: FormData) {
  const { encoded } = password(f)
  const file = f.get('file')
  if (!(file instanceof File) || !file.size || file.size + encoded.length + 1 > maxUpload)
    throw Error('Choose a .ztb file under 40 MiB.')
  const body = new Blob([encoded, new Uint8Array([0]), file], { type: 'application/octet-stream' })
  encoded.fill(0)
  const response = await fetch('/api/backup/unlock', {
    method: 'POST',
    headers: { 'X-Zentauri': '1' },
    body,
    cache: 'no-store',
    redirect: 'error',
    credentials: 'same-origin',
  })
  if (response.status === 401) window.dispatchEvent(new Event('session-ended'))
  if (!response.ok)
    throw Error((await response.json().catch(() => ({}))).error || 'Could not unlock this backup.')
  if (response.headers.get('Content-Type') !== 'application/gzip')
    throw Error('Unexpected response type. Verify the server address.')
  const archive = await response.blob()
  const [a, b] = new Uint8Array(await archive.slice(0, 2).arrayBuffer())
  if (a !== 31 || b !== 139) throw Error('The decrypted file is not a gzip archive.')
  return archive
}
function date(value: number) {
  return value ? formatDate(value) : '—'
}
export function BackupCenter(props: Props) {
  const [view, select] = useState<'points' | 'configuration' | 'archives'>('points')
  const available =
    props.context === 'default' &&
    props.session?.packaged &&
    !props.session.gitOnly &&
    !props.session.restricted &&
    !props.readOnly
  if (!available) return <Configuration {...props} />
  return (
    <div className="backup-center col">
      <div className="tabs" role="group" aria-label="Backup type">
        <button
          className={view === 'points' ? 'active' : ''}
          aria-pressed={view === 'points'}
          onClick={() => {
            if (!deferStackNavigation(() => select('points'))) select('points')
          }}
        >
          Recovery points
        </button>
        <button
          className={view === 'archives' ? 'active' : ''}
          aria-pressed={view === 'archives'}
          onClick={() => {
            if (!deferStackNavigation(() => select('archives'))) select('archives')
          }}
        >
          Incremental archives
        </button>
        <button
          className={view === 'configuration' ? 'active' : ''}
          aria-pressed={view === 'configuration'}
          onClick={() => select('configuration')}
        >
          Configuration
        </button>
      </div>
      {view === 'configuration' ? (
        <Configuration {...props} />
      ) : view === 'archives' ? (
        <ArchiveCenter call={props.call} />
      ) : (
        <RecoveryPoints call={props.call} />
      )}
    </div>
  )
}

function Configuration({ call, context, readOnly, session }: Props) {
  const [active, show] = useState<(typeof tabs)[number]>(tabs[0]),
    [data, set] = useState<Data>(),
    [version, reload] = useState(0)
  const [id, select] = useState(''),
    [busy, wait] = useState(''),
    [error, warn] = useState(''),
    [message, say] = useState('')
  const [query, filter] = useState(''),
    [loading, pending] = useState(true)
  const ref = useRef(call)
  ref.current = call
  const [dirty, mark] = useState(false)
  const navigation = useStackNavigation(!!busy || dirty, !!busy, {
    title: busy ? 'Backup in progress' : 'Discard backup settings?',
    message: busy
      ? 'Keep this page open until the server responds.'
      : 'Leaving clears this form and any unsaved settings.',
  })
  useEffect(() => {
    let mounted = true
    pending(true)
    void ref
      .current<Data>('studio.status')
      .then((v) => {
        if (mounted) set(v)
      })
      .catch((e) => {
        if (mounted) warn(e.message)
      })
      .finally(() => {
        if (mounted) pending(false)
      })
    return () => {
      mounted = false
    }
  }, [version, context])
  const disabled = readOnly || !!busy || loading
  const plan = data?.schedule
  const archives = data?.archives || []
  const selected = archives.find((a) => a.id === id)
  function switchTo(tab: typeof active, archive = '') {
    if (busy || (dirty && !window.confirm('Discard unsaved backup settings?'))) return
    navigation.leave()
    mark(false)
    warn('')
    say('')
    select(archive)
    show(tab)
  }
  async function run(label: string, task: () => Promise<string>, form?: HTMLFormElement, refresh = false) {
    if (disabled) return
    wait(label)
    warn('')
    say('')
    try {
      say(await task())
      if (form) form.reset()
      mark(false)
      if (refresh) reload((v) => v + 1)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      wait('')
    }
  }
  function exportFile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget,
      fields = new FormData(form)
    void run(
      'Protecting backup',
      async () => {
        const { pass } = password(fields)
        if (pass !== fields.get('repeat')) throw Error('The two passphrases do not match.')
        if (id && !selected) throw Error('Select an available snapshot.')
        const { data: encoded } = await call<{ data: string }>('studio.export', { id, passphrase: pass })
        const binary = atob(encoded),
          file = new Uint8Array(binary.length)
        for (let i = 0; i < binary.length; i++) file[i] = binary.charCodeAt(i)
        const stamp = selected?.time || Math.floor(Date.now() / 1000)
        save(new Blob([file], { type: 'application/octet-stream' }), 'zentauri-' + stamp + '.ztb')
        return 'Protected download started. Keep the passphrase and installation key separate from this file.'
      },
      form,
    )
  }
  function verify(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget,
      fields = new FormData(form)
    void run(
      'Verifying backup',
      async () => {
        const archive = await unlock(fields)
        const download = !!fields.get('download')
        if (download) save(archive, 'zentauri-config.tar.gz')
        return (
          'Authenticated and decrypted ' +
          bytes(archive.size) +
          '. ' +
          (download
            ? 'Download started. Store the archive in a private location.'
            : 'No file saved. Use an isolated restore to test the contents.')
        )
      },
      form,
    )
  }
  const showStorage = !readOnly && !session?.gitOnly && !session?.restricted && !!context
  const visible = archives.filter((a) =>
    [a.id, date(a.time)].some((v) => v.toLowerCase().includes(query.trim().toLowerCase())),
  )
  return (
    <div className="backup-center col">
      <section className="panel pad col">
        <div className="row spread tools">
          <h2 className="row">
            <ShieldCheck />
            Configuration protection
          </h2>
          <div className="row">
            {data && (
              <span className={'pill ' + (data.encrypted ? 'good' : '')}>
                {data.encrypted ? 'Installation key loaded' : 'No installation key'}
              </span>
            )}
            <IconButton
              label="Refresh backup status"
              disabled={loading || !!busy || dirty}
              onClick={() => {
                warn('')
                say('')
                reload((v) => v + 1)
              }}
            >
              <RefreshCw className={loading ? 'spin' : ''} />
            </IconButton>
          </div>
        </div>
        <small>
          Snapshots cover this Zentauri installation across environments. Docker volume data, bind mounts and
          external credentials need separate backups.
        </small>
        {data && plan && (
          <div className="backup-facts">
            <div>
              <small>Latest local snapshot</small>
              <strong>{plan.last ? date(plan.last) : 'None yet'}</strong>
            </div>
            <div>
              <small>Local retention</small>
              <strong>
                {archives.length} of {plan.keep} · {bytes(archives.reduce((sum, a) => a.size + sum, 0))}
              </strong>
            </div>
            <div>
              <small>Next local snapshot</small>
              <strong>{readOnly ? 'Paused' : plan.hours ? date(plan.next) : 'Manual only'}</strong>
            </div>
          </div>
        )}
        {plan?.failed && (
          <div className="error">
            The latest scheduled local backup failed. Check free space, key configuration and the audit log.
          </div>
        )}
        {readOnly && <div className="notice">Read-only mode. Backup changes and decryption are paused.</div>}
        <div className="row tools spread">
          <div className="tabs" role="group" aria-label="Backup location">
            {tabs.map((t) => (
              <button
                type="button"
                key={t}
                aria-pressed={t === active}
                disabled={!!busy}
                className={t === active ? 'active' : ''}
                onClick={() => {
                  if (t !== active) switchTo(t)
                }}
              >
                {t}
              </button>
            ))}
          </div>
          {showStorage && (
            <a className="link row" href="#/volumes/backups">
              Volume backups <ArrowUpRight />
            </a>
          )}
        </div>
      </section>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {(busy || message) && (
        <div className="notice" role="status">
          {busy ? busy + '…' : message}
        </div>
      )}
      {loading && !data && <Loading />}
      {active === tabs[0] && plan && data && (
        <>
          <section className="panel pad col">
            <div className="row tools spread">
              <h2 className="row">
                <CalendarClock />
                Local schedule
              </h2>
              <span className="pill">{plan.hours ? 'Every ' + plan.hours + 'h' : 'Off'}</span>
            </div>
            {!data.encrypted ? (
              <div className="notice">
                Set ZENTAURI_KEY_FILE to retain encrypted snapshots on the server. You can still{' '}
                <button type="button" onClick={() => switchTo(tabs[1])}>
                  download a protected backup
                </button>
                .
              </div>
            ) : (
              <>
                <small>
                  Older snapshots beyond the retention count are removed after the next successful local
                  capture, including manual captures.
                </small>
                <form
                  key={version}
                  className="backup-fields"
                  onChange={() => mark(true)}
                  onSubmit={(e) => {
                    e.preventDefault()
                    const f = new FormData(e.currentTarget),
                      hours = Number(f.get('hours')),
                      keep = Number(f.get('keep'))
                    if (
                      archives.length >= keep &&
                      keep < plan.keep &&
                      !window.confirm(
                        'Keep only the latest ' + keep + ' snapshots after the next successful capture?',
                      )
                    )
                      return
                    void run(
                      'Saving schedule',
                      async () => {
                        await call('studio.schedule', { hours, keep })
                        return hours ? 'Local schedule saved.' : 'Scheduled local backups paused.'
                      },
                      undefined,
                      true,
                    )
                  }}
                >
                  <label>
                    Interval in hours · 0 to pause
                    <input
                      name="hours"
                      type="number"
                      disabled={disabled}
                      min="0"
                      max="720"
                      defaultValue={plan.hours}
                      required
                    />
                  </label>
                  <label>
                    Snapshots to keep
                    <input
                      name="keep"
                      type="number"
                      disabled={disabled}
                      min="1"
                      max="90"
                      defaultValue={plan.keep}
                      required
                    />
                  </label>
                  <div className="row tools">
                    <button disabled={disabled}>Save schedule</button>
                    <button
                      type="button"
                      className="primary"
                      disabled={disabled || dirty}
                      onClick={() =>
                        void run(
                          'Saving encrypted snapshot',
                          async () => {
                            await call('studio.backup')
                            return 'Encrypted snapshot saved on the server.'
                          },
                          undefined,
                          true,
                        )
                      }
                    >
                      <Archive />
                      Back up now
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>
          <section className="panel pad col">
            <div className="row tools spread">
              <h2 className="row">
                <HardDrive />
                Local snapshots
              </h2>
              <input
                aria-label="Search local snapshots"
                type="search"
                value={query}
                onChange={(e) => filter(e.target.value)}
                placeholder="Find date or file"
              />
            </div>
            {visible.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Captured</th>
                      <th>Encrypted file</th>
                      <th>Size</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((a) => (
                      <tr key={a.id}>
                        <td>{date(a.time)}</td>
                        <td>
                          <code>{a.id}</code>
                        </td>
                        <td>{bytes(a.size)}</td>
                        <td>
                          <button
                            disabled={disabled || !data.encrypted}
                            onClick={() => switchTo(tabs[1], a.id)}
                          >
                            <Download />
                            Export
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <small>
                {query
                  ? 'No matching snapshots.'
                  : 'No local snapshots yet. Save a snapshot or enable a schedule above.'}
              </small>
            )}
            <small>Local copies share the server’s failure domain. Keep a separate copy off the host.</small>
          </section>
        </>
      )}
      {active === tabs[1] && (
        <>
          <div className="notice">
            Use a trusted HTTPS connection. Passphrases are sent to this server for encryption or decryption.
            Keep the original installation key for any encrypted records inside the archive.
          </div>
          <div className="backup-pair">
            <form className="panel pad col" onSubmit={exportFile} onChange={() => mark(true)}>
              <h2 className="row">
                <LockKeyhole />
                Download protected backup
              </h2>
              <label>
                Configuration source
                <select disabled={disabled} value={id} onChange={(e) => select(e.target.value)}>
                  <option value="">Capture current configuration</option>
                  {id && !selected && <option value={id}>Snapshot unavailable</option>}
                  {archives.map((a) => (
                    <option key={a.id} value={a.id}>
                      {date(a.time)} · {bytes(a.size)} · {a.id.slice(-10, -4)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Backup passphrase
                <input
                  type="password"
                  autoComplete="new-password"
                  name="passphrase"
                  disabled={disabled}
                  required
                />
              </label>
              <label>
                Confirm passphrase
                <input
                  type="password"
                  autoComplete="new-password"
                  name="repeat"
                  disabled={disabled}
                  required
                />
              </label>
              <small>Use 12 to 256 UTF-8 bytes. Lost passphrases cannot be recovered.</small>
              <div>
                <button className="primary" disabled={disabled || (!!id && !selected)}>
                  <Download />
                  Download .ztb
                </button>
              </div>
            </form>
            <form className="panel pad col" onSubmit={verify} onChange={() => mark(true)}>
              <h2 className="row">
                <KeyRound />
                Test or unlock a backup
              </h2>
              <small>
                Choose a trusted .ztb under 40 MiB. This checks decryption without restoring files or changing
                the running installation.
              </small>
              <label>
                Protected file
                <input type="file" name="file" accept=".ztb" disabled={disabled} required />
              </label>
              <label>
                Backup passphrase
                <input type="password" autoComplete="off" name="passphrase" disabled={disabled} required />
              </label>
              <label className="check">
                <input type="checkbox" name="download" disabled={disabled} />
                Download decrypted .tar.gz after verification
              </label>
              <small>
                The decrypted archive can contain credentials. Test mode receives it in browser memory and
                skips saving it to disk.
              </small>
              <div>
                <button disabled={disabled}>
                  <ShieldCheck />
                  Verify and unlock
                </button>
              </div>
            </form>
          </div>
        </>
      )}
      {active === tabs[2] && (
        <>
          <div className="notice row">
            <Cloud />
            Use a private S3 bucket with server-side encryption, limited write permissions and separate
            recovery credentials.
          </div>
          <ConfigBackup call={call} maintenance={readOnly} demo={false} />
        </>
      )}
      {active === tabs[3] && (
        <>
          <section className="panel pad col">
            <h2 className="row">
              <Archive />
              Recovery checklist
            </h2>
            <ol>
              <li>Unlock a trusted portable backup or obtain a verified S3 configuration archive.</li>
              <li>
                Restore into an unused private directory. Supply the original installation key and any
                separate identity, registry and Git credentials.
              </li>
              <li>
                Start the isolated copy in maintenance mode. Review policies, users, schedules and webhooks
                before reconnecting Docker.
              </li>
            </ol>
            <div className="row tools">
              <button onClick={() => switchTo(tabs[1])}>Unlock a backup</button>
              {showStorage && (
                <a href="#/volumes/backups" className="link">
                  Restore a volume
                </a>
              )}
            </div>
          </section>
          {session && <Restore session={session} call={call} demo={false} />}
        </>
      )}
      {navigation.confirmation}
    </div>
  )
}
