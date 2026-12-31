import { useSyncExternalStore } from 'react'

// The picture on each agent card, chosen in Settings, Appearance, and kept on
// this device as the theme is (24 Nov 2026). Pixel, the mascot with
// hover rain, is the default. ASCII blobs can drift.
export const AGENT_PICTURES = [
  'ascii',
  'pixel',
  'lobsterdex',
  'openclaw',
] as const
export type AgentPicture = (typeof AGENT_PICTURES)[number]

export const BLOB_MOTIONS = ['still', 'drift'] as const
export type BlobMotion = (typeof BLOB_MOTIONS)[number]

// One choice kept in localStorage, shared by every component that reads it.
function deviceSetting<T extends string>(
  key: string,
  values: readonly T[],
  fallback: T
) {
  const listeners = new Set<() => void>()
  let current: T | undefined
  const read = (): T => {
    try {
      const v = localStorage.getItem(key)
      return values.includes(v as T) ? (v as T) : fallback
    } catch {
      return fallback
    }
  }
  const set = (v: T) => {
    try {
      localStorage.setItem(key, v)
    } catch {
      // The choice then lasts until the page reloads.
    }
    current = v
    listeners.forEach((l) => l())
  }
  const use = (): T =>
    useSyncExternalStore(
      (l) => {
        listeners.add(l)
        return () => listeners.delete(l)
      },
      () => (current ??= read()),
      () => fallback
    )
  return [use, set] as const
}

export const [useAgentPicture, setAgentPicture] = deviceSetting<AgentPicture>(
  'agent-picture',
  AGENT_PICTURES,
  'pixel'
)
export const [useBlobMotion, setBlobMotion] = deviceSetting<BlobMotion>(
  'agent-picture-blobs',
  BLOB_MOTIONS,
  'still'
)
