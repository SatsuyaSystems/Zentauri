import { useCallback, useEffect, useState } from 'react'
import { Download, Globe2, RefreshCw, Upload } from 'lucide-react'
import { receive, uploadFiles, type Entry, type Page } from './FileTools'
import { useStackNavigation } from './stackNavigation'
import type { Call } from './Resources'

const isArchive = (e: Entry) => e.kind === 'file' && /\.(zip|mcworld)$/i.test(e.name)
type Props = { call: Call; java: boolean; readOnly: boolean; base: string }

export function GameWorlds({ call, java, readOnly, base }: Props) {
  const [folders, store] = useState<Entry[]>([])
  const [archives, index] = useState<Entry[]>([])
  const [world, choose] = useState('')
  const [file, select] = useState<File>()
  const [archive, pick] = useState('')
  const [name, type] = useState('')
  const [issue, warn] = useState('')
  const [message, report] = useState('')
  const [busy, work] = useState('')
  const [loading, wait] = useState(false)
  const guard = useStackNavigation(!!busy, !!busy, {
    title: 'World transfer in progress',
    message: 'Wait for the current transfer to finish.',
    action: 'Please wait',
  })
  const root = java ? '' : 'worlds'
  const list = useCallback(
    async (path: string) => {
      let cursor = ''
      const entries: Entry[] = []
      do {
        const page: Page = await call<Page>('storage.list', { path, cursor })
        entries.push(...page.entries)
        cursor = page.next
        if (cursor && entries.length >= 5000)
          throw Error('More than 5,000 entries. Organize the folder in Files first.')
      } while (cursor)
      return entries
    },
    [call],
  )
  const load = useCallback(
    async (resetError = true) => {
      wait(true)
      if (resetError) warn('')
      try {
        const entries = await list('')
        index(entries.filter(isArchive))
        const candidates = root
          ? await list(root)
          : (await call<{ worlds: Entry[] }>('storage.worldList')).worlds
        store(
          candidates.filter((e) => e.kind === 'folder' && /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,47}$/.test(e.name)),
        )
      } catch (e) {
        warn((e as Error).message)
      } finally {
        wait(false)
      }
    },
    [root, list, call],
  )
  useEffect(() => {
    void load()
  }, [load])
  const blocked = !!busy || loading || readOnly
  const candidate = folders.find((f) => f.name === world)
  const source = archives.find((f) => f.name === archive)
  const validName = /^[a-zA-Z0-9][\w-]{0,47}$/.test(name) && !folders.some((f) => f.name === name)
  async function run(exporting: boolean) {
    if (blocked) return
    warn('')
    report('')
    const generated = 'zt-world-' + Date.now() + '.zip'
    try {
      if (exporting && candidate) {
        work('Creating a ZIP in the server folder…')
        const result = await call<Entry>('storage.worldExport', {
          path: generated,
          world: candidate.name,
          revision: candidate.revision,
        })
        report('Export saved as ' + generated + '. Download again or remove the ZIP in Files.')
        await receive(
          call,
          undefined,
          generated,
          { ...result, name: candidate.name + (java ? '.zip' : '.mcworld') },
          work,
        )
      } else if (!exporting && validName && (file || source)) {
        work('Checking the world archive…')
        let input = source
        if (file) {
          await uploadFiles(call, undefined, [file], () => generated, work)
          input = (await list('')).find((e) => e.name === generated && isArchive(e))
          if (input) {
            pick(generated)
            select(undefined)
          }
        }
        if (!input) throw Error('Refresh the archive list and select the ZIP again.')
        work('Importing into a new world folder…')
        await call('storage.worldImport', { path: input.name, revision: input.revision, world: name })
        choose(name)
        type('')
        report(
          'Imported ' +
            name +
            '. Set the world folder in Settings before starting the server. The source archive is retained in Files.',
        )
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') warn((e as Error).message)
    } finally {
      work('')
      await load(false)
    }
  }
  return (
    <>
      {guard.confirmation}
      <div className="gm-confirm">
        <div className="gm-actions">
          <a className="action-link" href={base + '/settings'}>
            World settings
          </a>
          <a className="action-link" href={base + '/files'}>
            Manage ZIP files
          </a>
        </div>
        <button disabled={loading || !!busy} onClick={() => void load()}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      {readOnly && (
        <div className="notice">
          Stop the server to transfer worlds. Transfers require administrator access and a writable game data
          folder.
        </div>
      )}
      {issue && (
        <div className="error" role="alert">
          {issue}
        </div>
      )}
      {(busy || message) && (
        <div className="notice" role="status">
          {busy || message}
        </div>
      )}
      {java && folders.length > 0 && (
        <section className="panel game-body">
          <h3>
            <Globe2 />
            Available worlds
          </h3>
          <p>
            Guided Java stacks can run one world at a time. Review the change in Settings before deploying.
            Other folders stay on disk.
          </p>
          {folders.map((f) => (
            <div key={f.name} className="gm-confirm">
              <code>{f.name}</code>
              {!blocked && /^[a-zA-Z0-9][\w-]{0,47}$/.test(f.name) && (
                <a className="action-link" href={base + '/settings?world=' + encodeURIComponent(f.name)}>
                  Review switch
                </a>
              )}
            </div>
          ))}
        </section>
      )}
      <div className="gm-overview gm-tools">
        <section className="panel game-body">
          <h3>
            <Globe2 />
            Import a world
          </h3>
          <p>
            Use a trusted {java ? 'Java ZIP' : 'Bedrock ZIP or .mcworld file'} with level.dat at the root or
            inside one folder. Imports create a new folder. Limit of 8 GiB unpacked and 50,000 entries.
          </p>
          <label>
            Upload from this device
            <input
              type="file"
              accept={java ? '.zip' : '.zip,.mcworld'}
              disabled={blocked}
              onChange={(e) => {
                select(e.target.files?.[0])
                pick('')
                e.target.value = ''
              }}
            />
          </label>
          {archives.length > 0 && (
            <label>
              Or use an archive in Files
              <select
                value={archive}
                disabled={blocked}
                onChange={(e) => {
                  pick(e.target.value)
                  select(undefined)
                }}
              >
                <option value="">Select an archive</option>
                {archives.map((item) => (
                  <option key={item.name}>{item.name}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            New world folder
            <input
              value={name}
              onChange={(e) => type(e.target.value)}
              disabled={blocked}
              maxLength={48}
              placeholder="world_copy"
            />
          </label>
          {name && !validName && (
            <small>
              Choose an unused name starting with a letter or digit. Letters, digits, hyphens and underscores
              are supported.
            </small>
          )}
          {file && <small>Selected file · {file.name}</small>}
          <div className="gm-actions">
            <button
              className="primary"
              disabled={blocked || !validName || !(file || source)}
              onClick={() => void run(false)}
            >
              <Upload />
              Import world
            </button>
          </div>
        </section>
        <section className="panel game-body">
          <h3>
            <Download />
            Export a world
          </h3>
          <p>
            Choose the folder containing level.dat {java ? 'under /data' : 'under /data/worlds'}. Only that
            folder is exported. Use Backups for separate dimensions, server configuration, mods and plugins.
          </p>
          <label>
            Source folder
            <select value={world} disabled={blocked} onChange={(e) => choose(e.target.value)}>
              <option value="">Select a folder</option>
              {folders.map((f) => (
                <option key={f.name}>{f.name}</option>
              ))}
            </select>
          </label>
          <small>
            Allow enough disk space for a second copy. Uploads and exports stay in the data folder until
            removed in Files.
          </small>
          <div className="gm-actions">
            <button disabled={blocked || !candidate} onClick={() => void run(true)}>
              <Download />
              Export and download
            </button>
          </div>
        </section>
      </div>
    </>
  )
}
