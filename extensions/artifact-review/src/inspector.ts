import {toCanvas} from 'html-to-image';
import type {Target, Rect, Capture} from './model.ts';
// Bundled once by the plugin. No authored script or host capability enters this realm.
const content=document.getElementById('ar-content')!;
const overlay=document.createElement('div');
overlay.setAttribute('aria-hidden','true');
overlay.style.cssText='position:fixed;inset:0;pointer-events:none;z-index:2147483647';
document.body.append(overlay);
const nodes=[...content.querySelectorAll('*')].filter(n=>!['style','defs','title','desc','script'].includes(n.localName)).slice(0,4000);
const paths=new Map<Element,string>();
for(const n of nodes){
  let e:Element|null=n;const parts:string[]=[];
  while(e && e!==content){const p=e.parentElement;if(!p)break;parts.unshift(e.localName+':nth-of-type('+([...p.children].filter(c=>c.localName===e!.localName).indexOf(e)+1)+')');e=p;}
  paths.set(n,parts.join(' > '));
}
let port:MessagePort|undefined, mode='off', group=false, chosen:Element[]=[], cursor=0, capturing=false;
let start:{x:number;y:number}|undefined;
const rect=(e:Element):Rect=>{const r=e.getBoundingClientRect();return {x:Math.max(0,r.x+scrollX),y:Math.max(0,r.y+scrollY),width:r.width,height:r.height};};
const describe=(e:Element):Target=>({path:paths.get(e)!,label:(e.getAttribute('aria-label')||e.getAttribute('data-review-label')||e.textContent||e.localName).trim().slice(0,160),tag:e.localName,rect:rect(e),related:related(e).map(n=>n.getAttribute('data-review-id')||n.id||paths.get(n)!).slice(0,16)});
function related(e:Element):Element[]{
  const owner=e.closest('[data-review-id],[id]');const id=owner?.getAttribute('data-review-id')||owner?.id;
  if(!id)return [];
  return nodes.filter(n=>(n.getAttribute('data-review-for')||'').split(' ').includes(id)).slice(0,16);
}
function draw(hover?:Element){
  overlay.replaceChildren();
  for(const n of [...new Set([...chosen,...chosen.flatMap(related),...(hover?[hover]:[])])].slice(0,64)){
    const r=n.getBoundingClientRect();const box=document.createElement('div');box.style.cssText='position:absolute;border:2px solid var(--accent,#487bff);background:color-mix(in srgb,var(--accent,#487bff) 12%,transparent);box-sizing:border-box';
    Object.assign(box.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'});overlay.append(box);
  }
}
const viewport=()=>({width:innerWidth,height:innerHeight,scrollX,scrollY});
function emit(){draw();if(!chosen.length){port?.postMessage({type:'clear'});return;}port?.postMessage({type:'capture',capture:{v:1,renderer:1,viewport:viewport(),targets:chosen.map(describe)}});}
function select(e:Element){if(!paths.has(e))return;chosen=group?(chosen.includes(e)?chosen.filter(n=>n!==e):[...chosen,e].slice(0,32)):[e];emit();}
addEventListener('message',function init(event){
  if(event.source!==parent||event.data?.type!=='ar-init'||event.data.v!==1||event.ports.length!==1||port)return;
  port=event.ports[0];
  port.onmessage=e=>{const m=e.data;if(m?.type==='mode'&&['off','inspect','region'].includes(m.mode)){mode=m.mode;group=m.group===true;content.style.touchAction=mode==='region'?'none':'auto';draw();}
    if(m?.type==='theme'&&m.tokens&&typeof m.tokens==='object')for(const [k,v] of Object.entries(m.tokens))if(['--surface','--text','--accent','--card','--muted','--border','--font-body'].includes(k)&&typeof v==='string'&&v.length<256)document.documentElement.style.setProperty(k,v);
  };
  port.postMessage({type:'ready',v:1,count:nodes.length});removeEventListener('message',init);
});
content.addEventListener('click',e=>{if(mode==='off')return;e.preventDefault();e.stopImmediatePropagation();if(mode==='inspect'&&e.isTrusted&&e.target instanceof Element)select(e.target);},true);
content.addEventListener('pointermove',e=>{if(mode==='inspect'&&e.target instanceof Element)draw(e.target);if(mode==='region'&&start){overlay.replaceChildren();const b=document.createElement('div');b.style.cssText='position:absolute;border:2px dashed var(--accent,#487bff);background:#487bff22';Object.assign(b.style,{left:Math.min(start.x,e.clientX)+'px',top:Math.min(start.y,e.clientY)+'px',width:Math.abs(e.clientX-start.x)+'px',height:Math.abs(e.clientY-start.y)+'px'});overlay.append(b);}});
content.addEventListener('pointerdown',e=>{if(mode==='region'&&e.isTrusted&&!capturing){e.preventDefault();start={x:e.clientX,y:e.clientY};content.setPointerCapture(e.pointerId);}});
content.addEventListener('pointerup',async e=>{
  if(mode!=='region'||!start||capturing)return;
  const a=start;start=undefined;capturing=true;overlay.replaceChildren();
  try{
    const region={x:Math.min(a.x,e.clientX)+scrollX,y:Math.min(a.y,e.clientY)+scrollY,width:Math.abs(e.clientX-a.x),height:Math.abs(e.clientY-a.y)};
    if(region.width<8||region.height<8)throw new Error('Select a region at least 8 pixels wide and high.');
    const width=Math.ceil(content.scrollWidth),height=Math.ceil(content.scrollHeight);
    if(width*height>4_000_000||width>4096||height>8192)throw new Error('This document is too large for capture. Use a smaller review revision.');
    const origin=content.getBoundingClientRect();
    const cropX=region.x-(origin.x+scrollX),cropY=region.y-(origin.y+scrollY);
    if(cropX<0||cropY<0||cropX+region.width>width||cropY+region.height>height)throw new Error('Select a region fully inside the document.');
    const shot=await toCanvas(content,{width,height,pixelRatio:1,skipFonts:true,style:{margin:'0',position:'static',inset:'auto',transform:'none'},backgroundColor:getComputedStyle(document.body).backgroundColor||'#ffffff'});
    const crop=document.createElement('canvas');crop.width=Math.ceil(region.width);crop.height=Math.ceil(region.height);const cx=crop.getContext('2d')!;
    cx.drawImage(shot,cropX,cropY,region.width,region.height,0,0,crop.width,crop.height);
    const png=crop.toDataURL('image/png');if(png.length>1_400_000)throw new Error('Capture is too large. Select a smaller region.');
    port?.postMessage({type:'capture',capture:{v:1,renderer:1,viewport:viewport(),targets:nodes.filter(n=>{const r=rect(n);return r.width>0&&r.height>0&&r.x<region.x+region.width&&r.x+r.width>region.x&&r.y<region.y+region.height&&r.y+r.height>region.y;}).slice(0,32).map(describe),region,png} satisfies Capture});
  }catch(error){port?.postMessage({type:'error',message:error instanceof Error?error.message:'Capture failed.'});}finally{capturing=false;draw();}
});
content.addEventListener('pointercancel',()=>{start=undefined;draw();});
addEventListener('keydown',e=>{
  if(mode!=='inspect'||!e.isTrusted)return;
  const visible=nodes.filter(n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0;});
  if(['ArrowDown','ArrowUp','Enter',' ','Escape'].includes(e.key)){e.preventDefault();if(e.key==='Escape'){chosen=[];emit();return;}if(e.key==='ArrowDown'||e.key==='ArrowUp'){cursor=(cursor+(e.key==='ArrowDown'?1:-1)+visible.length)%visible.length;visible[cursor]?.scrollIntoView({block:'nearest'});draw(visible[cursor]);}else if(visible[cursor])select(visible[cursor]);}
});
addEventListener('scroll',()=>draw(),{passive:true});addEventListener('resize',()=>draw());
