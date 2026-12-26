import { useState, type InputHTMLAttributes } from 'react'
import { dockerIgnore, sensitiveFile } from './dockerIgnore'
import type { ContextFile } from './archive'
import { bytes } from './model'
import { SearchBox } from './ui'
type Props = {
  files: ContextFile[]
  setFiles: (v: ContextFile[]) => void
  edit: (v: string) => void
  dockerfile: string
  setReading: (v: boolean) => void
}
export function BuildDirectory({ files, setFiles, edit, dockerfile, setReading }: Props) {
  const [query, filter] = useState(''),
    [error, warn] = useState(''),
    [summary, info] = useState('')
  const [all, collect] = useState<ContextFile[]>([])
  const [reviewed, approve] = useState(false)
  const [loading, wait] = useState(false)
  const total = files.reduce((n, f) => n + f.file.size, 0)
  const included = new Set(files.map((item) => item.name))
  const candidates = all.filter((item) => item.name.toLowerCase().includes(query.toLowerCase()))
  async function pick(list: File[]) {
    if (!list.length) return
    wait(true)
    setReading(true)
    warn('')
    info('')
    approve(false)
    setFiles([])
    collect([])
    edit('')
    filter('')
    try {
      if (list.length > 10000)
        throw new Error('Choose a smaller folder with at most 10,000 files before exclusions.')
      const records = list.map((file) => ({
        name: file.webkitRelativePath.split('/').slice(1).join('/'),
        file,
      }))
      const source = records.find((e) => e.name === 'Dockerfile')?.file
      if (!source || source.size > 1048576) throw new Error('The folder needs a root Dockerfile up to 1 MiB.')
      const ignoreFile =
        records.find((e) => e.name === 'Dockerfile.dockerignore') ||
        records.find((e) => e.name === '.dockerignore')
      if (ignoreFile && ignoreFile.file.size > 65536) throw new Error('The ignore file exceeds 64 KiB.')
      const ignore = dockerIgnore(
        ignoreFile
          ? new TextDecoder('utf-8', { fatal: true }).decode(await ignoreFile.file.arrayBuffer())
          : '',
      )
      const context = records.filter(
        (e) => e.name !== 'Dockerfile' && e.name && !sensitiveFile(e.name) && !ignore(e.name),
      )
      const unsupported = context.filter((e) => new TextEncoder().encode(e.name).length >= 100)
      if (unsupported.length)
        throw new Error('A context path exceeds 99 UTF-8 bytes. Exclude it or select files manually.')
      const content = new TextDecoder('utf-8', { fatal: true }).decode(await source.arrayBuffer())
      edit(content)
      collect(context)
      setFiles(context)
      info(
        records.length -
          1 -
          context.length +
          ' files omitted · ' +
          (ignoreFile?.name || 'No .dockerignore found'),
      )
    } catch (e) {
      warn((e as Error).message)
    } finally {
      wait(false)
      setReading(false)
    }
  }
  return (
    <>
      <label>
        Build folder
        <input
          type="file"
          multiple
          {...({ webkitdirectory: '' } as InputHTMLAttributes<HTMLInputElement>)}
          disabled={loading}
          onChange={(e) => {
            void pick(Array.from(e.target.files || []))
            e.target.value = ''
          }}
        />
      </label>
      <small>
        Only reviewed files will be sent. Root Dockerfile.dockerignore takes precedence over .dockerignore.
        Common credential paths and .git are skipped as a precaution. Review the list for other private data.
      </small>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {loading && <small>Applying exclusions…</small>}
      {summary && (
        <>
          <label>
            Dockerfile
            <textarea
              rows={8}
              required
              className="mono"
              value={dockerfile}
              onChange={(e) => {
                edit(e.target.value)
                approve(false)
              }}
            />
          </label>
          <strong>
            Context preview · {files.length} files · {bytes(total)}
          </strong>
          <small>{summary}</small>
          {!!all.length && (
            <>
              <div className="row tools">
                <SearchBox placeholder="Filter files…" value={query} change={filter} />
                <button
                  type="button"
                  onClick={() => {
                    setFiles([])
                    approve(false)
                  }}
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFiles(all)
                    approve(false)
                  }}
                >
                  Select all
                </button>
              </div>
              <div className="dv-context">
                {candidates.slice(0, 500).map((item) => (
                  <label key={item.name} className="check">
                    <input
                      type="checkbox"
                      checked={included.has(item.name)}
                      onChange={(e) => {
                        setFiles(e.target.checked ? [...files, item] : files.filter((f) => f !== item))
                        approve(false)
                      }}
                    />
                    <code>{item.name}</code>
                    <small>{bytes(item.file.size)}</small>
                  </label>
                ))}
                {candidates.length > 500 && (
                  <small>Showing the first 500. Filter paths to see additional files.</small>
                )}
              </div>
            </>
          )}
          {(files.length > 256 || total >= 1024 ** 3) && (
            <div className="error">Reduce the selection to at most 256 context files and 1 GiB.</div>
          )}
        </>
      )}
      <label className="check">
        <input
          required
          type="checkbox"
          checked={reviewed}
          onChange={(e) => approve(e.target.checked && !!summary)}
        />
        I reviewed the Dockerfile and all files selected for upload.
      </label>
    </>
  )
}
