import type { PointerEvent } from 'react'
import './agent-press.css'

// Touch browsers can defer :active until the finger is released.
// Implicit pointer capture delivers the end event even after a drag.
function release(event: PointerEvent<HTMLElement>) {
  delete event.currentTarget.dataset.touchPress
}

export const agentPress = {
  onPointerDown(event: PointerEvent<HTMLElement>) {
    if (event.isPrimary && event.pointerType === 'touch') {
      event.currentTarget.dataset.touchPress = 'true'
    }
  },
  onPointerUp: release,
  onPointerCancel: release,
  onLostPointerCapture: release,
}
