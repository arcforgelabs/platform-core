import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Bot,
  DatabaseBackup,
  MessagesSquare,
  Wallet,
  Activity,
} from 'lucide-react'
import { ApiError, getJson, sendJson } from '@/lib/api'
import { LoadingItems } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Part, Row } from '../components/account'
import { useAccountFeatures } from '../components/account-features'

const labels = {
  'agent.ready': ['New agents', 'An agent is ready to use.', Bot],
  'backup.failed': [
    'Backup problems',
    'A backup couldn’t finish.',
    DatabaseBackup,
  ],
  'support.reply': [
    'Support replies',
    'Support responds to your request.',
    MessagesSquare,
  ],
  billing: [
    'Billing updates',
    'There’s news about your payments or invoices.',
    Wallet,
  ],
  incident: [
    'Service interruptions',
    'An incident affects your service.',
    Activity,
  ],
} as const
type Preference = {
  recipientId: string
  accountId: string
  category: keyof typeof labels
  channel: 'email' | 'inbox'
  enabled: boolean
  preferenceRevision: string
}

export function NotificationSettings({
  account,
  recipient,
  owner,
  name,
}: {
  account: string
  owner?: boolean
  recipient: string
  name: string
}) {
  const enabled = useAccountFeatures(account)?.preferences === true
  const client = useQueryClient()
  const path = '/api/accounts/' + account + '/preferences'
  const queryKey = ['notice-preferences', path, recipient]
  const q = useQuery({
    queryKey,
    enabled,
    queryFn: () => getJson<{ preferences: Preference[] }>(path),
    retry: false,
    gcTime: 0,
  })
  const save = useMutation({
    mutationFn: ({
      category,
      channel,
      enabled,
      preferenceRevision,
    }: Preference) =>
      sendJson('PUT', path, { category, channel, enabled, preferenceRevision }),
    onSettled: () => client.invalidateQueries({ queryKey }),
  })
  if (!enabled) return <p>Notification preferences are unavailable.</p>
  if (q.error instanceof ApiError && [403, 404].includes(q.error.status))
    return null
  if (q.error)
    return (
      <button type='button' onClick={() => void q.refetch()}>
        Retry notification settings for {name}
      </button>
    )
  if (q.isPending)
    return <LoadingItems label='Loading notifications' count={4} />
  const entries = q.data?.preferences?.filter(
    (p) =>
      p.accountId === account &&
      p.recipientId === recipient &&
      (owner || p.category !== 'billing') &&
      Object.keys(labels).includes(p.category)
  )
  if (!entries?.length) return null
  return (
    <>
      {(['email', 'inbox'] as const).map((channel) => {
        const rows = entries.filter((p) => p.channel === channel)
        if (!rows.length) return null
        return (
          <Part
            key={channel}
            title={channel === 'email' ? 'Email alerts' : 'In your inbox'}
            desc={'For ' + name}
          >
            {rows.map((p) => {
              const [label, description, Icon] = labels[p.category]
              return (
                <Row
                  key={p.category}
                  title={label}
                  detail={description}
                  icon={<Icon />}
                >
                  <Switch
                    aria-label={label + ' by ' + channel + ' for ' + name}
                    checked={p.enabled}
                    disabled={save.isPending || q.isFetching}
                    onCheckedChange={(enabled) =>
                      save.mutate({ ...p, enabled })
                    }
                  />
                </Row>
              )
            })}
          </Part>
        )
      })}
      {save.isError && (
        <p role='alert'>
          {save.error instanceof ApiError && save.error.status === 409
            ? 'Your settings changed elsewhere. Check the latest values and try again.'
            : 'Could not save this setting. Try again.'}
        </p>
      )}
    </>
  )
}
