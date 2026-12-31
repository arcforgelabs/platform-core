import { useIllustration } from '@/lib/agent-palette'
import { type Claw } from '@/lib/api'
import { cn } from '@/lib/utils'
import './agent-avatar.css'
import { PixelIcon } from './pixel-icon'

export function AgentAvatar({
  claw,
  className,
}: {
  claw: Claw
  className?: string
}) {
  const palette = useIllustration(claw)
  if (palette.image)
    return (
      <img
        alt=''
        src={palette.image}
        className={cn(
          className,
          palette.image.startsWith('/lobsterdex/')
            ? 'avatar-illustration'
            : 'avatar-photo rounded-full object-cover object-center p-0'
        )}
      />
    )
  if (claw.appearance?.style === 'pixel')
    return <PixelIcon name={claw.name} className={className} />

  return (
    <img
      src={'/lobsterdex/' + palette.id + '.svg'}
      alt=''
      aria-hidden
      className={cn(className, 'avatar-illustration')}
    />
  )
}
