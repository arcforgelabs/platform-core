import { verifyService } from '../access'
import type { Env } from '../index'
import { installation } from '../installation'
import { target2Built } from '../runner'

type Side = 'box' | 'gateway'
type Lease = { order: string; hold: string; candidate: string; expires: number }
export interface RelayBindings {
  TARGET2_PAIR?: DurableObjectNamespace
  TARGET2_BOX_AUD?: string
  TARGET2_BOX_CLIENT?: string
  TARGET2_HOLD?: string
}

const id =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const denied = () =>
  new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } })
const internal = 'https://pair.invalid/'
export const gatewayPath = '/api/runner/target2-pair'
export const boxPath = '/api/target2/box-pair'

function lease(env: Env): Lease | undefined {
  const hold = env.TARGET2_HOLD
  if (
    !env.PAYG_TEST_SETTINGS ||
    !hold ||
    !id.test(hold) ||
    env.CONSOLE_WRITE_FREEZE === 'true' ||
    env.SANDBOX_ORDER ||
    env.SANDBOX_CHECKOUT_KEY ||
    env.SANDBOX_WEBHOOK_SECRET
  )
    return
  const { account, order, uid, candidate, start, expires } = JSON.parse(
    env.PAYG_TEST_SETTINGS
  )
  if (
    account !== installation.trialAccount ||
    !id.test(order) ||
    !id.test(uid) ||
    new Set([uid, order, hold]).size !== 3 ||
    !/^[a-f0-9]{40}$/.test(candidate) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(expires) ||
    start > Date.now() ||
    Date.now() >= expires ||
    expires - start < 2760000 ||
    expires - start > 3600000
  )
    return
  return { order, hold, candidate, expires }
}

async function active(env: Env, pin: Lease) {
  const current = lease(env)
  if (!current || JSON.stringify(current) !== JSON.stringify(pin)) return false
  return target2Built(env)
}

// Both clients connect out. No cookies, Access tokens, request URLs or
// customer-supplied authority cross the service boundary.
export async function connectTrial(
  req: Request,
  env: Env,
  verify = verifyService
) {
  try {
    const url = new URL(req.url)
    const side =
      url.pathname === boxPath
        ? 'box'
        : url.pathname === gatewayPath
          ? 'gateway'
          : undefined
    const room = env.TARGET2_PAIR
    const pin = lease(env)
    const {
      TARGET2_BOX_AUD: ba,
      TARGET2_BOX_CLIENT: bc,
      RUNNER_ACCESS_AUD: ga,
      RUNNER_CLIENT_ID: gc,
    } = env
    if (
      !side ||
      !room ||
      !pin ||
      !ba ||
      !bc ||
      !ga ||
      !gc ||
      ba === ga ||
      bc === gc ||
      url.origin !== 'https://platform.arcforge.au' ||
      url.search ||
      req.method !== 'GET' ||
      req.headers.has('origin') ||
      req.headers.get('upgrade')?.toLowerCase() !== 'websocket'
    )
      return denied()
    await verify(req, {
      teamDomain: env.ACCESS_TEAM_DOMAIN,
      audience: side === 'box' ? ba : ga,
      clientId: side === 'box' ? bc : gc,
    })
    if (!(await active(env, pin))) return denied()
    const roomId = room.idFromName(JSON.stringify(pin))
    return await room
      .get(roomId)
      .fetch(internal + side, { headers: { Upgrade: 'websocket' } })
  } catch {
    return denied()
  }
}

// Exactly one text request and one text reply per pair. The gateway owns
// durable deduplication and the amount held. No arbitrary URL, method,
// headers, model choice, tools, attachments or cross-session buffering.
export class Pair {
  private peers: Partial<Record<Side, WebSocket>> = {}
  private pending?: string
  private busy = false
  private closed = false
  private timer: ReturnType<typeof setTimeout>
  constructor(
    private pin: Lease,
    private allowed: () => Promise<boolean>
  ) {
    this.timer = setTimeout(
      () => this.close(),
      Math.max(0, Math.min(120000, pin.expires - Date.now()))
    )
  }
  get ended() {
    return this.closed
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    for (const peer of Object.values(this.peers)) {
      try {
        peer.close(1000, 'Trial ended')
      } catch {
        continue
      }
    }
    this.peers = {}
    this.pending = undefined
  }
  join(side: Side, socket: WebSocket) {
    if (this.closed || this.peers[side] || Date.now() >= this.pin.expires)
      return false
    this.peers[side] = socket
    socket.accept()
    socket.addEventListener('close', () => this.close())
    socket.addEventListener('error', () => this.close())
    socket.addEventListener('message', (e) => {
      void this.relay(side, e.data)
    })
    if (this.peers.box && this.peers.gateway) {
      for (const p of Object.values(this.peers))
        p.send(JSON.stringify({ op: 'ready', ...this.pin }))
    }
    return true
  }
  private async relay(side: Side, data: unknown) {
    try {
      const dest = this.peers[side === 'box' ? 'gateway' : 'box']
      if (
        !dest ||
        this.busy ||
        typeof data !== 'string' ||
        data.length > 65536 ||
        Date.now() >= this.pin.expires
      )
        return this.close()
      this.busy = true
      const m = JSON.parse(data)
      if (
        !m ||
        Object.keys(m).sort().join(',') !== 'id,op,text' ||
        typeof m.id !== 'string' ||
        !id.test(m.id) ||
        typeof m.text !== 'string' ||
        !m.text.trim() ||
        new TextEncoder().encode(m.text).length > 32768 ||
        (side === 'box'
          ? m.op !== 'respond' || this.pending !== undefined
          : m.op !== 'reply' || this.pending !== m.id)
      )
        return this.close()
      if (
        !(await this.allowed()) ||
        this.closed ||
        Date.now() >= this.pin.expires
      )
        return this.close()
      this.pending = m.id
      dest.send(JSON.stringify({ op: m.op, id: m.id, text: m.text }))
      this.busy = false
      if (side === 'gateway') this.close()
    } catch {
      this.close()
    }
  }
}

// Non-hibernating and purely in memory. An eviction disconnects both
// clients. No data is persisted, logged or replayed by the Worker.
export class Target2Pair {
  private pair?: Pair
  constructor(
    private state: DurableObjectState,
    private env: Env
  ) {}
  async fetch(request: Request) {
    let joined: Pair | undefined
    try {
      const side =
        request.url === internal + 'box'
          ? 'box'
          : request.url === internal + 'gateway'
            ? 'gateway'
            : undefined
      const pin = lease(this.env)
      if (
        !pin ||
        !side ||
        request.method !== 'GET' ||
        request.headers.get('upgrade') !== 'websocket' ||
        this.env.TARGET2_PAIR?.idFromName(JSON.stringify(pin)).toString() !==
          this.state.id.toString() ||
        !(await active(this.env, pin))
      )
        return denied()
      if (!this.pair || this.pair.ended)
        this.pair = new Pair(pin, () => active(this.env, pin))
      const [client, edge] = Object.values(new WebSocketPair())
      joined = this.pair
      if (!joined.join(side, edge)) return denied()
      return new Response(null, { status: 101, webSocket: client })
    } catch {
      joined?.close()
      return denied()
    }
  }
}
