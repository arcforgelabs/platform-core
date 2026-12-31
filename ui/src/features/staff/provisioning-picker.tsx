import { useEffect, useId, useState } from 'react'
import { ChevronsUpDown } from 'lucide-react'
import { useAccounts } from '@/lib/accounts-api'
import { type StaffAccountRef, useAccountSearch } from '@/lib/staff-api'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

export type ProvisioningChoice = { id: string; name: string; detail: string }

export function ProvisioningPicker({
  label,
  placeholder,
  searchLabel,
  options,
  selected,
  disabled,
  note,
  onSelect,
  onSearch,
}: {
  label: string
  placeholder: string
  searchLabel: string
  options: ProvisioningChoice[]
  selected?: ProvisioningChoice
  disabled?: boolean
  note?: string
  onSelect: (choice: ProvisioningChoice) => void
  onSearch?: (value: string) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)

  function show(next: boolean) {
    setOpen(next)
    if (!next) onSearch?.('')
  }

  return (
    <div className='min-w-0 space-y-1.5'>
      <Label htmlFor={id} id={`${id}-label`}>
        {label}
      </Label>
      <Popover open={open && !disabled} onOpenChange={show}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type='button'
            variant='outline'
            aria-labelledby={`${id}-label ${id}-value`}
            disabled={disabled}
            className='w-full justify-between gap-2 text-start font-normal'
          >
            <span id={`${id}-value`} className='min-w-0 truncate'>
              {selected?.name ?? placeholder}
            </span>
            <ChevronsUpDown
              aria-hidden='true'
              className='text-muted-foreground'
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align='start'
          aria-label={searchLabel}
          className='w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) p-0'
        >
          <Command shouldFilter={!onSearch}>
            <CommandInput
              aria-label={searchLabel}
              placeholder={searchLabel}
              onValueChange={onSearch}
            />
            <CommandList>
              <CommandEmpty>{note ?? 'No matches.'}</CommandEmpty>
              <CommandGroup>
                {options.map((option) => (
                  <CommandItem
                    key={option.id}
                    value={option.id}
                    keywords={[option.name, option.detail]}
                    onSelect={() => {
                      onSelect(option)
                      show(false)
                    }}
                    className='min-h-11 items-start py-2'
                  >
                    <span className='min-w-0 break-words'>
                      <span className='block font-medium'>{option.name}</span>
                      <span className='block text-xs text-muted-foreground'>
                        {option.detail}
                      </span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}

export function ProvisioningAccountPicker({
  selected,
  onSelect,
}: {
  selected: StaffAccountRef | null
  onSelect: (account: StaffAccountRef) => void
}) {
  const { data: myAccounts = [] } = useAccounts()
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const term = search.trim()
  useEffect(() => {
    if (term.length < 2) return
    const timer = setTimeout(() => setQuery(term), 250)
    return () => clearTimeout(timer)
  }, [term])
  const current = term.length >= 2 && query === term
  const result = useAccountSearch(current ? query : '')
  const accounts =
    search.length === 0
      ? myAccounts
      : current && !result.isError
        ? (result.data?.accounts ?? [])
        : []
  const note =
    term.length < 2
      ? 'Enter at least two characters.'
      : !current || result.isPending
        ? 'Searching…'
        : result.isError
          ? 'Could not search accounts.'
          : result.data?.complete === false
            ? 'Use the account ID or computer ID for a narrower search.'
            : 'No matching accounts.'

  return (
    <ProvisioningPicker
      label='Account'
      placeholder='Select an account'
      searchLabel='Search by name, email or ID'
      options={accounts.map((account) => ({ ...account, detail: account.id }))}
      selected={selected ? { ...selected, detail: selected.id } : undefined}
      note={note}
      onSelect={onSelect}
      onSearch={setSearch}
    />
  )
}
