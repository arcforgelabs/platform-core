import type { Access, Capability } from './access'

// One registry per stream owner. Deliver invalidations to every owner for
// (account, actor). A delayed notification must never authorize a delivery.
export function grantRevocation(
  recheck: (grant: Access, capability: Capability) => Promise<boolean>
) {
  const active = new Map<string, Set<AbortController>>()
  const key = (account: string, actor: string) =>
    JSON.stringify([account, actor])

  function revoke(account: string, actor: string) {
    const id = key(account, actor)
    const controllers = active.get(id)
    active.delete(id)
    controllers?.forEach((controller) => controller.abort())
  }

  async function subscribe(grant: Access, capability: Capability) {
    const id = key(grant.accountId, grant.actorId)
    const controller = new AbortController()
    const controllers = active.get(id) ?? new Set<AbortController>()
    controllers.add(controller)
    active.set(id, controllers)
    const close = () => controller.abort()
    const timeout = setTimeout(
      close,
      Math.max(0, Math.min(2147483647, grant.expiresAt - Date.now()))
    )
    controller.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timeout)
        controllers.delete(controller)
        if (!controllers.size && active.get(id) === controllers)
          active.delete(id)
      },
      { once: true }
    )
    async function current() {
      if (controller.signal.aborted) return false
      try {
        if (
          (await recheck(grant, capability)) &&
          grant.expiresAt > Date.now() &&
          !controller.signal.aborted
        )
          return true
      } catch {
        // A missing authority service cannot extend a stream.
      }
      close()
      return false
    }
    if (!(await current())) return null
    return { signal: controller.signal, close, current }
  }
  return { subscribe, revoke }
}
