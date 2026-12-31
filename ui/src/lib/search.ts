// Case-blind match on any of the given texts.
export function matches(search: string, ...texts: (string | undefined)[]) {
  const q = search.trim().toLowerCase()
  return !q || texts.some((t) => t?.toLowerCase().includes(q))
}
