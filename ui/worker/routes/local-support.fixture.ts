// Test-only broker. No network, tools, shared conversation or model state.
import type { SupportRuntime } from './support-draft'

export function localSupport(
  staff: string,
  provisioned: string,
  reviewed: ReadonlyMap<string, string>,
  onDraft?: () => Promise<void>
): SupportRuntime {
  let active: Awaited<ReturnType<SupportRuntime['binding']>> = null
  return {
    async bindAgent(staffAccount, agent) {
      if (staffAccount !== staff || agent !== provisioned)
        throw new Error('Unknown identity')
      active = {
        staffAccount,
        agent,
        revision: crypto.randomUUID(),
        mode: 'isolated-drafts',
      }
      return active
    },
    async disconnect(account) {
      if (account === staff) active = null
    },
    async binding(account) {
      return account === staff ? active : null
    },
    async draft(binding, { scope, question }) {
      if (!active || active.revision !== binding.revision) return null
      const note = reviewed.get(scope)
      await onDraft?.()
      return note && /pair/i.test(question) ? note : null
    },
  }
}
