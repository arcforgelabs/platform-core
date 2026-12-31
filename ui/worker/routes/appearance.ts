// An agent's look (24 Nov 2026): an Owner or Admin may pick the
// agent's pixel mascot from the card's menu. Everyone on the box then sees it.
//
//   PUT /api/claws/:box/mascot  {mascot}   one of the 20 mascot names
//   PUT /api/claws/:box/label   {label}    request the OpenClaw identity name;
//                                          null requests the inventory name
//
// The Worker gives each box a mascot when it is first listed
// (agent-appearance.ts); this changes that saved choice.
import mascotSprites from '../../src/components/mascots.json'
import { savePlatformLabel } from '../agent-appearance'
import { audit } from '../audit'
import { authorizeBox, HttpError } from '../authz'
import { parseClaws } from '../claws'
import { ContractError, parseChange } from '../connector/contract'
import { readConnection } from '../connector/health'
import { changeWanted, StaleError } from '../connector/store'
import { json, type Route } from './context'

const PATH = /^\/api\/claws\/([bc][0-9a-hjkmnp-tv-z]{5})\/(mascot|label)$/
const LABEL_MAX = 60
const names = new Set(Object.keys(mascotSprites))

export const handleAppearance: Route = async (request, ctx) => {
  const m = PATH.exec(ctx.url.pathname)
  if (!m) return null
  if (request.method !== 'PUT')
    return json({ error: 'method not allowed' }, 405)
  if (!ctx.data || !ctx.dir) return json({ error: 'not connected' }, 404)
  const record = parseClaws(await ctx.claws.get('claws')).find(
    (r) => r.name === m[1] && r.account
  )
  if (!record) throw new HttpError(404, 'not found')
  await authorizeBox(
    ctx.dir,
    ctx.identity,
    record.account!,
    record.name,
    'boxes.appearance.manage'
  )
  const db = await ctx.data.forAccount(record.account!)
  let value: unknown
  try {
    value = await request.json()
  } catch {
    value = null
  }
  const one =
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1
      ? (value as Record<string, unknown>)
      : {}
  if (m[2] === 'label') {
    const given = one.label
    // Shown as written: only spaces at the ends go, and no control or
    // invisible format characters (25 Nov 2026: names keep their case and symbols).
    const label = typeof given === 'string' ? given.trim() : given
    if (
      !('label' in one) ||
      (label !== null &&
        (typeof label !== 'string' ||
          label.length > LABEL_MAX ||
          /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(label)))
    )
      return json(
        {
          error: `send {"label": <a name of at most ${LABEL_MAX} characters, or null>}`,
        },
        400
      )
    const target = label || record.label || record.name
    const health = ctx.connectorEnabled
      ? await readConnection(db, record.name)
      : null
    if (health && health !== 'connected')
      return json(
        { error: 'Settings are read-only until the next connection report.' },
        409
      )
    if (!health) {
      // The old console-only edit remains available until enrollment.
      await savePlatformLabel(db, record.name, record.account!, label || null)
      await audit(ctx, record.account!, 'box.label', record.name)
      return json({ label: target, pending: false, platformOnly: true })
    }
    try {
      await changeWanted(
        db,
        record.account!,
        record.name,
        parseChange({ 'agent.name': target }),
        ctx.identity.uid ?? '',
        Date.now()
      )
    } catch (e) {
      if (e instanceof StaleError)
        return json(
          { error: 'Someone changed this agent a moment ago. Try again.' },
          409
        )
      if (e instanceof ContractError)
        return json({ error: 'Choose a valid agent name.' }, 400)
      throw e
    }
    await audit(ctx, record.account!, 'box.label', record.name)
    return json({ label: target, pending: true })
  }
  const mascot = one.mascot
  if (typeof mascot !== 'string' || !names.has(mascot))
    return json({ error: 'send {"mascot": <one of the mascot names>}' }, 400)
  // The row exists once the box has been listed, as it is before its card
  // (and this menu) can show.
  const done = await db
    .prepare('UPDATE agent_appearance SET mascot = ?1 WHERE box_id = ?2')
    .bind(mascot, record.name)
    .run()
  if (!done.meta.changes) return json({ error: 'not found' }, 404)
  await audit(ctx, record.account!, 'box.mascot', `${record.name}/${mascot}`)
  return json({ mascot })
}
