import test from 'node:test'
import assert from 'node:assert/strict'
import plugin from './index.mjs'
import {discover} from './picker.mjs'
const provider='workstation', agentId='test', model='sample:Q4'
const data={api:'ollama',baseUrl:'http://localhost:11434',models:[model,'next','removed','private:cloud'].map(id=>({id}))}
const providers={workstation:data,openrouter:data,remote:{...data,baseUrl:'https://example.org'},other:{...data,api:'other'}}
const profiles=[{provider,instructions:'common'},{provider,model,instructions:'extra'}]
let hook
const current = {models:{providers},plugins:{entries:{'model-instructions':{enabled:true,config:{agentId,profiles}}}}}
plugin.register({runtime:{config:{current:()=>current}},on(name,fn){assert.equal(name,'before_prompt_build');hook=fn}})
const run=(modelId=model,modelProviderId=provider,id=agentId)=>hook({},{agentId:id,modelProviderId,modelId})?.appendSystemContext
test('discovery intersects live and configured models',async()=>{
 let count=0
 const out=await discover(providers,async(url,opts)=>{
   count++
   assert.equal(url.href,'http://127.0.0.1:11434/api/tags')
   assert.equal(opts.redirect,'error')
   return {ok:true,json:async()=>({models:[{name:model},{name:'extra'},{name:'private:cloud'},{name:'next',remote_host:'cloud'}]})}
 })
 assert.equal(count,1)
 assert.deepEqual(out,[{provider},{provider,model}])
})
test('offline hides choices',async()=>assert.deepEqual(await discover(providers,async()=>{throw Error()}),[]))
test('model switch recalculates guidance',()=>{
 assert.equal(run(),'common\n\nextra')
 assert.equal(run('next'),'common')
 assert.equal(run(),'common\n\nextra')
})
test('no cross-agent or cross-provider context',()=>{
 for(const other of ['openrouter','remote','other','unknown'])assert.equal(run(model,other),undefined)
 assert.equal(run(model,provider,'someone'),undefined)
})
test('no unknown or cloud model',()=>{for(const m of ['','sample:q4','private:cloud']) assert.equal(run(m),undefined)})
test('duplicate rules fail closed',()=>{profiles.push(profiles[0]);try{assert.equal(run(),undefined)}finally{profiles.pop()}})
test('skip remote and deceptive endpoints',async()=>{
 for (const baseUrl of ['http://127.0.0.1@invalid.example','http://user:pass@localhost','http://localhost/api','https://localhost','http://localhost?debug=1']) {
  let called=false
  assert.deepEqual(await discover({local:{...data,baseUrl}},async()=>{called=true}),[])
  assert.equal(called,false)
 }
})
test('ignore conversation text and remove profiles',()=>{
 const poison={get messages(){throw Error('read messages')},get prompt(){throw Error('read prompt')}}
 const ctx={agentId,modelProviderId:provider,modelId:model}
 assert.equal(hook(poison,ctx).appendSystemContext,'common\n\nextra')
 const removed=profiles.splice(0)
 try{assert.equal(hook(poison,ctx),undefined)}finally{profiles.push(...removed)}
})

test('a provider moved off the host immediately loses guidance',()=>{
 providers.workstation={...data,baseUrl:'https://example.org'}
 try {assert.equal(run(),undefined)} finally {providers.workstation=data}
})
test('inventory latest tag preserves the configured bare ID',async()=>{
 const rows=await discover({workstation:data},async()=>({ok:true,json:async()=>({models:[{name:'next:latest'}]})}))
 assert.deepEqual(rows,[{provider},{provider,model:'next'}])
})

test('exclude conflicting per-model API and endpoint overrides', async()=>{
 for(const override of [{api:'other'}, {baseUrl:'https://example.org'}, {baseUrl:'http://localhost:8010'}]) {
  const changed={...data,models:[{id:model,...override}]}
  providers.workstation=changed
  try {
   assert.equal(run(),undefined)
   assert.deepEqual(await discover({workstation:changed},async()=>({ok:true,json:async()=>({models:[{name:model}]})})),[])
  } finally {providers.workstation=data}
 }
})

test('CLI preload receives large snapshots over stdin', async()=>{
 const {execFileSync}=await import('node:child_process')
 const {fileURLToPath}=await import('node:url')
 const args=['config','set','example','x'.repeat(160000),'--expect-current-json','y'.repeat(160000)]
 const file=fileURLToPath(new URL('./cli-input.mjs',import.meta.url))
 const out=execFileSync(process.execPath,['--import',new URL('./cli-input.mjs',import.meta.url).href,'-e','console.log(process.argv.at(-1).length)',file],{input:JSON.stringify(args)})
 assert.equal(String(out).trim(),'160000')
})
