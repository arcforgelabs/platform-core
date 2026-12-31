import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ListFilter, Search, UserRoundCog, X } from 'lucide-react'
import { ApiError, useMe } from '@/lib/api'
import {
  type Team as TeamData,
  type TeamMember,
  type Role,
  useTeam,
} from '@/lib/console-api'
import { initials } from '@/lib/format'
import { matches } from '@/lib/search'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@/components/ui/popover'
import { NoMatch } from '@/components/collection-toolbar'
import { useOrganisation } from '@/components/layout/use-organisation'
import { Page, QueryView } from '@/components/page'
import { systemAccess, useSystemAgents } from '../gateways/system-access'
import { AgentAccessTrigger, ViewAgentAccess } from '../gateways/system-agents'
import { accountFeatures } from '../settings/components/account-features'
import { Invite, InviteActions } from './invite'
import { ManageAccess, MemberProfile } from './manage-access'

const roleLabel = { owner: 'Owner', admin: 'Admin', member: 'Member' }
const keyOf = (m: TeamMember) => m.uid ?? m.inviteId ?? m.email

export function Team() {
  const { requested: account } = useOrganisation()
  return <TeamDirectory key={account} account={account} />
}
function TeamDirectory({ account }: { account?: string }) {
  const [search, setSearch] = useState('')
  const [role, setRole] = useState<RoleFilter>('all')
  const [desc, setDesc] = useState(false)
  const query = useTeam(account)
  const [selection, select] = useState<{ account?: string; member: string }>()
  const [closing, setClosing] = useState(false)
  useEffect(() => {
    if (!closing) return
    const timer = window.setTimeout(() => {
      select(undefined)
      setClosing(false)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [closing])
  const expanded = !!selection && !closing
  const team = query.error ? undefined : query.data
  return (
    <Page
      fluid
      contentClassName={cn(
        'mx-auto w-full motion-safe:transition-[max-width] motion-safe:duration-300 motion-safe:ease-out',
        expanded ? 'max-w-[min(100%,86rem)]' : 'max-w-[min(100%,840px)]'
      )}
      title='Permissions'
      mobileTitle='Permissions'
      phoneAction
      actions={
        <>
          {team && (
            <>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    size='icon'
                    variant='ghost'
                    aria-label='Search team members'
                    className={cn(
                      'relative shrink-0 text-muted-foreground data-[state=open]:bg-accent',
                      search.trim() && 'bg-accent text-strong'
                    )}
                  >
                    <Search />
                    {search.trim() && (
                      <span
                        aria-hidden
                        className='absolute end-1 top-1 size-1.5 rounded-full bg-primary'
                      />
                    )}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align='end'
                  collisionPadding={12}
                  className='max-w-[calc(100vw-1.5rem)] rounded-xl p-1'
                >
                  <label className='relative block'>
                    <Search
                      aria-hidden
                      className='pointer-events-none absolute inset-s-3 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground'
                    />
                    <Input
                      type='search'
                      aria-label='Search team members'
                      placeholder='Search team members...'
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className='h-9 rounded-lg border-transparent bg-card ps-9 shadow-none dark:bg-card'
                    />
                  </label>
                </PopoverContent>
              </Popover>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size='icon'
                    variant='ghost'
                    aria-label='Filter & sort members'
                    className={cn(
                      'text-muted-foreground data-[state=open]:bg-accent',
                      (role !== 'all' || desc) && 'bg-accent text-primary'
                    )}
                  >
                    <ListFilter />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align='end'
                  className='w-56 rounded-xl p-2 [&_[role=menuitemradio]]:min-h-9 [&_[role=menuitemradio]]:rounded-lg'
                >
                  <DropdownMenuLabel className='text-xs text-muted-foreground'>
                    Arc Forge role
                  </DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={role}
                    onValueChange={(v) => setRole(v as RoleFilter)}
                  >
                    <DropdownMenuRadioItem value='all'>
                      Everyone
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value='owner'>
                      Owners
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value='admin'>
                      Admins
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value='member'>
                      Members
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>

                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className='text-xs text-muted-foreground'>
                    Sort by name
                  </DropdownMenuLabel>
                  <DropdownMenuRadioGroup
                    value={desc ? 'desc' : 'asc'}
                    onValueChange={(v) => setDesc(v === 'desc')}
                  >
                    <DropdownMenuRadioItem value='asc'>
                      A to Z
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value='desc'>
                      Z to A
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
          {team &&
            !team.account?.staffRoster &&
            team.account?.role !== 'member' && (
              <Invite key={team.account?.id} team={team} />
            )}
        </>
      }
    >
      {account &&
      query.error instanceof ApiError &&
      query.error.status === 404 ? (
        <p role='alert'>This organisation is unavailable.</p>
      ) : (
        <QueryView query={query} what='The team list'>
          {(data) => (
            <People
              key={data.account?.id}
              team={data}
              search={search}
              role={role}
              desc={desc}
              selected={
                selection?.account === data.account?.id
                  ? selection?.member
                  : undefined
              }
              closing={closing}
              select={(member) => {
                if (
                  !member &&
                  window.matchMedia('(prefers-reduced-motion: no-preference)')
                    .matches
                ) {
                  setClosing(true)
                  return
                }
                setClosing(false)
                select(
                  member ? { account: data.account?.id, member } : undefined
                )
              }}
            />
          )}
        </QueryView>
      )}
    </Page>
  )
}

type RoleFilter = 'all' | Role

function People({
  search,
  role,
  desc,
  team,
  selected,
  closing,
  select,
}: {
  search: string
  role: RoleFilter
  desc: boolean
  team: TeamData
  selected?: string
  closing: boolean
  select: (key?: string) => void
}) {
  const { members, account, me } = team
  const accountId = account?.id
  const viewer = useMe().data
  const activity = accountFeatures(viewer, accountId)?.activity
  const manager = account?.role === 'owner' || account?.role === 'admin'
  const inventory = useSystemAgents(
    manager && !account?.versionedGrants ? accountId : undefined,
    me,
    !!accountId && accountId === viewer?.inventoryAccount
  )
  const [openRow, setOpenRow] = useState<string | null>(null)

  const shown = members
    .filter((m) => role === 'all' || m.role === role)
    .filter((m) => matches(search, m.name, m.email))
    .sort((a, b) => a.name.localeCompare(b.name) * (desc ? -1 : 1))

  const canEdit = (m: TeamMember) =>
    manager &&
    !m.invited &&
    m.uid &&
    me &&
    m.uid !== me &&
    m.role !== 'owner' &&
    (account.role === 'owner' || m.role === 'member')
  const person = manager
    ? members.find((m) => !m.invited && keyOf(m) === selected)
    : undefined
  const groupsForPerson =
    person &&
    !account?.versionedGrants &&
    systemAccess(team.claws, person, inventory)
  const columns = manager
    ? '@lg:grid-cols-[minmax(0,1fr)_4.5rem_8.5rem_5.5rem] @2xl:grid-cols-[minmax(0,1.5fr)_6rem_minmax(0,1.2fr)_6rem]'
    : '@lg:grid-cols-[minmax(0,1fr)_6rem]'
  const layout = cn(
    'grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2 px-2.5 py-3 text-start @2xl:gap-x-4 @2xl:py-4',
    columns
  )
  return (
    <div className='@container/people'>
      <div className='flex items-start overflow-x-clip'>
        <div
          className={cn(
            '@container min-w-0 flex-1 motion-safe:transition-[margin] motion-safe:duration-300 motion-safe:ease-out',
            person && !closing && '@[52rem]/people:me-[23.5rem]',
            person && 'hidden @[52rem]/people:block'
          )}
        >
          {shown.length === 0 ? (
            <div className='p-4'>
              <NoMatch search={search} />
            </div>
          ) : (
            <>
              {manager && (
                <div
                  className={cn(
                    layout,
                    'hidden border-b py-3 text-xs text-muted-foreground @lg:grid'
                  )}
                >
                  <span>Member</span>
                  <span>Role</span>
                  <span>Agents</span>
                  <span className='sr-only text-end'>Actions</span>
                </div>
              )}
              <ul>
                {shown.map((m) => {
                  const invite = manager && !!m.inviteId && !!accountId
                  const open = openRow === keyOf(m)
                  const editable = canEdit(m)
                  const groups =
                    !account?.versionedGrants &&
                    systemAccess(team.claws, m, inventory)
                  const row = (
                    <>
                      <span className='flex min-w-0 items-center gap-3'>
                        <span className='flex size-8 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-cyan-700 to-slate-800 text-xs font-medium text-white ring-2 ring-white/10'>
                          {initials(m.name)}
                        </span>
                        <span className='min-w-0 flex-1'>
                          <span className='block truncate text-sm font-medium text-strong'>
                            {activity && accountId && m.uid && !m.invited ? (
                              <Link
                                className='relative z-10 hover:underline'
                                to='/activity'
                                search={{ account: accountId, person: m.uid }}
                              >
                                {m.name}
                              </Link>
                            ) : (
                              m.name
                            )}
                          </span>
                          {m.email && m.email !== m.name && (
                            <span className='mt-1 block truncate text-xs text-muted-foreground'>
                              {m.email}
                            </span>
                          )}
                        </span>
                      </span>
                      <span className='text-sm'>
                        {m.invited ? 'Invited' : roleLabel[m.role]}
                      </span>
                      {manager && (
                        <>
                          <span className='col-start-1 min-w-0 ps-11 @lg:col-start-auto @lg:ps-0'>
                            {!m.invited && (
                              <>
                                {account?.versionedGrants ? (
                                  editable ? (
                                    <button
                                      type='button'
                                      className='text-xs font-medium hover:underline'
                                      onClick={() => select(keyOf(m))}
                                    >
                                      Computer access
                                    </button>
                                  ) : (
                                    <span className='text-xs text-muted-foreground'>
                                      —
                                    </span>
                                  )
                                ) : !groups ? (
                                  <span className='text-xs text-muted-foreground'>
                                    Unavailable
                                  </span>
                                ) : (
                                  <AgentAccessTrigger
                                    groups={groups}
                                    name={m.name}
                                    selected={person === m}
                                    onSelect={() =>
                                      select(
                                        person === m ? undefined : keyOf(m)
                                      )
                                    }
                                  />
                                )}
                              </>
                            )}
                          </span>
                        </>
                      )}
                      {manager && !editable && (
                        <span className='justify-self-end text-end text-xs text-muted-foreground'>
                          {invite
                            ? open
                              ? 'Hide invite'
                              : 'View invite'
                            : m.uid && m.uid === me
                              ? 'Your account'
                              : m.role === 'owner'
                                ? 'Protected owner'
                                : 'Read only'}
                        </span>
                      )}
                    </>
                  )
                  return (
                    <li
                      key={keyOf(m)}
                      className='border-b border-border/60 last:border-b-0'
                    >
                      {invite ? (
                        <button
                          type='button'
                          aria-expanded={open}
                          onClick={() => setOpenRow(open ? null : keyOf(m))}
                          className={cn(layout, 'hover:bg-accent/40')}
                        >
                          {row}
                        </button>
                      ) : (
                        <div
                          className={cn(
                            layout,
                            manager &&
                              groups &&
                              !m.invited &&
                              'relative rounded-xl transition-colors hover:bg-accent/50',
                            person === m &&
                              'bg-accent/40 ring-1 ring-primary ring-inset'
                          )}
                        >
                          {row}
                          {editable && account && m.uid && (
                            <Button
                              className='relative z-10 justify-self-end text-muted-foreground hover:text-foreground'
                              variant='ghost'
                              size='icon'
                              aria-label={'Manage access for ' + m.name}
                              aria-expanded={person === m}
                              onClick={() => select(keyOf(m))}
                            >
                              <UserRoundCog aria-hidden className='size-4' />
                            </Button>
                          )}
                        </div>
                      )}
                      {invite && open && (
                        <div className='px-4 ps-13 pb-4'>
                          <InviteActions
                            accountId={accountId}
                            inviteId={m.inviteId!}
                            email={m.email}
                          />
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>
        {person && account && (
          <div className='sticky top-4 w-full shrink-0 @[52rem]/people:w-0'>
            <aside
              key={keyOf(person)}
              inert={closing}
              aria-label='Manage permissions'
              className={cn(
                'grid max-h-[calc(100dvh-6rem)] w-full gap-5 overflow-y-auto rounded-2xl border bg-card p-4 @[52rem]/people:ms-[-22rem] @[52rem]/people:w-[22rem]',
                closing
                  ? 'animate-out duration-200 ease-in fill-mode-forwards fade-out slide-out-to-right-8'
                  : 'motion-safe:animate-in motion-safe:duration-300 motion-safe:ease-out motion-safe:slide-in-from-right-10 motion-safe:fade-in'
              )}
            >
              <div className='flex items-center justify-between'>
                <h2 className='text-lg font-semibold'>Manage permissions</h2>
                <Button
                  variant='ghost'
                  size='icon'
                  aria-label='Close permissions'
                  onClick={() => select()}
                >
                  <X />
                </Button>
              </div>

              {canEdit(person) && person.uid ? (
                <ManageAccess
                  account={account}
                  member={person}
                  uid={person.uid}
                  inventory={inventory}
                  onClose={() => select()}
                />
              ) : groupsForPerson ? (
                <>
                  <MemberProfile member={person} />
                  <ViewAgentAccess groups={groupsForPerson} />
                </>
              ) : (
                <>
                  <MemberProfile member={person} />
                  <p>Unavailable</p>
                </>
              )}
            </aside>
          </div>
        )}
      </div>
    </div>
  )
}
