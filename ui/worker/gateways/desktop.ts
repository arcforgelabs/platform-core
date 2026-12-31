// One authoritative broker per machine, owned by the stream bridge.
// Do not instantiate per request or across independent isolates. Tickets
// travel in authenticated request bodies, never in routing URLs.
type Machine = {
  accountId: string
  computerId: string
  gatewayId: string
  generation: number
  nodeId: string | null
  source: string
}
type Subject = { actorId: string; sessionId: string }
type Grant = {
  revision: string
  expiresAt: number
  view: boolean
  control: boolean
  audio: boolean
}
type Session = {
  owner: Subject
  revision: string
  expires: number
  close: () => void
  controlUntil: number
}
type Policy = {
  enabled: () => boolean
  // Fresh, exact membership, pairing, source and desktop decisions from
  // Access plus runtime support. Missing or stale evidence fails closed.
  current: (owner: Subject, machine: Machine) => Grant | null
  // Synchronously release held keys and buttons on this transport.
  resetInput: (id: string) => void
  now: () => number
}
function same(a: Subject, b: Subject) {
  return a.actorId === b.actorId && a.sessionId === b.sessionId
}
export function desktopBroker(machine: Machine, policy: Policy) {
  const target = Object.freeze({ ...machine })
  const tickets = new Map<string, Omit<Session, 'close' | 'controlUntil'>>()
  const sessions = new Map<string, Session>()
  // A failed reset requires bridge teardown before any further input.
  let inputBlocked = false
  function release(id: string, s: Session) {
    if (s.controlUntil) {
      s.controlUntil = 0
      try {
        policy.resetInput(id)
      } catch {
        inputBlocked = true
        if (sessions.delete(id)) s.close()
        throw new Error('unavailable')
      }
    }
  }
  function disconnect(id: string) {
    const s = sessions.get(id)
    sessions.delete(id)
    if (s) {
      try {
        release(id, s)
      } finally {
        s.close()
      }
    }
  }
  function grant(owner: Subject, revision?: string) {
    const now = policy.now()
    const g = policy.enabled() ? policy.current(owner, target) : null
    if (
      !owner.actorId ||
      !owner.sessionId ||
      !g?.view ||
      !g.revision ||
      (revision !== undefined && revision !== g.revision) ||
      !Number.isSafeInteger(g.expiresAt) ||
      !Number.isSafeInteger(now) ||
      now >= g.expiresAt
    )
      throw new Error('not_found')
    return g
  }
  function issue(owner: Subject) {
    const g = grant(owner)
    const ticket = crypto.randomUUID()
    tickets.set(ticket, {
      owner: { ...owner },
      revision: g.revision,
      expires: Math.min(g.expiresAt, policy.now() + 10000),
    })
    return ticket
  }
  function connect(
    owner: Subject,
    ticket: string,
    close: () => void,
    expectedRevision?: string
  ) {
    const pending = tickets.get(ticket)
    if (
      !pending ||
      !same(owner, pending.owner) ||
      (expectedRevision !== undefined &&
        pending.revision !== expectedRevision) ||
      pending.expires <= policy.now()
    )
      throw new Error('not_found')
    tickets.delete(ticket)
    const g = grant(owner, pending.revision)
    const id = crypto.randomUUID()
    sessions.set(id, {
      ...pending,
      expires: Math.min(g.expiresAt, policy.now() + 15000),
      controlUntil: 0,
      close,
    })
    return id
  }
  function active(owner: Subject, id: string) {
    const s = sessions.get(id)
    if (!s || !same(owner, s.owner)) throw new Error('not_found')
    try {
      const g = grant(owner, s.revision)
      if (policy.now() >= s.expires) throw new Error('expired')
      if (!g.control || policy.now() >= s.controlUntil) release(id, s)
      return { s, g }
    } catch (error) {
      disconnect(id)
      throw error
    }
  }
  function control(owner: Subject, id: string) {
    const { s, g } = active(owner, id)
    if (inputBlocked || !g.control) throw new Error('denied')
    const now = policy.now()
    for (const [otherId, other] of sessions) {
      if (now >= other.controlUntil) release(otherId, other)
      if (other !== s && now < other.controlUntil) throw new Error('conflict')
    }
    s.controlUntil = Math.min(s.expires, g.expiresAt, now + 5000)
    return s.controlUntil
  }
  // No buffered callback or reusable bearer. Check at each synchronous
  // handoff to the transport, including every input and audio packet.
  function deliver(
    owner: Subject,
    id: string,
    kind: 'video' | 'audio' | 'input',
    send: () => void
  ) {
    const { s, g } = active(owner, id)
    if (
      kind === 'video' ||
      (kind === 'audio' && g.audio) ||
      (kind === 'input' &&
        !inputBlocked &&
        g.control &&
        policy.now() < s.controlUntil)
    ) {
      send()
      return
    }
    throw new Error('denied')
  }
  // Bridge invokes on revocation, logout, unpair, kill switch and its expiry timer.
  function sweep() {
    for (const [ticket, t] of tickets) {
      try {
        grant(t.owner, t.revision)
        if (policy.now() < t.expires) continue
      } catch {
        /* drop below */
      }
      tickets.delete(ticket)
    }
    for (const [id, s] of sessions) {
      try {
        active(s.owner, id)
      } catch {
        /* disconnected */
      }
    }
  }
  return {
    target,
    issue,
    connect,
    control,
    deliver,
    sweep,
    release(owner: Subject, id: string) {
      release(id, active(owner, id).s)
    },
    renew(owner: Subject, id: string) {
      const { s, g } = active(owner, id)
      s.expires = Math.min(g.expiresAt, policy.now() + 15000)
      return s.expires
    },
    close(owner: Subject, id: string) {
      active(owner, id)
      disconnect(id)
    },
  }
}
