import test from 'node:test'
import assert from 'node:assert/strict'
import { imageChange, reference, tagged, localImage } from './imageReferences.ts'
import { playground } from './demo.ts'

const { data } = playground('production')
const oldId = 'sha256:' + '1'.repeat(64)
const currentId = 'sha256:' + '2'.repeat(64)
const original = { ...data.images[0], name: 'demo:stable', id: oldId }
const current = { ...original, name: 'demo:latest', id: currentId }
const container = { ...data.containers[0], imageRef: 'docker.io/library/demo', imageId: oldId }

test('moved tag takes precedence over old ID and missing tag does not match another name', () => {
  assert.equal(localImage(container, { ...data, images: [original, current] }), current)
  assert.equal(localImage(container, { ...data, images: [original] }), undefined)
  assert.equal(localImage({ ...container, imageRef: oldId }, { ...data, images: [original] }), original)
  assert.equal(
    localImage({ ...container, imageRef: oldId.slice(7, 19) }, { ...data, images: [original] }),
    original,
  )
})
test('only tag references offer an update check', () => {
  assert.equal(reference('host:5000/app'), 'host:5000/app:latest')
  assert.equal(reference('docker.io/library/nginx'), 'nginx:latest')
  assert.equal(reference('docker.io/team/nginx:dev'), 'team/nginx:dev')
  assert.equal(tagged('host:5000/app:v2'), true)
  assert.equal(tagged('host:5000/app'), false)
  assert.equal(tagged('repo@' + oldId), false)
  assert.equal(tagged(oldId), false)
})

test('protected builds report a changed tag without prompting recreation', () => {
  const controller = { ...container, protected: true, service: 'zentauri', stack: 'zentauri' }
  assert.equal(imageChange(controller, currentId)?.text, 'Local tag differs')
  assert.equal(imageChange(controller, currentId)?.kind, '')
  assert.equal(imageChange(controller, oldId), undefined)
  assert.equal(imageChange(controller), undefined)
  assert.equal(imageChange({ ...controller, imageId: undefined }, currentId), undefined)
  assert.equal(imageChange({ ...controller, protected: false }, currentId)?.text, 'Recreate required')
})
