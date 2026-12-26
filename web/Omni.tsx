import { useEffect, useState, type FormEvent } from 'react'
import { RefreshCw } from 'lucide-react'
import type { Call } from './Resources'
import { Empty, IconButton, Loading, Modal } from './ui'

type Catalog = { configured: boolean; writable: boolean; clusters: string[]; templates: string[] }
type Pool = { name: string; size: number }
type Review = {
  template: { name: string; talos: string; kubernetes: string; controlPlane: Pool; workers: Pool }
  digest: string
  review: string | null
}
const sample: Catalog = {
  configured: true,
  writable: false,
  clusters: ['primary'],
  templates: ['primary', 'staging'],
}
const message = (e: unknown) => (e instanceof Error ? e.message : 'Omni request failed.')

export function Omni({ call, demo, readOnly }: { call: Call; demo: boolean; readOnly: boolean }) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [version, refresh] = useState(0)
  const [pending, setPending] = useState('')
  const [selected, setSelected] = useState<Review>()
  const [confirmation, setConfirmation] = useState('')
  const locked = demo || readOnly || !catalog?.writable
  useEffect(() => {
    let current = true
    setCatalog(undefined)
    setError('')
    const query = demo ? Promise.resolve(sample) : call<Catalog>('omni.list')
    query
      .then((result) => {
        if (current) setCatalog(result)
      })
      .catch((e) => {
        if (current) setError(message(e))
      })
    return () => {
      current = false
    }
  }, [call, demo, version])

  async function review(name: string) {
    if (pending) return
    setPending(name)
    setError('')
    setNotice('')
    setConfirmation('')
    try {
      const result = demo
        ? {
            template: {
              name,
              talos: 'v1.14.8',
              kubernetes: 'v1.37.4',
              controlPlane: { name: 'control', size: 3 },
              workers: { name: 'compute', size: 5 },
            },
            digest: '',
            review: null,
          }
        : await call<Review>('omni.review', { name })
      setSelected(result)
    } catch (e) {
      setError(message(e))
    } finally {
      setPending('')
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault()
    if (locked || pending || !selected?.review || selected.template.name !== confirmation) return
    const name = selected.template.name
    setPending(name)
    try {
      await call('omni.create', { name, confirm: confirmation, review: selected.review })
      setNotice(
        'Creation submitted for ' +
          name +
          '. Check readiness in Omni, then add a trusted kubeconfig context to manage it here.',
      )
      refresh((v) => v + 1)
    } catch (e) {
      setError(message(e))
    } finally {
      setPending('')
      setSelected(undefined)
      setConfirmation('')
    }
  }

  return (
    <>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="notice" role="status">
          {notice}
        </div>
      )}
      <section className="panel">
        <div className="panel-head">
          <h2>Talos cluster templates</h2>
          <IconButton label="Refresh Omni" disabled={!!pending} onClick={() => refresh((v) => v + 1)}>
            <RefreshCw />
          </IconButton>
        </div>
        {!catalog ? (
          !error && <Loading />
        ) : !catalog.configured ? (
          <div className="pad muted">
            Provision Talos clusters from operator-approved templates. Configure ZENTAURI_OMNI_TEMPLATES, the
            Omni CLI, endpoint and service key on the server to get started.
          </div>
        ) : (
          <>
            <div className="pad muted">
              {demo
                ? 'Sample catalog · No connection to Omni.'
                : locked
                  ? 'Review only. Creation requires a create-only Omni endpoint and permission under the server deployment policy.'
                  : 'Review each template before provisioning. Existing clusters cannot be updated here.'}
            </div>
            {catalog.templates.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Cluster</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {catalog.templates.map((name) => {
                      const exists = catalog.clusters.includes(name)
                      return (
                        <tr key={name}>
                          <td>{name}</td>
                          <td>{exists ? 'Already exists' : 'New cluster'}</td>
                          <td>
                            {exists ? (
                              <span className="muted">Protected</span>
                            ) : (
                              <button disabled={!!pending} onClick={() => review(name)}>
                                {pending === name ? 'Checking…' : 'Review template'}
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty>No approved templates found.</Empty>
            )}
          </>
        )}
      </section>
      {catalog?.configured && (
        <section className="panel">
          <div className="panel-head">
            <h2>Existing Omni clusters</h2>
          </div>
          {catalog.clusters.length ? (
            <div className="pad row">
              {catalog.clusters.map((name) => (
                <span key={name} className="pill">
                  {name}
                </span>
              ))}
            </div>
          ) : (
            <Empty>No existing clusters.</Empty>
          )}
        </section>
      )}
      {selected && (
        <Modal
          title={'Review ' + selected.template.name}
          onClose={() => {
            if (!pending) setSelected(undefined)
          }}
        >
          <form onSubmit={create}>
            <div className="notice">
              {demo
                ? 'Read-only sample. No dry run was performed.'
                : 'Validation and dry run passed. Omni plans to create one cluster and two machine sets.'}
            </div>
            <div className="row spread">
              <span className="muted">Talos Linux</span>
              <strong>{selected.template.talos}</strong>
            </div>
            <div className="row spread">
              <span className="muted">Kubernetes</span>
              <strong>{selected.template.kubernetes}</strong>
            </div>
            <div className="row spread">
              <span className="muted">Control plane</span>
              <strong>
                {selected.template.controlPlane.size} × {selected.template.controlPlane.name}
              </strong>
            </div>
            <div className="row spread">
              <span className="muted">Workers</span>
              <strong>
                {selected.template.workers.size} × {selected.template.workers.name}
              </strong>
            </div>
            {!!selected.digest && (
              <div className="muted" style={{ overflowWrap: 'anywhere' }}>
                Template SHA-256 · {selected.digest}
              </div>
            )}
            {!locked && selected.review && (
              <>
                <div className="notice">
                  Creating a cluster can allocate paid infrastructure or install Talos on machines matched by
                  these classes. This review expires in five minutes.
                </div>
                <label>
                  Type {selected.template.name} to confirm
                  <input
                    required
                    autoComplete="off"
                    disabled={!!pending}
                    value={confirmation}
                    onChange={(e) => setConfirmation(e.target.value)}
                  />
                </label>
              </>
            )}
            <div className="modal-actions">
              <button type="button" disabled={!!pending} onClick={() => setSelected(undefined)}>
                Close
              </button>
              {!locked && selected.review && (
                <button className="danger" disabled={!!pending || confirmation !== selected.template.name}>
                  {pending ? 'Submitting…' : 'Create cluster'}
                </button>
              )}
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
