import { createContext } from 'react'
import type { inboxNavigation } from './signals-navigation'

export type Session = NonNullable<
  ReturnType<Parameters<typeof inboxNavigation>[0]>
>
export type Targets = Session['targets']
export const InboxContext = createContext<Session | null>(null)
