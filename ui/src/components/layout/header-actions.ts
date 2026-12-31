import { createContext, useContext } from 'react'

// The phone action pill in the header. A page's main action moves here on a
// phone, as in the OpenClaw Control UI floating header.
export const HeaderActionsSlot = createContext<HTMLDivElement | null>(null)
export const useHeaderActionsSlot = () => useContext(HeaderActionsSlot)
