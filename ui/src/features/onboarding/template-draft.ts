import { createContext } from 'react'
import type { Identity } from './new-agent'

export type TemplateDraft = {
  account: string
  identity: Identity
  review?: Identity
}
export const TemplateContext = createContext<{
  draft?: TemplateDraft
  save: (d?: TemplateDraft) => void
}>({ save: () => {} })
