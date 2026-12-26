import { useEffect, useRef, useState } from 'react'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import type { Call } from './Resources'
import { IconButton } from './ui'

type Rule = {
  context: string
  name: string
  restricted: boolean
  version: string
  users: string[]
  teams: string[]
  availableUsers: string[]
  availableTeams: string[]
}

export function RegistryPermissions({ name, call }: { name: string; call: Call }) {
  const [current, show] = useState<Rule>()
  const [draft, set] = useState<Rule>()
  const [error, warn] = useState('')
  const [notice, say] = useState('')
  const [busy, wait] = useState(false)
  const [revision, reload] = useState(0)
  const generation = useRef(0)
  useEffect(() => {
    let live = true
    wait(false)
    show(undefined)
    set(undefined)
    warn('')
    say('')
    void call<Rule>('registry.permissions', { name })
      .then((rule) => {
        if (live) {
          show(rule)
          set(rule)
        }
      })
      .catch((e) => {
        if (live) warn((e as Error).message)
      })
    return () => {
      live = false
      generation.current++
    }
  }, [name, call, revision])
  const changed =
    !!draft &&
    !!current &&
    (current.restricted !== draft.restricted ||
      (draft.restricted &&
        (['users', 'teams'] as const).some(
          (key) =>
            draft[key].length !== current[key].length ||
            draft[key].some((item) => !current[key].includes(item)),
        )))
  async function save() {
    if (!draft || !current || !changed || busy) return
    if (
      !draft.restricted &&
      !window.confirm(
        'Remove this restriction for ' +
          current.name +
          ' in ' +
          current.context +
          '? All environment admins will regain standard access.',
      )
    )
      return
    const { context, version, restricted, users, teams } = draft
    const request = generation.current
    warn('')
    say('')
    wait(true)
    try {
      const updated = await call<Rule>('registry.savePermissions', {
        name: current.name,
        context,
        version,
        restricted,
        users: restricted ? users : [],
        teams: restricted ? teams : [],
      })
      if (request !== generation.current) return
      show(updated)
      set(updated)
      say('Registry permissions saved for ' + updated.context + '.')
    } catch (e) {
      if (request === generation.current) warn((e as Error).message)
    } finally {
      if (request === generation.current) wait(false)
    }
  }
  return (
    <section className="panel pad col">
      <div className="row spread">
        <h2 className="row">
          <ShieldCheck />
          Registry permissions
        </h2>
        <IconButton
          label="Refresh registry permissions"
          disabled={busy}
          onClick={() => {
            if (!changed || window.confirm('Discard unsaved permission changes?')) reload((v) => v + 1)
          }}
        >
          <RefreshCw />
        </IconButton>
      </div>
      {!current && !error && <small>Loading permissions…</small>}
      {current && draft && (
        <>
          <div className="row tools">
            <strong>
              {current.name} · {current.context}
            </strong>
            <span className="pill">{current.restricted ? 'Restricted' : 'Standard roles'}</span>
          </div>
          <small>
            Limit who can pull images and create containers from this registry in this environment. Only
            existing environment admins qualify. Global admins retain access.
          </small>
          <label className="row">
            <input
              type="checkbox"
              checked={draft.restricted}
              disabled={busy}
              onChange={(e) => {
                set({ ...draft, restricted: e.target.checked })
                say('')
              }}
            />
            Restrict to selected users and teams
          </label>
          {draft.restricted && (
            <>
              <div className="tool-grid">
                {(['users', 'teams'] as const).map((key) => {
                  const entries = key === 'users' ? draft.availableUsers : draft.availableTeams
                  const label = key === 'users' ? 'Users' : 'Teams'
                  return (
                    <div key={key} className="col" role="group" aria-label={label}>
                      <strong>
                        {label} · {draft[key].length} selected
                      </strong>
                      {!entries.length && <small>No {key} available.</small>}
                      <div className="tool-list">
                        {entries.map((item) => (
                          <label key={item} className="row tool-item">
                            <input
                              type="checkbox"
                              disabled={busy}
                              checked={draft[key].includes(item)}
                              onChange={(e) => {
                                set({
                                  ...draft,
                                  [key]: e.target.checked
                                    ? [...draft[key], item]
                                    : draft[key].filter((n) => n !== item),
                                })
                                say('')
                              }}
                            />
                            <span>{item}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )
                })}
              </div>
              {!draft.users.length && !draft.teams.length && (
                <div className="notice">An empty selection allows only global admins.</div>
              )}
              <small>
                Use a named image reference. Bare image IDs are blocked for environment admins whenever this
                environment has a registry restriction.
              </small>
            </>
          )}
          <small>
            Docker uses the server’s credentials when available. This rule does not sign in, store credentials
            or grant registry management. It remains in effect after logout.
          </small>
          <div className="row tools">
            <button type="button" className="primary" disabled={!changed || busy} onClick={save}>
              {busy ? 'Saving…' : 'Save permissions'}
            </button>
            {changed && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  set(current)
                  warn('')
                  say('')
                }}
              >
                Discard changes
              </button>
            )}
          </div>
        </>
      )}
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {notice && <small role="status">{notice}</small>}
    </section>
  )
}
