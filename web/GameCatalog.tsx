import { useState } from 'react'
import { Blocks, ChevronDown, Search } from 'lucide-react'
import type { Call } from './Resources'
import type { Draft } from './gameServers'
import { readAddons, type Addon, type Project, type Provider, type Release } from './gameAddons'

type Props = { draft: Draft; change: (patch: Partial<Draft>) => void; call: Call }
export function GameCatalog({ draft, change, call }: Props) {
  const load = draft.server.toLowerCase()
  const isPack = load === 'modrinth' || load === 'curseforge'
  const plugin = load === 'paper' || load === 'purpur'
  const loader = isPack ? 'modpack' : load
  const [provider, choose] = useState<Provider>(load === 'curseforge' ? 'curseforge' : 'modrinth')
  const [phrase, type] = useState('')
  const [key, auth] = useState('')
  const [projects, show] = useState<Project[]>()
  const [selected, open] = useState<Project>()
  const [releases, versions] = useState<Release[]>()
  const [busy, work] = useState(false)
  const [error, warn] = useState('')
  const [note, report] = useState('')
  const [updates, listUpdates] = useState<Record<string, Release | null>>({})
  const installed = readAddons(draft.addons)
  const gameVersion = /^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/.test(draft.version)
  const compatible = gameVersion && load !== 'vanilla'
  const kind = isPack ? 'modpacks' : plugin ? 'plugins' : 'mods'
  const available = compatible && (provider !== 'curseforge' || key.trim().length > 0)
  const source = (p: Provider) => (p === 'modrinth' ? 'Modrinth' : 'CurseForge')
  const link = (project: Project) =>
    provider === 'modrinth'
      ? 'https://modrinth.com/' + (isPack ? 'modpack' : plugin ? 'plugin' : 'mod') + '/' + project.slug
      : 'https://www.curseforge.com/minecraft/' +
        (isPack ? 'modpacks' : plugin ? 'bukkit-plugins' : 'mc-mods') +
        '/' +
        project.slug
  function reset() {
    show(undefined)
    open(undefined)
    versions(undefined)
    warn('')
    report('')
  }
  async function checkUpdates() {
    if (busy || !compatible) return
    work(true)
    warn('')
    report('')
    listUpdates({})
    try {
      const latest: Record<string, Release | null> = {}
      for (const [index, item] of installed.entries()) {
        report('Checking ' + (index + 1) + ' of ' + installed.length + ' · ' + item.slug)
        if (item.provider === 'curseforge' && !key.trim())
          throw Error('Choose CurseForge and enter your API key first.')
        const response = await call<{ releases: Release[] }>('storage.gameCatalog', {
          provider: item.provider,
          version: draft.version,
          loader,
          query: '',
          project: item.project,
          ...(item.provider === 'curseforge' ? { token: key.trim() } : {}),
        })
        latest[item.provider + ':' + item.project] =
          response.releases?.sort((a, b) => b.date.localeCompare(a.date))[0] || null
      }
      listUpdates(latest)
      report('Review available stable releases below. Changes are staged until you apply the project.')
    } catch (e) {
      warn((e as Error).message)
      report('')
    } finally {
      work(false)
    }
  }
  async function lookup(project?: Project, p: Provider = provider) {
    if (busy || !compatible) return
    if (p !== provider) {
      choose(p)
      show(undefined)
    }
    work(true)
    warn('')
    report('')
    open(project)
    versions(undefined)
    try {
      if (p === 'curseforge' && !key.trim()) throw Error('Enter your CurseForge API key first.')
      const response = await call<{ projects?: Project[]; releases?: Release[] }>('storage.gameCatalog', {
        provider: p,
        version: draft.version,
        loader,
        query: phrase.trim(),
        project: project?.id || '',
        ...(p === 'curseforge' ? { token: key.trim() } : {}),
      })
      if (project) versions(response.releases)
      else show(response.projects)
    } catch (e) {
      warn((e as Error).message)
    } finally {
      work(false)
    }
  }
  function stage(project: Project, release: Release, sourceProvider: Provider = provider) {
    if (isPack) {
      change({ pack: project.slug, packVersion: release.id })
    } else {
      const next: Addon = {
        provider: sourceProvider,
        project: project.id,
        slug: project.slug,
        release: release.id,
        version: draft.version,
        loader,
        ...(release.dependencies?.length ? { dependencies: release.dependencies } : {}),
      }
      const updated = [
        ...installed.filter((x) => x.provider !== sourceProvider || x.project !== project.id),
        next,
      ]
      change({ addons: JSON.stringify(updated) })
    }
    report(project.slug + ' · ' + release.title + ' selected. Review and apply the stack to install it.')
    open(undefined)
    versions(undefined)
  }
  return (
    <details className="game-catalog" open={installed.length > 0 || undefined}>
      <summary>
        <Blocks />
        Browse {load === 'vanilla' ? 'mods & plugins' : kind}{' '}
        {installed.length > 0 && '· ' + installed.length}
        <ChevronDown />
      </summary>
      <div className="gm-catalog-content">
        {installed.length > 0 && compatible && !isPack && (
          <div className="gm-confirm">
            <small>
              Check the catalog for stable releases matching {draft.version} · {loader}
            </small>
            <button type="button" disabled={busy} onClick={() => void checkUpdates()}>
              Check updates
            </button>
          </div>
        )}
        {installed.map((item) => {
          const latest = updates[item.provider + ':' + item.project]
          const conflict = item.loader !== loader || item.version !== draft.version
          return (
            <div key={item.provider + item.project} className="gm-confirm gm-catalog-item">
              <div>
                <strong>{item.slug}</strong>
                <small>
                  {source(item.provider)} · {item.version} · {item.loader} · {item.release}
                </small>
                {item.dependencies?.map((dep, i) => {
                  const other = installed.find(
                    (a) => a.provider === item.provider && a.project === dep.project,
                  )
                  const match = other && (!dep.release || dep.release === other.release)
                  if (dep.kind === 'incompatible' ? !match : match) return null
                  return dep.kind === 'required' ? (
                    <button
                      key={i}
                      type="button"
                      disabled={busy || !compatible}
                      onClick={() =>
                        void lookup(
                          {
                            id: dep.project,
                            slug: other?.slug || dep.project,
                            title: other?.slug || dep.project,
                            summary: '',
                          },
                          item.provider,
                        )
                      }
                    >
                      Required project · {dep.project} {dep.release}
                    </button>
                  ) : (
                    <small className="error" key={i}>
                      Conflicts with {other?.slug}
                    </small>
                  )
                })}
                {latest === null && <small>No compatible release found</small>}
                {latest && latest.id === item.release && <small>Latest catalog release</small>}
                {latest && latest.id !== item.release && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      stage(
                        { id: item.project, slug: item.slug, title: item.slug, summary: '' },
                        latest,
                        item.provider,
                      )
                    }
                  >
                    Stage {latest.title} · {latest.date}
                  </button>
                )}
                {conflict && <small className="error">Select a release for this version and loader.</small>}
              </div>
              <div className="gm-actions">
                <button
                  type="button"
                  disabled={busy || !compatible || isPack}
                  onClick={() =>
                    void lookup(
                      { id: item.project, slug: item.slug, title: item.slug, summary: '' },
                      item.provider,
                    )
                  }
                >
                  Change version
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => change({ addons: JSON.stringify(installed.filter((x) => x !== item)) })}
                >
                  Remove
                </button>
              </div>
            </div>
          )
        })}
        {!compatible ? (
          <small>
            Choose a loader, Paper, Purpur or a modpack provider and enter an exact Minecraft release to
            browse compatible files.
          </small>
        ) : (
          <>
            <div className="game-fields">
              <label>
                Catalog
                <select
                  value={provider}
                  disabled={busy || isPack}
                  onChange={(e) => {
                    choose(e.target.value as Provider)
                    reset()
                  }}
                >
                  <option value="modrinth">Modrinth</option>
                  <option value="curseforge">CurseForge</option>
                </select>
              </label>
              <label>
                Search {kind}
                <input
                  value={phrase}
                  maxLength={80}
                  onChange={(e) => type(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      if (available && phrase.trim()) void lookup()
                    }
                  }}
                />
              </label>
              {provider === 'curseforge' && (
                <label className="game-wide">
                  CurseForge API key
                  <input
                    autoComplete="off"
                    type="password"
                    value={key}
                    maxLength={512}
                    onChange={(e) => auth(e.target.value)}
                  />
                  <small>
                    Used for these catalog requests only. The key stays out of the stack and is cleared when
                    you leave.
                  </small>
                </label>
              )}
            </div>
            <div className="gm-confirm">
              <small>
                {draft.version} · {draft.server} · stable releases only
              </small>
              <button
                type="button"
                disabled={busy || !available || !phrase.trim()}
                onClick={() => void lookup()}
              >
                <Search />
                {busy ? 'Checking…' : 'Search'}
              </button>
            </div>
            {error && (
              <div role="alert" className="error">
                {error}
              </div>
            )}
            {note && (
              <div role="status" className="notice">
                {note}
              </div>
            )}
            {selected ? (
              <div className="gm-catalog-content">
                <div className="gm-confirm">
                  <a href={link(selected)} target="_blank" rel="noreferrer">
                    {selected.title}
                  </a>
                  <button type="button" disabled={busy} onClick={() => open(undefined)}>
                    Back to results
                  </button>
                </div>
                {releases?.length === 0 && (
                  <small>No compatible release found. Try another version or loader.</small>
                )}
                {releases?.map((r) => {
                  const current = installed.find((i) => i.provider === provider && i.project === selected.id)
                  const same = isPack
                    ? draft.pack === selected.slug && draft.packVersion === r.id
                    : current?.release === r.id &&
                      current.version === draft.version &&
                      current.loader === loader
                  return (
                    <div className="gm-confirm gm-catalog-item" key={r.id}>
                      <div>
                        {r.title}
                        <small>
                          {r.date} · {r.id}
                        </small>
                      </div>
                      <button
                        type="button"
                        disabled={same || (!isPack && !current && installed.length >= 50)}
                        onClick={() => stage(selected, r)}
                      >
                        {same ? 'Selected' : current ? 'Update' : 'Select release'}
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : (
              <>
                {projects?.length === 0 && <small>No matching projects.</small>}
                {projects?.map((p) => (
                  <div key={p.id} className="gm-confirm gm-catalog-item">
                    <div>
                      <a href={link(p)} target="_blank" rel="noreferrer">
                        {p.title}
                      </a>
                      <small>{p.summary}</small>
                    </div>
                    <button type="button" disabled={busy} onClick={() => void lookup(p)}>
                      Versions
                    </button>
                  </div>
                ))}
              </>
            )}
            <small>
              Check the publisher, dependencies and client requirements. Files run on your server. Changes
              take effect after review and deployment. Keep a backup before updating.
            </small>
          </>
        )}
      </div>
    </details>
  )
}
