import { useRef, useState, type ReactNode } from 'react'
import { useSectionPanel } from './section-panel'

const WIDTH_KEY = 'section-panel-width'
const MIN = 240
const MAX = 400
const DEFAULT = 258

function readWidth() {
  try {
    const value = Number(localStorage.getItem(WIDTH_KEY))
    if (Number.isInteger(value) && value >= MIN && value <= MAX) return value
  } catch {
    // Storage may be disabled.
  }
  return undefined
}

function clamp(width: number) {
  return Math.max(MIN, Math.min(MAX, Math.round(width)))
}

// The panel owns both its scroll area and its divider. Only the scroll area
// clips, so the handle can sit beyond the scrollbar without consuming space.
export function SectionPanelFrame({
  wide = false,
  drawer,
  title,
  as: Tag,
  children,
}: {
  wide?: boolean
  drawer: boolean
  title: string
  as: 'nav' | 'aside'
  children: ReactNode
}) {
  const { open, preview, leave, cancel, panel } = useSectionPanel()
  const [savedWidth, setWidth] = useState(readWidth)
  const defaultWidth = wide ? 364 : DEFAULT
  const width = savedWidth ?? defaultWidth
  const drag = useRef<{
    id: number
    start: number
    width: number
    direction: number
  } | null>(null)
  function commit(value: number) {
    const next = clamp(value)
    setWidth(next)
    try {
      localStorage.setItem(WIDTH_KEY, String(next))
    } catch {
      // Resizing still works while the panel is mounted.
    }
  }
  function cancelDrag() {
    if (!drag.current) return
    setWidth(drag.current.width)
    drag.current = null
  }
  return (
    <Tag
      aria-label={title}
      ref={panel}
      id='section-panel'
      onPointerEnter={cancel}
      onPointerLeave={leave}
      onFocus={cancel}
      onBlur={leave}
      style={
        drawer ? undefined : { width, maxWidth: wide ? '36vw' : undefined }
      }
      className={
        drawer
          ? 'min-w-0 flex-1 rounded-s-[20px]'
          : 'relative my-2 h-[calc(100svh-16px)] shrink-0 rounded-s-[20px]'
      }
    >
      <div
        className={
          'flex h-full flex-col gap-1 overflow-y-auto rounded-s-[inherit] px-2 ' +
          (drawer ? 'pt-[18px] pb-[14px]' : 'py-1')
        }
      >
        {children}
      </div>
      {!drawer && open && !preview && (
        <div
          role='separator'
          aria-label='Resize sidebar'
          aria-controls='section-panel'
          aria-orientation='vertical'
          aria-valuemin={MIN}
          aria-valuemax={MAX}
          aria-valuenow={width}
          aria-valuetext={width + ' pixels'}
          tabIndex={0}
          className='section-panel-resizer'
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary || drag.current) return
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = {
              id: e.pointerId,
              start: e.clientX,
              width,
              direction:
                getComputedStyle(e.currentTarget).direction === 'rtl' ? -1 : 1,
            }
          }}
          onPointerMove={(e) => {
            const d = drag.current
            if (d?.id === e.pointerId)
              setWidth(clamp(d.width + (e.clientX - d.start) * d.direction))
          }}
          onPointerUp={(e) => {
            const d = drag.current
            if (d?.id !== e.pointerId) return
            drag.current = null
            commit(d.width + (e.clientX - d.start) * d.direction)
          }}
          onLostPointerCapture={cancelDrag}
          onPointerCancel={cancelDrag}
          onDoubleClick={() => commit(defaultWidth)}
          onKeyDown={(e) => {
            if (drag.current) return
            const step =
              window.innerWidth *
              (e.shiftKey ? 0.05 : 0.02) *
              (getComputedStyle(e.currentTarget).direction === 'rtl' ? -1 : 1)
            switch (e.key) {
              case 'ArrowLeft':
                commit(width - step)
                break
              case 'ArrowRight':
                commit(width + step)
                break
              case 'Home':
                commit(MIN)
                break
              case 'End':
                commit(MAX)
                break
              case 'Enter':
                commit(defaultWidth)
                break
              default:
                return
            }
            e.preventDefault()
          }}
        />
      )}
    </Tag>
  )
}
