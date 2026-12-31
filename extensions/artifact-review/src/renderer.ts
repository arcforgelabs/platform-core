import DOMPurify from 'dompurify';
import {runtimePath} from './runtime.generated.ts';
import {MAX_HTML} from './model.ts';
export function renderDocument(html:string):string{
  if(new TextEncoder().encode(html).length>MAX_HTML)throw new Error('Artifact exceeds the renderer limit.');
  const clean=DOMPurify.sanitize(html,{WHOLE_DOCUMENT:true,USE_PROFILES:{html:true,svg:true,svgFilters:true},FORBID_TAGS:['script','iframe','object','embed','form','input','textarea','select','button','link','meta','base','foreignObject','animate','set'],FORBID_ATTR:['srcset','autofocus','nonce','formaction','target'],ADD_ATTR:['data-review-id','data-review-for','data-review-label']});
  const parsed=new DOMParser().parseFromString(clean,'text/html');
  if(parsed.querySelectorAll('*').length>4000)throw new Error('Artifact exceeds 4,000 elements.');
  for(const e of parsed.querySelectorAll('*')){
    for(const a of [...e.attributes]){
      if(a.name.startsWith('data-ar-')||a.name==='id'&&a.value.startsWith('ar-'))e.removeAttribute(a.name);
      if(['href','xlink:href','src'].includes(a.name)&&!a.value.startsWith('#')&&!['png','jpeg','webp'].some(m=>a.value.startsWith('data:image/'+m+';base64,')))e.removeAttribute(a.name);
    }
  }
  // A removed external src must not become a fetch of the embedding page during capture.
  for(const image of parsed.querySelectorAll('img'))if(!image.getAttribute('src'))image.remove();
  const styles=[...parsed.querySelectorAll('style')].map(e=>e.outerHTML).join('');
  for(const s of parsed.querySelectorAll('style'))s.remove();
  const scriptUrl=new URL(runtimePath,location.origin).href;
  const csp="default-src 'none'; script-src "+scriptUrl+"; style-src 'unsafe-inline'; img-src data: blob:; font-src 'none'; connect-src 'none'; media-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+csp+'"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html{color:var(--text,#172033);background:var(--surface,#fff);font-family:var(--font-body,system-ui)}body{margin:0}#ar-content{padding:12px;box-sizing:border-box;min-height:100vh;overflow-wrap:anywhere}img,svg{max-width:100%}@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}</style>'+styles+'</head><body><main id="ar-content">'+parsed.body.innerHTML+'</main><script src="'+scriptUrl+'"></script></body></html>';
}
