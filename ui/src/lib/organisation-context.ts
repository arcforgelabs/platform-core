import { createContext, useContext } from 'react'

type Scope = { id?: string; multiple: boolean; blocked: boolean }
export const OrganisationContext = createContext<Scope>({
  multiple: false,
  blocked: false,
})
export const useScope = () => useContext(OrganisationContext)
