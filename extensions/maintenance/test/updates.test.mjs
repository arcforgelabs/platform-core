import {updateCommand} from '../command.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import plugin from '../index.mjs'
test('tool does not return CLI output on failure',async()=>{
 let tool
 plugin.register({registerCommand:()=>{},registerTool:t=>{tool=t}})
 assert.equal((await tool.execute('id',{action:'unknown'})).details.ok,false)
})
test('Maintenance exposes the Arc Forge icon and keeps its plugin and tool IDs',async()=>{
 const {readFileSync}=await import('node:fs')
 const root=new URL('../',import.meta.url)
 const manifest=JSON.parse(readFileSync(new URL('openclaw.plugin.json',root)))
 const pkg=JSON.parse(readFileSync(new URL('package.json',root)))
 assert.equal(manifest.id,'agent-maintenance')
 assert.equal(plugin.id,manifest.id)
 assert.equal(manifest.name,'Maintenance')
 assert.equal(plugin.name,manifest.name)
 assert.ok(manifest.description)
 assert.equal(plugin.description,manifest.description)
 assert.equal(pkg.description,manifest.description)
 const {createHash}=await import('node:crypto')
 // Black-on-white Arc Forge mark shared by extensions/*/assets/icon.png.
 const icon=readFileSync(new URL('assets/icon.png',root))
 assert.equal(createHash('sha256').update(icon).digest('hex'),
   '1facdd69e26ae23f829875d14461cfbf55faac30ad3f3cf8f35ca6ea8bf0675f')
 let tool
 plugin.register({registerCommand:()=>{},registerTool:t=>{tool=t}})
 assert.equal(tool.name,'agent_maintenance')
 assert.ok(manifest.contracts.tools.includes(tool.name))
})

const xero='arcforgelabs-xero', other='orbit-notes'
const hubName='@arcforgelabs/openclaw-xero'
const digest='5206fd110304ca4898b7a5db49b5fffc21d945dcf8b2039609696ff89892e42c'
const sri='sha512-'+Buffer.alloc(64,5).toString('base64')
function chat() {
  const ctx={channel:'webchat',sessionKey:'agent:main:owner',senderId:'owner',
    gatewayClientScopes:['operator.admin'],isAuthorizedSender:true,
    config:{agents:{defaults:{sandbox:{mode:'all'}}},tools:{exec:{host:'sandbox'},elevated:{enabled:false}}}}
  const records={
    [xero]:{source:'clawhub',clawhubPackage:hubName,clawhubFamily:'code-plugin',clawhubUrl:'https://clawhub.ai',
      version:'2026.12.3',spec:'clawhub:'+hubName+'@2026.12.3',integrity:'previous'},
    [other]:{source:'npm',resolvedName:'@orbit/notes',spec:'@orbit/notes',resolvedVersion:'1.1.0',version:'1.1.0',integrity:'previous'},
    local:{source:'path'}
  }
  const plugins=[{pluginId:xero,packageVersion:'2026.12.3',packageName:hubName,enabled:true},
    {pluginId:other,packageVersion:'1.1.0',packageName:'@orbit/notes',enabled:false}]
  const state={time:0,digest,target:'1.2.0',installs:[],logs:[],records,plugins}
  const get=async url=>{
    if(url.endsWith('/versions/2026.12.5'))return {package:{name:hubName,family:'code-plugin'},
      version:{version:'2026.12.5',artifact:{sha256:state.digest},verification:{scanStatus:'clean'}}}
    if(url.endsWith('openclaw-xero'))return {owner:{handle:'arcforgelabs'},package:{name:hubName,runtimeId:xero,tags:{latest:'2026.12.5'}}}
    if(url==='https://registry.npmjs.org/%40orbit%2Fnotes/'+state.target)
      return {name:'@orbit/notes',version:state.target,dist:{integrity:sri}}
    throw Error('unexpected URL')
  }
  const run=async args=>{
    if(args[0]==='--version')return 'OpenClaw 2026.12.22 (4c846a0)'
    if(args[0]==='update')return {update:{},activeRun:state.activeRun}
    if(args[1]==='registry')return {current:{installRecords:records,plugins}}
    if(args[1]==='update') {
      assert.deepEqual(args,['plugins','update',args[2],'--dry-run'])
      if(state.hint)return state.hint
      return args[2]===xero?'arcforgelabs-xero is up to date (2026.12.3).':
        'Would update orbit-notes: '+records[other].version+' -> '+state.target+'.'
    }
    if(['chat.inject','send'].includes(args[2])) {
      state.delivery=args[2]
      state.report=JSON.parse(args.at(-1))
      return {ok:true}
    }
    if(args[2]==='plugins.install') {
      await state.release
      const request=JSON.parse(args.at(-1))
      state.installs.push(request)
      return state.failure ?? {ok:true,plugin:{id:request.expectedPluginId},restartRequired:state.restart}
    }
    if(args[1]==='inspect')return args[2]===other?
      {plugin:{id:other,enabled:false},install:{...records[other],spec:state.stale?'@orbit/notes':'@orbit/notes@'+state.target,version:state.target,resolvedVersion:state.target,integrity:sri}}:
      {plugin:{id:xero,enabled:true},install:{...records[xero],spec:'clawhub:'+hubName+'@2026.12.5',version:'2026.12.5',integrity:'sha256-Ugb9EQMEykiYt6XbSbX//CHZRdz4sgOWCWlv+JiS5Cw='}}
    if(args[2]==='plugins.list')return {plugins:[
      {id:xero,version:'2026.12.5',enabled:true,runtime:{state:'active'}},
      {id:other,version:state.target,enabled:false,runtime:{state:'disabled'}}]}
    throw Error('unexpected operation')
  }
  const cmd=updateCommand({run,get,log:line=>state.logs.push(JSON.parse(line)),now:()=>state.time,exclusive:f=>state.pending=f()})
  const send=async (args,changes={})=>(await cmd.handler({...ctx,...changes,args})).text
  const review=async id=>(await send('review '+id)).match(/approve ([a-f0-9-]{36})/)[1]
  const approve=async key=>{
    assert.match(await send('approve '+key),/Updating now/)
    await state.pending
    assert.equal(state.delivery,'chat.inject')
    assert.equal(state.report.sessionKey,ctx.sessionKey)
    return state.report.message
  }
  return Object.assign(state,{send,review,approve})
}

test('discover existing pins and independent releases, update only the selected package',async()=>{
  const f=chat()
  const list=await f.send('')
  assert.match(list,/2026.12.3 → 2026.12.5/)
  assert.match(list,/local.*operator review/)
  assert.match(list,/orbit-notes/)
  assert.equal(f.installs.length,0)
  const key=await f.review(xero)
  const release=Promise.withResolvers()
  f.release=release.promise
  assert.match(await f.send('approve '+key),/Updating now/)
  assert.equal(f.report,undefined)
  release.resolve()
  await f.pending
  assert.match(f.report.message,/installed and active/)
  await f.send('approve '+key)
  assert.deepEqual(f.installs,[{mode:'update',source:'clawhub',packageName:hubName,version:'2026.12.5',
    expectedIntegrity:'sha256-Ugb9EQMEykiYt6XbSbX//CHZRdz4sgOWCWlv+JiS5Cw=',expectedPluginId:xero,enable:false}])
  assert.match(f.logs[0].actor,/owner/)
  f.target='1.3.0'
  assert.match(await f.approve(await f.review(other)),/still disabled/)
  assert.deepEqual(f.installs[1],{source:'npm',mode:'update',spec:'@orbit/notes@1.3.0',expectedPluginId:other,
    enable:false,expectedIntegrity:sri,pin:true})
})

test('approval is local to a gateway, administrator and session and never a tool input',async()=>{
  const f=chat()
  const args='approve '+await f.review(other)
  for(const change of [{senderId:'guest'},{sessionKey:'different'},{isAuthorizedSender:false},{gatewayClientScopes:['operator.write']}])
    await f.send(args,change)
  assert.match(await chat().send(args),/fresh review/)
  await f.send(args+' --force')
  let tool
  plugin.register({registerCommand:()=>{},registerTool:t=>{tool=t}})
  assert.deepEqual(tool.parameters.properties.action.enum,['check_updates'])
  for (const input of [{action:'approve',plan:args},{action:'install'},{action:'repair'},{action:'check_updates',plugin:other}])
    assert.equal((await tool.execute('id',input)).details.ok,false)
  assert.equal(f.installs.length,0)
})

test('cancel, timeout, contention and stale approval never invoke the installer',async()=>{
  for(const change of [f=>{f.time+=300000},f=>{f.digest='f'.repeat(64)},f=>{f.activeRun={}},
    f=>{f.records[xero].acceptedSurfaceHash='changed'},f=>{f.plugins[0].enabled=false},
    (f,key)=>f.send('cancel '+key)]) {
    const f=chat()
    const key=await f.review(xero)
    await change(f,key)
    await f.send('approve '+key)
    await f.send('approve '+key)
    assert.equal(f.installs.length,0)
  }
})

test('report consent and pending activation without automatic retry or restart',async()=>{
  const f=chat()
  f.failure={ok:false,error:{details:{capabilityConsentCode:'PLUGIN_CAPABILITY_CONSENT_REQUIRED'}}}
  assert.match(await f.approve(await f.review(xero)),/separate capability review/)
  assert.equal(f.installs.length,1)
  f.failure=undefined
  f.restart=true
  assert.match(await f.approve(await f.review(xero)),/Activation pending/)
})

test('pinned prereleases follow SemVer precedence and the selected update channel',async()=>{
  const f=chat()
  const current='1.2.0-beta.2'
  Object.assign(f.records[other],{version:current,resolvedVersion:current,spec:'@orbit/notes@'+current})
  f.plugins[1].packageVersion=current
  assert.match(await f.send('review '+other),/approve /)
  f.target='1.2.0-beta.10'
  assert.doesNotMatch(await f.send('review '+other),/approve /)
  const beta={config:{update:{channel:'beta'}}}
  assert.match(await f.send('review '+other,beta),/approve /)
  f.target='1.2.0-beta.1'
  assert.doesNotMatch(await f.send('review '+other,beta),/approve /)
})

test('verify the saved selector even if the release and receipt integrity match',async()=>{
  const f=chat()
  f.records[other].spec='@orbit/notes@1.1.0'
  f.target='1.3.0+build.7'
  f.hint='orbit-notes is pinned to @orbit/notes@1.1.0 (installed 1.1.0); registry latest resolves to 1.3.0+build.7. Replace the pin.'
  f.stale=true
  assert.match(await f.approve(await f.review(other)),/before retrying/)
  assert.equal(f.installs[0].spec,'@orbit/notes@1.3.0+build.7')
})

test('a channel owner gets the final result in the originating thread only',async()=>{
  const f=chat()
  const route={channel:'telegram',from:'telegram:group:-123',accountId:'work',messageThreadId:42,
    senderIsOwner:true,gatewayClientScopes:undefined}
  const review=await f.send('review '+other,route)
  const key=review.match(/approve ([a-f0-9-]{36})/)[1]
  await f.send('approve '+key,{...route,from:'telegram:group:-456'})
  assert.equal(f.installs.length,0)
  assert.match(await f.send('approve '+key,route),/Updating now/)
  await f.pending
  assert.equal(f.delivery,'send')
  assert.equal(f.report.channel,route.channel)
  assert.equal(f.report.to,route.from)
  assert.equal(f.report.accountId,route.accountId)
  assert.equal(f.report.threadId,'42')
  assert.match(f.report.message,/still disabled/)
})

test('the published package includes the Maintenance skill and excludes development files',async()=>{
  const {readFileSync}=await import('node:fs')
  const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
  const pkg=JSON.parse(read('package.json'))
  const manifest=JSON.parse(read('openclaw.plugin.json'))
  assert.equal(pkg.version,manifest.version)
  assert.deepEqual(manifest.skills,['./skills'])
  const file='skills/maintenance/SKILL.md'
  assert.ok(pkg.files.includes(file))
  assert.match(read(file),/^---\nname: maintenance\n/)
  assert.equal(pkg.files.some(path=>/^(test|scripts)\//.test(path)),false)
})
