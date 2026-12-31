import { useState, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import { getJson, useMe } from '@/lib/api'
import { useOrganisation } from '@/components/layout/use-organisation'
import type { Picker } from '../gateways/context'
import { fetchCustomize } from './client'

export function useInventory() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000)
    return () => clearInterval(timer)
  }, [])
  const { active } = useOrganisation()
  const { pathname, search } = useLocation()
  const viewer = useMe().data?.uid
  const account = active?.id
  const section =
    pathname === '/customize' && 'section' in search
      ? search.section
      : undefined
  const selected =
    pathname === '/customize' && 'agent' in search ? search.agent : undefined
  const agents = useQuery({
    queryKey: ['customize-agents', account, viewer],
    enabled: !!account && !!viewer,
    queryFn: () =>
      getJson<Picker & { expiresAt: number }>(
        '/api/accounts/' + account + '/agents?view=customize'
      ),
    refetchInterval: 60000,
  })
  const data = agents.data
  const choices =
    !agents.error &&
    data?.accountId === account &&
    data?.actorId === viewer &&
    data?.customize &&
    data.expiresAt > now
      ? data.agents.filter((a) => a.canInspect ?? a.canOpen)
      : []

  const storageKey =
    viewer && account ? 'customize:agent:' + viewer + ':' + account : undefined
  let remembered: string | null = null
  try {
    if (storageKey && !selected) remembered = localStorage.getItem(storageKey)
  } catch {
    /* Private browsing */
  }
  const agent = selected
    ? choices.find((a) => a.agentId === selected)
    : (choices.find((a) => a.agentId === remembered) ?? choices[0])
  useEffect(() => {
    if (storageKey && selected && agent?.agentId === selected) {
      try {
        localStorage.setItem(storageKey, selected)
      } catch {
        /* URL still carries the selection. */
      }
    }
  }, [storageKey, selected, agent?.agentId])
  const grantRevision = data?.grantRevision
  const query = useQuery({
    queryKey: ['customize-view', account, viewer, grantRevision, agent],
    enabled: !!agent && !!data,
    queryFn: ({ signal }) => {
      if (!agent || !account || !viewer || !grantRevision) return null
      const { agentId, computerId, gatewayId, generation, upstreamAgentId } =
        agent
      return fetchCustomize(
        {
          accountId: account,
          actorId: viewer,
          grantRevision,
          target: {
            scope: 'agent',
            agentId,
            computerId,
            gatewayId,
            generation,
            upstreamAgentId,
          },
        },
        signal
      )
    },
    refetchInterval: 60000,
    gcTime: 0,
    staleTime: 30000,
  })
  const page =
    agent && !query.error && query.data && query.data.expiresAt > now
      ? query.data
      : null
  // Drop the view when the grant ends, not at the next tick.
  const expiresAt = Math.min(
    data?.expiresAt ?? Infinity,
    query.data?.expiresAt ?? Infinity
  )
  useEffect(() => {
    if (expiresAt === Infinity) return
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(Math.max(expiresAt - Date.now(), 0), 2147483647)
    )
    return () => clearTimeout(timer)
  }, [expiresAt])
  return {
    account,
    agent,
    choices,
    // The other agents this person may see on the same computer. The server
    // leaves hidden agents out of the list.
    residents:
      agent && choices.length
        ? choices.filter(
            (a) =>
              a.agentId !== agent.agentId &&
              a.computerId === agent.computerId &&
              a.gatewayId === agent.gatewayId &&
              a.generation === agent.generation
          )
        : [],
    // Time since this browser received the report, so a wrong device clock
    // cannot make a current report look old.
    aged: !!page && now - query.dataUpdatedAt >= 180000,
    section: section ?? 'plugins',
    loading: agents.isPending || (!!agent && query.isPending),
    error: agents.isError || query.isError,
    page,
  }
}
