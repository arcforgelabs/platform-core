// Shared settings title and optional account summary.
export function ContentSection({
  title,
  description,
  tag,
  children,
}: {
  title: string
  description?: string
  // A small chip beside the title, such as Coming soon.
  tag?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className='flex min-w-0 flex-1 flex-col'>
      <div className='flex items-center gap-2'>
        <h1 className='text-2xl font-semibold tracking-tight text-strong'>
          {title}
        </h1>
        {tag}
      </div>
      {description && (
        <p className='mt-1 text-sm text-muted-foreground'>{description}</p>
      )}
      <div className='mt-7 space-y-4 pb-12'>{children}</div>
    </div>
  )
}

// A box of settings on a slightly lighter surface, as the Blacksmith
// settings pages (24 Nov 2026): each box stands out from the page,
// and a line parts the rows inside it.
export function SettingsCard({ children }: { children: React.ReactNode }) {
  return (
    <div className='overflow-hidden rounded-lg border bg-card'>{children}</div>
  )
}

// One setting: its name and help on the left, the control on the right. A
// wide control (below) goes under the name instead.
export function SettingRow({
  id,
  label,
  help,
  children,
  below,
}: {
  id: string
  label: string
  help?: string
  children?: React.ReactNode
  below?: React.ReactNode
}) {
  return (
    <div className='grid gap-3 border-t px-5 py-4 first:border-t-0'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div className='min-w-0'>
          <p id={id} className='text-sm font-medium text-strong'>
            {label}
          </p>
          {help && <p className='text-sm text-muted-foreground'>{help}</p>}
        </div>
        {children}
      </div>
      {below}
    </div>
  )
}
