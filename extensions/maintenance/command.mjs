import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { updates } from './updates.mjs'

const repeat = 'Run /pluginupdates again for a fresh review.'
const recovery =
  'Check the installed version and gateway health before retrying. Ask an operator to repair or restore if needed.'

function identity(ctx) {
  // The command dispatcher enforces requiredScopes for Gateway clients and
  // checks the channel owner for native messages without Gateway scopes.
  const authorized =
    ctx.gatewayClientScopes === undefined
      ? ctx.channel !== 'webchat' && ctx.senderIsOwner === true
      : Array.isArray(ctx.gatewayClientScopes) && ctx.gatewayClientScopes.includes('operator.admin')
  if (!ctx.isAuthorizedSender || !authorized || !ctx.senderId || !ctx.channel || !ctx.sessionKey)
    throw Error('Missing installation authority')
  ctx.assertOwnerCurrent?.()
  return JSON.stringify([
    ctx.senderId,
    ctx.channel,
    ctx.accountId,
    ctx.sessionKey,
    ctx.messageThreadId,
    ctx.from,
  ])
}

function describe(p) {
  if (!p.target)
    return (p.id ?? p.bundled.join(', ')) + (p.version ? ' ' + p.version : '') + ' — ' + p.state
  return [
    p.id + ' (' + p.source + ' ' + p.name + ', publisher ' + p.publisher + ')',
    p.version + ' → ' + p.target + (p.pinned ? ' (replace exact pin)' : ' (pin exact release)'),
    p.integrity,
    p.permissions + '. New permissions require separate review.',
    p.enabled ? 'Activation may require a gateway restart.' : 'Will stay disabled.',
  ].join('\n')
}

async function apply(run, p) {
  const rpc = (method, params) =>
    run(['gateway', 'call', method, '--timeout', '90000', '--json', '--params', JSON.stringify(params)])
  const result = await rpc('plugins.install', {
    source: p.source,
    mode: 'update',
    enable: false,
    expectedPluginId: p.id,
    expectedIntegrity: p.integrity,
    ...(p.source === 'npm'
      ? { spec: p.name + '@' + p.target, pin: true }
      : { packageName: p.name, version: p.target }),
  })
  if (result?.ok !== true || result.plugin?.id !== p.id) {
    if (result?.error?.details?.capabilityConsentCode === 'PLUGIN_CAPABILITY_CONSENT_REQUIRED')
      return 'OpenClaw requires a separate capability review. No consent was granted.'
    throw Error('Unconfirmed install')
  }
  const { install: r, plugin } = await run(['plugins', 'inspect', p.id, '--json'])
  if (
    r?.version !== p.target ||
    r.source !== p.source ||
    r.integrity !== p.integrity ||
    r.spec?.replace(p.source === 'npm' ? /^npm:/ : /^clawhub:/, '') !== p.name + '@' + p.target ||
    (p.source === 'npm'
      ? r.resolvedName !== p.name || r.resolvedVersion !== p.target
      : r.clawhubPackage !== p.name || r.clawhubUrl !== 'https://clawhub.ai') ||
    plugin?.id !== p.id ||
    plugin.enabled !== p.enabled ||
    plugin.status === 'error'
  )
    throw Error('Receipt mismatch')
  const live = (await rpc('plugins.list', {})).plugins.filter((row) => row.id === p.id)
  if (live.length !== 1 || live[0].enabled !== p.enabled || live[0].state === 'error')
    throw Error('Unverified gateway state')
  if (
    result.restartRequired ||
    live[0].version !== p.target ||
    (p.enabled && live[0].runtime?.state !== 'active')
  )
    return (
      p.id +
      ' ' +
      p.target +
      ' installed. Activation pending. Ask an operator to check the gateway before restarting.'
    )
  return p.id + ' ' + p.target + ' installed and ' + (p.enabled ? 'active.' : 'still disabled.')
}

// Plans belong to this gateway registration. Restart or reload invalidates them.
// The model can check versions but cannot mint, approve or redeem a plan.
export function updateCommand({ run, get, exclusive, log, now = Date.now }) {
  const plans = new Map()
  return {
    name: 'pluginupdates',
    description: 'Review, approve or cancel installed plugin updates.',
    acceptsArgs: true,
    requireAuth: true,
    requiredScopes: ['operator.admin'],
    async handler(ctx) {
      let actor
      try {
        actor = identity(ctx)
      } catch {
        return { text: 'An authenticated gateway administrator or channel owner is required.' }
      }
      const args = ctx.args?.trim() || ''
      const channel = ctx.config?.update?.channel ?? 'stable'
      const audit = (p, event) =>
        log(
          JSON.stringify({
            event,
            actor,
            id: p.id,
            source: p.source,
            from: p.version,
            to: p.target,
            integrity: p.integrity,
          }),
        )
      for (const [key, plan] of plans) if (plan.expiry <= now()) plans.delete(key)
      try {
        if (!args) {
          const rows = await updates(run, get, channel)
          return {
            text: rows
              .map((p) => describe(p) + (p.target ? '\n/pluginupdates review ' + p.id : ''))
              .join('\n\n'),
          }
        }
        const review = /^review ([a-z0-9._-]+)$/i.exec(args)
        if (review) {
          const [p] = await updates(run, get, channel, review[1])
          if (!p?.target) return { text: p ? describe(p) : repeat }
          const key = randomUUID()
          for (const [k, plan] of plans) if (plan.actor === actor) plans.delete(k)
          plans.set(key, { actor, p, expiry: now() + 300000 })
          return {
            text:
              describe(p) +
              '\nValid for five minutes.\n/pluginupdates approve ' +
              key +
              '\n/pluginupdates cancel ' +
              key,
          }
        }
        const [, action, key] = /^(approve|cancel) ([a-f0-9-]{36})$/.exec(args) ?? []
        const plan = plans.get(key)
        if (!plan || plan.actor !== actor) return { text: repeat }
        plans.delete(key)
        const { p, expiry } = plan
        if (action === 'cancel') {
          audit(p, 'cancelled')
          return { text: 'Update cancelled.' }
        }
        // OpenClaw must retire the old plugin registry during installation.
        // Finish this command before awaiting that reload. Keep the maintenance
        // lock until verification finishes, including across an early reply.
        const reply = Promise.withResolvers()
        // Only use routing metadata supplied by the command dispatcher.
        // chat.inject updates WebChat history but cannot deliver channel messages.
        const { sessionKey, channel: origin, accountId, from, messageThreadId } = ctx
        const web = origin === 'webchat'
        if (!web && !from) return { text: 'Cannot confirm the reply destination. ' + repeat }
        const destination = web
          ? { sessionKey }
          : {
              channel: origin,
              accountId,
              to: from,
              sessionKey,
              idempotencyKey: randomUUID(),
              threadId: messageThreadId == null ? undefined : String(messageThreadId),
            }
        exclusive(async () => {
          const status = await run(['update', 'status', '--json', '--timeout', '10'])
          if (!status?.update || status.activeRun || status.runStatusPending || status.runStatusError)
            return { text: 'Cannot confirm an idle gateway. ' + repeat }
          const [current] = await updates(run, get, channel, p.id)
          if (!isDeepStrictEqual(current, p) || now() >= expiry || identity(ctx) !== actor)
            return { text: repeat }
          audit(p, 'approved')
          reply.resolve({
            text:
              'Approved ' +
              p.id +
              ' ' +
              p.target +
              '. Updating now. Check /pluginupdates if no result arrives.',
          })
          const text = await apply(run, p).catch(() => recovery)
          audit(p, text)
          try {
            await run([
              'gateway',
              'call',
              web ? 'chat.inject' : 'send',
              '--json',
              '--params',
              JSON.stringify({ ...destination, message: text }),
            ])
          } catch {
            audit(p, 'result delivery failed')
          }
        }).then(reply.resolve, reply.reject)
        return await reply.promise
      } catch {
        return { text: 'Could not verify this update. ' + repeat }
      }
    },
  }
}
