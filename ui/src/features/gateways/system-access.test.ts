import { expect, it } from 'vitest'
import { systemAccess } from './system-access'

it('lists each granted system once and groups its distinct agents, excluding blocked systems', () => {
  const boxes = [
    { name: 'a', label: 'Studio' },
    { name: 'b', label: 'Luna' },
    { name: 'c', label: 'Private' },
  ]
  const inventory = [
    { computerId: 'a', agentId: '1', label: 'Scout' },
    { computerId: 'a', agentId: '2', label: 'Writer' },
    { computerId: 'b', agentId: '3', label: 'Luna' },
    { computerId: 'c', agentId: '4', label: 'Admin' },
  ]
  const result = systemAccess(
    boxes,
    { claws: ['a', 'b', 'a', 'c'], blocked: ['c'] },
    [...inventory, inventory[0]]
  )
  expect(result?.map((group) => group.map((a) => a.label))).toEqual([
    ['Scout', 'Writer'],
    ['Luna'],
  ])
})
