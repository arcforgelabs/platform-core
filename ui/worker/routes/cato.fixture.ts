// Opt-in workstation test only. Use a synthetic ticket, never a customer transcript.
import { execFile } from 'node:child_process'
import { createChatwootReader } from '../chatwoot-api'
import { localSupport } from './local-support.fixture'

const command = `
set -eu
test "$(id -un)" = arcforge-local-pilot
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
cd "$d"
p=/home/arcforge-local-pilot/.local
env -i HOME="$d" PATH=/usr/bin:/bin OLLAMA_API_KEY=local "$p/bin/bun" "$p/share/arcforge-openclaw/package/node_modules/openclaw/openclaw.mjs" agent exec --isolated --cwd "$d" --config-override '{"tools":{"deny":["*"]},"agents":{"defaults":{"skipBootstrap":true}}}' --model ollama/muse-glimmer-1.5:30b-q4_K --thinking off --timeout 80 --json --message-file -
`

export async function verifyCatoInbox(token: string) {
  const reader = createChatwootReader(
    {
      origin: 'https://app.chatwoot.com',
      accountId: 202248,
      inboxIds: new Set([165601]),
      token,
    },
    async (url, init) => {
      if (
        init?.method !== 'GET' ||
        String(url) !==
          'https://app.chatwoot.com/api/v1/accounts/202248/inboxes/165601'
      )
        throw new Error('Only inbox verification is allowed')
      return fetch(url, init)
    }
  )
  await reader.requirePlatformInbox(165601)
}

export function catoSupport(staff: string, agent: string, scope: string) {
  const broker = localSupport(staff, agent, new Map())
  return {
    ...broker,
    draft: async (
      binding: NonNullable<Awaited<ReturnType<typeof broker.binding>>>,
      input: Parameters<typeof broker.draft>[1]
    ) => {
      if (
        binding.staffAccount !== staff ||
        binding.agent !== agent ||
        binding.mode !== 'isolated-drafts' ||
        (await broker.binding(staff))?.revision !== binding.revision ||
        input.scope !== scope ||
        input.question !== 'How do I pair a laptop?'
      )
        return null
      const out = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          'wsl.exe',
          [
            '-d',
            'Ubuntu',
            '-u',
            'arcforge-local-pilot',
            '--exec',
            'bash',
            '-c',
            command,
          ],
          {
            windowsHide: true,
            timeout: 100000,
            env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH },
          },
          (error, stdout) =>
            error
              ? reject(new Error('Local OpenClaw unavailable'))
              : resolve(stdout)
        )
        child.stdin?.end(
          'Draft one short support reply. Use only this reviewed note: Select Pair in Devices. Do not use tools. Fictional request: ' +
            input.question
        )
      })
      const r = JSON.parse(out)
      if (
        !r.ok ||
        r.provider !== 'ollama' ||
        r.model !== 'muse-glimmer-1.5:30b-q4_K' ||
        r.bridgeCalls?.call !== 0
      )
        return null
      return r.final
    },
  }
}
