// Run from ui: node vendor/openclaw-lobsterdex/export.mjs <upstream-package>
import { createServer } from 'node:http'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import { resolve, join, basename } from 'node:path'
import { chromium } from 'playwright'
const root = resolve(process.argv[2])
const build = JSON.parse(await readFile(join(root, 'dist/build-info.json'), 'utf8'))
if (build.commit !== 'bc061f935bfd79ad09e3e98c6df9f2e8f1e28bea') throw Error('Wrong upstream revision')
const assets = join(root, 'dist/control-ui/assets')
const moduleName = (await readdir(assets)).find(n => /^lobster-image-.*.js$/.test(n))
const paletteSource = await readFile(new URL('./source/ui/src/components/lobster-pet-palettes.ts', import.meta.url), 'utf8')
const shellColors = Object.fromEntries([...paletteSource.matchAll(/id: "([a-z]+)", shell: "([^"]+)"/g)].map(m => [m[1], m[2]]))
const ids = Object.keys(shellColors)
const server = createServer(async (req,res)=>{
  try {
    if(req.url==='/') {res.setHeader('content-type','text/html');res.end('<!doctype html><html><body></body></html>');return}
    const name=basename(req.url)
    res.setHeader('content-type',name.endsWith('.css')?'text/css':'text/javascript')
    res.end(await readFile(join(assets,name)))
  }catch{res.writeHead(404);res.end()}
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']})
try{
 const page=await browser.newPage()
 await page.clock.setFixedTime(new Date('2026-11-18T00:00:00Z'))
 await page.goto('http://127.0.0.1:'+server.address().port)
 const exported=await page.evaluate(async({moduleName,ids})=>{
   const mod=await import('/'+moduleName)
   mod.t()
   const result=[]
   for(const id of ids){const image=await mod.n(id);if(!image)throw Error('Cannot export '+id);result.push({id,svg:decodeURIComponent(image.src.split(',').slice(1).join(','))})}
   return result
 },{moduleName,ids})
 for(const {id,svg} of exported) await writeFile(new URL('../../public/lobsterdex/'+id+'.svg',import.meta.url),svg+'\n')
 await writeFile(new URL('./shell-colors.json',import.meta.url),JSON.stringify(shellColors,null,2)+'\n')
 console.log('Exported '+exported.length+' upstream SVG characters')
}finally{await browser.close();server.close()}
