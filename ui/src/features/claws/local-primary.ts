import { useSyncExternalStore } from 'react'
import { useMe } from '@/lib/api'

const event = 'console-local-primary'
function subscribe(change: () => void) {
  window.addEventListener(event, change)
  window.addEventListener('storage', change)
  return () => {
    window.removeEventListener(event, change)
    window.removeEventListener('storage', change)
  }
}
export function useLocalPrimary(account?: string | null) {
  const uid = useMe().data?.uid
  const key = account && uid ? JSON.stringify([event, uid, account]) : null
  const id = useSyncExternalStore(subscribe, () => {
    try {
      return key ? localStorage.getItem(key) : null
    } catch {
      return null
    }
  })
  function choose(next: string | null) {
    if (!key) return false
    try {
      if (next) localStorage.setItem(key, next)
      else localStorage.removeItem(key)
      window.dispatchEvent(new Event(event))
      return true
    } catch {
      return false
    }
  }
  return { id, choose, available: !!key }
}
export function localProfileUrl(account: string, id: string) {
  const url = new URL('/agents', location.origin)
  url.searchParams.set('account', account)
  url.searchParams.set('local', id)
  return url.href
}
