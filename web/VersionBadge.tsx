import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { reference } from './imageReferences'
import { ago, now, type Container, type Snapshot } from './model'

type Mark = { text: string; kind: string; note: string }
const Versions = createContext<Map<string, Mark> | null>(null)
export function versions(data: Snapshot) {
  const tags = new Map(data.images.map((i) => [reference(i.name), i.id]))
  const checks = new Map(Object.entries(data.imageChecks || {}).map(([n, v]) => [reference(n), v]))
  return new Map(
    data.containers.map((c) => {
      const name = reference(c.imageRef || c.image)
      const check = checks.get(name),
        local = tags.get(name)
      const note = check ? 'Last registry check ' + ago(check.time) : 'No registry check saved'
      const mark: Mark =
        local && c.imageId && c.imageId !== local
          ? {
              text: 'Recreate required',
              kind: 'warn',
              note: 'The running configuration uses an older local image ID',
            }
          : !local || !check || check.error || !c.imageId
            ? { text: check?.error ? 'Check failed' : 'Unknown', kind: '', note: check?.error || note }
            : now() - check.time > 86400
              ? { text: 'Check expired', kind: '', note }
              : check.update
                ? { text: 'Update available', kind: 'info', note }
                : { text: 'Checked current', kind: 'good', note }
      return [c.id, mark]
    }),
  )
}
export function VersionsProvider({
  data,
  enabled,
  children,
}: {
  data: Snapshot
  enabled: boolean
  children: ReactNode
}) {
  const value = useMemo(() => (enabled ? versions(data) : null), [data, enabled])
  return <Versions.Provider value={value}>{children}</Versions.Provider>
}
export function VersionBadge({ containers }: { containers: Container[] }) {
  const states = useContext(Versions)
  if (!states || !containers.length) return null
  const entries = containers.map((c) => ({ name: c.name, mark: states.get(c.id) }))
  const priority = [
    'Recreate required',
    'Update available',
    'Check failed',
    'Check expired',
    'Unknown',
    'Checked current',
  ]
  const m = entries
    .map((e) => e.mark)
    .filter((m): m is Mark => !!m)
    .sort((a, b) => priority.indexOf(a.text) - priority.indexOf(b.text))[0]
  if (!m) return null
  const affected = entries.filter((e) => e.mark?.text === m.text).length
  const target =
    containers.length === 1
      ? 'container=' + containers[0].id
      : 'stack=' + encodeURIComponent(containers[0].stack)
  return (
    <a
      className={'version-link ' + m.kind}
      href={'#/update-center?' + target}
      onClick={(e) => e.stopPropagation()}
      title={entries.map(({ name, mark }) => name + ' · ' + mark?.text + ' · ' + mark?.note).join('\n')}
    >
      {containers.length > 1 ? affected + ' · ' : ''}
      {m.text}
    </a>
  )
}
