import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getJson } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { LoadingItems } from '@/components/ui/skeleton'

const names = {
  admin: 'Admin',
  operator: 'Operator',
  viewer: 'Viewer',
  guest: 'Guest',
}
type Level = keyof typeof names
type Assignment =
  | { mode: 'all'; defaultLevel: Level }
  | { mode: 'restricted'; byComputer: Record<string, Level> }
type View = {
  expectedRevision: string
  assignment: Assignment
  allowed: Level[]
  computers: { id: string; label: string; agents: string[] }[]
}
export type Edit = Pick<View, 'expectedRevision' | 'assignment'>

export function ComputerGrants({
  path,
  change,
  onChange,
  disabled,
}: {
  path: string
  change?: Edit
  onChange: (edit?: Edit) => void
  disabled: boolean
}) {
  const grants = useQuery({
    queryKey: ['team', 'access', path],
    queryFn: () => getJson<View>(path),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  })
  if (grants.isFetching) return <LoadingItems label='Loading access…' />
  if (grants.isError || !grants.data)
    return (
      <Button
        variant='outline'
        onClick={() => {
          onChange()
          void grants.refetch()
        }}
      >
        Reload computer access
      </Button>
    )
  const view = grants.data
  if (change && change.expectedRevision !== view.expectedRevision)
    return (
      <Button variant='outline' onClick={() => onChange()}>
        Access changed. Load current settings
      </Button>
    )
  return (
    <Editor
      key={view.expectedRevision}
      view={view}
      edit={change}
      onChange={onChange}
      disabled={disabled}
    />
  )
}

function Editor({
  view,
  edit,
  onChange,
  disabled,
}: {
  view: View
  edit?: Edit
  onChange: (edit?: Edit) => void
  disabled: boolean
}) {
  const [all, setAll] = useState(
    (edit?.assignment ?? view.assignment).mode === 'all'
  )
  const value = edit?.assignment ?? view.assignment
  const set = (assignment: Assignment) =>
    onChange({ assignment, expectedRevision: view.expectedRevision })
  const options = Object.entries(names).map(([id, label]) => (
    <option key={id} value={id} disabled={!view.allowed.includes(id as Level)}>
      {label}
    </option>
  ))
  return (
    <fieldset disabled={disabled} className='space-y-3'>
      <legend className='text-sm font-medium'>Computer access</legend>
      <div className='inline-flex rounded-lg bg-muted p-1'>
        {['All', 'Restricted'].map((label) => (
          <button
            type='button'
            key={label}
            className='rounded-md px-3 py-1 text-sm aria-pressed:bg-background aria-pressed:font-semibold'
            aria-pressed={all === (label === 'All')}
            disabled={label === 'All' && !view.allowed.length}
            onClick={() => {
              const next = label === 'All'
              if (next === all) return
              setAll(next)
              if (next) onChange()
              else
                set({
                  mode: 'restricted',
                  byComputer:
                    value.mode === 'all'
                      ? Object.fromEntries(
                          view.computers.map((c) => [c.id, value.defaultLevel])
                        )
                      : {},
                })
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {all ? (
        <label className='flex items-center justify-between gap-2 text-sm'>
          Current and future computers
          <select
            className='rounded-md border bg-background p-2'
            value={value.mode === 'all' ? value.defaultLevel : ''}
            onChange={(e) =>
              set({ mode: 'all', defaultLevel: e.target.value as Level })
            }
          >
            <option value='' disabled>
              Choose role
            </option>
            {options}
          </select>
        </label>
      ) : (
        <>
          <p className='text-xs text-muted-foreground'>
            New computers start with no access. Choose None everywhere for
            membership only.
          </p>
          {!view.computers.length && (
            <p className='text-sm'>No computers yet.</p>
          )}
          {view.computers.map(({ id, label, agents }) => {
            const map: Record<string, Level> =
              value.mode === 'restricted' ? value.byComputer : {}
            return (
              <label
                key={id}
                className='flex items-center justify-between gap-3 text-sm'
              >
                <span className='min-w-0 break-words'>
                  {label}
                  <small className='block text-muted-foreground'>
                    {agents.join(' · ')}
                  </small>
                </span>
                <select
                  className='rounded-md border bg-background p-2'
                  aria-label={label + ' access'}
                  value={map[id] ?? ''}
                  onChange={(e) => {
                    const byComputer = { ...map }
                    if (e.target.value) byComputer[id] = e.target.value as Level
                    else delete byComputer[id]
                    set({ mode: 'restricted', byComputer })
                  }}
                >
                  <option value=''>None</option>
                  {options}
                </select>
              </label>
            )
          })}
        </>
      )}
    </fieldset>
  )
}
