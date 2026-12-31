import { json } from './routes/context'

type Agent = { name: string; account?: string; archive?: string }
type Preferences = Pick<KVNamespace, 'get' | 'put'>
const key = (uid: string, account: string) =>
  'home-agent:' + JSON.stringify([uid, account])

// Only annotate agents already visible to the authenticated viewer.
export async function withPrimary<T extends Agent>(
  store: Preferences,
  uid: string | undefined,
  claws: T[]
) {
  if (!uid) return claws
  const accounts = new Set(claws.flatMap((c) => (c.account ? [c.account] : [])))
  const choices = new Map(
    await Promise.all(
      [...accounts].map(
        async (account) =>
          [account, await store.get(key(uid, account))] as const
      )
    )
  )
  return claws.map((c) =>
    c.account &&
    choices.get(c.account) === c.name &&
    (!c.archive || c.archive === 'available')
      ? { ...c, primary: true }
      : c
  )
}

export async function replacePrimary(
  req: Request,
  store: Preferences,
  uid: string | undefined,
  account: string,
  visible: Agent[]
) {
  if (req.method !== 'PUT') return json({ error: 'method not allowed' }, 405)
  if (!uid) return json({ error: 'forbidden' }, 403)
  const body = await req.json<{ agent?: unknown }>().catch(() => null)
  const agent = body?.agent
  if (
    typeof agent !== 'string' ||
    !agent ||
    !body ||
    Object.keys(body).length !== 1
  )
    return json({ error: 'Choose an agent.' }, 400)
  if (
    !visible.some(
      (c) =>
        c.account === account &&
        c.name === agent &&
        (!c.archive || c.archive === 'available')
    )
  )
    return json({ error: 'Agent unavailable.' }, 404)
  await store.put(key(uid, account), agent)
  return json({ agent })
}
