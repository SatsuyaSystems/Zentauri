// Opt-in isolated browser test. The browser receives a production bundle
// and synthetic responses entirely in memory. No real API or Docker socket.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright')
const assert=require('node:assert/strict')
const path=require('node:path')
const entry=String.raw`
import React from 'react'
import {createRoot} from 'react-dom/client'
import '/web/styles.css'
import '/web/workspace.css'
import {StackDialog} from '/web/Projects.tsx'
import {DeployModal} from '/web/Deploy.tsx'
import {GitCredentials} from '/web/GitCredentials.tsx'
import {blank} from '/web/model.ts'
const what=location.pathname.slice(1)
const members=Array.from({length:20},(_,i)=>({id:(i+1).toString(16).padStart(64,'0'),service:'api-'+Math.floor(i/4),name:'app-'+i,image:'nginx:stable',state:'running',stack:'example',status:'Up 3 days',ports:''}))
const project={name:'example',source:'editor',yaml:'services: {}',revision:'current',currentRevision:'current',history:[{revision:'current',time:1770000000},{revision:'prev',time:1760000000}],status:'deployed',updated:1770000000}
const app={title:'Public example',type:3,repository:{url:'https://example.test/team/app.git',stackfile:'ops/app.yml'}}
const call=async(op,args={})=>{
  window.lastCall={op,args}
  switch(op){
    case 'deploy.templates':return [{name:'private-template',source:'git',revision:'v1'}]
    case 'deploy.template':return {name:'private-template',source:'git',revision:'v1',repository:app.repository.url,branch:'dev',files:['env.yml'],file:'base.yml',yaml:'',overrides:[]}
    case 'deploy.credentialSave':return {}
    case 'deploy.catalog':return {templates:[app]}
    case 'deploy.details':return project
    case 'deploy.readiness':return {revision:'current',applied:1770000000,time:1770000100,rollback:'prev',members:[{...members[0],readiness:'Unhealthy'}]}
    case 'deploy.token':return {token:'example'}
    case 'deploy.preview':return {services:[],files:[],review:'test',commit:'',orphans:0,jobs:0}
    case 'registry.profiles':return {profiles:[]}
    case 'deploy.credentials':return {items:[{id:'p',label:'Personal',repository:app.repository.url}],enabled:true}
    case 'workload.compose':return {yaml:'services: {}'}
    case 'deploy.compare':{
      const matches=args.yaml.includes('fixed')
      return {matches,services:[{service:'api-0',desired:4,image:'nginx:stable',current:members.slice(0,4),
      differences:matches?[]:['Compose configuration hash'],unknowns:matches?[]:['Missing configuration label']}]}
    }
    default:throw new Error(op)
  }
}
const noop=()=>{}
const node=what==='existing'?React.createElement(StackDialog,{call,name:'example',data:{...blank,containers:members},open:args=>window.opened=args,close:noop,operator:true,global:true,advanced:true,canImport:true,done:noop,demo:false})
:what==='credentials'?React.createElement(GitCredentials,{call,global:true})
:React.createElement(DeployModal,{name:what==='editor'?'example':undefined,initialPage:what==='catalog'?'Templates':undefined,call,demo:false,onClose:noop,onDone:noop})
createRoot(document.getElementById('root')).render(node)
`
async function test(){
  const {build}=await import('vite')
  const bundle=await build({configFile:false,root:path.resolve(__dirname,'..'),logLevel:'error',plugins:[{
    name:'synthetic-entry',resolveId(id){if(id==='fixture')return '/fixture.js'},load(id){if(id==='/fixture.js')return entry}
  }],build:{write:false,assetsInlineLimit:100000,rollupOptions:{input:'fixture',output:{inlineDynamicImports:true}}}})
  const script=bundle.output.find(out=>out.type==='chunk').code
  const css=bundle.output.find(out=>out.fileName.endsWith('.css')).source
  const browser=await chromium.launch()
  const errors=[]
  let page
  try{
    page=await browser.newPage({viewport:{width:1366,height:850}})
    page.setDefaultTimeout(4500)
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.hostname!=='test.invalid')return route.abort()
      if(url.pathname==='/app.js')return route.fulfill({contentType:'text/javascript',body:script})
      return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>'+css+'#root{width:100%;padding:16px;display:block;min-width:0}</style><div id="root"></div><script type="module" src="/app.js"></script>'})
    })
    page.on('pageerror',e=>errors.push(e.message))
    const button=name=>page.getByRole('button',{name,exact:true}).first()
    const go=async path=>{await page.goto('https://test.invalid/'+path);await page.locator('h2').first().waitFor()}
    const mobile=async label=>{
      await page.setViewportSize({width:320,height:820})
      await page.waitForTimeout(100)
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),label+' overflows mobile width')
      if(process.env.ZENTAURI_SCREENSHOTS)await page.screenshot({path:path.join(process.env.ZENTAURI_SCREENSHOTS,'stack-'+label+'.png')})
      await page.setViewportSize({width:1366,height:850})
    }
    await go('existing')
    await button('Live logs').click()
    await page.getByRole('heading',{name:'Choose log sources'}).waitFor()
    assert.equal(await page.getByRole('dialog').count(),0)
    await mobile('log-sources')
    await page.getByPlaceholder('Filter services or containers').fill('api-3')
    await button('Select matching').click()
    await page.getByPlaceholder('Filter services or containers').fill('api-1')
    for(let i=0;i<4;i++)await page.locator('.stack-log-list input').nth(i).check()
    await page.getByPlaceholder('Filter services or containers').fill('')
    assert(await page.locator('.stack-log-list input').first().isDisabled())
    await button('Open logs (8)').click()
    assert.equal((await page.evaluate(()=>window.opened)).ids.length,8)
    await button('Import Compose file').click()
    await button('Generate draft from Docker').click()
    await button('Compare with Docker').click()
    await page.getByText('Compose configuration hash').waitFor()
    await page.getByText('Missing configuration label').waitFor()
    assert(await button('Verify & import').isDisabled())
    await mobile('comparison')
    await page.getByLabel('Compose YAML').fill('services: {} # fixed')
    await button('Compare with Docker').click()
    await page.getByLabel('Type example to confirm').fill('example')
    assert(await button('Verify & import').isEnabled())
    console.log('PASS  20 sources, service filter and limit, generated Compose, mismatch and import gate')
    await go('catalog')
    await mobile('catalog')
    await button('Monitoring').click()
    await page.locator('.stack-catalog button').filter({hasText:'Grafana'}).click()
    await page.getByLabel('GF_SECURITY_ADMIN_PASSWORD').fill('only-for-this-test')
    await button('Review in editor').click()
    assert(!(await page.locator('#compose-yaml').inputValue()).includes('only-for-this-test'))
    await go('catalog')
    await button('External catalog').click()
    await button('Configure').click()
    await page.getByLabel('I trust this source').check()
    await button('Review configuration').click()
    assert.equal(await page.getByLabel('Compose file',{exact:true}).inputValue(),'ops/app.yml')
    await page.getByLabel('Git credential').selectOption('p')
    await page.getByText('Local overrides and .env').click()
    await page.getByText('Environment file').click()
    await page.getByLabel('.env values').fill('APP=demo')
    await mobile('git')
    await go('catalog')
    await button('Saved templates').click()
    await button('Use template').click()
    assert.equal(await page.getByLabel('Branch',{exact:true}).inputValue(),'dev')
    console.log('PASS  App Store, secret isolation, external catalog, Git templates and local overrides')
    await go('editor')
    await page.getByLabel('Poll tagged images').check()
    await page.getByLabel('Poll interval').fill('30')
    await button('Webhook').click()
    await page.getByLabel('Pull policy for new URL').selectOption('never')
    await button('Generate URL').click()
    await button('Generate URL').click()
    await page.getByLabel('Webhook URL',{exact:true}).waitFor()
    const request=await page.evaluate(()=>window.lastCall)
    assert.equal(request.args.webhookPull,'never')
    await go('credentials')
    await button('Add credential').click()
    await page.getByLabel('Visibility').selectOption('shared')
    await mobile('credentials')
    assert.deepEqual(errors,[])
    console.log('PASS  opt-in updates, editor webhook, account credential form and mobile layouts')
  }catch(error){
    console.error(errors)
    if(page)console.error((await page.locator('body').innerText()).slice(0,1800))
    throw error
  }finally{await browser.close()}
}
test().catch(error=>{console.error(error);process.exitCode=1})
