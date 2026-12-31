import { useScope } from '@/lib/organisation-context'
import { useAccountFeatures } from '../components/account-features'
import { ContentSection, SettingsCard } from '../components/content-section'

export function SettingsIntegrations() {
  const { id, blocked } = useScope()
  const integrations = useAccountFeatures(
    blocked ? undefined : id
  )?.integrations
  return (
    <ContentSection title='Integrations'>
      {integrations?.length ? (
        <SettingsCard>
          {integrations.map(({ name, description }) => (
            <div key={name} className='border-t px-5 py-4 first:border-t-0'>
              <p className='text-sm font-medium text-strong'>{name}</p>
              <p className='text-sm text-muted-foreground'>{description}</p>
            </div>
          ))}
        </SettingsCard>
      ) : (
        <p className='text-sm text-muted-foreground'>
          {integrations
            ? 'No integrations connected.'
            : 'Integrations are unavailable.'}
        </p>
      )}
    </ContentSection>
  )
}
