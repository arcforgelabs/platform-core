import { useEffect, useRef } from 'react'
import './lobster-portrait.css'

// Each column has the same phase across the gallery.
const rain = Array.from({ length: 32 }, (_, i) => {
  const height = [4, 16, 27].includes(i) ? 104 : 35 + ((i * 43 + 17) % 66)
  return (
    <i
      key={i}
      style={
        {
          left: ((i + 0.5) / 32) * 100 + '%',
          '--rise': -height + '%',
          '--delay': -((i * 37) % 97) * 13 + 'ms',
          '--duration':
            Math.round(height * 1.18 * (12 + ((i * 7 + 1) % 13))) + 'ms',
          '--steps': Math.round(height / 4),
          '--trail': 20 + ((i * 17) % 31) + 'px',
          '--brightness': 0.32 + ((i * 13) % 40) / 100,
        } as React.CSSProperties
      }
    />
  )
})

function portraitStyle(key: string) {
  const motion: Record<string, string> = {
    balloon: 'balloon-float 2s alternate',
    ghost: 'balloon-float 2s alternate',
    cryptid: 'cryptid-sway 2.5s alternate',
    rubberduck: 'duck-bob 1.6s',
    plush: 'breathe 2s',
    selene: 'breathe 2s',
  }
  return {
    '--dex-motion': 'lobster-pet-' + (motion[key] ?? 'waddle 1.15s'),
  } as React.CSSProperties
}

export function LobsterPortrait({
  palette,
  small,
}: {
  palette: string
  small: boolean
}) {
  const portrait = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const stage = portrait.current!
    const card = stage.closest('[data-slot="card"]') ?? stage
    // Start on the document timeline, including on keyboard or profile
    // selection. Hidden cards don't need to run 32 background animations.
    const stream = stage.querySelector('.dex-rain')!
    function syncRain() {
      for (const animation of stream.getAnimations({ subtree: true })) {
        if (animation.startTime !== 0) animation.startTime = 0
      }
    }
    function onStart(event: Event) {
      if (event.target === stream.firstElementChild) syncRain()
    }
    card.addEventListener('pointerenter', syncRain)
    card.addEventListener('focusin', syncRain)
    stream.addEventListener('animationstart', onStart)
    return () => {
      card.removeEventListener('pointerenter', syncRain)
      card.removeEventListener('focusin', syncRain)
      stream.removeEventListener('animationstart', onStart)
    }
  }, [])
  return (
    <div
      className='dex-stage'
      ref={portrait}
      style={portraitStyle(palette)}
      onPointerMove={(event) => {
        if (event.pointerType === 'touch') return
        const stage = event.currentTarget
        const bounds = stage.getBoundingClientRect()
        const x = (event.clientX - bounds.left) / bounds.width
        stage.style.setProperty('--dex-shift', (x - 0.5) * 24 + 'px')
      }}
      onPointerLeave={(event) =>
        event.currentTarget.style.removeProperty('--dex-shift')
      }
    >
      <div className='dex-rain' aria-hidden>
        {rain}
      </div>
      <span className={small ? 'dex-portrait size-14' : 'dex-portrait size-24'}>
        <img
          src={'/lobsterdex/' + palette + '.svg'}
          className='avatar-illustration size-full object-contain'
          alt=''
        />
      </span>
    </div>
  )
}
