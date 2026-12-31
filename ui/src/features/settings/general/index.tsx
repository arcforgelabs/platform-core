import { useCallback, useState } from 'react'
import { getRouteApi } from '@tanstack/react-router'
import {
  Monitor,
  Sun,
  Moon,
  PanelLeft,
  Palette,
  Mail,
  ShieldCheck,
  Pencil,
} from 'lucide-react'
import { sendJson, useMe } from '@/lib/api'
import { initials } from '@/lib/format'
import { actionUrl } from '@/lib/me-account-api'
import { useTheme } from '@/context/theme-provider'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useSidebar } from '@/components/ui/sidebar'
import { Switch } from '@/components/ui/switch'
import { useOrganisation } from '@/components/layout/use-organisation'
import { AccountPage, Go, Part, Row } from '../components/account'
import { ContentSection } from '../components/content-section'
import { NotificationSettings } from './notifications'
import { OrgName } from './org-name'

const route = getRouteApi('/_authenticated/settings/general')

// The settings that are about the person, not about signing in, at the top
// of Settings (25 Nov 2026).
export function SettingsGeneral() {
  const { done } = route.useSearch()
  const navigate = route.useNavigate()
  const clearDone = useCallback(
    () => void navigate({ search: {}, replace: true }),
    [navigate]
  )
  return (
    <AccountPage
      title='General'
      description='Manage your organisation and console preferences.'
      done={done}
      clearDone={clearDone}
    >
      {() => (
        <div className='space-y-4'>
          <OrgName />
          <Preferences />
        </div>
      )}
    </AccountPage>
  )
}

export function AccountSettings() {
  return (
    <AccountPage
      title='Account'
      description='Your profile and sign-in details.'
    >
      {(a) => {
        const display =
          [a.profile.firstName, a.profile.lastName].join(' ').trim() ||
          a.profile.email
        return (
          <section className='overflow-hidden rounded-2xl border bg-card'>
            <div className='relative isolate flex flex-wrap items-center gap-4 bg-linear-to-r from-cyan-500/10 to-transparent p-6'>
              <span
                aria-hidden
                className='absolute inset-0 -z-10 bg-[radial-gradient(currentColor_1px,transparent_1px)] mask-l-from-5% mask-l-to-75% bg-size-[12px_12px] text-cyan-500/25'
              />
              <span className='grid size-16 place-items-center rounded-full bg-linear-to-br from-cyan-700 to-slate-800 text-xl font-semibold text-white ring-2 ring-white/10'>
                {initials(display)}
              </span>
              <div className='min-w-0 flex-1 basis-36'>
                <h2 className='text-xl font-semibold wrap-anywhere'>
                  {display}
                </h2>
                <p className='text-xs text-muted-foreground'>Display name</p>
              </div>
              {a.localStaging ? (
                <LocalName key={display} name={display} />
              ) : (
                <Go href={actionUrl({ add: 'name' })}>Edit name</Go>
              )}
            </div>
            <div className='mx-5 divide-y py-1'>
              <Row
                title='Sign-in email'
                icon={<Mail />}
                detail={a.profile.email}
              />
              <Row
                title='Security and login'
                icon={<ShieldCheck />}
                detail='Manage sign-in methods and devices.'
              >
                <Go href='/settings/security'>Manage</Go>
              </Row>
            </div>
          </section>
        )
      }}
    </AccountPage>
  )
}
export function NotificationsSettings() {
  const { active: org } = useOrganisation()
  const { data: me } = useMe()
  return (
    <ContentSection
      title='Notifications'
      description='Security notices always stay on.'
    >
      {me?.uid && org ? (
        <NotificationSettings
          key={me.uid + '/' + org.id}
          account={org.id}
          recipient={me.uid}
          owner={org.role === 'owner'}
          name={org.name}
        />
      ) : (
        <p className='text-sm text-muted-foreground'>
          No notification settings available.
        </p>
      )}
    </ContentSection>
  )
}
function Preferences() {
  const { mode, setMode } = useTheme()
  const { open, setOpen, isMobile } = useSidebar()
  return (
    <Part title='Preferences'>
      <Row
        icon={<Palette />}
        title='Theme'
        detail='Choose how the console looks in this browser.'
      >
        <Select
          value={mode}
          onValueChange={(next) => {
            if (next === 'system' || next === 'light' || next === 'dark')
              setMode(next)
          }}
        >
          <SelectTrigger aria-label='Theme' className='w-36 rounded-xl'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(
              [
                ['system', 'System', Monitor],
                ['light', 'Light', Sun],
                ['dark', 'Dark', Moon],
              ] as const
            ).map(([id, title, Icon]) => (
              <SelectItem key={id} value={id}>
                <Icon className='size-4' />
                {title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Row>
      {!isMobile && (
        <Row
          icon={<PanelLeft />}
          title='Expanded sidebar'
          detail='Show labels beside the navigation icons.'
        >
          <Switch
            aria-label='Expanded sidebar'
            checked={open}
            onCheckedChange={setOpen}
          />
        </Row>
      )}
    </Part>
  )
}

function LocalName({ name }: { name: string }) {
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, failed] = useState(false)
  if (!editing)
    return (
      <Button size='sm' variant='outline' onClick={() => setEditing(true)}>
        <Pencil />
        Edit name
      </Button>
    )
  return (
    <form
      className='flex w-full flex-wrap gap-2'
      onSubmit={async (e) => {
        e.preventDefault()
        setSaving(true)
        try {
          await sendJson('PUT', '/api/me/account/name', {
            name: new FormData(e.currentTarget).get('name'),
          })
          window.location.reload()
        } catch {
          setSaving(false)
          failed(true)
        }
      }}
    >
      <Input
        aria-label='Display name'
        className='min-w-0 flex-1 basis-40'
        autoFocus
        name='name'
        defaultValue={name}
        required
        maxLength={80}
      />
      <Button disabled={saving} size='sm'>
        Save name
      </Button>
      <Button
        type='button'
        size='sm'
        variant='ghost'
        disabled={saving}
        onClick={() => {
          failed(false)
          setEditing(false)
        }}
      >
        Cancel
      </Button>
      {error && <span role='alert'>Couldn’t save name.</span>}
    </form>
  )
}
