import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers'
import type { SupportRuntime } from '../worker/routes/support-draft'

type Binding = Awaited<ReturnType<SupportRuntime['bindAgent']>>
type Input = Parameters<NonNullable<SupportRuntime['guidedDraft']>>[1]
type Completion = {
  job: string
  agent: string
  revision: string
  draft: string
}
type Job = Pick<Completion, 'job' | 'agent' | 'revision'> &
  Pick<Input, 'question' | 'guide'>

function bounded(text: string, max: number) {
  return typeof text === 'string' && text.length <= max && !!text.trim()
}

// Only the console service binding can call this API. It verifies staff
// privileges and pins the authenticated connector box and OpenClaw agent ID.
export default class SupportBroker
  extends WorkerEntrypoint<{
    ACCOUNTS: DurableObjectNamespace<StaffAccount>
  }>
  implements SupportRuntime
{
  fetch() {
    return new Response(null, { status: 404 })
  }

  #account(id: string) {
    if (!bounded(id, 128)) throw new Error('Invalid account')
    return this.env.ACCOUNTS.getByName(id)
  }
  bindAgent(account: string, agent: string) {
    return this.#account(account).bindAgent(account, agent)
  }
  disconnect(account: string) {
    return this.#account(account).disconnect()
  }
  binding(account: string) {
    return this.#account(account).binding()
  }
  async draft() {
    return null
  }
  guidedDraft(b: Binding, { question, guide }: Input) {
    return this.#account(b.staffAccount).enqueue(b, question, guide)
  }
  async claim(account: string, box: string, agentId: string) {
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(agentId)) return null
    return this.#account(account).claim(box)
  }
  complete(account: string, box: string, item: Completion) {
    return this.#account(account).complete(box, item)
  }
}

// One in-flight request per staff account. Only the admin binding survives
// restart. Any lost RPC, timeout or busy account falls back to human support.
export class StaffAccount extends DurableObject {
  private pending?: {
    item: Job
    claimed: boolean
    expires: number
    resolve: (result: string | null) => void
  }
  #finish(result: string | null) {
    this.pending?.resolve(result)
    this.pending = undefined
  }
  async bindAgent(staffAccount: string, agent: string): Promise<Binding> {
    if (!/^[bc][0-9a-hjkmnp-tv-z]{5}$/.test(agent))
      throw new Error('Invalid box')
    this.#finish(null)
    const b: Binding = {
      staffAccount,
      agent,
      revision: crypto.randomUUID(),
      mode: 'isolated-drafts',
    }
    await this.ctx.storage.put('binding', b)
    return b
  }
  async disconnect() {
    this.#finish(null)
    await this.ctx.storage.delete('binding')
  }
  async binding() {
    return (await this.ctx.storage.get<Binding>('binding')) ?? null
  }
  async enqueue(b: Binding, question: string, guide: string) {
    const current = await this.binding()
    if (
      !current ||
      b.staffAccount !== current.staffAccount ||
      b.agent !== current.agent ||
      b.revision !== current.revision ||
      b.mode !== current.mode ||
      !bounded(question, 4000) ||
      !bounded(guide, 16000)
    )
      return null
    if (this.pending && Date.now() >= this.pending.expires) this.#finish(null)
    if (this.pending) return null
    const item = {
      job: crypto.randomUUID(),
      agent: b.agent,
      revision: b.revision,
      question,
      guide,
    }
    return new Promise<string | null>((resolve) => {
      const unclaimed = setTimeout(() => {
        if (this.pending?.item === item && !this.pending.claimed)
          this.#finish(null)
      }, 30000)
      const timer = setTimeout(() => {
        if (this.pending?.item === item) this.#finish(null)
      }, 180000)
      this.pending = {
        item,
        claimed: false,
        expires: Date.now() + 180000,
        resolve(result) {
          clearTimeout(unclaimed)
          clearTimeout(timer)
          resolve(result)
        },
      }
    })
  }
  claim(box: string): Job | null {
    const p = this.pending
    // Leave at least 150 seconds for inference and delivery.
    if (
      !p ||
      p.item.agent !== box ||
      p.claimed ||
      p.expires - Date.now() < 150000
    )
      return null
    p.claimed = true
    return p.item
  }
  complete(box: string, item: Completion) {
    const p = this.pending
    if (
      !p?.claimed ||
      p.item.agent !== box ||
      p.item.agent !== item.agent ||
      p.item.job !== item.job ||
      p.item.revision !== item.revision ||
      Date.now() >= p.expires ||
      !bounded(item.draft, 4000)
    )
      return false
    this.#finish(item.draft)
    return true
  }
}
