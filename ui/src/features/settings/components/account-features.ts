import { useMe, type Me } from '@/lib/api'

// Optional server projections. The release owner should advertise each
// only after its route and verified producer are available. They control
// display only. The Worker always checks authority independently.
type Features = {
  integrations?: { name: string; description: string }[]
  preferences?: boolean
  activity?: { agents: { id: string; name: string }[] }
  plan?: string
}
export function useAccountFeatures(account?: string) {
  const query = useMe()
  return accountFeatures(query.error ? undefined : query.data, account)
}
export function accountFeatures(
  me: (Me & { accountFeatures?: Record<string, Features> }) | undefined,
  account?: string
) {
  if (!account || !me?.uid) return
  if (!me.accounts?.some((a) => a.id === account)) return
  return me.accountFeatures?.[account]
}
