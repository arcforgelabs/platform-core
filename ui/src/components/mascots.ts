import sprites from './mascots.json'

// The 20 agent mascots, 12 by 12 pixels in two tones: '#' is the full accent,
// '+' a 45% tone, '.' empty. From the mascot library made on
// 24 Nov 2026. The console Worker gives each agent one at random when it is
// first listed (worker/agent-appearance.ts) and keeps it in D1.
export const MASCOTS: Record<string, string[]> = sprites

function hash(text: string) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

const names = Object.keys(MASCOTS)

// The agent's saved mascot. Before the Worker has saved one (demo mode, or no
// database), pick one from the name so the picture is still stable.
export function mascotOf(claw: {
  name: string
  appearance?: { mascot?: string | null }
}) {
  const saved = claw.appearance?.mascot
  if (saved && saved in MASCOTS) return saved
  return names[hash(claw.name) % names.length]
}
