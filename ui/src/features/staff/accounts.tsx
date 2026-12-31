import { useState } from 'react'
import {
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query'
import { Building2, ChevronRight, Search, X } from 'lucide-react'
import { useAccounts } from '@/lib/accounts-api'
import { type Me, sendJson, useMe, WRITE_OUTCOME_UNKNOWN } from '@/lib/api'
import { useCreateOrganisation } from '@/lib/create-organisation'
import {
  STEP_UP_NEEDED,
  HIGH_SIGN_IN_NEEDED,
  HIGH_OUTCOME_UNKNOWN,
  type StaffAccount,
  type StaffAccountRef,
  sendHigh,
  stepUpHref,
  useAccountSearch,
  useStaffAccount,
  useStaffPeople,
} from '@/lib/staff-api'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { QueryView } from '@/components/page'
import { AccountWorkspace } from './account-workspace'

// Citadel: find a customer account and read its card. Read only; the
// Worker checks the staff role on every call.
export function AccountSearch() {
  const { data: myAccounts = [] } = useAccounts()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const search = useAccountSearch(q)
  return (
    <section className='space-y-4'>
      <form
        className='space-y-3 rounded-xl border bg-card p-4'
        onReset={() => {
          setQ('')
          setOpen(null)
        }}
        onSubmit={(e) => {
          e.preventDefault()
          const f = new FormData(e.currentTarget)
          setOpen(null)
          setQ(String(f.get('q') ?? '').trim())
        }}
      >
        <div className='space-y-1'>
          <Label className='text-base text-strong' htmlFor='staff-q'>
            Find an account
          </Label>
          <p id='staff-search-hint' className='text-sm text-muted-foreground'>
            Search by business name, email, account ID, or computer ID.
          </p>
        </div>
        <div className='flex gap-2'>
          <div className='relative min-w-0 flex-1'>
            <Search
              aria-hidden='true'
              className='pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground'
            />
            <Input
              id='staff-q'
              name='q'
              autoComplete='off'
              aria-describedby='staff-search-hint'
              placeholder='Search customer accounts'
              className='ps-9 pe-10'
              minLength={2}
            />
            {q && (
              <Button
                type='reset'
                size='icon'
                variant='ghost'
                className='absolute end-0 top-0 text-muted-foreground'
                aria-label='Clear account search'
              >
                <X />
              </Button>
            )}
          </div>
          <Button type='submit'>Find</Button>
        </div>
        {q.length >= 2 && (
          <section
            aria-labelledby='staff-search-results'
            className='space-y-2 border-t pt-3'
          >
            <h2
              id='staff-search-results'
              className='text-sm font-medium text-strong'
            >
              Search results
            </h2>
            <QueryView query={search} what='The search'>
              {(r) => (
                <div className='space-y-2'>
                  {r.accounts.length === 0 && (
                    <p className='text-sm text-muted-foreground'>
                      No account found.
                    </p>
                  )}
                  {!r.complete && (
                    <p className='text-sm text-muted-foreground'>
                      There are too many accounts to look in all of them by
                      email. Use the account ID or the computer ID.
                    </p>
                  )}
                  <AccountChoices
                    accounts={r.accounts}
                    selected={open}
                    onSelect={setOpen}
                    fullWidth
                  />
                </div>
              )}
            </QueryView>
          </section>
        )}
      </form>
      {q.length < 2 && myAccounts.length > 0 && (
        <section aria-labelledby='staff-my-accounts' className='space-y-2'>
          <h2
            id='staff-my-accounts'
            className='text-sm font-medium text-strong'
          >
            Your accounts
          </h2>
          <AccountChoices
            accounts={myAccounts}
            selected={open}
            onSelect={setOpen}
          />
        </section>
      )}
      {open && <AccountCard key={open} id={open} workspace />}
    </section>
  )
}

export function CreateEmptyAccount() {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const create = useCreateOrganisation()
  const outcomeUnknown = create.error?.message === WRITE_OUTCOME_UNKNOWN

  if (create.data)
    return (
      <p role='status' className='rounded-xl border bg-card p-4 text-sm'>
        <strong>{create.data.name}</strong> ({create.data.id}).{' '}
        {create.data.name === name.normalize('NFC').trim().replace(/\s+/g, ' ')
          ? 'Accept the Owner invitation in your email before requesting a computer.'
          : 'An Owner invitation is already pending for this account. Resolve it before creating another account.'}
      </p>
    )

  if (!open)
    return (
      <Button variant='outline' onClick={() => setOpen(true)}>
        Create an account
      </Button>
    )

  return (
    <form
      className='space-y-3 rounded-xl border bg-card p-4'
      onSubmit={(event) => {
        event.preventDefault()
        if (!create.isPending && !outcomeUnknown && name.trim())
          create.mutate(name.trim())
      }}
    >
      <Label htmlFor='staff-new-account' className='text-base text-strong'>
        Account name
      </Label>
      <Input
        id='staff-new-account'
        autoFocus
        required
        maxLength={60}
        value={name}
        disabled={create.isPending}
        onChange={(event) => setName(event.target.value)}
      />
      <p className='text-sm text-muted-foreground'>
        Create an empty account and send an Owner invitation to your email.
      </p>
      {create.error && (
        <ActionError
          error={
            outcomeUnknown
              ? 'The account creation result is unknown. Check for an Owner invitation or search Staff Accounts before trying again.'
              : create.error.message
          }
        />
      )}
      <div className='flex gap-2'>
        <Button
          type='submit'
          disabled={create.isPending || outcomeUnknown || !name.trim()}
        >
          {create.isPending ? 'Creating…' : 'Create account'}
        </Button>
        <Button
          type='button'
          variant='ghost'
          disabled={create.isPending}
          onClick={() => {
            setOpen(false)
            setName('')
            create.reset()
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}

function AccountChoices({
  accounts,
  selected,
  onSelect,
  fullWidth = false,
}: {
  accounts: StaffAccountRef[]
  selected: string | null
  onSelect: (id: string) => void
  fullWidth?: boolean
}) {
  return (
    <ul
      className={cn(
        'grid gap-2',
        !fullWidth && '@xl/content:grid-cols-2 @5xl/content:grid-cols-3'
      )}
    >
      {accounts.map(({ id, name }) => (
        <li key={id} className='min-w-0'>
          <Button
            type='button'
            variant={selected === id ? 'secondary' : 'outline'}
            aria-pressed={selected === id}
            className='h-auto min-h-12 w-full justify-start px-3 py-2 text-start whitespace-normal'
            onClick={() => onSelect(id)}
          >
            <Building2 aria-hidden='true' className='text-muted-foreground' />
            <span className='me-auto min-w-0 break-words'>{name}</span>
            <code className='text-xs text-muted-foreground'>{id}</code>
            <ChevronRight
              aria-hidden='true'
              className='text-muted-foreground'
            />
          </Button>
        </li>
      ))}
    </ul>
  )
}

export function AccountCard({
  id,
  workspace = false,
}: {
  id: string
  workspace?: boolean
}) {
  const account = useStaffAccount(id)
  const admin = useMe().data?.staffRole === 'admin'
  return (
    <QueryView query={account} what='The account'>
      {(a) => <Card a={a} admin={admin} workspace={workspace} />}
    </QueryView>
  )
}

const ROLES = ['owner', 'admin', 'member'] as const

// A big action that needs the YubiKey step-up shows the link; any other
// error shows its message.
export function ActionError({ error }: { error: string }) {
  if (!error) return null
  if (error === STEP_UP_NEEDED || error === HIGH_SIGN_IN_NEEDED)
    return (
      <p role='alert' className='text-sm'>
        {error === STEP_UP_NEEDED
          ? 'This action needs your security key.'
          : 'Open your protected sign-in before this action.'}{' '}
        <a
          className='underline'
          href={stepUpHref('/staff')}
          target='_blank'
          rel='noopener'
        >
          {error === STEP_UP_NEEDED
            ? 'Confirm with your YubiKey'
            : 'Check protected sign-in'}
        </a>{' '}
        in the new tab, then come back and do it again. The confirmation lasts
        15 minutes.
      </p>
    )
  return (
    <p role='alert' className='text-destructive'>
      {error}
    </p>
  )
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

function Card({
  a,
  admin,
  workspace,
}: {
  a: StaffAccount
  admin: boolean
  workspace: boolean
}) {
  const people = useStaffPeople(a.account.id)
  const client = useQueryClient()
  // Keep protected writes in the mutation cache, not the shared alert. Ordinary
  // invites may clear that alert and Card may unmount during a failed refetch.
  const roleKey = ['staff-role', a.account.id]
  const roles = useMutationState({ filters: { mutationKey: roleKey } })
  const roleUnknown = roles.some(
    (m) => m.error?.message === HIGH_OUTCOME_UNKNOWN
  )
  const rolePending = roles.some((m) => m.status === 'pending')
  const setRole = useMutation({
    mutationKey: roleKey,
    // An unresolved write must outlive a card remount and normal cache GC.
    gcTime: Infinity,
    retry: false,
    mutationFn: (v: { uid: string; role: string }) =>
      sendHigh(
        'PUT',
        `/api/staff/high/accounts/${a.account.id}/members/${v.uid}/role`,
        { role: v.role }
      ),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ['staff-account', a.account.id] }),
    onError: (error) => {
      if (error.message !== HIGH_OUTCOME_UNKNOWN) return
      // Only a successful network read clears this mutation. Cached data,
      // manual cache writes and failed refetches cannot settle the outcome.
      const mutations = client.getMutationCache()
      let checking = false
      const unsubscribe = client.getQueryCache().subscribe((event) => {
        if (
          event.type !== 'updated' ||
          event.query.queryKey[0] !== 'staff-account' ||
          event.query.queryKey[1] !== a.account.id
        )
          return
        if (event.action.type === 'fetch') checking = true
        if (event.action.type === 'error') checking = false
        if (event.action.type !== 'success' || event.action.manual || !checking)
          return
        checking = false
        for (const mutation of mutations.findAll({
          mutationKey: roleKey,
          status: 'error',
        })) {
          if (mutation.state.error?.message === HIGH_OUTCOME_UNKNOWN)
            mutations.remove(mutation)
        }
        setError((current) => (current === HIGH_OUTCOME_UNKNOWN ? '' : current))
        unsubscribe()
      })
    },
  })
  const [error, setError] = useState('')
  const [inviteEmail, setInviteEmail] = useState('')
  const fail = { onError: (e: Error) => setError(e.message) }
  const rename = admin && (
    <RenameAccount account={a.account} onError={setError} />
  )
  const actionError = (
    <ActionError error={roleUnknown ? HIGH_OUTCOME_UNKNOWN : error} />
  )
  const peoplePanel = (
    <Part title='People'>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Email</TableHead>
            <TableHead>Role</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {a.members.map((m) => (
            <TableRow key={m.uid}>
              <TableCell>{m.name}</TableCell>
              <TableCell>{m.email}</TableCell>
              <TableCell>
                {admin ? (
                  <select
                    aria-label={`Role of ${m.email}`}
                    className='rounded border bg-background px-2 py-1'
                    value={m.role}
                    disabled={rolePending || roleUnknown}
                    onChange={(e) => {
                      if (rolePending || roleUnknown) return
                      setError('')
                      setRole.mutate({ uid: m.uid, role: e.target.value }, fail)
                    }}
                  >
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Badge variant='outline'>{m.role}</Badge>
                )}
              </TableCell>
            </TableRow>
          ))}
          {a.invitations.map((i) => (
            <TableRow key={i.id}>
              <TableCell className='text-muted-foreground'>Invited</TableCell>
              <TableCell>{i.email}</TableCell>
              <TableCell className='space-x-2'>
                <Badge variant='outline'>invite open</Badge>
                <Button
                  size='sm'
                  variant='outline'
                  disabled={people.resend.isPending}
                  onClick={() => {
                    setError('')
                    people.resend.mutate(i.id, fail)
                  }}
                >
                  Resend
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <form
        className='flex max-w-md items-end gap-2'
        onSubmit={(e) => {
          e.preventDefault()
          const email = inviteEmail.trim()
          setError('')
          people.invite.mutate(email, {
            ...fail,
            onSuccess: () =>
              setInviteEmail((draft) => (draft.trim() === email ? '' : draft)),
          })
        }}
      >
        <div className='flex-1 space-y-1'>
          <Label htmlFor='staff-invite'>Invite a person</Label>
          <Input
            id='staff-invite'
            name='email'
            type='email'
            value={inviteEmail}
            onChange={(e) => setInviteEmail(e.target.value)}
          />
        </div>
        <Button type='submit' disabled={people.invite.isPending}>
          Invite
        </Button>
      </form>
    </Part>
  )
  const ordersPanel = (
    <Part title='Orders'>
      {a.orders.length === 0 ? (
        <Empty>No orders.</Empty>
      ) : (
        <ul className='space-y-1'>
          {a.orders.map((o) => (
            <li key={o.id}>
              {o.sku} {o.agent_name ?? ''}{' '}
              <span className='text-muted-foreground'>
                {day(o.created_at)}, {o.paid_at ? 'paid' : 'not paid'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Part>
  )
  const activityPanel = (
    <Part title='Activity'>
      {a.activity.length === 0 ? (
        <Empty>No activity.</Empty>
      ) : (
        <ul className='space-y-1'>
          {a.activity.map((e, n) => (
            <li key={n}>
              {day(e.at)} <code>{e.action}</code> {e.target}
            </li>
          ))}
        </ul>
      )}
    </Part>
  )
  if (workspace) {
    return (
      <AccountWorkspace
        account={a}
        actions={rename}
        notice={actionError}
        people={peoplePanel}
        orders={ordersPanel}
        activity={activityPanel}
      />
    )
  }

  return (
    <article
      aria-label={`Account ${a.account.id}`}
      className='space-y-5 rounded-lg border p-5'
    >
      <div className='flex flex-wrap items-center gap-3'>
        <h2 className='text-lg font-semibold'>
          {a.account.name}{' '}
          <span className='font-mono text-sm text-muted-foreground'>
            {a.account.id}
          </span>
        </h2>
        {rename}
      </div>
      {peoplePanel}
      {actionError}
      <Part title='Computers'>
        {a.boxes.length === 0 ? (
          <Empty>No computers.</Empty>
        ) : (
          <ul className='space-y-1'>
            {a.boxes.map((b) => (
              <li key={b.id}>
                <span className='font-mono text-xs'>{b.id}</span> {b.label}{' '}
                <span className='text-muted-foreground'>
                  {b.status ?? 'no status'}
                  {b.version ? `, ${b.version}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Part>
      {ordersPanel}
      {activityPanel}
    </article>
  )
}

function Part({
  title,
  children,
}: {
  title: string
  children: React.ReactNode
}) {
  return (
    <div className='space-y-2'>
      <h3 className='font-medium'>{title}</h3>
      {children}
    </div>
  )
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className='text-muted-foreground'>{children}</p>
}

// A staff Admin renames the organisation (25 Nov 2026: it shows the
// business name, not a person's). This name-only change needs the live
// Staff-admin role, not a fresh security-key sign-in.
function RenameAccount({
  account,
  onError,
}: {
  account: { id: string; name: string }
  onError: (message: string) => void
}) {
  const client = useQueryClient()
  const [draft, setDraft] = useState<string | null>(null)
  const rename = useMutation({
    mutationFn: (name: string) =>
      sendJson('PUT', `/api/staff/accounts/${account.id}/name`, { name }),
    onSuccess: (_, name) => {
      setDraft(null)
      onError('')
      client.setQueryData<Me>(['me'], (me) =>
        me?.accounts?.some(({ id }) => id === account.id)
          ? {
              ...me,
              accounts: me.accounts.map((a) =>
                a.id === account.id ? { ...a, name } : a
              ),
            }
          : me
      )
      return Promise.all([
        client.invalidateQueries({ queryKey: ['staff-account', account.id] }),
        client.invalidateQueries({ queryKey: ['staff-search'] }),
      ])
    },
    onError: (e: Error) => onError(e.message),
  })
  if (draft === null)
    return (
      <Button
        size='sm'
        variant='outline'
        onClick={() => setDraft(account.name)}
      >
        Rename
      </Button>
    )
  return (
    <form
      className='flex items-center gap-2'
      onSubmit={(e) => {
        e.preventDefault()
        if (draft.trim()) rename.mutate(draft.trim())
      }}
    >
      <Input
        autoFocus
        aria-label='Organisation name'
        value={draft}
        maxLength={60}
        onChange={(e) => setDraft(e.target.value)}
        className='h-8 w-56'
      />
      <Button type='submit' size='sm' disabled={rename.isPending}>
        Save
      </Button>
      <Button
        type='button'
        size='sm'
        variant='ghost'
        onClick={() => setDraft(null)}
      >
        Cancel
      </Button>
    </form>
  )
}
