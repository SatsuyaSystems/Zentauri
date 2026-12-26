import { Cloud, Download, FolderOpen, Plug, Server, Unplug } from 'lucide-react'
import { siDocker, siGithub, siKubernetes } from 'simple-icons'
import type { Open } from './Resources'
import type { RegistryEntry } from './registryCatalog'
import { resourceHash } from './resourceRoutes'
import './registries.css'

export function RegistryIcon({ entry }: { entry: RegistryEntry }) {
  const host = entry.provider?.host
  const logo =
    host === 'docker.io'
      ? siDocker
      : host === 'ghcr.io'
        ? siGithub
        : host === 'registry.k8s.io'
          ? siKubernetes
          : undefined
  return (
    <span className="app-icon" aria-hidden="true">
      {logo ? (
        <svg viewBox="0 0 24 24" fill={logo === siGithub ? 'currentColor' : '#' + logo.hex}>
          <path d={logo.path} />
        </svg>
      ) : host ? (
        <Cloud />
      ) : (
        <Server />
      )}
    </span>
  )
}

export function RegistryActions({
  entry,
  open,
  admin,
  demo,
}: {
  entry: RegistryEntry
  open: Open
  admin: boolean
  demo?: boolean
}) {
  const { name, configured, allowed, provider } = entry
  const mirror = provider?.host === 'registry.k8s.io'
  return (
    <div className="controls registry-actions" role="group" aria-label={'Actions for ' + name}>
      {allowed && !demo && !mirror && (
        <a className="action-link" href={resourceHash({ op: 'local.registry', name })}>
          <FolderOpen /> Browse
        </a>
      )}
      {admin && configured && (
        <button onClick={() => open({ op: 'registry.logout', name })}>
          <Unplug /> Disconnect
        </button>
      )}
      {admin && !configured && !mirror && (
        <button onClick={() => open({ op: 'registry.login', name })}>
          <Plug /> Connect
        </button>
      )}
      {allowed && admin && (
        <button onClick={() => open({ op: 'image.pull', image: name + '/' })}>
          <Download /> Pull image
        </button>
      )}
    </div>
  )
}
