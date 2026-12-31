import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export function ActivitySelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  children: React.ReactNode
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={label}
        className='max-w-48 border-0 px-2 text-muted-foreground shadow-none hover:bg-accent hover:text-foreground dark:bg-transparent dark:hover:bg-accent [&>span]:truncate'
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align='end' sideOffset={5} className='min-w-40 rounded-xl'>
        {children}
      </SelectContent>
    </Select>
  )
}
