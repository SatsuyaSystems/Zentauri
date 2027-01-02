import type { Container, Snapshot } from './model'

export function reference(name: string) {
  const key = name
    .replace(/^(?:(?:index\.)?docker\.io\/)?library\//, '')
    .replace(/^(?:index\.)?docker\.io\//, '')
  if (key.includes('@')) return key
  return key.lastIndexOf(':') > key.lastIndexOf('/') ? key : key + ':latest'
}

export function tagged(name: string) {
  return !name.includes('@') && !name.startsWith('sha256:') && /:[^:/]+$/.test(name)
}

// A moved tag only establishes a difference in IDs, not the age of either build.
export function imageChange(c: Container, localId?: string) {
  if (!localId || !c.imageId || c.imageId === localId) return
  return c.protected
    ? {
        text: 'Local tag differs',
        kind: '',
        note: 'This protected container uses a different image ID. The tag may point to another build of the same version.',
      }
    : {
        text: 'Recreate required',
        kind: 'warn',
        note: 'Recreate the container to use the image currently tagged on this host.',
      }
}

export function localImage(c: Container, data: Snapshot) {
  const source = c.imageRef || c.image
  const key = reference(source)
  // A different tag with the original ID says nothing about a deleted tag.
  const current = data.images.find((i) => reference(i.name) === key)
  if (current || !c.imageId) return current
  const pinned = source.replace(/^sha256:/, '')
  if (/^[0-9a-f]{12,64}$/.test(pinned) && c.imageId.replace(/^sha256:/, '').startsWith(pinned)) {
    return data.images.find((i) => i.id === c.imageId)
  }
}
