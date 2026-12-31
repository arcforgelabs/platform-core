import {createServer} from 'node:http';
import {readFile,mkdtemp,rm,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve,sep} from 'node:path';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {register} from '../dist/index.js';
const dir=await mkdtemp(join(tmpdir(),'artifact-review-browser-'));
const methods=new Map(),routes=new Map();const factories=new Map();let service,descriptor;
const binding={agentId:'arc',sessionKey:'agent:arc:dashboard:review-test'};
const api={runtime:{state:{resolveStateDir:()=>dir}},registerHttpRoute:r=>routes.set(r.path,r),registerService:s=>service=s,session:{controls:{registerControlUiDescriptor:d=>descriptor=d}},registerTool:(f,o)=>factories.set(o.name,f),registerGatewayMethod:(n,h,opts)=>{assert.equal(opts.sessionAccess.mode,'write');assert.equal(opts.scope,'operator.write',n);assert.equal(opts.profileAccess,'required',n);methods.set(n,h);},inlineView:(id,payload,opts)=>({content:[{type:'text',text:opts.summary}],details:{pluginInlineView:{pluginId:'arcforgelabs-artifact-review',viewId:id,version:opts.version,payload,summary:opts.summary}}})};
const sends=[];
let sendOutcome='accepted';
let denySession=false;
register(api,async input=>{
  sends.push(input);
  assert.deepEqual(input.target,{sessionKey:binding.sessionKey,sessionId:'browser-incarnation'});
  if(sendOutcome==='throw')throw new Error('transport lost');
  return sendOutcome;
});
const html='<style>body{margin:24px}section{background:#edf4ff;border:2px solid #4976bd;padding:20px;margin:12px;border-radius:12px}h1{color:#172033}svg{height:150px;width:100%}</style><h1>Review sample — Δ</h1><details><summary>Normal control</summary><p>Normal interaction works.</p></details><section data-review-id="source" aria-label="Source card"><h2>Source</h2><p>Stored bytes stay fixed.</p></section><svg viewBox="0 0 360 150" role="img" aria-label="Flow"><g data-review-id="node" aria-label="Flow node"><rect x="10" y="15" width="110" height="70" fill="#487bff"/><text x="20" y="55" fill="white">A node</text></g><path data-review-id="arrow" data-review-for="node" d="M125 50 L290 50" stroke="#333" stroke-width="8"/><text data-review-id="label" data-review-for="node" x="150" y="35">Attached label</text></svg><section aria-label="Output card"><h2>Output</h2><p>A second target.</p></section><script>parent.document.body.dataset.escaped="yes";fetch("https://example.org/leak")</script><img src="https://example.org/tracker"><a href="https://example.org/nav">Blocked external navigation</a>';
const sha=createHash('sha256').update(html).digest('hex');
const tool=factories.get('artifact_review_publish').create({...binding,sessionId:'browser-incarnation',assertInvocationCurrent(){}});
const published=await tool.execute('test',{title:'Parallel review sample',html,sha256:sha});
assert.equal(descriptor.surface,'inline');assert.deepEqual(descriptor.requiredScopes,['operator.write']);assert.equal(published.details.pluginInlineView.version,1);
const payload=published.details.pluginInlineView.payload;

const beginParams={...binding,id:payload.id,version:0,requestId:'00000000-0000-4000-8000-000000000000',noteIds:[]};
const handler={params:beginParams,assertHandlerCurrent(){}};
const mutationWithoutTarget={assertCurrent(){},assertTargetCurrent(b){assert.deepEqual(b,binding);}};
const hostAccess=(overrides={})=>({
  target:{...binding,sessionId:'browser-incarnation',...overrides},
  assertCurrent(){if(denySession)throw Error('Session access ended.');}
});
await assert.rejects(()=>methods.get('artifact-review.send')({
  ...handler,sessionAccessAuthority:hostAccess({sessionId:'after-reset'}),
  sessionMutationAuthorization:{...mutationWithoutTarget,admittedTarget:hostAccess().target}
}),/earlier conversation incarnation/);
await assert.rejects(()=>methods.get('artifact-review.send')({
  ...handler,sessionAccessAuthority:hostAccess({sessionKey:'agent:arc:other'})
}),/does not match this review/);
await assert.rejects(()=>methods.get('artifact-review.send')({
  ...handler,sessionMutationAuthorization:mutationWithoutTarget
}),/identity is unavailable/);
const pixelHtml='<style>body{margin:0}main{margin-left:50px;margin-top:40px}.square{width:180px;height:180px;background:#f00;position:relative}.stripe{position:absolute;left:40px;top:0;width:20px;height:180px;background:#00f}</style><div class="square"><div class="stripe"></div></div>';
const pixelResult=await tool.execute('pixel',{title:'Offset pixel alignment',html:pixelHtml,sha256:createHash('sha256').update(pixelHtml).digest('hex')});const pixelPayload=pixelResult.details.pluginInlineView.payload;
const manifest=JSON.parse(await readFile('openclaw.plugin.json','utf8'));
const csp="default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; frame-src 'self' blob: http: https:; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self' ws: wss: data: blob:";
const harness=
'import plugin from "/'+manifest.controlUi.entry+'";'+
'const registrations={},listeners=new Set(),controller=new AbortController();window.rpc=[];window.views=[];'+
'const binding='+JSON.stringify(binding)+';const payload=location.search.includes("pixel")?'+JSON.stringify(pixelPayload)+':'+JSON.stringify(payload)+';'+
'const storage={version:1,assertCurrent(){},getItem:k=>sessionStorage.getItem(k),setItem:(k,v)=>sessionStorage.setItem(k,v),removeItem:k=>sessionStorage.removeItem(k)};'+
'const host={apiVersion:1,pluginId:"arcforgelabs-artifact-review",signal:controller.signal,basePath:"",locale:"en",connection:{connected:true,canRead:true,canWrite:true},recoveryStorage:storage,subscribe:f=>{listeners.add(f);return()=>listeners.delete(f)},request:async(method,params)=>{window.rpc.push(method);const r=await fetch("/rpc",{method:"POST",body:JSON.stringify({method,params})});const data=await r.json();if(!r.ok)throw Error(data.error);return data;},ui:{registerInlineView:v=>registrations.inline=v,registerPanel:v=>registrations.panel=v,registerReplacement:v=>registrations.composer=v,openPanel(){window.panel?.dispose?.();document.querySelector("#panel").replaceChildren();window.panel=registrations.panel.mount(document.querySelector("#panel"),context(binding));}},};'+
'function context(props){return {host,props,signal:controller.signal,presented:true,mountDefault(node){const p=document.createElement("p");p.textContent="Built-in composer placeholder (local harness)";node.append(p);return()=>p.remove();}}}'+
'window.setConnected=connected=>{host.connection.connected=connected;for(const listener of listeners)listener();};'+
'plugin.activate(host);registrations.inline.mount(document.querySelector("#inline"),context({...binding,payload,toolName:"artifact_review_publish",toolCallId:"test"}));'+
'window.mountComposer=()=>{window.composer?.dispose?.();const props={...binding,draft:"",canSend:false,sending:false,disabledReason:null,setDraft(){throw Error("Review must not write the host draft");},async send(){throw Error("Review must not use the stale composer snapshot");}};window.composerProps=props;window.composer=registrations.composer.mount(document.querySelector("#composer"),context(props));};window.ready=true;';
let server,browser;
try{
  server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://127.0.0.1');
      if(routes.has(url.pathname)){routes.get(url.pathname).handler(req,res);return;}
      if(url.pathname==='/rpc'){
        let body='';for await(const part of req)body+=part;if(body.length>4_000_000)throw Error('Too large');const {method,params}=JSON.parse(body);
        const result=await methods.get(method)({params,assertHandlerCurrent(){},sessionAccessAuthority:hostAccess(),sessionMutationAuthorization:mutationWithoutTarget});res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result));return;
      }
      res.setHeader('Content-Security-Policy',csp);
      if(url.pathname==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/'+manifest.controlUi.styles[0]+'"></head><body style="margin:0;--surface:#ffffff;--text:#172033;--accent:#487bff"><div id="inline"></div><div id="panel"></div><div id="composer"></div><script type="module" src="/harness.js"></script></body></html>');return;}
      if(url.pathname==='/harness.js'){res.setHeader('Content-Type','application/javascript');res.end(harness);return;}
      const path=resolve('.'+url.pathname);if(!path.startsWith(resolve('dist')+sep))throw Error('not found');res.setHeader('Content-Type',path.endsWith('.css')?'text/css':'application/javascript');res.end(await readFile(path));
    }catch(e){res.statusCode=400;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({error:e.message}));}
  });await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  await mkdir('.proof',{recursive:true});const results=[];
  const page=await browser.newPage({reducedMotion:'reduce',hasTouch:true});
  for(const viewport of [{width:1280,height:1000},{width:390,height:844}]){
    const priorSends=sends.length;await page.setViewportSize(viewport);const errors=[];const externals=[];const logs=[];page.on('console',m=>logs.push(m.text().slice(0,400))); page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>{if(r.url().startsWith('https:'))externals.push(r.url())});
    await page.goto(origin);await page.waitForFunction(()=>window.ready);await page.getByRole('button',{name:'Open Artifact Review',exact:true}).click();
    await page.getByRole('status').filter({hasText:'Review ready'}).waitFor({timeout:10000});
    const frame=page.frameLocator('iframe');assert.equal(await page.locator('iframe').getAttribute('sandbox'),'allow-scripts');
    await page.evaluate(()=>document.body.style.setProperty('--surface','#142433'));const child=await (await page.locator('iframe').elementHandle()).contentFrame();await child.waitForFunction(()=>getComputedStyle(document.documentElement).backgroundColor==='rgb(20, 36, 51)');await page.evaluate(()=>document.body.style.setProperty('--surface','#ffffff'));await child.waitForFunction(()=>getComputedStyle(document.documentElement).backgroundColor==='rgb(255, 255, 255)');
    await frame.getByText('Normal control',{exact:true}).click();await frame.getByText('Normal interaction works.').waitFor({state:'visible'});
    await page.getByRole('button',{name:'Inspect',exact:true}).click();if(viewport.width===390)await frame.locator('h1').tap();else await frame.locator('h1').click();await page.getByText('1 targets:',{exact:false}).waitFor();
    await page.getByRole('textbox',{name:'Review comment'}).fill('Make this heading clear.');await page.getByRole('button',{name:'Save note',exact:true}).click();await page.getByRole('status').filter({hasText:'Note saved. Nothing was sent.'}).waitFor();assert.equal(sends.length,priorSends);
    await page.getByRole('button',{name:'Group',exact:true}).click();await frame.locator('h2').first().click();await frame.locator('h2').last().click();await page.getByText('3 targets:',{exact:false}).waitFor();
    await page.getByRole('button',{name:'Focus document',exact:true}).click();await page.keyboard.press('Escape');await page.getByText('Selection cleared. Your comment remains.',{exact:true}).waitFor();await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');
    await page.getByRole('button',{name:'Region',exact:true}).click();
    await child.waitForFunction(()=>document.getElementById('ar-content')?.style.touchAction==='none');
    const box=await page.locator('iframe').boundingBox();
    await page.mouse.move(box.x+60,box.y+65);await page.mouse.down();await page.mouse.move(box.x+Math.min(box.width-20,290),box.y+180,{steps:5});await page.mouse.up();
    await page.locator('img[alt="Selected region preview"]:visible').waitFor({timeout:15000}).catch(async e=>{console.log({statuses:await page.getByRole('status').allTextContents(),logs});await page.screenshot({path:'.proof/crop-failure.png',fullPage:true});throw e;});await page.getByRole('textbox',{name:'Review comment'}).fill('Region needs more space.');await page.getByRole('button',{name:'Save note',exact:true}).click();await page.getByRole('status').filter({hasText:'Note saved. Nothing was sent.'}).waitFor();assert.equal(sends.length,priorSends);
    await page.reload();await page.waitForFunction(()=>window.ready);await page.getByRole('button',{name:'Open Artifact Review',exact:true}).click();await page.getByRole('status').filter({hasText:'Review ready'}).waitFor();await page.getByText('Region needs more space.',{exact:true}).first().waitFor();
    await page.evaluate(()=>window.mountComposer());await page.getByRole('button',{name:'Prepare chat handoff'}).click();await page.getByRole('button',{name:'Cancel handoff'}).click();assert.equal(sends.length,priorSends);
    await page.getByRole('button',{name:'Prepare chat handoff'}).click();
    await page.getByRole('button',{name:'Load review draft'}).click();
    await page.getByLabel('Review draft').waitFor({state:'visible'});
    await page.evaluate(()=>window.setConnected(false));
    denySession=true;
    await page.evaluate(()=>window.setConnected(true));
    assert.equal(await page.getByLabel('Review draft').isVisible(),false);
    await page.getByRole('button',{name:'Load review draft'}).click();
    await page.getByRole('status').filter({hasText:'Session access ended.'}).waitFor();
    assert.equal(await page.getByLabel('Review draft').isVisible(),false);
    assert.equal(sends.length,priorSends);
    denySession=false;
    await page.getByRole('button',{name:'Load review draft'}).click();await page.getByLabel('Review draft').waitFor({state:'visible'});
    const draft=await page.getByLabel('Review draft').textContent();assert.ok(draft.includes(sha));assert.equal(sends.length,priorSends);
    await page.getByRole('button',{name:'Confirm review send'}).click();await page.getByText('Chat admitted the handoff.',{exact:false}).waitFor();assert.equal(sends.length,priorSends+1);assert.equal(sends.at(-1).message,draft);
    assert.equal(await page.evaluate(()=>document.body.dataset.escaped),undefined);assert.deepEqual(externals,[]);assert.deepEqual(errors,[]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.evaluate(()=>scrollTo(0,0));await frame.locator('h1').waitFor({state:'visible'});await page.locator('iframe').screenshot({path:'.proof/frame-'+viewport.width+'.png'});await page.screenshot({path:'.proof/review-'+viewport.width+'.png',fullPage:true});
    results.push({viewport,themeUpdates:true,normal:true,selection:true,group:true,keyboard:true,cropNonblank:true,saveZeroSends:true,cancelZeroSends:true,reload:true,admissionOnly:true,hostileDenied:true,externalRequests:externals.length,pageErrors:errors});
    page.removeAllListeners();
    // Independent viewport fixtures retain artifacts; clear only this test-owned store by new HTML revision in a future run.
    const r=await methods.get('artifact-review.get')({params:{...binding,id:payload.id},assertHandlerCurrent(){},sessionMutationAuthorization:{admittedTarget:{...binding,sessionId:'browser-incarnation'},assertCurrent(){},assertTargetCurrent(){}}});assert.equal(r.attempts.at(-1).outcome,'admitted');
    const downstreamKey=createHash('sha256').update('arcforgelabs-artifact-review:'+payload.id+':'+r.attempts.at(-1).id).digest('hex');
    assert.equal(sends.at(-1).idempotencyKey,downstreamKey);
  }
  // Actual user clicks through the native bundle; the host result remains a local stub.
  await page.getByRole('button',{name:'Inspect',exact:true}).click();await page.frameLocator('iframe').locator('h1').tap();
  await page.getByRole('textbox',{name:'Review comment'}).fill('Transport failure must keep this note.');await page.getByRole('button',{name:'Save note',exact:true}).click();await page.getByRole('status').filter({hasText:'Note saved. Nothing was sent.'}).waitFor();
  sendOutcome='throw';await page.getByRole('button',{name:'Prepare chat handoff'}).click();await page.getByRole('button',{name:'Load review draft'}).click();await page.getByLabel('Review draft').waitFor({state:'visible'});await page.getByRole('button',{name:'Confirm review send'}).click();await page.getByText('Outcome unknown. Check chat. Do not resend.',{exact:false}).waitFor();
  const afterFailure=await methods.get('artifact-review.get')({params:{...binding,id:payload.id},assertHandlerCurrent(){},sessionMutationAuthorization:{admittedTarget:{...binding,sessionId:'browser-incarnation'},assertCurrent(){},assertTargetCurrent(){}}});assert.equal(afterFailure.attempts.at(-1).outcome,'unknown');assert.equal(afterFailure.notes.at(-1).comment,'Transport failure must keep this note.');
  await assert.rejects(()=>methods.get('artifact-review.send')({
    ...handler,sessionAccessAuthority:hostAccess(),params:{
      ...beginParams,version:afterFailure.version,noteIds:afterFailure.attempts.at(-1).noteIds
    }
  }),/do not resend/);
  await page.getByRole('button',{name:'Prepare chat handoff'}).click();await page.getByText('No new Unsent notes.',{exact:false}).waitFor();assert.equal(sends.length,3);
  results.push({transportFailureKeepsNotes:true,unknownPreventsResend:true});
  const snapshot=await methods.get('artifact-review.get')({params:{...binding,id:payload.id},assertHandlerCurrent(){},sessionMutationAuthorization:{admittedTarget:{...binding,sessionId:'browser-incarnation'},assertCurrent(){},assertTargetCurrent(){}}});
  const regionNote=snapshot.notes.find(n=>n.capture.png);assert.ok(regionNote.capture.targets.length>0);
  const reader=factories.get('artifact_review_read').create({...binding,sessionId:'browser-incarnation',assertInvocationCurrent(){}});
  const readback=await reader.execute('read',{id:payload.id,noteId:regionNote.id});assert.equal(readback.content[1].type,'image');
  const resetReader=factories.get('artifact_review_read').create({...binding,sessionId:'after-reset',assertInvocationCurrent(){}});await assert.rejects(()=>resetReader.execute('read',{id:payload.id}),/incarnation/);
  await page.goto(origin+'/?pixel');await page.waitForFunction(()=>window.ready);await page.getByRole('button',{name:'Open Artifact Review'}).click();await page.getByRole('status').filter({hasText:'Review ready'}).waitFor();await page.getByRole('button',{name:'Region',exact:true}).click();
  const pixelFrame=await (await page.locator('iframe').elementHandle()).contentFrame();
  await pixelFrame.waitForFunction(()=>document.getElementById('ar-content')?.style.touchAction==='none');
  const pixelBox=await page.locator('iframe').boundingBox();await page.mouse.move(pixelBox.x+83,pixelBox.y+73);await page.mouse.down();await page.mouse.move(pixelBox.x+163,pixelBox.y+153,{steps:4});await page.mouse.up();
  await page.locator('img[alt="Selected region preview"]:visible').waitFor();const colors=await page.locator('img[alt="Selected region preview"]').evaluate(img=>{const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;const cx=c.getContext('2d');cx.drawImage(img,0,0);return [0,30,60].map(x=>[...cx.getImageData(x,20,1,1).data]);});
  assert.deepEqual(colors,[[255,0,0,255],[0,0,255,255],[255,0,0,255]]);results.push({offsetRootPixelAlignment:true});
  await writeFile('.proof/browser-results.json',JSON.stringify({kind:'local host adapter, not an installed Gateway or real chat',results},null,2));console.log(JSON.stringify(results));
}finally{await browser?.close();await new Promise(r=>server?server.close(r):r());service?.stop();await rm(dir,{recursive:true,force:true});}
