import { delimiter, join } from 'node:path'
import { existsSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { guidance, endpoint, eligible } from './index.mjs'

export async function discover(providers, get = fetch) {
  const options = []
  for (const [provider, data] of Object.entries(providers)) {
    const url = endpoint(provider, data)
    if (!url) continue
    try {
      const res = await get(new URL('/api/tags', url), { redirect:'error', signal:AbortSignal.timeout(2500) })
      if (!res.ok) continue
      const live = new Set((await res.json()).models.filter(m => !m.remote_host && !m.remote_model).map(m => m.name))
      const models = [...new Set(data.models.map(m => m.id))].filter(id =>
        eligible(provider,data,id) && /^[a-zA-Z0-9_./:-]{1,256}$/.test(id) && (live.has(id) || (!id.split('/').at(-1).includes(':') && live.has(id + ':latest'))) && !/(^|[:-])cloud($|[:-])/i.test(id))
      if (models.length) options.push({provider}, ...models.map(model => ({provider, model})))
    } catch { /* Offline providers do not produce choices. */ }
  }
  return options
}

function cli(args, options) {
  const entry = process.env.OPENCLAW_CLI_ENTRYPOINT ??
    (process.platform === 'win32' ? join(process.env.APPDATA, 'npm/node_modules/openclaw/openclaw.mjs')
      : (process.env.PATH ?? '').split(delimiter).filter(Boolean)
        .map(dir => join(dir, 'openclaw')).find(file => existsSync(file)))
  if (!entry) throw Error('Set OPENCLAW_CLI_ENTRYPOINT to the installed openclaw.mjs')
  const target = realpathSync(entry)
  if (!target.endsWith('.mjs')) throw Error('Set OPENCLAW_CLI_ENTRYPOINT to the installed openclaw.mjs')
  // The CLI only supports optimistic concurrency on single-path writes.
  // Supply both snapshots through stdin before the CLI processes its arguments.
  // Match OpenClaw's Windows stack before launch. The CLI must consume
  // stdin once, without forwarding snapshots through a respawn.
  const flags = process.platform === 'win32' ? ['--stack-size=8192'] : []
  const env = {...process.env, OPENCLAW_NO_RESPAWN:'1', NODE_DISABLE_COMPILE_CACHE:'1'}
  return execFileSync(process.execPath, [...flags, '--import', new URL('./cli-input.mjs',import.meta.url).href, target],
    {...options, env, input:JSON.stringify(args), stdio:['pipe',...options.stdio.slice(1)]})
}

function read(path) {
  return JSON.parse(cli(['config','get',path,'--json'],{stdio:['ignore','pipe','ignore'],timeout:45000}))
}

async function main() {
  const agentId = process.argv[2]
  if (!agentId || !/^[a-zA-Z0-9_-]+$/.test(agentId)) throw Error('agent')
  let providers
  try { providers = read('models.providers') } catch {
    throw Error('Configure an explicit local Ollama provider and model list.')
  }
  const options = await discover(providers)
  if (!options.length) throw Error('No explicit configured local Ollama models matched live inventory.')
  const path = 'plugins.entries.model-instructions.config'
  const config = read(path)
  if (config.agentId && config.agentId !== agentId) throw Error('agent mismatch')
  let profiles = config.profiles ?? []
  const ui = createInterface({input:process.stdin,output:process.stderr})
  try {
    while (true) {
      options.forEach((o,i) => {
        const current = profiles.find(p => p.provider === o.provider && p.model === o.model)
        const info = o.model && providers[o.provider].models.find(m => m.id === o.model)
        const detail = info ? '  (context ' + (info.contextWindow ?? 'default') + ', max output ' + (info.maxTokens ?? 'default') + ')' : ''
        console.error(i+1, o.provider, o.model ?? '[provider default]', detail, JSON.stringify(current?.instructions ?? ''))
      })
      const answer = await ui.question('Number to edit, Enter to finish: ')
      if (!answer) break
      const row = options[Number(answer)-1]
      if (!row) continue
      const instructions = (await ui.question('Instructions (blank removes this rule): ')).trim()
      if (instructions.length > 2000) { console.error('Maximum 2000 characters'); continue }
      profiles = profiles.filter(p => p.provider !== row.provider || p.model !== row.model)
      if (instructions) profiles.push({...row,instructions})
      if (row.model) console.error('Effective:',JSON.stringify(guidance({agentId,profiles},
        {agentId,modelProviderId:row.provider,modelId:row.model})?.appendSystemContext ?? ''))
    }
    if (JSON.stringify(profiles) === JSON.stringify(config.profiles)) return
    if (profiles.length > 128) throw Error('Too many rules')
    if (await ui.question('Save these rules on this gateway? Type yes to save: ') !== 'yes') return
    cli(['config','set',path,JSON.stringify({agentId,profiles}),
      '--strict-json','--expect-current-json',JSON.stringify(config)],{stdio:['pipe','inherit','inherit'],timeout:45000})
    console.log('Saved. Wait for the gateway to reload before testing.')
  } finally { ui.close() }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => {
    if (/^(Configure an explicit|No explicit configured|Set OPENCLAW_CLI_ENTRYPOINT)/.test(error.message)) console.error(error.message)
    console.error('Check agent ID, OpenClaw config access and local Ollama availability. Check saved rules before retrying.'); process.exitCode=1 })
