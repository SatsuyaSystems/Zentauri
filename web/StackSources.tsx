import { useState } from 'react'
import { GitBranch, Link2, Search } from 'lucide-react'
import type { Call } from './Resources'
import { formatDate, type Deployment } from './model'

type Remote = {
  refs: { name: string; tag: boolean; commit: string; ambiguous: boolean }[]
  authenticated: boolean
}
type Source = Deployment & {
  tag?: boolean
  webhookEnabled?: boolean
  deployedCommit?: string
  lastChecked?: number
}

function useRefs(call: Call, url: string, credential?:string, name?:string) {
  const key=JSON.stringify([url,credential,name])
  const [checking, setChecking] = useState(false)
  const [data, setData] = useState<{ url: string; remote?: Remote; error?: string }>()
  async function check() {
    setChecking(true)
    setData(undefined)
    try {
      const remote = await call<Remote>('deploy.refs', { repository: url.trim(),credential,name,useSaved:!!name })
      setData({ url:key, remote })
    } catch (error) {
      setData({ url:key, error: (error as Error).message })
    } finally {
      setChecking(false)
    }
  }
  return { checking, check, ...(data?.url === key ? data : {}) }
}

export function GitCheck({
  call,
  url,
  credential,
  busy,
  patch,
  branchesOnly,
  tag,
}: {
  call: Call
  url: string
  credential?:string
  busy: boolean
  patch: (change: { tag: boolean; branch?: string }) => void
  branchesOnly?: boolean
  tag: boolean
}) {
  const { checking, check, error, remote } = useRefs(call, url,credential)
  return (
    <>
      <div className="row stack-wrap">
        <button type="button" disabled={busy || checking || !url.trim()} onClick={check}>
          <Link2 />
          {checking ? 'Checking…' : 'Check connection'}
        </button>
        {!branchesOnly && (
          <label className="check">
            <input
              type="checkbox"
              checked={tag}
              disabled={busy}
              onChange={(e) => patch({ tag: e.target.checked })}
            />
            Use a Git tag
          </label>
        )}
        {remote && (
          <span className="pill good">
            {remote.authenticated ? 'Connected with credentials' : 'Connected'}
          </span>
        )}
      </div>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {remote && (
        <label>
          Available references
          <select
            value=""
            disabled={busy}
            onChange={(e) => {
              const ref = remote.refs[Number(e.target.value)]
              if (ref) patch({ tag: ref.tag, branch: ref.name })
            }}
          >
            <option value="" disabled>
              Choose a branch{branchesOnly ? '' : ' or tag'}
            </option>
            {remote.refs.map(
              (r, i) =>
                !r.ambiguous &&
                (!branchesOnly || !r.tag) && (
                  <option key={i} value={i}>
                    {r.tag ? 'Tag' : 'Branch'} · {r.name} · {r.commit.slice(0, 10)}
                  </option>
                ),
            )}
          </select>
          <span className="muted">
            Only supported, unambiguous references are listed. Submodules are skipped.
          </span>
        </label>
      )}
    </>
  )
}

function SourceCard({ source: s, call, disabled }: { source: Source; call: Call; disabled: boolean }) {
  const { checking, check, error, remote } = useRefs(call, s.repository,undefined,s.name)
  const latest = remote?.refs.find((r) => r.name === s.branch && r.tag === !!s.tag && !r.ambiguous)
  return (
    <section className="panel stack-section col">
      <div className="row stack-wrap spread">
        <h2>
          <GitBranch />
          {s.displayName || s.name}
        </h2>
        <a className="link" href={'#/stacks/view/' + encodeURIComponent(s.name)}>
          Open stack
        </a>
      </div>
      <p className="muted">{s.repository}</p>
      <dl className="stack-facts">
        <dt>{s.tag ? 'Tag' : 'Branch'}</dt>
        <dd>{s.branch}</dd>
        <dt>Deployed</dt>
        <dd>
          <code>{s.deployedCommit?.slice(0, 12) || s.revision || '—'}</code>
        </dd>
        <dt>Remote</dt>
        <dd>
          {remote ? (
            latest ? (
              <>
                <code>{latest.commit.slice(0, 12)}</code> ·{' '}
                {latest.commit === s.deployedCommit ? 'Current' : 'Different'}
              </>
            ) : (
              'Reference unavailable'
            )
          ) : (
            'Unchecked'
          )}
        </dd>
        <dt>Polling</dt>
        <dd>{s.interval ? 'Every ' + s.interval + ' min' : 'Off'}</dd>
        <dt>Last sync check</dt>
        <dd>{formatDate(s.lastChecked || 0)}</dd>
        <dt>Webhook</dt>
        <dd>{s.webhookEnabled ? 'Active' : 'Off'}</dd>
      </dl>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <div className="row stack-wrap spread">
        <button type="button" onClick={check} disabled={disabled || checking}>
          <Link2 />
          {checking ? 'Checking…' : 'Check connection'}
        </button>
        <a className="link" href={'#/stacks/deploy/' + encodeURIComponent(s.name)}>
          Configure
        </a>
      </div>
    </section>
  )
}

export function GitSources({
  call,
  projects,
  disabled,
}: {
  call: Call
  projects: Source[]
  disabled: boolean
}) {
  const [query, filter] = useState('')
  const rows = projects.filter(
    (p) =>
      p.source === 'git' &&
      [p.name, p.displayName, p.repository, p.branch]
        .join(' ')
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  )
  return (
    <div className="col">
      <section className="panel stack-section col">
        <h2>
          <Search /> Git sources
        </h2>
        <input
          type="search"
          aria-label="Search Git sources"
          placeholder="Search stack, repository or reference"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <p className="muted">
          Check a repository to compare its current revision with the last deployed commit. Credentials stay
          on the server. Configure polling and webhooks inside each deployment.
        </p>
      </section>
      <div className="stack-source-grid">
        {rows.map((p) => (
          <SourceCard key={p.name + p.repository} call={call} source={p} disabled={disabled} />
        ))}
      </div>
      {!rows.length && (
        <div className="notice">
          {query
            ? 'No matching sources.'
            : 'No Git deployments in this environment. Choose Configuration and Git repository to create one.'}
        </div>
      )}
    </div>
  )
}
