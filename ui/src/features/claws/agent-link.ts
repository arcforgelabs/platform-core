// Never copy credentials, arbitrary paths, tokens or fragments.
export function shareableAgentUrl(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash)
      return
    if (
      (url.pathname === '/' && !url.search) ||
      (url.pathname === '/agent' && url.search === '?view=chat')
    )
      return url.href
  } catch {
    return undefined
  }
}
