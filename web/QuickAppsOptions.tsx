import { Compatibility } from './AppProTools'
import { tr } from './locale'
import { useState } from 'react'
import { ExternalLink, Globe, ScrollText, Save } from 'lucide-react'
import type { Snapshot } from './model'
import type { Call } from './Resources'
import { extendedRecipe, type BuiltIn } from './stackCatalog'
import { installedTemplate, type Installation } from './quickInstall'
import { databaseTargets, proxyPlan, type ProxyState, type DatabaseSettings } from './quickConnections'

const links: Record<string, string> = {
  Nginx: 'https://nginx.org/en/CHANGES',
  Grafana: 'https://github.com/grafana/grafana/releases',
  Ollama: 'https://github.com/ollama/ollama/releases',
  'Uptime Kuma': 'https://github.com/louislam/uptime-kuma/releases',
  PostgreSQL: 'https://www.postgresql.org/docs/release/',
  MariaDB: 'https://mariadb.com/docs/release-notes',
  MongoDB: 'https://www.mongodb.com/docs/manual/release-notes/',
  Redis: 'https://github.com/redis/redis/releases',
  Valkey: 'https://github.com/valkey-io/valkey/releases',
  Jellyfin: 'https://github.com/jellyfin/jellyfin/releases',
  Immich: 'https://github.com/immich-app/immich/releases',
  'Home Assistant': 'https://www.home-assistant.io/blog/categories/release-notes/',
  Nextcloud: 'https://nextcloud.com/changelog/',
  Vaultwarden: 'https://github.com/dani-garcia/vaultwarden/releases',
}
export function releaseLink(name: string) {
  const item = extendedRecipe(name)
  return item?.changelog || (item ? 'https://github.com/' + item.project + '/releases' : links[name])
}
export function DatabaseChoice({
  app,
  data,
  value,
  change,
}: {
  app: BuiltIn
  data: Snapshot
  value?: DatabaseSettings
  change: (v?: DatabaseSettings) => void
}) {
  const targets = databaseTargets(app, data)
  const engine = ['Gitea', 'Grafana'].includes(app.name) ? 'PostgreSQL' : 'MySQL or MariaDB'
  return (
    <section className="qa-section">
      <label>
        Database
        <select
          value={value?.target || ''}
          onChange={(e) =>
            change(e.target.value ? { target: e.target.value, name: '', user: '', password: '' } : undefined)
          }
        >
          <option value="">
            {engine === 'PostgreSQL' ? 'Built-in SQLite' : 'Dedicated MariaDB service'}
          </option>
          {targets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.host} · {t.network}
            </option>
          ))}
        </select>
      </label>
      {value ? (
        <>
          <p>
            {tr(
              'Prepare an empty database and a dedicated user with access to it on the existing ' +
                engine +
                ' service.',
            )}{' '}
            The app joins the selected Docker network. Other containers there can reach it. Review the
            external network in the stack editor.
          </p>
          <div className="form-grid">
            {(['name', 'user', 'password'] as const).map((key) => (
              <label key={key}>
                {tr('Database ' + key)}
                <input
                  required
                  type={key === 'password' ? 'password' : 'text'}
                  autoComplete={key === 'password' ? 'new-password' : 'off'}
                  value={value[key]}
                  onChange={(e) => change({ ...value, [key]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <small>
            The password goes into the stack’s private environment file. Back up the shared database
            separately. Full removal is unavailable.
          </small>
        </>
      ) : (
        <p>
          {targets.length
            ? 'Choose a running database above to share an existing Docker network.'
            : tr('No running ' + engine + ' instance found on a user-defined network.')}
        </p>
      )}
    </section>
  )
}

type OptionProps = { call: Call; entry: Installation; data: Snapshot; target?: string; saved: () => void }
export function AppOptions({ call, entry, data, target, saved }: OptionProps) {
  const [tab, open] = useState('')
  const [loading, work] = useState(false)
  const [issue, warn] = useState('')
  const [notice, report] = useState('')
  const [template, name] = useState(entry.name + '-template')
  const [notes, show] = useState<{ tag: string; body: string; project: string }>()
  const [state, load] = useState<ProxyState>()
  const [label, rename] = useState(entry.name.replaceAll('_', '-').slice(0, 32))
  const [user, login] = useState('viewer')
  const [password, secret] = useState('')
  const [agreed, agree] = useState(false)
  async function run(task: () => Promise<void>) {
    if (loading) return
    work(true)
    warn('')
    report('')
    try {
      await task()
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  async function toggle(next: string) {
    warn('')
    report('')
    secret('')
    agree(false)
    open(tab === next ? '' : next)
    if (tab !== next && next === 'proxy') {
      load(undefined)
      await run(async () => load(await call<ProxyState>('sites.status')))
    }
  }
  const endpoint = state ? 'https://' + label + '.home.arpa:' + state.port : ''
  return (
    <section className="qa-extra">
      <div className="qa-shortcuts">
        <button
          className="action-link"
          disabled={loading}
          aria-expanded={tab === 'notes'}
          onClick={() => toggle('notes')}
        >
          <ScrollText />
          Release notes
        </button>
        <button
          className="action-link"
          disabled={loading}
          aria-expanded={tab === 'template'}
          onClick={() => toggle('template')}
        >
          <Save />
          Save as template
        </button>
        <button
          type="button"
          className="action-link"
          disabled={loading}
          aria-expanded={tab === 'compatibility'}
          onClick={() => toggle('compatibility')}
        >
          Check compatibility
        </button>
        {target && (
          <button
            className="action-link"
            disabled={loading}
            aria-expanded={tab === 'proxy'}
            onClick={() => toggle('proxy')}
          >
            <Globe />
            Set up proxy
          </button>
        )}
      </div>
      {tab && (
        <div className="qa-extra-body">
          {tab === 'compatibility' && <Compatibility entry={entry} data={data} />}
          {tab === 'notes' && (
            <>
              <p>
                Installed reference <code>{entry.image}</code>. Compare upstream release notes with this image
                before upgrading. Registry tags and upstream versions can differ.
              </p>
              <div className="qa-fields">
                <button
                  disabled={loading}
                  onClick={() =>
                    run(async () =>
                      show(await call('deploy.catalog', { action: 'changelog', app: entry.app })),
                    )
                  }
                >
                  Load latest notes from GitHub
                </button>
                <a
                  className="action-link"
                  href={releaseLink(entry.app)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Upstream changelog <ExternalLink />
                </a>
              </div>
              {notes && (
                <>
                  <strong>
                    {notes.project} · {notes.tag}
                  </strong>
                  <pre>{notes.body || tr('See the upstream changelog for details.')}</pre>
                </>
              )}
            </>
          )}
          {tab === 'template' && (
            <>
              <p>
                Share the saved image tag, restart policy, resource limits and storage type. Each reuse gets
                fresh local access, credentials and dedicated storage. Custom files, variable values and
                shared database settings are excluded.
              </p>
              <div className="qa-fields">
                <label>
                  New template name
                  <input value={template} maxLength={63} onChange={(e) => name(e.target.value)} />
                </label>
                <button
                  disabled={loading || !template}
                  onClick={() =>
                    run(async () => {
                      await call('deploy.templateSave', {
                        name: template,
                        yaml: installedTemplate(entry, data),
                        overrides: [],
                        description: 'App preset for ' + entry.app,
                      })
                      report('Saved ' + template + ' in Shared templates.')
                      saved()
                    })
                  }
                >
                  Save preset
                </button>
              </div>
            </>
          )}
          {tab === 'proxy' &&
            target &&
            state &&
            (state.available && state.targets.some((t) => t.id === target) ? (
              <>
                <p>
                  Review the HTTPS address and require a separate proxy login. Complete initial app setup
                  first. Existing routes and DNS settings are preserved.
                </p>
                <div className="form-grid">
                  <label>
                    App label
                    <input
                      value={label}
                      maxLength={32}
                      onChange={(e) => {
                        rename(e.target.value)
                        agree(false)
                      }}
                    />
                  </label>
                  <label>
                    Proxy user
                    <input
                      value={user}
                      autoComplete="off"
                      maxLength={48}
                      onChange={(e) => {
                        login(e.target.value)
                        agree(false)
                      }}
                    />
                  </label>
                  <label>
                    Proxy password
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={password}
                      minLength={12}
                      maxLength={128}
                      placeholder="At least 12 characters"
                      onChange={(e) => {
                        secret(e.target.value)
                        agree(false)
                      }}
                    />
                  </label>
                </div>
                <code>
                  {endpoint} → {state.targets.find((t) => t.id === target)?.name} · TCP{' '}
                  {state.targets.find((t) => t.id === target)?.port}
                </code>
                <p>
                  {state.enabled ? 'App proxy is enabled.' : 'Saving will enable App proxy.'}{' '}
                  {state.dns ? 'Local DNS is enabled.' : 'Configure a local DNS record for this hostname.'}
                </p>
                <label className="check">
                  <input type="checkbox" checked={agreed} onChange={(e) => agree(e.target.checked)} />
                  Allow access from the trusted network through this proxy
                </label>
                <button
                  className="primary"
                  disabled={!agreed || loading || password.length < 12}
                  onClick={() =>
                    run(async () => {
                      const args = proxyPlan(state, target, label, user, password)
                      const result = await call<ProxyState>('sites.save', args)
                      if (!result.available) throw Error(result.message || 'App proxy unavailable.')
                      secret('')
                      agree(false)
                      load(undefined)
                      report(
                        'Saved ' + endpoint + '. ' + (result.message || 'Check App proxy for route status.'),
                      )
                    })
                  }
                >
                  Add HTTPS route
                </button>
              </>
            ) : (
              <p>
                {state.message || 'This app needs a running local service and trusted network access.'}{' '}
                <a href="#/settings/network-access">Network access</a>
              </p>
            ))}
          {loading && <small role="status">Working…</small>}
          {issue && (
            <div role="alert" className="error">
              {issue}
            </div>
          )}
          {notice && <p role="status">{notice}</p>}
        </div>
      )}
    </section>
  )
}
