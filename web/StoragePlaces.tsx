import { useState } from 'react'
import { usePreference } from './ListViews'
import { tr } from './locale'
type Place = { label: string; path: string }
function usePlaces() {
  return usePreference<Place[]>('host-places', [])
}
export function StoragePlaces({ name, onPick }: { name: string; onPick: (path: string) => void }) {
  const [places] = usePlaces()
  if (!places.length) return null
  return (
    <label>
      Storage location
      <select
        value=""
        onChange={(e) => {
          if (e.target.value) onPick(e.target.value + '/' + name)
        }}
      >
        <option value="">Choose a saved folder</option>
        {places.map((row) => (
          <option key={row.path} value={row.path}>
            {row.label} · {row.path}
          </option>
        ))}
      </select>
    </label>
  )
}
export function Locations() {
  const [places, save] = usePlaces(),
    [label, set] = useState(''),
    [path, root] = useState('')
  return (
    <details className="panel pad">
      <summary>Storage locations</summary>
      <p className="muted">
        Save an existing SSD, HDD or mounted NAS path for custom deployments in this browser. Use{' '}
        <a href="#/recovery?tab=storage">Recovery</a> to register a drive or share identity before deploying.
      </p>
      {places.map((row) => (
        <div className="w4-key" key={row.path}>
          <b>{row.label}</b>
          <div>
            {row.path}{' '}
            <button onClick={() => save(places.filter((x) => x.path !== row.path))}>{tr('Remove')}</button>
          </div>
        </div>
      ))}
      <form
        className="w4-grid"
        onSubmit={(e) => {
          e.preventDefault()
          save([...places, { label, path }])
          set('')
          root('')
        }}
      >
        <label>
          Name
          <input
            value={label}
            required
            maxLength={50}
            placeholder="SSD"
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <label>
          Host folder
          <input value={path} required placeholder="/mnt/ssd/apps" onChange={(e) => root(e.target.value)} />
        </label>
        <button
          disabled={
            !/^\/(?:[a-zA-Z0-9_][a-zA-Z0-9_. -]*\/)+[a-zA-Z0-9_][a-zA-Z0-9_. -]*$/.test(path) ||
            places.some((x) => x.path === path)
          }
        >
          Save location
        </button>
      </form>
    </details>
  )
}
