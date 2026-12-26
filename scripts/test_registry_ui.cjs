// Isolated UI test. All registry and Docker responses stay in memory.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const assert = require('node:assert/strict')
const path = require('node:path')
const entry = `
import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '/web/styles.css'
import '/web/docker.css'
import '/web/workspace.css'
import { Inventory, ResourceView } from '/web/Resources.tsx'
import { blank } from '/web/model.ts'
import { resourceRoute } from '/web/resourceRoutes.ts'
const noop=()=>{}
const call=async(op,args={})=>{
  window.lastCall={op,args}
  if(op==='registry.profiles')return {profiles:[]}
  if(op==='registry.permissions')return {name:args.name,context:'default',restricted:false}
  if(op==='local.registry')return {items:['latest'],next:''}
  return {}
}
const props={
  call,
  admin:location.pathname!='/maintenance',
  advanced:true,
  global:true,
  operator:true,
  demo:false,
  session:{registries:location.pathname==='/limited'?'docker.io':undefined},
  data:{...blank, registries:location.pathname==='/'?[]:[{name:'ghcr.io'}]},
  membership:noop, refresh:noop,
}
function Fixture(){
  const [dialog,open]=useState(()=>resourceRoute(location.hash,props.data,props))
  React.useEffect(()=>{
    const update=()=>open(resourceRoute(location.hash,props.data,props))
    window.addEventListener('hashchange',update)
    return ()=>window.removeEventListener('hashchange',update)
  },[])
  const close=()=>open(undefined)
  if(dialog)return <ResourceView {...props} refresh={null} context="default" dialog={dialog} open={open} done={close} close={close} />
  return <Inventory page="Registries" {...props} open={open}/>
}
createRoot(document.getElementById('root')).render(<Fixture/>)
`
async function test() {
  const { build } = await import('vite')
  const bundle = await build({
    configFile: false,
    root: path.resolve(__dirname, '..'),
    logLevel: 'error',
    plugins: [
      {
        name: 'registry-fixture',
        resolveId(id) {
          if (id === 'fixture') return '/fixture.jsx'
        },
        load(id) {
          if (id === '/fixture.jsx') return entry
        },
      },
    ],
    build: {
      write: false,
      assetsInlineLimit: 100000,
      rollupOptions: { input: 'fixture', output: { inlineDynamicImports: true } },
    },
  })
  const script = bundle.output.find((out) => out.type === 'chunk').code
  const css = bundle.output.find((out) => out.fileName.endsWith('.css')).source
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const errors = []
    page.setDefaultTimeout(5000)
    page.on('pageerror', (err) => errors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text())
    })
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.hostname !== 'test.invalid') return route.abort()
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script })
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
          css +
          '#root{width:100%;padding:16px;display:block;min-width:0}</style><div id="root"></div><script type="module" src="/app.js"></script>',
      })
    })
    const actions = (name) => page.getByRole('group', { name: 'Actions for ' + name })
    const button = (name, root = page) => root.getByRole('button', { name, exact: true })
    const go = async (path) => {
      await page.goto('https://test.invalid/' + path)
      await page.locator('tbody tr').first().waitFor()
    }
    await go('')
    assert.equal(await page.locator('tbody tr').count(), 4)
    assert.equal(await page.evaluate(() => window.lastCall), undefined)
    assert.equal(await button('Disconnect').count(), 0)
    assert.equal(await button('Connect', actions('registry.k8s.io')).count(), 0)
    for (const width of [1280, 790, 690, 390, 320]) {
      await page.setViewportSize({ width, height: 820 })
      await page.evaluate(() => document.fonts.ready)
      const errors = await page.evaluate(() =>
        [...document.querySelectorAll('td,.table-wrap,.registry-actions')]
          .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.className + ':' + el.innerText),
      )
      assert.deepEqual(errors, [], 'Horizontal clipping at width ' + width + ' ' + JSON.stringify(errors))
      if (process.env.ZENTAURI_SCREENSHOTS)
        await page.screenshot({
          path: path.join(process.env.ZENTAURI_SCREENSHOTS, 'registry-' + width + '.png'),
        })
    }
    const search = page.getByPlaceholder('Search registries…')
    await search.fill('GitHub')
    assert.equal(await page.locator('tbody tr').count(), 1)
    await button('Connect', actions('ghcr.io')).click()
    assert.equal(await page.getByLabel('Registry address').inputValue(), 'ghcr.io')
    await page.getByLabel('Username').fill('fixture')
    await page.getByLabel('Password or access token').fill('fixture-only')
    await button('Connect registry').click()
    assert.deepEqual(await page.evaluate(() => window.lastCall), {
      op: 'registry.login',
      args: { name: 'ghcr.io', username: 'fixture', password: 'fixture-only' },
    })
    await button('Pull image', actions('docker.io')).click()
    const image = page.locator('input[name=name]')
    assert.equal(await image.inputValue(), 'docker.io/')
    assert.equal(await image.evaluate((el) => el.validity.patternMismatch), true)
    await image.fill('docker.io/library/nginx:latest')
    await button('Pull image').click()
    assert.deepEqual(await page.evaluate(() => window.lastCall), {
      op: 'image.pull',
      args: { name: 'docker.io/library/nginx:latest' },
    })
    await page.getByRole('link', { name: /Docker Hub/ }).click()
    await page.getByText('No Docker CLI entry').waitFor()
    await page.getByRole('link', { name: 'Browse' }).click()
    assert.equal(await page.getByLabel('Registry host').inputValue(), 'docker.io')
    await page.getByLabel('Repository').fill('library/nginx')
    await button('List tags').click()
    await page.getByText('latest', { exact: true }).waitFor()
    await go('limited')
    assert.equal(await page.locator('tbody tr').count(), 2)
    assert.equal(await button('Disconnect', actions('ghcr.io')).count(), 1)
    assert.equal(await button('Pull image', actions('ghcr.io')).count(), 0)
    await go('maintenance')
    assert.equal(await button('Connect').count(), 0)
    assert.equal(await button('Disconnect').count(), 0)
    assert.equal(await button('Pull image').count(), 0)
    assert.deepEqual(errors, [])
    console.log('Registry UI passed with isolated data and no registry requests.')
  } finally {
    await browser.close()
  }
}
test().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
