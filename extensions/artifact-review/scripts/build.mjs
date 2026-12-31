import {build} from 'esbuild';
import {writeFile,mkdir,readFile,readdir,rm,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
if('PLATFORM_DENY_KEY' in process.env)throw new Error('Build must not receive release secrets');
const sourceCommit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
async function signature(){
  const files=[];
  async function walk(path){const stat=await lstat(path);if(stat.isSymbolicLink())throw new Error('Build input symlink denied');if(stat.isDirectory()){for(const name of (await readdir(path)).sort())await walk(path+'/'+name);}else if(path!=='src/runtime.generated.ts')files.push(path);}
  for(const path of ['package.json','package-lock.json','src','scripts/build.mjs','scripts/stage-release.py','README.md','LICENSE','THIRD_PARTY_NOTICES.md'])await walk(path);
  const hash=createHash('sha256');for(const file of files.sort()){hash.update(file+'\0');hash.update(await readFile(file));}
  const manifest=JSON.parse(await readFile('openclaw.plugin.json','utf8'));delete manifest.controlUi;hash.update(JSON.stringify(manifest));return hash.digest('hex');
}
const before=await signature();
await mkdir('dist',{recursive:true});
const result=await build({entryPoints:['src/inspector.ts'],bundle:true,write:false,format:'iife',platform:'browser',target:'es2022',minify:true});
const code=result.outputFiles[0].text;const hash=createHash('sha256').update(code).digest('hex');const file='inspector.'+hash+'.js';
await writeFile('dist/'+file,code);
await writeFile('src/runtime.generated.ts','// Generated.\nexport const runtimeFile = '+JSON.stringify(file)+';\nexport const runtimePath = '+JSON.stringify('/plugins/arcforgelabs-artifact-review/runtime/'+hash+'.js')+';\n');
await build({entryPoints:['src/index.ts'],bundle:true,packages:'external',outfile:'dist/index.js',format:'esm',platform:'node',target:'node24'});
// Raw definePluginEntry does not carry authoring metadata for plugins build.
// The documented prebuilt UI contract supports this ordinary plugin entry.
const ui=await build({entryPoints:['src/control-ui.ts'],bundle:true,write:false,outdir:'.build',format:'esm',platform:'browser',target:'es2022',minify:true});
const uiHash=createHash('sha256');for(const f of ui.outputFiles)uiHash.update(f.contents);
const folder='dist/control-ui/'+uiHash.digest('hex');await mkdir(folder,{recursive:true});
const manifest=JSON.parse(await readFile('openclaw.plugin.json','utf8'));
manifest.controlUi={entry:folder+'/index.js',styles:[]};
for(const f of ui.outputFiles){const ext=f.path.endsWith('.css')?'css':'js';await writeFile(folder+'/index.'+ext,f.contents);if(ext==='css')manifest.controlUi.styles.push(folder+'/index.css');}
await writeFile('openclaw.plugin.json',JSON.stringify(manifest,null,2)+'\n');
// Retire only this builder's obsolete outputs, after the new manifest is complete.
for(const name of await readdir('dist'))if(/^inspector\.[a-f0-9]{64}\.js$/.test(name)&&name!==file)await rm('dist/'+name);
for(const name of await readdir('dist/control-ui'))if(/^[a-f0-9]{64}$/.test(name)&&folder!=='dist/control-ui/'+name)await rm('dist/control-ui/'+name,{recursive:true});
// Unknown output is never silently included in a public package.
const allowedFiles=new Set(['dist/index.js','dist/'+file,folder+'/index.js',folder+'/index.css','dist/build-receipt.json']);
const allowedDirs=new Set(['dist','dist/control-ui',folder]);
async function checkOutput(path){const stat=await lstat(path);if(stat.isSymbolicLink())throw new Error('Output symlink denied');if(stat.isDirectory()){if(!allowedDirs.has(path))throw new Error('Unexpected build directory; preserve and reconcile it before packing');for(const name of await readdir(path))await checkOutput(path+'/'+name);}else if(!allowedFiles.has(path))throw new Error('Unexpected build file; preserve and reconcile it before packing');}
await checkOutput('dist');
console.log('Built backend, public inspector and native UI: '+folder);

if(before!==await signature()||sourceCommit!==execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim())throw new Error('Source changed during build');
execFileSync('python3',['-I','scripts/stage-release.py','--record-build'],{stdio:'inherit'});
