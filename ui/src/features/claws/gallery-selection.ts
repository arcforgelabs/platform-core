import { createContext } from 'react'

export const maxBricks = 60
export const maxStreams = 17
export const OfflineStreams = createContext(11)
export const DisconnectedBricks = createContext(24)
export const AgentSelection = createContext(false)

export const markers = [
  'Primary label',
  'Corner trace',
  'Angled tab',
  'Diagonal ribbon',
  'Bookmark',
  'Crown',
] as const
export const PrimaryMarker = createContext<(typeof markers)[number] | null>(
  null
)
