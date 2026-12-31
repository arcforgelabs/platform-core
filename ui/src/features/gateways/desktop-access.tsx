import { useEffect, useState } from 'react'
import * as Menu from '@radix-ui/react-dropdown-menu'
import {
  Ellipsis,
  Folder,
  Globe,
  Maximize2,
  Minimize2,
  Monitor,
  MousePointer2,
  Terminal,
  Unplug,
  X,
} from 'lucide-react'
import { consolePreview } from '@/lib/console-preview'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuSeparator,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
} from '@/components/ui/dropdown-menu'
// Same 1600x900 files as ansible/roles/openclaw-gateway/files/desktop/wallpapers.
import forest from './desktop-preview/forest.jpg'
import mountain from './desktop-preview/mountain.jpg'
import pines from './desktop-preview/pines.jpg'
import water from './desktop-preview/water.jpg'

type Props = { computerId: string; label: string; className?: string }

// The live Desktop in systems.tsx requires an authorised stream. A computer
// ID alone cannot establish that session. This mock has no transport.
export function DesktopAccess(props: Props) {
  return consolePreview ? <Preview key={props.computerId} {...props} /> : null
}

function Preview({ computerId, label, className }: Props) {
  const [panel, setPanel] = useState<HTMLElement | null>(null)
  const [connected, setConnected] = useState(true)
  const [control, setControl] = useState(false)
  const [actual, setActual] = useState(false)
  const [floating, setFloating] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [error, setError] = useState(false)
  const wallpaper =
    computerId === 'studio'
      ? water
      : computerId === 'laptop'
        ? mountain
        : computerId === 'desktop'
          ? pines
          : forest
  useEffect(() => {
    function sync() {
      setFullscreen(!!panel && document.fullscreenElement === panel)
    }
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [panel])
  async function expand() {
    try {
      setError(false)
      if (fullscreen) await document.exitFullscreen()
      else await panel?.requestFullscreen()
    } catch {
      setError(true)
    }
  }
  function disconnect() {
    if (fullscreen) void expand()
    setControl(false)
    setFloating(false)
    setActual(false)
    setConnected(false)
  }
  const screen = (
    <div className='relative aspect-video w-full'>
      <img
        src={wallpaper}
        draggable={false}
        className='size-full object-cover'
        alt={label + ' desktop preview'}
      />
      <div
        aria-hidden
        className='absolute bottom-[2%] left-1/2 flex -translate-x-1/2 gap-2 rounded-lg bg-black/75 px-2 py-1.5 text-white shadow-lg [&_svg]:size-4'
      >
        <Globe className='text-sky-300' />
        <Folder className='text-amber-200' />
        <Terminal />
      </div>
    </div>
  )
  const fullscreenLabel = fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'
  return (
    <section
      ref={setPanel}
      aria-label={label + ' desktop'}
      className={cn(
        'fullscreen:h-dvh fullscreen:rounded-none fullscreen:border-0 flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-card',
        className
      )}
    >
      {connected ? (
        <>
          <div className='flex flex-wrap items-center gap-1 border-b p-2 text-muted-foreground'>
            <div className='me-auto flex items-center gap-2 px-2 text-sm'>
              <Monitor className='size-4' />
              <span className='font-medium text-foreground'>Desktop</span>
              <span className='rounded-md bg-muted px-1.5 py-0.5 text-xs'>
                Preview
              </span>
            </div>
            <Button
              size='sm'
              variant='outline'
              className='rounded-full'
              aria-pressed={control}
              onClick={() => setControl(!control)}
            >
              <MousePointer2 />
              {control ? 'Release control' : 'Take control'}
            </Button>
            {document.fullscreenEnabled && (
              <Button
                size='icon'
                variant='ghost'
                title={fullscreenLabel}
                aria-label={fullscreenLabel}
                onClick={() => void expand()}
              >
                {fullscreen ? <Minimize2 /> : <Maximize2 />}
              </Button>
            )}
            <Menu.Root modal={false}>
              <Menu.Trigger asChild>
                <Button
                  size='icon'
                  variant='ghost'
                  aria-label='Desktop options'
                >
                  <Ellipsis />
                </Button>
              </Menu.Trigger>
              <Menu.Portal container={fullscreen ? panel : undefined}>
                <Menu.Content
                  align='end'
                  sideOffset={6}
                  collisionPadding={8}
                  className='z-50 w-52 rounded-xl border bg-popover p-1.5 text-popover-foreground shadow-lg [&_[role^=menuitem]]:min-h-9'
                >
                  <DropdownMenuLabel>Desktop size</DropdownMenuLabel>
                  <Menu.RadioGroup
                    value={actual ? 'actual' : 'fit'}
                    onValueChange={(v) => setActual(v === 'actual')}
                  >
                    <DropdownMenuRadioItem value='fit'>
                      Fit to window
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value='actual'>
                      Actual size
                    </DropdownMenuRadioItem>
                  </Menu.RadioGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuCheckboxItem
                    checked={floating}
                    onCheckedChange={setFloating}
                  >
                    Picture in picture
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={disconnect}>
                    <Unplug />
                    Disconnect
                  </DropdownMenuItem>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          </div>
          {control && (
            <p
              role='status'
              className='px-4 py-2 text-xs text-muted-foreground'
            >
              Preview only. No input is sent to this device.
            </p>
          )}
          {error && (
            <p role='alert' className='px-4 py-2 text-sm'>
              Fullscreen unavailable in this browser.
            </p>
          )}
          <div
            className={cn(
              '[container-type:size] flex min-h-0 overflow-auto bg-black',
              fullscreen ? 'flex-1' : 'aspect-video max-h-[60dvh] w-full'
            )}
          >
            <div
              className={cn(
                'm-auto shrink-0',
                actual ? 'w-[1600px]' : 'w-[min(100cqw,177.777cqh)]'
              )}
            >
              {screen}
            </div>
          </div>
          {floating && (
            <div className='fixed end-4 bottom-4 z-40 w-[min(21rem,80vw)] overflow-hidden rounded-xl border shadow-xl'>
              {screen}
              <Button
                size='icon'
                variant='secondary'
                className='absolute end-1 top-1'
                aria-label='Close picture in picture'
                onClick={() => setFloating(false)}
              >
                <X />
              </Button>
            </div>
          )}
        </>
      ) : (
        <div className='flex flex-col items-center gap-3 py-14 text-sm text-muted-foreground'>
          <Monitor />
          Desktop disconnected
          <Button
            size='sm'
            variant='outline'
            onClick={() => setConnected(true)}
          >
            Reconnect
          </Button>
        </div>
      )}
    </section>
  )
}
