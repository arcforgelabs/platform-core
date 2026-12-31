import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { newVersionReady, runningEntry } from '@/lib/new-version'

const EVERY = 5 * 60 * 1000
const AT_MOST = 60 * 1000

// Looks for a new console build every 5 minutes and when the person comes
// back to the tab, then shows one toast that stays until they refresh. A
// part of an old build that is gone from the server (after a deploy) loads
// the new build at once (Vite's preload error).
export function NewVersion() {
  const shown = useRef(false)
  useEffect(() => {
    const running = runningEntry()
    let last = 0
    const look = async () => {
      if (shown.current || Date.now() - last < AT_MOST) return
      last = Date.now()
      if (!(await newVersionReady(running))) return
      shown.current = true
      toast('A new version of the console is ready.', {
        id: 'new-version',
        duration: Infinity,
        action: { label: 'Refresh', onClick: () => location.reload() },
      })
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void look()
    }
    const onPreloadError = (e: Event) => {
      e.preventDefault()
      location.reload()
    }
    const timer = setInterval(() => void look(), EVERY)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('vite:preloadError', onPreloadError)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('vite:preloadError', onPreloadError)
    }
  }, [])
  return null
}
