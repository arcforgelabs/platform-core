// Workstation-only synthetic fixture. No real ticket content or credentials.
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { localSupport } from './local-support.fixture'
import type { SupportRuntime } from './support-draft'

export const question = 'Which pairing code should I use?'
export async function supportLab(
  staff: string,
  agent: string,
  notes: Map<string, string>
) {
  const db = new PGlite()
  await db.exec(`
    CREATE TABLE notes(scope text PRIMARY KEY, code text NOT NULL);
    CREATE ROLE lab_reader NOLOGIN NOBYPASSRLS;
    GRANT SELECT ON notes TO lab_reader;
    ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own ON notes FOR SELECT TO lab_reader
      USING(scope = current_setting('lab.scope',true));
  `)
  for (const [scope, code] of notes) {
    await db.query('INSERT INTO notes VALUES($1,$2)', [scope, code])
  }
  const retrieve = (scope?: string) =>
    db.transaction(async (tx) => {
      await tx.exec('SET LOCAL ROLE lab_reader')
      if (scope)
        await tx.query("SELECT set_config('lab.scope',$1,true)", [scope])
      // Intentionally unfiltered so an RLS regression exposes extra rows in tests.
      return (
        await tx.query<{ code: string }>('SELECT code FROM notes')
      ).rows.map((r) => r.code)
    })
  const sessions = new Set<string>()
  const broker = localSupport(staff, agent, new Map())
  const runtime: SupportRuntime = {
    ...broker,
    async draft(binding, input) {
      const valid = async () =>
        binding.staffAccount === staff &&
        binding.agent === agent &&
        binding.mode === 'isolated-drafts' &&
        binding.revision === (await broker.binding(staff))?.revision
      if (!(await valid()) || input.question !== question) return null
      const codes = await retrieve(input.scope)
      if (codes.length !== 1 || codes[0] !== notes.get(input.scope)) return null
      return runtime.guidedDraft!(binding, {
        question: input.question,
        guide: codes[0],
      })
    },
    async guidedDraft(binding, input) {
      const valid = async () =>
        binding.staffAccount === staff &&
        binding.agent === agent &&
        binding.mode === 'isolated-drafts' &&
        binding.revision === (await broker.binding(staff))?.revision
      if (input.question !== question) return null
      const example =
        input.guide === 'Open Devices and select Pair. Enter LAB-765432.'
      const code = example ? 'LAB-765432' : input.guide
      if (!/^LAB-[0-9]{6}$/.test(code) || !(await valid())) return null
      const prompt = example
        ? 'Draft a short support reply to this fictional customer. Use only this approved guide. Include Devices, Pair and the exact code. Guide: ' +
          input.guide +
          ' Request: ' +
          input.question
        : 'Fictional support test. Reply with only the pairing code from this approved note. Note: ' +
          code +
          '. Request: ' +
          input.question
      const out = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          process.platform === 'linux' ? '/usr/bin/python3' : 'wsl.exe',
          process.platform === 'linux'
            ? ['-I', 'worker/routes/support-lab.py']
            : [
                '-d',
                'Ubuntu',
                '-u',
                'arcforge-local-pilot',
                '--exec',
                'python3',
                '-I',
                'worker/routes/support-lab.py',
              ],
          {
            windowsHide: true,
            timeout: 115000,
            env:
              process.platform === 'linux'
                ? {
                    PATH: '/usr/bin:/bin',
                    SUPPORT_LAB_PACKAGED: process.env.SUPPORT_LAB_PACKAGED,
                  }
                : {
                    SystemRoot: process.env.SystemRoot,
                    PATH: process.env.PATH,
                  },
          },
          (error, stdout) =>
            error ? reject(new Error('Support Lab failed')) : resolve(stdout)
        )
        child.stdin?.end(prompt)
      })
      const { result: r, prompts } = JSON.parse(out)
      if (
        !r.ok ||
        r.provider !== 'ollama' ||
        r.model !== 'muse-glimmer-1.5:30b-q4_K' ||
        !r.sessionId ||
        sessions.has(r.sessionId) ||
        r.bridgeCalls?.call !== 0 ||
        r.bridgeCalls.search !== 0 ||
        r.bridgeCalls.describe !== 0 ||
        prompts.length !== 1 ||
        prompts[0].map((m: { role: string }) => m.role).join(',') !==
          'system,user,user' ||
        !prompts[0][2].content.includes('## Temporal Context') ||
        !prompts[0][1].content.includes(prompt) ||
        JSON.stringify(prompts)
          .match(/LAB-[0-9]{6}/g)
          ?.join() !== code ||
        (example
          ? !r.final.includes(code) ||
            !/devices/i.test(r.final) ||
            !/pair/i.test(r.final)
          : r.final.trim() !== code) ||
        !(await valid())
      )
        return null
      sessions.add(r.sessionId)
      return r.final.trim()
    },
  }
  return { runtime, retrieve, sessions, close: () => db.close() }
}
