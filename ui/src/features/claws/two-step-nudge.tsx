import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { useMe } from '@/lib/api'
import { Button } from '@/components/ui/button'

// The console suggests two-step sign-in. It is the person's choice (
// 11 Nov 2026): Skip hides it on this device. It asks again when the person
// becomes an Admin or an Owner of an account (13 Nov 2026), and
// never when this sign-in already used a second step.
function keyFor(lead: 'owner' | 'admin' | null) {
  return lead ? `two-step-nudge:${lead}` : 'two-step-nudge'
}

function seen(key: string) {
  try {
    return localStorage.getItem(key) === 'done'
  } catch {
    return false
  }
}

function remember(key: string) {
  try {
    localStorage.setItem(key, 'done')
  } catch {
    // Storage blocked: the suggestion shows again next time.
  }
}

export function TwoStepNudge() {
  const { data: me } = useMe()
  const roles = me?.accounts?.map((a) => a.role) ?? []
  const lead = roles.includes('owner')
    ? 'owner'
    : roles.includes('admin')
      ? 'admin'
      : null
  const key = keyFor(lead)
  const [skipped, setSkipped] = useState<string[]>([])
  if (!me?.accountsUrl || me.secondStep === true) return null
  if (skipped.includes(key) || seen(key)) return null

  const done = () => {
    remember(key)
    setSkipped((all) => [...all, key])
  }
  // The console's own page: Keycloak shows no page of its own.
  const href = '/settings/security'
  const text =
    lead === 'owner'
      ? 'You are an Owner. Turn on two-step sign-in, so a password alone cannot open your account.'
      : lead === 'admin'
        ? 'You are an Admin. Turn on two-step sign-in, so a password alone cannot open your account.'
        : 'Turn on two-step sign-in.'

  return (
    <div className='mb-6 flex flex-wrap items-center gap-3 rounded-lg border p-4'>
      <ShieldCheck className='size-5 shrink-0' />
      <p className='min-w-0 flex-1 text-sm'>{text}</p>
      <div className='flex gap-2'>
        <Button size='sm' asChild>
          <a href={href} onClick={done}>
            Set up
          </a>
        </Button>
        <Button size='sm' variant='ghost' onClick={done}>
          Skip
        </Button>
      </div>
    </div>
  )
}
