import { useSyncExternalStore } from 'react'
import shellColors from '../../vendor/openclaw-lobsterdex/shell-colors.json'
import type { Claw } from './api'
import { useAvatarAccent } from './avatar-accent'

// The image and its backdrop share the same validated upstream palette.
export function agentPalette(claw: Claw) {
  const requested = claw.appearance?.palette ?? 'crimson'
  const id = Object.prototype.hasOwnProperty.call(shellColors, requested)
    ? requested
    : 'crimson'
  return { id, shell: shellColors[id as keyof typeof shellColors] }
}

export const illustrations = Object.keys(shellColors).filter(
  (id) => id !== 'ascii' && id !== 'pixel'
)
function isAvatarImage(value: string) {
  return (
    value.length <= 16000 &&
    /^data:image\/(webp|png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(value)
  )
}
const changed = 'console-illustration'
function subscribe(callback: () => void) {
  window.addEventListener(changed, callback)
  window.addEventListener('storage', callback)
  return () => {
    window.removeEventListener(changed, callback)
    window.removeEventListener('storage', callback)
  }
}
// A device preference. Never submit illustration names to the pixel mascot API.
export function useIllustration(claw: Claw) {
  const key = JSON.stringify(['lobsterdex', claw.account ?? null, claw.name])
  const local = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return localStorage.getItem(key)
      } catch {
        return null
      }
    },
    () => null
  )
  const stored = claw.appearance?.syncAvatar
    ? claw.appearance.illustration
    : local
  const image =
    !claw.appearance?.syncAvatar && local && isAvatarImage(local)
      ? local
      : undefined
  const fallback = agentPalette(claw).id
  const id =
    stored && illustrations.includes(stored)
      ? stored
      : illustrations.includes(fallback)
        ? fallback
        : 'crimson'
  const saved = !!image || (!!stored && illustrations.includes(stored))
  const avatar = image ?? (!saved ? claw.appearance?.avatar : undefined)
  const accent = useAvatarAccent(
    avatar && isAvatarImage(avatar) ? avatar : undefined
  )
  const artId = avatar?.match(/^\/lobsterdex\/([a-z0-9_-]+)\.svg$/i)?.[1] ?? id
  const color =
    shellColors[artId as keyof typeof shellColors] ?? shellColors.crimson
  return {
    id,
    image: avatar,
    saved,
    shell: accent ?? (artId === 'mood' ? '#7f77dd' : color),
    choose(next: string) {
      if (!illustrations.includes(next) && !isAvatarImage(next)) return false
      try {
        localStorage.setItem(key, next)
        window.dispatchEvent(new Event(changed))
        return true
      } catch {
        return false
      }
    },
  }
}
