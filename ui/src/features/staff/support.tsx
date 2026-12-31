import { useState } from 'react'
import { ChevronDown, ShieldCheck } from 'lucide-react'
import {
  HIGH_OUTCOME_UNKNOWN,
  useSetSupport,
  useSupportList,
} from '@/lib/staff-api'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { QueryView } from '@/components/page'
import { ActionError } from './accounts'

// Staff admins only: who on the staff roster is Support. Support may read
// accounts and invite people; it gets no box of ours (worker/staff.ts).
export function SupportPeople() {
  const [open, setOpen] = useState(false)
  const list = useSupportList(open)
  const set = useSetSupport()
  const [error, setError] = useState('')
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className='rounded-xl border bg-card'
    >
      <h2>
        <CollapsibleTrigger className='group flex w-full items-center gap-3 rounded-xl px-4 py-3 text-start outline-hidden focus-visible:ring-2 focus-visible:ring-ring'>
          <ShieldCheck
            aria-hidden='true'
            className='size-4 shrink-0 text-muted-foreground'
          />
          <span className='flex-1'>
            <span className='block text-sm font-semibold text-strong'>
              Staff access
            </span>
            <span className='block text-xs font-normal text-muted-foreground'>
              Manage who can help customers.
            </span>
          </span>
          <ChevronDown
            aria-hidden='true'
            className='size-4 shrink-0 text-muted-foreground group-data-[state=open]:rotate-180 motion-safe:transition-transform'
          />
        </CollapsibleTrigger>
      </h2>
      <CollapsibleContent className='space-y-3 border-t p-4'>
        <p className='max-w-prose text-sm text-muted-foreground'>
          The Support role lets Arc Forge staff look up customer accounts,
          invite people, and request access to help with a computer. Opening a
          customer computer requires a separate grant. Use your security key to
          grant or remove the Support role.
        </p>
        <QueryView query={list} what='The staff list'>
          {(staff) =>
            staff.length === 0 ? (
              <p className='text-sm text-muted-foreground'>
                No staff members found.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {staff.map((p) => (
                    <TableRow key={p.uid}>
                      <TableCell>{p.name}</TableCell>
                      <TableCell>{p.email}</TableCell>
                      <TableCell>
                        {p.admin ? 'Admin' : p.support ? 'Support' : 'No role'}
                      </TableCell>
                      <TableCell>
                        {!p.admin && (
                          <Button
                            size='sm'
                            variant='outline'
                            disabled={
                              set.isPending || error === HIGH_OUTCOME_UNKNOWN
                            }
                            onClick={() => {
                              setError('')
                              set.mutate(
                                { uid: p.uid, on: !p.support },
                                { onError: (e) => setError(e.message) }
                              )
                            }}
                          >
                            {p.support
                              ? 'Remove Support role'
                              : 'Grant Support role'}
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )
          }
        </QueryView>
        <ActionError error={error} />
      </CollapsibleContent>
    </Collapsible>
  )
}
