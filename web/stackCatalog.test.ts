import test from 'node:test'
import assert from 'node:assert/strict'
import { catalog, generateTemplate } from './stackCatalog.ts'

test('templates keep credentials out of definitions and expose only loopback ports', () => {
  for (const app of catalog) {
    const generated = generateTemplate(app, 4111, '', [{ key: 'PASSWORD', value: 'fixture-secret' }])
    assert.equal(generated.yaml.includes('fixture-secret'), false)
    assert.equal(generated.env, "PASSWORD='fixture-secret'")
    const service = JSON.parse(generated.yaml).services[app.service]
    assert.equal(service.environment.PASSWORD, '${PASSWORD?required}')
    assert.equal(service.ports[0], '127.0.0.1:4111:' + app.target)
    if (app.path && app.name !== 'Nginx') assert.equal(service.volumes[0].type, 'volume')
  }
})
test('bind mounts require existing paths, avoid substitutions and make web content read only', () => {
  const nginx = catalog[0]
  const generated = generateTemplate(nginx, 8181, '/srv/site', [])
  const mount = JSON.parse(generated.yaml).services.web.volumes[0]
  assert.equal(mount.read_only, true)
  assert.equal(mount.bind.create_host_path, false)
  for (const path of ['/', 'relative/path', '/data/../bad', '/srv/$HOME', '/x:y', '/.'])
    assert.throws(() => generateTemplate(nginx, 8181, path, []))
  for (const port of [0, 1.5, 65536]) assert.throws(() => generateTemplate(nginx, port, '', []))
  assert.throws(() => generateTemplate(nginx, 8181, '', [{ key: 'X', value: '\nKEY=other' }]))
})

import { templateEnv, templateKeys } from './stackCatalog.ts'
test('shared template parameters hide defaults and support merge order', () => {
  const keys = templateKeys([
    '$${LITERAL} ${APP_PORT:-8080} ${API_TOKEN:?required}',
    '${APP_PORT} ${ROOT_PATH}',
  ])
  assert.deepEqual(keys, ['APP_PORT', 'API_TOKEN', 'ROOT_PATH'])
  assert.equal(
    templateEnv({ APP_PORT: '8122', ROOT_PATH: '/data', API_TOKEN: '' }),
    "APP_PORT='8122'\nROOT_PATH='/data'",
  )
  assert.throws(() => templateEnv({ KEY: 'test\nB=two' }))
  assert.throws(() => templateEnv({ KEY: "abc'other" }))
})

import { externalApp } from './stackExternal.ts'
test('external catalog converts simple image and Git entries without inheriting secrets',()=>{
  const entry=externalApp({type:1,title:'Example image',image:'nginx:stable',ports:['8181:80/tcp'],env:[{name:'KEY',default:'private'}],volumes:[{container:'/data'}]})
  assert.equal(entry.draft?.name,'example-image')
  assert.ok(!JSON.stringify(entry).includes('private'))
  assert.equal(JSON.parse(entry.draft!.yaml).services.app.ports[0],'127.0.0.1:8181:80/tcp')
  const git=externalApp({type:3,repository:{url:'https://example.test/stack.git',stackfile:'ops/prod.yml'},branch:'release'})
  assert.equal(git.draft?.source,'git')
  assert.equal(git.draft?.file,'ops/prod.yml')
  for(const invalid of [{type:2},{image:'test',privileged:true},{image:'a:b',ports:['99999']},{image:'a:b',volumes:[{container:'/var/run/docker.sock',bind:'/var/run/docker.sock'}]},{repository:{url:'https://user:token@example.test/repo'}}]){
    assert.equal(externalApp(invalid).draft,undefined)
  }
})
