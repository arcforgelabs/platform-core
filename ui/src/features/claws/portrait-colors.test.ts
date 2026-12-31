import { expect, it } from 'vitest'
import '@/components/agent-avatar.css'

it.each([
  ['dark', 'rgba(255, 255, 255, 0.2) 0px 0px 1px'],
  ['light', 'rgba(0, 0, 0, 0.24) 0px 2px 3px'],
])('shadows illustrations and circular photos in %s mode', (mode, shadow) => {
  const root = document.documentElement
  const previous = root.dataset.themeMode
  const avatar = document.createElement('img')
  document.body.append(avatar)
  try {
    root.dataset.themeMode = mode
    avatar.className = 'avatar-illustration'
    expect(getComputedStyle(avatar).filter).toBe('drop-shadow(' + shadow + ')')
    avatar.className = 'avatar-photo'
    expect(getComputedStyle(avatar).boxShadow).toBe(shadow + ' 0px')
    expect(getComputedStyle(avatar).filter).toBe('none')
  } finally {
    avatar.remove()
    if (previous === undefined) delete root.dataset.themeMode
    else root.dataset.themeMode = previous
  }
})
