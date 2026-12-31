import { type ReactNode, useEffect, useRef, useId } from 'react'
import { paintDots, dotBands } from './gallery-dots'

// All cards are windows onto one moving point in viewport coordinates.
export function GalleryTracking({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = ref.current!
    const motion = window.matchMedia(
      '(hover:hover) and (pointer:fine) and (prefers-reduced-motion:no-preference)'
    )
    let frame = 0,
      last = 0,
      moved = 0
    let targetX = 0,
      targetY = 0,
      x = 0,
      y = 0
    let active = false
    // Radix renders the menu outside the gallery. Hold the last pointer
    // position over the trigger until focus returns or the menu closes.
    let pinned = false
    const menus = new MutationObserver(() => {
      const open = !!root.querySelector(".gallery-menu[data-state='open']")
      if (pinned && !open) stop()
      pinned = open
    })
    menus.observe(root, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state'],
      childList: true,
    })
    function leave() {
      if (!pinned) stop()
    }
    function stop() {
      cancelAnimationFrame(frame)
      frame = 0
      active = false
      if (root.dataset.tracking)
        root
          .querySelectorAll<HTMLElement>('.gallery-light')
          .forEach((l) => l.style.removeProperty('--dot-mask'))
      delete root.dataset.tracking
    }
    function schedule() {
      if (active && !frame) frame = requestAnimationFrame(paint)
    }
    function paint(now: number) {
      frame = 0
      const studio = root.closest<HTMLElement>('[data-pinpoints]')
      const interactive =
        studio?.dataset.pinpoints === 'true' &&
        (studio.dataset.reveal === 'true' || studio.dataset.distort === 'true')
      if (
        !motion.matches ||
        (!interactive && studio?.dataset.pointerGlow === 'false')
      )
        return stop()
      const style = getComputedStyle(root)
      const duration = parseFloat(
        style.getPropertyValue('--gallery-settle') || '460'
      )
      const length = parseFloat(
        style.getPropertyValue('--gallery-trail') || '85'
      )
      const remaining = duration - Math.max(0, last - moved)
      const dt = Math.min(48, Math.max(0, now - last))
      last = now
      const distance = Math.hypot(targetX - x, targetY - y)
      if (
        !length ||
        now - moved >= duration ||
        remaining <= dt ||
        distance < 0.1
      ) {
        x = targetX
        y = targetY
      } else {
        // A soft limit avoids snapping across a gap on large mouse deltas.
        const rate = Number(style.getPropertyValue('--follow-rate')) || 3
        const ease = 1 - Math.pow(1 - dt / remaining, rate)
        const catchUp =
          Math.max(0, 1 - length / distance) * (1 - Math.exp(-dt / 28))
        const step = Math.max(ease, catchUp)
        x += (targetX - x) * step
        y += (targetY - y) * step
        schedule()
      }
      const lights = Array.from(
        root.querySelectorAll<HTMLElement>('.gallery-light'),
        (layer) => ({ layer, rect: layer.getBoundingClientRect() })
      )
      for (const { layer, rect } of lights) {
        const hideDots =
          studio?.dataset.reveal === 'true' &&
          studio.dataset.offlineDots === 'false' &&
          layer.closest("[data-signal='offline']")
        if (interactive && studio && !hideDots)
          paintDots(layer, rect, studio, style, x, y, targetX, targetY)
        else layer.style.removeProperty('--dot-mask')
        layer.style.setProperty('--pointer-x', targetX - rect.left + 'px')
        layer.style.setProperty('--pointer-y', targetY - rect.top + 'px')
      }
      root.style.setProperty('--tx', x - targetX + 'px')
      root.style.setProperty('--ty', y - targetY + 'px')
      root.dataset.tracking = 'true'
    }
    function move(event: PointerEvent) {
      if (pinned || event.pointerType !== 'mouse' || !motion.matches) return
      targetX = event.clientX
      targetY = event.clientY
      moved = performance.now()
      if (!active) {
        x = targetX
        y = targetY
        last = moved
        active = true
      }
      schedule()
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(root)
    root.addEventListener('pointermove', move)
    root.addEventListener('pointerleave', leave)
    root.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    window.addEventListener('scroll', schedule, true)
    return () => {
      stop()
      menus.disconnect()
      resize.disconnect()
      root.removeEventListener('pointermove', move)
      root.removeEventListener('pointerleave', leave)
      root.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
      window.removeEventListener('scroll', schedule, true)
    }
  }, [])
  return (
    <div ref={ref} className='gallery-tracking'>
      {children}
    </div>
  )
}

export function GalleryLight({ children }: { children?: ReactNode }) {
  const maskId = useId()
  return (
    <span aria-hidden className='gallery-light'>
      <span className='gallery-dot-clip'>
        <span className='gallery-dots'>
          <svg width='100%' height='100%' className='absolute inset-0'>
            <defs>
              <mask
                id={maskId}
                maskUnits='userSpaceOnUse'
                x='0'
                y='0'
                width='100%'
                height='100%'
              >
                {Array.from({ length: dotBands }, (_, i) => (
                  <path
                    key={i}
                    opacity={i / (dotBands - 1)}
                    fill='none'
                    stroke='white'
                    strokeLinecap='round'
                    style={{ strokeWidth: 'var(--gallery-dot,2px)' }}
                  />
                ))}
              </mask>
            </defs>
          </svg>
        </span>
      </span>
      {children}
    </span>
  )
}
