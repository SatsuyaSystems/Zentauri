import { useEffect, useState } from 'react'
import type { Call } from './Resources'
import { gpuCapabilities, gpuOption, type GpuResult } from './gpuOption'
import { CopyText } from './ui'
export function GpuSelector({
  call,
  choice,
  capabilities,
  change,
}: {
  call: Call
  choice: string
  capabilities: string
  change: (k: string, v: string) => void
}) {
  const [result, set] = useState<GpuResult>()
  const [error, warn] = useState('')
  useEffect(() => {
    let live = true
    void call<GpuResult>('local.gpus')
      .then((data) => {
        if (live) set(data)
      })
      .catch((e) => {
        if (live) warn(e.message)
      })
    return () => {
      live = false
    }
  }, [call])
  const selected = choice.startsWith('device=') ? choice.slice(7).split(',') : []
  const caps = capabilities.split(',').filter(Boolean)
  const preview = gpuOption(choice, capabilities)
  return (
    <>
      {result?.gpus
        .filter((g) => g.uuid)
        .map((g) => {
          const checked = selected.includes(g.uuid) || selected.includes(g.index)
          return (
            <label className="wl-check" key={g.uuid}>
              <input
                type="checkbox"
                checked={checked}
                onChange={() => {
                  const next = checked
                    ? selected.filter((s) => s !== g.uuid && s !== g.index)
                    : [...selected, g.uuid]
                  change('gpu', next.length ? 'device=' + next.join(',') : '')
                }}
              />
              <span>
                {g.name} · GPU {g.index}
                <br />
                <small>{g.uuid}</small>
              </span>
            </label>
          )
        })}
      {error && <small>{error}</small>}
      {result && !result.gpus.some((g) => g.uuid) && (
        <small>Named devices unavailable. Check GPU Center or specify a device ID.</small>
      )}
      {choice && choice !== 'nvidia-direct' && (
        <>
          <h3>NVIDIA driver capabilities</h3>
          <div className="row tools">
            {gpuCapabilities.map((cap) => (
              <label key={cap} className="wl-check">
                <input
                  type="checkbox"
                  checked={caps.includes(cap)}
                  onChange={() =>
                    change(
                      'gpuCapabilities',
                      (caps.includes(cap) ? caps.filter((c) => c !== cap) : [...caps, cap]).join(','),
                    )
                  }
                />
                {cap}
              </label>
            ))}
          </div>
          <small>
            Leave empty for the driver defaults. Compute enables CUDA, utility enables management tools.
          </small>
        </>
      )}
      {preview && (
        <div className="col">
          <small>
            Equivalent Docker options <CopyText text={preview} />
          </small>
          <code style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview}</code>
        </div>
      )}
    </>
  )
}
