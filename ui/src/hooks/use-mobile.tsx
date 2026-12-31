import * as React from 'react'

const MOBILE_BREAKPOINT = 768
const MOBILE_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`

export function useIsMobile(query = MOBILE_QUERY) {
  return React.useSyncExternalStore(
    (callback) => {
      const mql = window.matchMedia(query)
      mql.addEventListener('change', callback)
      return () => mql.removeEventListener('change', callback)
    },
    () => window.matchMedia(query).matches,
    () => false
  )
}

export function useDrawerLayout() {
  return useIsMobile(
    '(max-width: 900px), (max-width: 932px) and (max-height: 500px) and (orientation: landscape)'
  )
}

export function usePhoneHeader() {
  return useIsMobile(
    '(max-width: 640px), (max-width: 932px) and (max-height: 500px) and (orientation: landscape)'
  )
}
