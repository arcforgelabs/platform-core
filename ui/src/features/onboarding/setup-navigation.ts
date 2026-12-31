import { createContext } from 'react'

// Only the organisation form owns this state. Payment returns and resumed
// purchases also have no memberships, but still need their navigation.
export const SetupNavigation = createContext<
  ((active: boolean) => void) | null
>(null)
