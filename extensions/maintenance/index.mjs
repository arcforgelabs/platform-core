import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { updateCommand } from './command.mjs'
import { updates } from './updates.mjs'

// The tool accepts no command, package, path or approval supplied by the model.
const execute = promisify(execFile)
export async function cli(args) {
  const options = {
    timeout: 120000,
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...process.env,
      NO_COLOR: '1',
      npm_config_registry: 'https://registry.npmjs.org/',
      OPENCLAW_CLAWHUB_URL: 'https://clawhub.ai',
      CLAWHUB_URL: 'https://clawhub.ai',
    },
  }
  let stdout
  try {
    // Resolve from the running gateway, never the agent workspace. Node can
    // launch this entry directly even when Windows only has a .cmd shim.
    const entry = createRequire(process.argv[1]).resolve('openclaw/cli-entry')
    const result = await execute(process.execPath, [entry, ...args], options)
    stdout = result.stdout
  } catch (error) {
    if (args[2] === 'plugins.install') {
      for (const stream of [error.stdout, error.stderr]) {
        try {
          const response = JSON.parse(stream)
          if (response.ok === false && response.error?.details) return response
        } catch { /* Ignore unstructured CLI errors. */ }
      }
    }
    throw Error('OpenClaw command failed')
  }
  return args.includes('--json') ? JSON.parse(stdout) : stdout
}

let busy = false
export async function exclusive(fn) {
  if (busy) throw Error('Maintenance already in progress')
  busy = true
  try { return await fn() } finally { busy = false }
}

export default {
  id: 'agent-maintenance',
  name: 'Maintenance',
  description: 'Check for plugin updates. Choose which ones to approve in chat.',
  register(api) {
    api.registerCommand(updateCommand({ run: cli, exclusive, log: message => api.logger.info(message) }))
    api.registerTool({
      name: 'agent_maintenance',
      description: 'Find plugin updates for you to review and approve in chat.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: ['check_updates'],
            description: 'Ask the user to run /pluginupdates review <id> in chat. Never submit approval commands.',
          },
        },
      },
      async execute(_id, input) {
        let details
        try {
          if (input?.action !== 'check_updates' || Object.keys(input).length !== 1)
            throw Error('Expected check_updates')
          details = { packages: await updates(cli, undefined, api.config?.update?.channel) }
        } catch {
          details = { ok: false, message: 'Could not verify updates. Ask an administrator to run /pluginupdates.' }
        }
        return { details, content: [{ type: 'text', text: JSON.stringify(details) }] }
      },
    })
  },
}
