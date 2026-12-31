// A new console build while the page is open (25 Nov 2026): the
// page says so and offers a refresh, so nobody keeps working on an old one.
//
// The usual way for a Vite app: every build names its entry script by a hash
// of its content (/assets/index-<hash>.js), and the Worker sends the HTML
// with no-store (worker/index.ts). So the page reads the HTML again and
// compares the entry script with the one it runs. No build number to keep.

const ENTRY = /<script[^>]+type="module"[^>]+src="([^"]+)"/

// The entry script this page runs; null in development, where there is none.
export function runningEntry(doc: Document = document): string | null {
  const s = doc.querySelector<HTMLScriptElement>(
    'script[type="module"][src*="/assets/"]'
  )
  return s ? new URL(s.src, location.origin).pathname : null
}

// The entry script the server has now, or null when it cannot be read.
export async function serverEntry(): Promise<string | null> {
  try {
    const res = await fetch('/', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { accept: 'text/html' },
    })
    if (!res.ok) return null
    const m = ENTRY.exec(await res.text())
    return m ? new URL(m[1], location.origin).pathname : null
  } catch {
    return null
  }
}

export async function newVersionReady(
  running = runningEntry()
): Promise<boolean> {
  if (!running) return false
  const now = await serverEntry()
  return now !== null && now !== running
}
