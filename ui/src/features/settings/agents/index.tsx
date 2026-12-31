import { ContentSection, SettingsCard } from '../components/content-section'
import { SupportAccess } from './support-access'

export function SettingsAgents() {
  return (
    <ContentSection title='Access grants'>
      <SettingsCard>
        <SupportAccess />
      </SettingsCard>
    </ContentSection>
  )
}
