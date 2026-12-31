import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'

test(
  'private RPC through Worker and durable object',
  { timeout: 20000 },
  async (t) => {
    const common = { compatibilityDate: '2026-01-01', modules: true }
    const mf = new Miniflare(
      convertV4MiniflareOptions({
        workers: [
          {
            ...common,
            name: 'caller',
            serviceBindings: { BROKER: 'broker' },
            script: `export default {async fetch(req,env) {
 if (req.method === 'GET') return env.BROKER.fetch(req)
 const [method,...args]=await req.json()
 const value=await env.BROKER[method](...args)
 return Response.json(value??null)
}}`,
          },
          {
            ...common,
            name: 'broker',
            script: stripTypeScriptTypes(
              readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
            ),
            durableObjects: {
              ACCOUNTS: { className: 'StaffAccount', useSQLite: true },
            },
          },
        ],
      })
    )
    t.after(() => mf.dispose())
    assert.equal((await mf.dispatchFetch('https://example.test')).status, 404)
    async function rpc(...args) {
      const res = await mf.dispatchFetch('https://example.test', {
        method: 'POST',
        body: JSON.stringify(args),
      })
      if (!res.ok) throw Error(await res.text())
      return res.json()
    }
    const staff = 'a',
      box = 'b12345',
      bot = 'support'
    const b = await rpc('bindAgent', staff, box)
    assert.deepEqual(await rpc('binding', staff), b)
    assert.equal(await rpc('binding', 'other'), null)
    const start = () =>
      rpc('guidedDraft', b, { question: 'q', guide: 'g', conversation: 123 })
    const claim = () => rpc('claim', staff, box, bot)
    async function take() {
      for (let i = 0; i < 50; i++) {
        const j = await claim()
        if (j) return j
        await new Promise((r) => setTimeout(r, 20))
      }
      assert.fail('missing job')
    }
    const draft = start()
    assert.equal(await rpc('claim', staff, 'b99999', bot), null)
    const job = await take()
    assert.deepEqual(job, {
      agent: box,
      job: job.job,
      revision: b.revision,
      question: 'q',
      guide: 'g',
    })
    assert.equal(await claim(), null)
    assert.equal(await start(), null)
    const result = {
      job: job.job,
      agent: box,
      revision: b.revision,
      draft: 'reply',
    }
    const send = (v) => rpc('complete', staff, box, v)
    assert.equal(await send({ ...result, revision: 'stale' }), false)
    assert.equal(await send(result), true)
    assert.equal(await draft, 'reply')
    assert.equal(await send(result), false)
    const revoked = start()
    const next = await take()
    await rpc('disconnect', staff)
    assert.equal(await revoked, null)
    assert.equal(await send({ ...result, job: next.job }), false)
    await rpc('bindAgent', staff, box)
    assert.equal(await start(), null)
  }
)
