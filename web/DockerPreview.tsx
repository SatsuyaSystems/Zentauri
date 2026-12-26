import { CopyText } from './ui'
export function DockerPreview({ text, build = false }: { text: string; build?: boolean }) {
  if (!text) return null
  return (
    <details className="dv-preview">
      <summary>Docker command preview</summary>
      <div className="col">
        <small>
          {build
            ? 'Equivalent build on the selected Docker engine. For local builds, context.tar represents the reviewed upload.'
            : 'Simplified command on the selected engine. Commands, environment values, mounts, ports, devices outside the GPU preset and other advanced overrides are omitted. Review before running.'}
        </small>
        <code>{text}</code>
        <div>
          <CopyText text={text} />
        </div>
      </div>
    </details>
  )
}
