import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useLocation } from '@tanstack/react-router'
import { useMe } from '@/lib/api'

// Fall back to this signed-in session when storage is blocked or the viewer has no UID.
const recent = new WeakMap<QueryClient, { viewer: string; account: string }>()

// Keep the organisation for this tab and viewer. An explicit link always
// wins, including one that no longer belongs to the current viewer.
export function useOrganisation() {
  const client = useQueryClient()
  const { data: me, error } = useMe()
  const { pathname, search } = useLocation()
  const order = pathname.startsWith('/purchase/')
  const scoped =
    order ||
    pathname.startsWith('/settings') ||
    [
      '/',
      '/agents',
      '/customize',
      '/create-agent',
      '/billing',
      '/team',
      '/activity',
      '/support',
      '/systems',
      '/usage',
    ].includes(pathname)
  const accounts = error ? [] : (me?.accounts ?? [])
  const viewer = me?.uid ?? me?.email
  const last = recent.get(client)
  const key = me?.uid ? 'selected-organisation:' + me.uid : undefined
  const linked =
    scoped &&
    'account' in search &&
    typeof search.account === 'string' &&
    /^c[0-9a-hjkmnp-tv-z]{5}$/.test(search.account)
      ? search.account
      : scoped && 'account' in search && search.account !== undefined
        ? ''
        : undefined
  let saved = last && last.viewer === viewer ? last.account : null
  try {
    if (key) saved = sessionStorage.getItem(key) ?? saved
  } catch {
    /* storage disabled */
  }
  const pinned = ['/systems', '/agents', '/customize'].includes(pathname)
    ? me?.pilotAccount
    : undefined
  const requested =
    pinned ??
    linked ??
    (accounts.some((a) => a.id === saved) ? (saved ?? undefined) : undefined)
  const active =
    requested === undefined
      ? accounts[0]
      : accounts.find((a) => a.id === requested)
  useEffect(() => {
    if (!viewer || !active || active.id !== linked || pinned) return
    recent.set(client, { viewer, account: active.id })
    if (!key) return
    try {
      sessionStorage.setItem(key, active.id)
    } catch {
      /* The URL still carries the selection. */
    }
  }, [key, active, linked, pinned, client, viewer])
  const canCreate =
    !!me &&
    !error &&
    (active?.role === 'owner' || (!accounts.length && requested === undefined))
  return {
    canCreate,
    active,
    accounts,
    scoped: scoped && !pinned && !order,
    requested,
  }
}
