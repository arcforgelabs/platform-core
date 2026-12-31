import { queryOptions, useQueries } from '@tanstack/react-query'
import type { AccountSummary } from './accounts-api'

export type LocalGatewayRecord = {
  id: string
  name: string
  paired_at: number
  remote?: {
    status: 'disabled' | 'paused' | 'unavailable' | 'ready'
    lastSeen: number | null
    canOpen: boolean
    canManage: boolean
    enabled: boolean
    revision: number
    readyForMs: number
    readyUntil?: number
  }
}

export function localGatewaysPath(account: string) {
  return `/api/accounts/${encodeURIComponent(account)}/local-gateways`
}

export async function localGatewayRequest<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal
): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    ...(body === undefined
      ? {}
      : {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
  })
  if (!response.ok) {
    const data = await response.json().catch(() => null)
    throw new Error(data?.error ?? 'The Local Gateway request failed.')
  }
  return response.json()
}

export function localGatewaysQuery(account: string) {
  return queryOptions({
    queryKey: ['local-gateways', account] as const,
    queryFn: async ({ signal }) => {
      const started = Date.now()
      const records = await localGatewayRequest<LocalGatewayRecord[]>(
        localGatewaysPath(account),
        'GET',
        undefined,
        signal
      )
      if (!Array.isArray(records))
        throw new Error('Could not load Local agents.')
      return records.map((record): LocalGatewayRecord =>
        record.remote
          ? {
              ...record,
              remote: {
                ...record.remote,
                readyUntil: started + record.remote.readyForMs,
              },
            }
          : record
      )
    },
    refetchInterval: (query) =>
      query.state.data?.some((gateway) => gateway.remote?.enabled)
        ? 10_000
        : false,
  })
}

export type SelfHostedGateway = LocalGatewayRecord & {
  account: string
  accountName: string
  owner: boolean
}

export function useSelfHostedGateways(accounts: AccountSummary[]) {
  return useQueries({
    queries: accounts.map(({ id }) => localGatewaysQuery(id)),
    combine: (results) => ({
      gateways: results.flatMap((result, index) => {
        const { id, name } = accounts[index]
        return (result.data ?? []).map((gateway): SelfHostedGateway => ({
          ...gateway,
          account: id,
          accountName: name,
          owner: accounts[index].role === 'owner',
        }))
      }),
      pending: results.some((result) => result.isPending),
      error: results.some((result) => result.isError),
      retry: () =>
        Promise.all(results.filter((r) => r.isError).map((r) => r.refetch())),
    }),
  })
}
