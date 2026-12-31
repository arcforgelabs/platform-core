import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { useMe } from '@/lib/api'

const event = 'support-pins-changed'
function subscribe(refresh: () => void) {
  window.addEventListener(event, refresh)
  window.addEventListener('storage', refresh)
  return () => {
    window.removeEventListener(event, refresh)
    window.removeEventListener('storage', refresh)
  }
}

// Keep only IDs here. Always read the conversation through the authorised API.
export function usePins(account: string) {
  const uid = useMe().data?.uid
  const key = uid && 'support:pins:' + uid + ':' + account
  function read() {
    try {
      return key ? (localStorage.getItem(key) ?? '') : ''
    } catch {
      return ''
    }
  }
  function ids(value: string) {
    return [
      ...new Set(
        value.split(',').filter((id) => /^s[0-9a-hjkmnp-tv-z]{9}$/.test(id))
      ),
    ]
  }
  const pinned = ids(useSyncExternalStore(subscribe, read))
  function toggle(id: string) {
    if (!key) return
    const current = ids(read())
    const next = current.includes(id)
      ? current.filter((x) => x !== id)
      : [id, ...current]
    try {
      localStorage.setItem(key, next.join(','))
      window.dispatchEvent(new Event(event))
    } catch {
      toast.error('Could not save pins in this browser.')
    }
  }
  return { pinned, toggle, enabled: !!key }
}
