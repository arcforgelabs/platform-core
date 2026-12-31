import { useContext, useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getJson, useClaws, type Claw } from '@/lib/api'
import { consolePreview } from '@/lib/console-preview'
import { GatewayContext, type Picker } from './context'

export type Agent = Pick<
  Picker['agents'][number],
  'computerId' | 'agentId' | 'label'
> & { art?: Claw; gatewayId?: string }

export function useSystemAgents(
  account?: string,
  viewer?: string,
  inventory = false
) {
  const canInspect = consolePreview || inventory
  const gateway = useContext(GatewayContext)
  const local = useQuery({
    queryKey: ['customize-agents', account, viewer],
    enabled: canInspect && !gateway && !!account && !!viewer,
    queryFn: () =>
      getJson<Picker & { expiresAt: number }>(
        '/api/accounts/' + account + '/agents?view=customize'
      ),
    refetchInterval: 60000,
  })
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!local.data?.expiresAt || gateway) return
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.max(0, local.data.expiresAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [local.data?.expiresAt, gateway])
  const snapshot =
    gateway ??
    (canInspect &&
    !local.error &&
    local.data?.expiresAt &&
    local.data.expiresAt > now
      ? local.data
      : null)
  const valid =
    !!account &&
    !!viewer &&
    snapshot?.accountId === account &&
    snapshot.actorId === viewer &&
    !snapshot.denied &&
    !snapshot.unavailable
  const art = useClaws(!!account && (!gateway || valid))
  const claws = art.error
    ? []
    : (art.data?.filter((c) => c.account === account) ?? [])
  if (!gateway && !canInspect) {
    // Legacy managed records use the same ID for a box and its single agent.
    return art.data && !art.error
      ? claws.map((c) => ({
          agentId: c.name,
          computerId: c.computerId ?? c.name,
          label: c.label,
          art: c,
        }))
      : undefined
  }
  if (!valid) return undefined
  return snapshot.agents
    .filter((a) => (inventory ? (a.canInspect ?? a.canOpen) : a.canOpen))
    .map((a) => ({ ...a, art: claws.find((c) => c.name === a.agentId) }))
}

export function systemName(
  id: string,
  label: string,
  agents?: readonly Agent[]
) {
  return !label || agents?.some((a) => a.computerId === id && a.label === label)
    ? id
    : label
}

export function systemAccess(
  boxes: readonly { name: string; label: string }[],
  member: { claws: string[]; blocked?: string[] },
  inventory?: readonly Agent[]
) {
  const allowed = new Set(member.claws)
  for (const id of member.blocked ?? []) allowed.delete(id)
  const systems = new Set(
    boxes.filter((b) => allowed.has(b.name)).map((b) => b.name)
  )
  if (!systems.size) return []
  if (!inventory) return undefined
  const groups = new Map<string, Map<string, Agent>>()
  for (const agent of inventory) {
    if (!systems.has(agent.computerId)) continue
    const key = agent.gatewayId ?? agent.computerId
    const group = groups.get(key) ?? new Map<string, Agent>()
    group.set(agent.agentId, agent)
    groups.set(key, group)
  }
  return [...groups.values()].map((group) => [...group.values()])
}
