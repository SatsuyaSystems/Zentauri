import { useEffect, useState } from 'react'
import { CloudDownload, RefreshCw } from 'lucide-react'
import type { Call } from './Resources'

type Release = { target: string; digest: string; available: boolean }
type Job = { phase: string; previous: string; target: string; backup?: string }
type State = { current: string; enabled: boolean; release?: Release; job?: Job }

const progress: Record<string, string> = {
  starting: 'Preparing the update',
  pulling: 'Downloading and verifying the image',
  stopping: 'Stopping the controller',
  backup: 'Saving a controller backup',
  replacing: 'Replacing the controller',
  checking: 'Checking the new controller',
  reverting: 'Restarting the previous controller',
}
function outcome(job: Job) {
  switch (job.phase) {
    case 'complete':
      return 'Updated to ' + job.target + '.'
    case 'cleanup-needed':
      return 'Update complete. Check for a stopped previous controller on the host.'
    case 'reverted':
      return 'Update failed. Version ' + job.previous + ' is running again.'
    case 'failed':
      return 'Update failed before replacement. Check disk space and registry access.'
    default:
      return 'Update interrupted. Check the controller and backup on the Docker host.'
  }
}

export function ControllerUpdate({ call }: { call: Call }) {
  const [state, set] = useState<State>()
  const [busy, work] = useState('')
  const [error, fail] = useState('')
  const [review, confirm] = useState(false)
  const job = state?.job
  const active = job && progress[job.phase]
  const release = state?.release
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const next = await call<State>('controller.status')
        if (disposed) return
        set(next)
        fail('')
        if (!next.job || !progress[next.job.phase]) return
      } catch (e) {
        if (disposed) return
        fail(
          active
            ? 'Waiting for Zentauri to restart. This page will reconnect automatically.'
            : (e as Error).message,
        )
        if (!active) return
      }
      timer = setTimeout(read, 3000)
    }
    if (!state || active) void read()
    return () => {
      disposed = true
      clearTimeout(timer)
    }
  }, [call, active, !!state])

  async function run(install = false) {
    work(install ? 'Starting…' : 'Checking…')
    fail('')
    confirm(false)
    try {
      set(
        install && release
          ? await call<State>('controller.install', { target: release.target, digest: release.digest })
          : await call<State>('controller.check'),
      )
    } catch (e) {
      fail((e as Error).message)
      set((s) => s && { ...s, release: undefined })
    } finally {
      work('')
    }
  }
  return (
    <section className="panel controller-release" aria-label="Zentauri updates">
      <div className="update-row">
        <CloudDownload size={19} />
        <h2>Zentauri {state?.current}</h2>
        {state && (
          <span className="muted">
            {state.enabled ? 'Stable · GitHub Container Registry' : 'Local build · Update with Compose'}
          </span>
        )}
        {state?.enabled && !active && (
          <button className="push" disabled={!!busy} onClick={() => void run()}>
            <RefreshCw />
            {busy || 'Check for updates'}
          </button>
        )}
        {state && !state.enabled && (
          <a className="action-link push" href="#/docs/updates">
            Update guide
          </a>
        )}
      </div>
      <div role="status">
        {error ||
          (active
            ? active + '…'
            : release
              ? release.available
                ? 'Version ' + release.target + ' is available.'
                : 'No newer stable release.'
              : job
                ? outcome(job)
                : '')}
      </div>
      {job?.backup && !release && (
        <small>
          Last controller backup · <code>/srv/zentauri/controller-updates/{job.backup}</code>
        </small>
      )}
      {release?.available &&
        !busy &&
        (review ? (
          <div className="release-review">
            <code>ghcr.io/satsuyasystems/zentauri@{release.digest}</code>
            <p>
              Zentauri will restart after downloading the image. Finish other operations first. The updater
              saves an offline controller backup. Keep your installation key and workload backups separately.
              If startup fails, it tries to restart the previous container.
            </p>
            <div className="update-row">
              <button onClick={() => confirm(false)}>Cancel</button>
              <button className="primary" onClick={() => void run(true)}>
                Install {release.target} and restart
              </button>
            </div>
          </div>
        ) : (
          <button onClick={() => confirm(true)}>Review update</button>
        ))}
      {job?.phase === 'complete' && !release && (
        <button onClick={() => location.reload()}>Reload interface</button>
      )}
    </section>
  )
}
