import test from 'node:test'
import assert from 'node:assert/strict'
import { runImport } from './runImport.ts'
test('run imports quoted arguments, external mounts and ports without default limits', () => {
  const { yaml } = runImport(
    "docker run -dit --name site -e 'NAME=hello world' -p127.0.0.1:8000:80 -v store:/data:ro --network lab nginx sh -c 'echo $HOME'",
  )
  const {
    services: { site },
    volumes,
    networks,
  } = JSON.parse(yaml)
  assert.deepEqual(site.command, ['sh', '-c', 'echo $$HOME'])
  assert.deepEqual(site.environment, ['NAME=hello world'])
  assert.equal(site.ports[0], '127.0.0.1:8000:80')
  assert(volumes.store.external && networks.lab.external && site.tty && site.stdin_open)
  assert.equal(site.cpus, undefined)
})
test('never interprets shell syntax, incomplete values or unknown flags', () => {
  for (const cmd of [
    'echo ok',
    'docker run -e KEY nginx',
    'docker run $(id)',
    'docker run nginx; date',
    'docker run --unknown a b',
    'docker run "bad',
  ])
    assert.throws(() => runImport(cmd))
})
test('parses multiline mount syntax', () => {
  const s = JSON.parse(
    runImport('sudo docker run \\\n --mount type=bind,src=/srv/x,target=/data,ro --cpus=1.5 redis:7').yaml,
  ).services.redis
  assert.deepEqual(s.volumes, [{ type: 'bind', source: '/srv/x', target: '/data', read_only: true }])
  assert.equal(s.cpus, 1.5)
})
