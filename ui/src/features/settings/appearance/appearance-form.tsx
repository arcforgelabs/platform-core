import { type ThemeMode } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { useTheme } from '@/context/theme-provider'
import { SettingRow, SettingsCard } from '../components/content-section'

const modes: { value: ThemeMode; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

// Appearance: light or dark mode on the Arc Forge theme. It applies at once
// and stays on this device.
export function AppearanceForm() {
  const { mode, setMode } = useTheme()
  return (
    <>
      <SettingsCard>
        <SettingRow
          id='color-mode'
          label='Theme'
          help='Choose your colour scheme. System follows your device.'
          below={
            <div
              role='radiogroup'
              aria-labelledby='color-mode'
              className='flex flex-wrap justify-center gap-4 py-2'
            >
              {modes.map((m) => {
                const on = m.value === mode
                return (
                  <button
                    key={m.value}
                    type='button'
                    role='radio'
                    aria-checked={on}
                    aria-label={m.label}
                    onClick={() => setMode(m.value)}
                    className='group grid justify-items-center gap-2 text-sm'
                  >
                    <span
                      className={cn(
                        'block overflow-hidden rounded-lg border-2 transition-colors',
                        on
                          ? 'border-strong'
                          : 'border-border group-hover:border-muted-foreground'
                      )}
                    >
                      <ModePreview mode={m.value} />
                    </span>
                    <span
                      className={cn(
                        on ? 'font-medium text-strong' : 'text-muted-foreground'
                      )}
                    >
                      {m.label}
                    </span>
                  </button>
                )
              })}
            </div>
          }
        />
      </SettingsCard>
    </>
  )
}

// A small picture of a page in each mode. The colours are fixed on purpose:
// the Light picture stays light while the console is dark.
const SHADES = {
  light: { bg: '#f4f1ec', card: '#ffffff', bar: '#d6d3ce', line: '#e4e1dc' },
  dark: { bg: '#0e1015', card: '#191c24', bar: '#3a3e48', line: '#2a2e38' },
}

function Pane({ shade }: { shade: keyof typeof SHADES }) {
  const c = SHADES[shade]
  return (
    <span
      className='flex h-full flex-1 flex-col gap-1.5 p-2'
      style={{ background: c.bg }}
    >
      <span className='h-1.5 w-12 rounded-full' style={{ background: c.bar }} />
      <span className='h-1.5 w-8 rounded-full' style={{ background: c.line }} />
      <span
        className='mt-1 flex flex-1 flex-col gap-1.5 rounded-sm p-2'
        style={{ background: c.card }}
      >
        <span
          className='h-1 w-14 rounded-full'
          style={{ background: c.line }}
        />
        <span
          className='h-1 w-10 rounded-full'
          style={{ background: c.line }}
        />
        <span
          className='h-1 w-12 rounded-full'
          style={{ background: c.line }}
        />
      </span>
    </span>
  )
}

function ModePreview({ mode }: { mode: ThemeMode }) {
  return (
    <span aria-hidden className='flex h-24 w-44'>
      {mode === 'dark' ? (
        <Pane shade='dark' />
      ) : mode === 'light' ? (
        <Pane shade='light' />
      ) : (
        <>
          <Pane shade='light' />
          <Pane shade='dark' />
        </>
      )}
    </span>
  )
}
