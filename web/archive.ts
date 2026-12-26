type Progress = (s: string) => void
export type ContextFile = { name: string; file: File }

// A narrow ustar writer. File blobs are referenced directly, never read into an array.
export function buildArchive(dockerfile: string, files: ContextFile[]) {
  const parts: BlobPart[] = []
  const seen = new Set<string>()
  const enc = new TextEncoder()
  function add(name: string, file: Blob) {
    if (
      !name ||
      name.includes('\\') ||
      /[\x00-\x1f\x7f]/.test(name) ||
      name.split('/').some((s) => ['', '.', '..'].includes(s)) ||
      enc.encode(name).length > 99 ||
      seen.has(name)
    )
      throw new Error('Use unique relative paths of up to 99 UTF-8 bytes. Dockerfile is reserved.')
    seen.add(name)
    const header = new Uint8Array(512)
    const put = (offset: number, value: string) => header.set(enc.encode(value), offset)
    const octal = (value: number, n: number) => value.toString(8).padStart(n, '0')
    put(0, name)
    put(100, '0000644')
    put(108, '0000000')
    put(116, '0000000')
    put(124, octal(file.size, 11))
    put(136, '00000000000')
    put(148, '        0')
    put(257, 'ustar\x0000')
    put(
      148,
      octal(
        header.reduce((sum, n) => sum + n, 0),
        6,
      ) + '\x00 ',
    )
    parts.push(header, file, new Uint8Array((512 - (file.size % 512)) % 512))
  }
  const main = new Blob([dockerfile])
  if (!dockerfile.trim() || main.size > 1048576) throw new Error('Enter a Dockerfile up to 1 MiB.')
  if (files.length > 256) throw new Error('Select up to 256 context files.')
  add('Dockerfile', main)
  for (const entry of files) add(entry.name, entry.file)
  const archive = new Blob([...parts, new Uint8Array(1024)], { type: 'application/x-tar' })
  if (archive.size > 1024 ** 3) throw new Error('Build context exceeds 1 GiB.')
  return archive
}
export function uploadArchive(url: string, body: Blob, progress: Progress) {
  if (body.size > 8 * 1024 ** 3) throw new Error('Archive exceeds 8 GiB.')
  return new Promise<{ text: string }>((resolve, reject) => {
    const req = new XMLHttpRequest()
    req.open('POST', url)
    req.setRequestHeader('X-Zentauri', '1')
    req.responseType = 'json'
    req.upload.onprogress = (e) =>
      progress('Uploading · ' + Math.floor((100 * e.loaded) / (e.total || body.size)) + '%')
    req.upload.onload = () => progress('Processing on the Docker host…')
    req.onload = () => {
      if (req.status === 200 && typeof req.response?.text === 'string') resolve(req.response)
      else reject(new Error(req.response?.error || 'Upload failed. Check gateway limits and your session.'))
    }
    req.onerror = () => reject(new Error('Transfer interrupted. Verify the image list before retrying.'))
    req.send(body)
  })
}
export async function exportImage(url: string, reference: string, progress: Progress) {
  const name = reference.replace(/[^\w.-]/g, '-') + '.tar'
  const picker = (
    window as Window & {
      showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
    }
  ).showSaveFilePicker
  const destination = picker ? await picker.call(window, { suggestedName: name }) : undefined
  progress('Preparing the archive on the Docker host…')
  const response = await fetch(url, { method: 'POST', headers: { 'X-Zentauri': '1' } })
  if (!response.ok || !response.body)
    throw new Error((await response.json().catch(() => ({}))).error || 'Export failed')
  const size = Number(response.headers.get('Content-Length'))
  if (!destination && (!size || size > 128 * 1024 ** 2)) {
    await response.body.cancel()
    throw new Error(
      'Large exports need a browser with direct file saving. Use Chrome or Edge over HTTPS or localhost.',
    )
  }
  let received = 0
  const stream = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.length
        progress(
          'Saving · ' +
            (size ? Math.floor((received * 100) / size) + '%' : Math.floor(received / 1048576) + ' MiB'),
        )
        controller.enqueue(chunk)
      },
      flush() {
        if (size && received !== size) throw new Error('Incomplete archive. Retry the export.')
      },
    }),
  )
  if (destination) await stream.pipeTo(await destination.createWritable())
  else {
    const link = document.createElement('a')
    link.download = name
    link.href = URL.createObjectURL(await new Response(stream).blob())
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  }
}
