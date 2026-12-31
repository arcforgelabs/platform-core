import { useId } from 'react'

// The OpenClaw lobster, in one colour (currentColor) so it sits in a button
// like any other icon. Shapes from the OpenClaw brand mark (MIT), with the
// eyes cut out. `outline` draws it as a line with solid eyes (
// 24 Nov 2026: the agent picture beside the name).
export function OpenClawMark({
  className,
  outline = false,
}: {
  className?: string
  outline?: boolean
}) {
  const id = useId()
  if (outline)
    return (
      <svg viewBox='0 0 120 120' aria-hidden className={className}>
        <g
          fill='none'
          stroke='currentColor'
          strokeWidth='8'
          strokeLinejoin='round'
          strokeLinecap='round'
        >
          <path d='M60 10 C30 10 15 35 15 55 C15 75 30 95 45 100 L45 110 L55 110 L55 100 C55 100 60 102 65 100 L65 110 L75 110 L75 100 C90 95 105 75 105 55 C105 35 90 10 60 10Z' />
          <path d='M20 45 C5 40 0 50 5 60 C10 70 20 65 25 55 C28 48 25 45 20 45Z M100 45 C115 40 120 50 115 60 C110 70 100 65 95 55 C92 48 95 45 100 45Z' />
          <path d='M45 15 Q35 5 30 8 M75 15 Q85 5 90 8' />
        </g>
        <circle cx='45' cy='35' r='6' fill='currentColor' />
        <circle cx='75' cy='35' r='6' fill='currentColor' />
      </svg>
    )
  return (
    <svg
      viewBox='0 0 120 120'
      aria-hidden
      className={className}
      fill='currentColor'
    >
      <mask id={id}>
        <rect width='120' height='120' fill='white' />
        <circle cx='45' cy='35' r='6' fill='black' />
        <circle cx='75' cy='35' r='6' fill='black' />
      </mask>
      <g mask={`url(#${id})`}>
        <path d='M60 10 C30 10 15 35 15 55 C15 75 30 95 45 100 L45 110 L55 110 L55 100 C55 100 60 102 65 100 L65 110 L75 110 L75 100 C90 95 105 75 105 55 C105 35 90 10 60 10Z' />
        <path d='M20 45 C5 40 0 50 5 60 C10 70 20 65 25 55 C28 48 25 45 20 45Z' />
        <path d='M100 45 C115 40 120 50 115 60 C110 70 100 65 95 55 C92 48 95 45 100 45Z' />
      </g>
      <path
        d='M45 15 Q35 5 30 8 M75 15 Q85 5 90 8'
        fill='none'
        stroke='currentColor'
        strokeWidth='5'
        strokeLinecap='round'
      />
    </svg>
  )
}
