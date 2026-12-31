import { useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Ellipsis,
  UserRoundMinus,
  UserRound,
  ShieldCheck,
  Monitor,
} from 'lucide-react'
import { toast } from 'sonner'
import { getJson, sendJson, useMe } from '@/lib/api'
import type { Team, TeamMember } from '@/lib/console-api'
import { initials } from '@/lib/format'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectValue,
  SelectItem,
  SelectTrigger,
} from '@/components/ui/select'
import { LoadingItems } from '@/components/ui/skeleton'
import { type useSystemAgents } from '../gateways/system-access'
import { AgentGroup } from '../gateways/system-agents'
import { AccessOptions } from './access-options'
import { ComputerGrants, type Edit } from './computer-grants'

type Level = 'operate' | 'administer'
type Computer = {
  id: string
  label: string
  users: { uid: string; level: Level }[]
  blocked: string[]
}

type ComputerChange = {
  kind: 'computer'
  id: string
  level: Level | 'none' | 'unblock'
  blocked: boolean
}

type Change =
  | { kind: 'role'; role: 'admin' | 'member'; computer?: ComputerChange }
  | { kind: 'remove' }
  | { kind: 'assignment'; edit: Edit }
  | ComputerChange

class PartialSave extends Error {}

export function ManageAccess({
  onClose,
  inventory,
  account,
  member,
  uid,
}: {
  onClose: () => void
  inventory?: ReturnType<typeof useSystemAgents>
  account: NonNullable<Team['account']>
  member: TeamMember
  uid: string
}) {
  const local = useMe().data?.localStaging
  const profile = local && !account.staffRoster && !account.versionedGrants
  const [change, setChange] = useState<Change>()
  const roleChoice = change?.kind === 'role' ? change.role : member.role
  const demoting =
    change?.kind === 'role' &&
    change.role === 'member' &&
    !account.staffRoster &&
    !account.versionedGrants
  const computer =
    change?.kind === 'computer'
      ? change
      : change?.kind === 'role'
        ? change.computer
        : undefined
  const client = useQueryClient()
  const base = '/api/accounts/' + account.id
  const boxes = useQuery({
    queryKey: ['team', 'computers', base],
    queryFn: () => getJson<{ boxes: Computer[] }>(base + '/boxes'),
    enabled: !account.versionedGrants,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const save = useMutation({
    mutationFn: async (action: Change) => {
      const path = base + '/members/' + uid
      if (action.kind === 'assignment') {
        const saved = await sendJson<{
          grantRevision: string
          revocationPending: boolean
        }>('PUT', path + '/access', action.edit)
        if (
          !saved.grantRevision ||
          typeof saved.revocationPending !== 'boolean'
        )
          throw new Error('unconfirmed revocation')
        return saved
      }
      if (action.kind === 'remove') return sendJson('DELETE', path)
      const saveComputer = (action: ComputerChange) => {
        const box = base + '/boxes/' + action.id
        // Removing an override would restore inherited access on customer accounts.
        if (action.level === 'none' && !account.staffRoster)
          return sendJson('PUT', box + '/blocked/' + uid)
        if (action.blocked) return sendJson('DELETE', box + '/blocked/' + uid)
        const user = box + '/users/' + uid
        return action.level === 'none'
          ? sendJson('DELETE', user)
          : sendJson('PUT', user, { level: action.level })
      }
      if (action.kind === 'computer') return saveComputer(action)
      // Admin access is inherited. The Worker must confirm Member before
      // it can accept an Operator grant for this person.
      const result = await sendJson<{ reconciliationPending?: boolean }>(
        'PUT',
        path + '/role',
        { role: action.role }
      )
      if (action.computer) {
        try {
          await saveComputer(action.computer)
        } catch {
          throw new PartialSave()
        }
      }
      return result
    },
    onSuccess: (response, action) => {
      if (
        response &&
        typeof response === 'object' &&
        (('reconciliationPending' in response &&
          response.reconciliationPending) ||
          ('revocationPending' in response && response.revocationPending))
      ) {
        toast.warning('Change saved. Access updates are still pending.')
        onClose()
        return
      }
      toast.success(
        local
          ? 'Saved to local staging.'
          : action.kind === 'assignment'
            ? 'Computer access updated.'
            : action.kind === 'computer'
              ? 'Access saved. Gateway sync pending.'
              : action.kind === 'remove'
                ? 'Member removed. Gateway sync pending.'
                : 'Role updated. Gateway sync pending.'
      )
      onClose()
    },
    onSettled: () => client.invalidateQueries({ queryKey: ['team'] }),
    retry: false,
  })
  const [removing, setRemoving] = useState(false)
  const actions = useRef<HTMLButtonElement>(null)
  const ready =
    !boxes.isFetching &&
    !boxes.isError &&
    boxes.data?.boxes.every(
      (b) => Array.isArray(b.users) && Array.isArray(b.blocked)
    )
  return (
    <>
      <div
        className={
          profile
            ? 'relative isolate flex justify-center overflow-hidden rounded-2xl bg-linear-to-b from-cyan-500/10 to-transparent py-3'
            : 'flex min-w-0 items-center justify-between gap-2'
        }
      >
        {profile && (
          <span
            aria-hidden
            className='absolute inset-0 -z-10 bg-[radial-gradient(currentColor_0.8px,transparent_1px)] mask-b-from-10% mask-b-to-100% bg-size-[10px_10px] text-cyan-500/20'
          />
        )}
        <MemberProfile member={member} centered={profile} />
        {!local && !account.staffRoster && !account.versionedGrants && (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={actions}
                  aria-label='Member actions'
                  variant='ghost'
                  size='icon'
                  disabled={!!change || save.isPending || save.isError}
                >
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='end' className='rounded-xl p-1.5'>
                <DropdownMenuItem
                  variant='destructive'
                  className='min-h-10 rounded-lg px-3'
                  onSelect={() => setRemoving(true)}
                >
                  <UserRoundMinus />
                  Remove from organisation
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <AlertDialog
              open={removing}
              onOpenChange={(next) => {
                if (!save.isPending) setRemoving(next)
              }}
            >
              <AlertDialogContent
                className='rounded-2xl wrap-anywhere sm:max-w-md'
                onCloseAutoFocus={(event) => {
                  event.preventDefault()
                  actions.current?.focus()
                }}
              >
                <AlertDialogHeader>
                  <AlertDialogTitle>Remove from organisation?</AlertDialogTitle>
                  <AlertDialogDescription>
                    <strong className='text-foreground'>{member.name}</strong>
                    {member.email &&
                      member.email !== member.name &&
                      ' (' + member.email + ')'}{' '}
                    will lose access to {account.name} and all its agents and
                    computers.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                {save.isError && (
                  <p role='alert' className='text-sm text-destructive'>
                    Removal could not be confirmed. Reload to check membership.
                  </p>
                )}
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={save.isPending}>
                    Cancel
                  </AlertDialogCancel>
                  <Button
                    variant='destructive'
                    disabled={save.isPending || save.isError}
                    onClick={() => save.mutate({ kind: 'remove' })}
                  >
                    Confirm removal
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </>
        )}
      </div>
      <fieldset
        disabled={
          save.isPending ||
          account.role !== 'owner' ||
          change?.kind === 'computer' ||
          change?.kind === 'assignment'
        }
      >
        <legend className='mb-2 text-sm font-medium'>Organisation role</legend>
        <div className='grid grid-cols-2 gap-1 rounded-xl bg-muted p-1'>
          {(['member', 'admin'] as const).map((role) => {
            const active = roleChoice === role
            return (
              <button
                type='button'
                key={role}
                className={
                  'flex h-9 items-center justify-center gap-2 rounded-lg text-sm font-medium disabled:cursor-not-allowed ' +
                  (active
                    ? 'bg-background text-strong shadow-sm ring-1 ring-foreground/20'
                    : 'text-muted-foreground hover:text-foreground')
                }
                aria-pressed={active}
                onClick={() =>
                  setChange(
                    role === member.role ? undefined : { kind: 'role', role }
                  )
                }
              >
                {role === 'admin' ? (
                  <ShieldCheck aria-hidden className='size-4' />
                ) : (
                  <UserRound aria-hidden className='size-4' />
                )}
                {role === 'admin' ? 'Admin' : 'Member'}
              </button>
            )
          })}
        </div>
        {profile && (
          <p className='mt-2 text-xs leading-relaxed text-muted-foreground'>
            {roleChoice === 'admin'
              ? 'Admins manage the organisation and inherit Admin on every unblocked computer. Choose Member to allow Operator.'
              : 'Members can’t manage the organisation. Set their access to each computer below.'}
          </p>
        )}
        {account.role !== 'owner' && (
          <p className='mt-2 text-xs text-muted-foreground'>
            Only owners can change organisation roles.
          </p>
        )}
        {account.versionedGrants && change?.kind === 'role' && (
          <p className='mt-2 text-xs text-muted-foreground'>
            Changing this role resets the current agent assignment. Review agent
            access after saving.
          </p>
        )}
      </fieldset>
      {account.versionedGrants ? (
        <ComputerGrants
          key={uid}
          path={base + '/members/' + uid + '/access'}
          change={change?.kind === 'assignment' ? change.edit : undefined}
          disabled={save.isPending || change?.kind === 'role' || save.isError}
          onChange={(edit) =>
            setChange(edit ? { kind: 'assignment', edit } : undefined)
          }
        />
      ) : (
        <fieldset
          disabled={
            save.isPending ||
            save.isError ||
            (change?.kind === 'role' && !demoting)
          }
        >
          <legend className='mb-2 w-full text-sm font-medium'>
            Agent access
          </legend>
          {change?.kind === 'role' && (
            <p role='status' className='mb-2 text-xs text-muted-foreground'>
              {demoting
                ? 'Choose access for one computer now, or save Member to review existing access.'
                : 'Admins inherit Admin access unless blocked.'}
            </p>
          )}
          {boxes.isFetching ? (
            <LoadingItems label='Loading computers…' />
          ) : !ready ? (
            <Button
              variant='outline'
              size='sm'
              onClick={() => void boxes.refetch()}
            >
              Retry loading computers
            </Button>
          ) : boxes.data?.boxes.length === 0 ? (
            <p className='text-sm'>No computers available.</p>
          ) : (
            boxes.data?.boxes.map((box) => {
              const agents =
                inventory?.filter((a) => a.computerId === box.id) ?? []
              const label = agents.length
                ? agents.map((a) => a.label).join(' + ')
                : box.label
              const blocked = box.blocked.includes(uid)
              const user = box.users.find((u) => u.uid === uid)
              const inherited =
                roleChoice === 'admin' ? 'administer' : 'operate'
              const current =
                blocked || !user ? 'none' : (user.level ?? inherited)
              const editing = computer?.id === box.id
              const choose = (value: string) => {
                if (
                  value !== 'none' &&
                  value !== 'operate' &&
                  value !== 'administer' &&
                  value !== 'unblock'
                )
                  return
                const edit: ComputerChange | undefined =
                  value === current && (!demoting || blocked)
                    ? undefined
                    : {
                        kind: 'computer',
                        id: box.id,
                        level: value,
                        blocked,
                      }
                setChange(demoting ? { ...change, computer: edit } : edit)
              }
              if (profile)
                return (
                  <AccessOptions
                    key={box.id}
                    agents={agents}
                    label={label}
                    admin={roleChoice === 'admin'}
                    blocked={blocked}
                    disabled={
                      (!!computer && !editing) ||
                      (change?.kind === 'role' && !demoting)
                    }
                    value={
                      editing
                        ? computer.level
                        : demoting && !blocked
                          ? ''
                          : change?.kind === 'role' && !blocked
                            ? 'administer'
                            : current
                    }
                    choose={choose}
                  />
                )
              return (
                <div
                  key={box.id}
                  className='flex items-center justify-between gap-2 border-t py-2 text-sm'
                >
                  <span className='flex min-w-0 flex-wrap items-center gap-2'>
                    {agents.length ? (
                      <AgentGroup agents={agents} />
                    ) : (
                      <Monitor
                        aria-hidden
                        className='size-4 text-muted-foreground'
                      />
                    )}
                    <span className='min-w-0 wrap-anywhere'>{label}</span>
                  </span>
                  <Select
                    disabled={
                      save.isPending ||
                      (!!computer && !editing) ||
                      (change?.kind === 'role' && !demoting)
                    }
                    value={
                      editing
                        ? computer.level
                        : demoting && !blocked
                          ? ''
                          : current
                    }
                    onValueChange={choose}
                  >
                    <SelectTrigger
                      aria-label={label + ' access'}
                      size='sm'
                      className='border-0 px-2 shadow-none hover:bg-muted dark:bg-transparent dark:hover:bg-muted'
                    >
                      <SelectValue placeholder='Choose access' />
                    </SelectTrigger>
                    <SelectContent align='end'>
                      <SelectItem value='none'>None</SelectItem>
                      {(account.staffRoster || roleChoice === 'member') && (
                        <SelectItem
                          value='operate'
                          disabled={blocked && !!account.staffRoster}
                        >
                          Operator
                        </SelectItem>
                      )}
                      <SelectItem
                        value='administer'
                        disabled={
                          blocked &&
                          (account.staffRoster || inherited !== 'administer')
                        }
                      >
                        Admin
                      </SelectItem>
                      {blocked && account.staffRoster && (
                        <SelectItem value='unblock'>Unblock</SelectItem>
                      )}
                    </SelectContent>
                  </Select>
                </div>
              )
            })
          )}
          {computer && (!profile || (boxes.data?.boxes.length ?? 0) > 1) && (
            <p role='status' className='mt-2 text-xs text-muted-foreground'>
              {computer.level === 'none'
                ? 'This removes access to all agents in this group.'
                : 'Save before editing another computer.'}
            </p>
          )}
        </fieldset>
      )}
      {save.isError && !removing && (
        <p role='alert' className='text-sm text-destructive'>
          {save.error instanceof PartialSave
            ? 'Member role saved. Reopen permissions to check agent access and try again.'
            : 'Couldn’t confirm the change. Close and reload to check current access.'}
        </p>
      )}
      <div className='grid gap-2 border-t pt-4'>
        {profile && change && (
          <div className='flex items-center justify-between gap-2 text-xs'>
            <span className='text-muted-foreground'>
              {computer
                ? (change.kind === 'role' ? 'Member · ' : '') +
                  (boxes.data?.boxes.find((box) => box.id === computer.id)
                    ?.label ?? 'Computer') +
                  ' → ' +
                  (computer.level === 'operate'
                    ? 'Operator'
                    : computer.level === 'administer'
                      ? 'Admin'
                      : 'None')
                : roleChoice === 'admin'
                  ? 'Member → Admin'
                  : 'Admin → Member'}
            </span>
            <button
              disabled={save.isPending || save.isError}
              className='underline underline-offset-4'
              onClick={() => setChange(undefined)}
            >
              Discard
            </button>
          </div>
        )}
        <Button
          disabled={
            !change || save.isPending || save.isError || (!!computer && !ready)
          }
          onClick={() => change && save.mutate(change)}
        >
          Save changes
        </Button>
      </div>
    </>
  )
}

export function MemberProfile({
  member,
  centered,
}: {
  member: TeamMember
  centered?: boolean
}) {
  return (
    <span
      className={
        centered
          ? 'flex min-w-0 flex-col items-center gap-2 text-center text-lg text-muted-foreground'
          : 'flex min-w-0 items-center gap-3 text-sm text-muted-foreground'
      }
    >
      {' '}
      <span
        aria-hidden
        className={
          'grid shrink-0 place-items-center rounded-full bg-linear-to-br from-cyan-700 to-slate-800 font-medium text-white ring-2 ring-white/10 ' +
          (centered ? 'size-16 text-xl' : 'size-10 text-sm')
        }
      >
        {initials(member.name)}
      </span>
      <span className='grid min-w-0 gap-0.5 wrap-anywhere'>
        <span className='font-medium text-strong'>{member.name}</span>
        {member.email && member.email !== member.name && (
          <span className='text-xs'>{member.email}</span>
        )}
      </span>
    </span>
  )
}
