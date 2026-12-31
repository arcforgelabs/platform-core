import { expect, it, vi } from 'vitest'
import { supportTitle } from './support-title'

it('limits title input and output and falls back when inference fails', async () => {
  const model = vi
    .fn()
    .mockResolvedValueOnce('Agent offline')
    .mockResolvedValueOnce('Approve access')
    .mockRejectedValueOnce(new Error())
  const body = 'Agent offline. user@example.test token=abcdefghi'
  expect(await supportTitle(body, model)).toBe('Agent offline')
  expect(model.mock.calls[0][0]).toMatchObject({
    symptoms: 'agent offline',
    tools: [],
  })
  expect(await supportTitle(body, model)).toBe('Support request')
  expect(await supportTitle(body, model)).toBe('Support request')
})

it('names a new request offline without copying private text', async () => {
  expect(await supportTitle("I can't get Nova to update")).toBe('Agent update')
  expect(await supportTitle('How do I connect my laptop?')).toBe(
    'Connecting a laptop'
  )
  expect(
    await supportTitle('Please send a copy of invoice 443 to me@example.org')
  ).toBe('Invoice question')
  expect(await supportTitle('private-name@example.org')).toBe('Support request')
})
